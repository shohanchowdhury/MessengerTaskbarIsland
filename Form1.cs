using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.RegularExpressions;
using System.Text.Json;
using System.Text.Json.Serialization;
using Fleck;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MessengerBridge;

/// <summary>
/// Hidden Messenger.com host. WebView2 keeps the login. Fleck publishes inbox
/// state and accepts commands. Sends use Chrome DevTools input so Lexical sees
/// trusted keystrokes.
/// </summary>
public sealed class Form1 : Form
{
    public const int Port = 8765;
    public const string MessengerUrl = "https://www.messenger.com/";

    private const int MaxInboundChars = 64 * 1024;
    private const int MaxAlertSoundChars = 512 * 1024;
    private const int MaxMessageChars = 5000;
    private const int MaxNavigationRetries = 3;
    private const string TokenFileName = "token.txt";

    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private static readonly JsonSerializerOptions ScriptJson = new(JsonSerializerDefaults.Web)
    {
        Encoder = JavaScriptEncoder.Default,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly bool _loginMode;
    private readonly WebView2 _webView;
    private readonly ConcurrentDictionary<Guid, ClientSlot> _clients = new();
    private readonly CancellationTokenSource _shutdown = new();
    private readonly string _appFolder;
    private readonly string _userDataFolder;
    private readonly string _token;
    private readonly byte[] _tokenBytes;

    private readonly SemaphoreSlim _pageSendLock = new(1, 1);
    private readonly SemaphoreSlim _callLock = new(1, 1);
    private readonly Dictionary<string, string> _previewByThread = new();
    private readonly Dictionary<string, Queue<HistoryNote>> _history = new();
    private readonly object _historyGate = new();

    private WebSocketServer? _server;
    private System.Threading.Timer? _heartbeat;
    private string? _lastStateJson;
    private string? _bridgeScript;
    private bool _started;
    private bool _allowShow;
    private bool _showWithoutActivation;
    private bool _callAwake;
    private CoreWebView2Environment? _environment;
    private CallWindow? _callWindow;
    private int _hostedCallGeneration;
    private bool _callOnMain;
    private bool _exitRequested;
    private bool _inboxSeen;
    private int _navigationRetries;
    private readonly object _soundGate = new();
    private readonly Dictionary<string, byte[]> _capturedSounds = new();
    private string? _latestSoundUri;
    private DateTime _latestSoundUtc;
    private string? _pendingCandidate;
    private DateTime _pendingCandidateUtc;
    private string? _decodedSrc;
    private int _decodeBusy;
    private DateTime _alertRequestedUtc;
    private string? _alertSoundPath;
    private string? _alertSourceUrl;
    private int _alertVolume = 100;
    private bool _pagePlayingAlert;
    private DateTime _lastMessengerAlertUtc;

    public Form1(bool loginMode)
    {
        _loginMode = loginMode;
        _allowShow = loginMode;
        _appFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "MessengerBridge");
        _userDataFolder = Path.Combine(_appFolder, "MessengerBridge_Profile");
        _token = Guid.NewGuid().ToString("D");
        _tokenBytes = Encoding.UTF8.GetBytes(_token);

        Text = "MessengerBridge";
        StartPosition = FormStartPosition.Manual;
        Size = new Size(1100, 760);
        MinimumSize = new Size(480, 360);
        AutoScaleMode = AutoScaleMode.Dpi;

        _webView = new WebView2 { Dock = DockStyle.Fill };
        Controls.Add(_webView);

        if (_loginMode)
        {
            ShowInTaskbar = true;
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = FormWindowState.Normal;
            Opacity = 1;
            StartPosition = FormStartPosition.CenterScreen;
            Text = "MessengerBridge — sign in. Closing hides the window after the inbox loads.";
        }
        else
        {
            ShowInTaskbar = false;
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = FormWindowState.Minimized;
            Location = new Point(-32000, -32000);
            Hide();
        }
    }

    protected override CreateParams CreateParams
    {
        get
        {
            const int WS_EX_TOOLWINDOW = 0x00000080;
            const int WS_EX_NOACTIVATE = 0x08000000;
            var cp = base.CreateParams;
            if (!_loginMode)
                cp.ExStyle |= WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            return cp;
        }
    }

    protected override bool ShowWithoutActivation => !_allowShow || _showWithoutActivation;

    protected override void WndProc(ref Message m)
    {
        const int WM_ACTIVATE = 0x0006;
        const int WM_MOUSEACTIVATE = 0x0021;
        const int WA_INACTIVE = 0;
        const int MA_NOACTIVATE = 3;
        if (!_loginMode && !_allowShow)
        {
            if (m.Msg == WM_MOUSEACTIVATE)
            {
                m.Result = (IntPtr)MA_NOACTIVATE;
                return;
            }

            if (m.Msg == WM_ACTIVATE && (m.WParam.ToInt32() & 0xFFFF) != WA_INACTIVE)
            {
                var previous = m.LParam;
                base.WndProc(ref m);
                if (previous != IntPtr.Zero)
                    SetForegroundWindow(previous);
                return;
            }
        }

        base.WndProc(ref m);
    }

    protected override void SetVisibleCore(bool value)
    {
        if (!_allowShow)
        {
            if (!IsHandleCreated)
                CreateHandle();
            value = false;
        }

        base.SetVisibleCore(value);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (_started)
            return;

        _started = true;
        _ = StartAsync();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!_exitRequested && _inboxSeen && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            HideForBackground();
            Debug.WriteLine("[bridge] close hid the window. Send {\"type\":\"shutdown\"} to exit.");
            return;
        }

        _shutdown.Cancel();
        _heartbeat?.Dispose();
        _heartbeat = null;

        foreach (var slot in _clients.Values)
        {
            try { slot.Socket.Close(); }
            catch (Exception ex) { Debug.WriteLine($"[ws] close failed: {ex.Message}"); }
        }

        _clients.Clear();

        try { _server?.Dispose(); }
        catch (Exception ex) { Debug.WriteLine($"[ws] server dispose failed: {ex.Message}"); }

        _server = null;
        base.OnFormClosing(e);
    }

    private async Task StartAsync()
    {
        try
        {
            Directory.CreateDirectory(_userDataFolder);
            var savedAlert = Path.Combine(_appFolder, "messenger-alert.wav");
            if (File.Exists(savedAlert))
                _alertSoundPath = savedAlert;
            WriteTokenFile();
            _bridgeScript = LoadBridgeScript();
            Debug.WriteLine($"[bridge] profile: {_userDataFolder}");
            Debug.WriteLine($"[bridge] token file: {TokenPath}");
            StartWebSocketServer();
            _heartbeat = new System.Threading.Timer(_ => Heartbeat(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
            await InitializeWebViewAsync();
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] startup failed: {ex}");
            Broadcast(Serialize(new
            {
                type = "response",
                status = "error",
                message = "MessengerBridge failed to start. See the debug output."
            }));
        }
    }

    private string TokenPath => Path.Combine(_appFolder, TokenFileName);

    private void WriteTokenFile()
    {
        Directory.CreateDirectory(_appFolder);
        File.WriteAllText(TokenPath, _token);
        var info = new FileInfo(TokenPath);
        var security = info.GetAccessControl();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        var rules = security.GetAccessRules(true, true, typeof(SecurityIdentifier))
            .Cast<FileSystemAccessRule>()
            .ToList();
        foreach (var rule in rules)
            security.RemoveAccessRule(rule);

        var user = WindowsIdentity.GetCurrent().User
            ?? throw new InvalidOperationException("No Windows user for the token ACL.");
        security.AddAccessRule(new FileSystemAccessRule(
            user,
            FileSystemRights.FullControl,
            InheritanceFlags.None,
            PropagationFlags.None,
            AccessControlType.Allow));
        info.SetAccessControl(security);
    }

    private static string LoadBridgeScript()
    {
        const string name = "MessengerBridge.bridge.js";
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)
            ?? throw new InvalidOperationException($"Missing embedded script {name}.");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private void StartWebSocketServer()
    {
        FleckLog.Level = LogLevel.Debug;
        FleckLog.LogAction = (level, message, ex) =>
            Debug.WriteLine($"[fleck] {level}: {message} {ex?.Message}");

        _server = new WebSocketServer($"ws://127.0.0.1:{Port}", supportDualStack: false)
        {
            RestartAfterListenError = true
        };
        _server.Start(ConfigureSocket);
        Debug.WriteLine($"[ws] listening on ws://127.0.0.1:{Port}");
    }

    private void ConfigureSocket(IWebSocketConnection socket)
    {
        var slot = new ClientSlot(socket);

        socket.OnOpen = () =>
        {
            var origin = socket.ConnectionInfo.Origin;
            if (!IsAllowedClientOrigin(origin))
            {
                Debug.WriteLine($"[ws] rejected origin '{origin}' from {socket.ConnectionInfo.ClientIpAddress}");
                socket.Close();
                return;
            }

            slot.LastPingAt = Environment.TickCount64;
            _clients[socket.ConnectionInfo.Id] = slot;
            Debug.WriteLine($"[ws] connected id={socket.ConnectionInfo.Id} clients={_clients.Count}");
            Enqueue(slot, Serialize(new
            {
                type = "hello",
                platform = "messenger",
                port = Port,
                version = 1
            }));

            var snapshot = _lastStateJson;
            if (snapshot is not null)
                Enqueue(slot, snapshot);
            ReplayHistory(slot);

            DispatchToPage(slot, new PageCommand("getState"));
        };

        socket.OnClose = () =>
        {
            _clients.TryRemove(socket.ConnectionInfo.Id, out _);
            Debug.WriteLine($"[ws] disconnected id={socket.ConnectionInfo.Id} clients={_clients.Count}");
        };

        socket.OnError = ex =>
        {
            _clients.TryRemove(socket.ConnectionInfo.Id, out _);
            Debug.WriteLine($"[ws] error id={socket.ConnectionInfo.Id}: {ex.Message}");
        };

        socket.OnMessage = message =>
        {
            try { HandleClientMessage(slot, message); }
            catch (Exception ex)
            {
                Debug.WriteLine($"[ws] message handler failed: {ex}");
                Reply(slot, null, "error", "Could not read that command.");
            }
        };
    }

    private void HandleClientMessage(ClientSlot slot, string message)
    {
        if (message.Length > MaxInboundChars)
        {
            Reply(slot, null, "error", "Command is too large.");
            return;
        }

        JsonDocument doc;
        try { doc = JsonDocument.Parse(message); }
        catch (JsonException ex)
        {
            Debug.WriteLine($"[ws] invalid json: {ex.Message}");
            Reply(slot, null, "error", "Command was not valid JSON.");
            return;
        }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("type", out var typeProperty)
                || typeProperty.ValueKind != JsonValueKind.String)
            {
                Reply(slot, ReadId(root), "error", "Command needs a string \"type\".");
                return;
            }

            var type = typeProperty.GetString();
            var id = ReadId(root);
            if (!TokenOk(root))
            {
                Reply(slot, id, "error", "Missing or invalid token.");
                return;
            }

            switch (type)
            {
                case "pong":
                    lock (slot.Gate)
                        slot.PingOutstanding = false;
                    return;

                case "ping":
                    Reply(slot, id, "pong", null);
                    return;

                case "send":
                    var sendId = id ?? Guid.NewGuid().ToString("D");
                    if (!TryReadSend(root, sendId, out var command, out var problem))
                    {
                        Reply(slot, sendId, "error", problem ?? "Could not read the send command.");
                        return;
                    }

                    RunOnUi(() => { _ = ExecuteSendAsync(slot, command); });
                    return;

                case "reply":
                    var replyId = id ?? Guid.NewGuid().ToString("D");
                    if (!TryReadReply(root, replyId, out var replyCommand, out var replyProblem))
                    {
                        Reply(slot, replyId, "error", replyProblem ?? "Could not read the reply.");
                        return;
                    }

                    RunOnUi(() => { _ = ExecuteSendAsync(slot, replyCommand); });
                    return;

                case "react":
                    var reactId = id ?? Guid.NewGuid().ToString("D");
                    if (!TryReadReact(root, reactId, out var reactCommand, out var reactProblem))
                    {
                        Reply(slot, reactId, "error", reactProblem ?? "Could not read the reaction.");
                        return;
                    }

                    RunOnUi(() => { _ = ExecuteReactAsync(slot, reactCommand); });
                    return;

                case "reactionSet":
                    var setId = id ?? Guid.NewGuid().ToString("D");
                    RunOnUi(() => { _ = ExecuteLoadReactionsAsync(slot, setId); });
                    return;

                case "getThreadHistory":
                    var historyId = id ?? Guid.NewGuid().ToString("D");
                    if (!TryReadThread(root, out var historyThread, out var historyProblem))
                    {
                        Reply(slot, historyId, "error", historyProblem ?? "Could not read the thread.");
                        return;
                    }

                    var historyHold = TryReadHold(root);
                    int? historyHoldGen = historyHold ? BeginHoldAtReceipt(historyThread!) : null;
                    RunOnUi(() =>
                    {
                        _ = ExecuteThreadPresenceAsync(slot, historyId, historyThread!, historyHoldGen, replyWithMessages: true);
                    });
                    return;

                case "holdThread":
                    if (!TryReadThread(root, out var holdThread, out var holdProblem))
                    {
                        Reply(slot, id, "error", holdProblem ?? "Could not read the thread.");
                        return;
                    }

                    var holdGen = BeginHoldAtReceipt(holdThread!);
                    RunOnUi(() =>
                    {
                        _ = ExecuteThreadPresenceAsync(slot, id, holdThread!, holdGen, replyWithMessages: false);
                    });
                    return;

                case "releaseThread":
                    BeginReleaseAtReceipt();
                    RunOnUi(() => { _ = ExecuteReleaseThreadAsync(slot, id); });
                    return;

                case "playAlert":
                    int? alertVolume = null;
                    if (root.TryGetProperty("volume", out var volumeProp) && volumeProp.TryGetInt32(out var volumeValue))
                        alertVolume = Math.Clamp(volumeValue, 0, 100);
                    RunOnUi(() => RequestMessengerAlert(alertVolume));
                    return;

                case "alertVolume":
                    if (root.TryGetProperty("volume", out var alertVolumeProp) && alertVolumeProp.TryGetInt32(out var alertVolumeValue))
                        _alertVolume = Math.Clamp(alertVolumeValue, 0, 100);
                    return;

                case "focusThread":
                    root.TryGetProperty("thread", out var focusProp);
                    var focusThread = focusProp.ValueKind == JsonValueKind.String ? focusProp.GetString() : "";
                    DispatchToPage(slot, new PageCommand("focusThread", Thread: focusThread));
                    return;

                case "powerSaver":
                    var powerOn = root.TryGetProperty("on", out var powerProp)
                        && powerProp.ValueKind == JsonValueKind.True;
                    DispatchToPage(slot, new PageCommand("powerSaver", Power: powerOn));
                    return;

                case "markThreadRead":
                    var readId = id ?? Guid.NewGuid().ToString("D");
                    if (!TryReadThread(root, out var readThread, out var readProblem))
                    {
                        Reply(slot, readId, "error", readProblem ?? "Could not read the thread.");
                        return;
                    }

                    var leaveForRead = root.TryGetProperty("leave", out var leaveProp)
                        && leaveProp.ValueKind == JsonValueKind.True;
                    RunOnUi(() => { _ = ExecuteMarkReadAsync(slot, readId, readThread!, leaveForRead); });
                    return;

                case "getState":
                    var wantList = root.TryGetProperty("list", out var listProp)
                        && listProp.ValueKind == JsonValueKind.True;
                    DispatchToPage(slot, new PageCommand("getState", Id: id, List: wantList));
                    return;

                case "inspect":
                    DispatchToPage(slot, new PageCommand("inspect", Id: id));
                    return;

                case "composerControls":
                    RunOnUi(() => { _ = ReplyComposerControlsAsync(slot, id); });
                    return;

                case "leaveThread":
                    RunOnUi(() => { _ = ReplyLeaveThreadAsync(slot, id); });
                    return;

                case "show":
                    RunOnUi(ShowForLogin);
                    return;

                case "openBridge":
                    RunOnUi(() =>
                    {
                        PresentBridgeWindow();
                        Reply(slot, id, "success", "Bridge window opened.");
                    });
                    return;

                case "acceptCall":
                case "declineCall":
                case "endCall":
                case "startVoiceCall":
                case "startVideoCall":
                    var callId = id ?? Guid.NewGuid().ToString("D");
                    var callChoice = type;
                    string? callThread = null;
                    if (root.TryGetProperty("thread", out var callThreadProp)
                        && callThreadProp.ValueKind == JsonValueKind.String)
                        callThread = callThreadProp.GetString();
                    RunOnUi(() => { _ = ExecuteCallChoiceAsync(slot, callId, callChoice!, callThread); });
                    return;

                case "hide":
                    RunOnUi(HideForBackground);
                    return;

                case "shutdown":
                    Debug.WriteLine("[bridge] shutdown requested by a client.");
                    RunOnUi(() =>
                    {
                        _exitRequested = true;
                        Close();
                    });
                    return;

                default:
                    Reply(slot, id, "error", "Unknown command type.");
                    return;
            }
        }
    }

    private static bool TryReadSend(JsonElement root, string? id, out PageCommand command, out string? problem)
    {
        command = new PageCommand("send", Id: id);
        problem = null;

        if (!root.TryGetProperty("message", out var messageProperty)
            || messageProperty.ValueKind != JsonValueKind.String)
        {
            problem = "Send command needs a string \"message\".";
            return false;
        }

        var text = messageProperty.GetString() ?? "";
        if (string.IsNullOrWhiteSpace(text))
        {
            problem = "Message text is empty.";
            return false;
        }

        if (text.Length > MaxMessageChars)
        {
            problem = $"Message is longer than {MaxMessageChars} characters.";
            return false;
        }

        string? thread = null;
        if (root.TryGetProperty("thread", out var threadProperty)
            && threadProperty.ValueKind == JsonValueKind.String)
        {
            thread = threadProperty.GetString();
            if (thread is { Length: > 500 })
            {
                problem = "Thread id is too long.";
                return false;
            }
        }

        command = new PageCommand("send", text, string.IsNullOrWhiteSpace(thread) ? null : thread, id);
        return true;
    }

    private static bool TryReadTarget(JsonElement root, out string text, out bool mine, out int index, out string? problem)
    {
        text = "";
        mine = false;
        index = -1;
        problem = null;
        if (!root.TryGetProperty("target", out var target) || target.ValueKind != JsonValueKind.Object)
        {
            problem = "Needs a target message.";
            return false;
        }

        text = ReadString(target, "text");
        if (text.Length == 0)
        {
            problem = "Target message is empty.";
            return false;
        }

        if (text.Length > 2000)
        {
            problem = "Target message is too long.";
            return false;
        }

        mine = target.TryGetProperty("isMe", out var mineProperty) && mineProperty.ValueKind == JsonValueKind.True;
        if (target.TryGetProperty("index", out var indexProperty)
            && indexProperty.ValueKind == JsonValueKind.Number
            && indexProperty.TryGetInt32(out var parsed)
            && parsed >= 0)
            index = parsed;
        return true;
    }

    private static bool TryReadReply(JsonElement root, string? id, out PageCommand command, out string? problem)
    {
        if (!TryReadSend(root, id, out command, out problem))
            return false;
        if (!TryReadTarget(root, out var text, out var mine, out var index, out problem))
            return false;
        command = command with { Type = "reply", TargetText = text, TargetMine = mine, TargetIndex = index };
        return true;
    }

    private static bool TryReadReact(JsonElement root, string? id, out PageCommand command, out string? problem)
    {
        command = new PageCommand("react", Id: id);
        problem = null;
        if (!TryReadThread(root, out var thread, out problem))
            return false;
        var emoji = ReadString(root, "emoji").Trim();
        if (emoji.Length == 0 || emoji.Length > 16)
        {
            problem = "Pick a reaction.";
            return false;
        }

        if (!TryReadTarget(root, out var text, out var mine, out var index, out problem))
            return false;
        command = new PageCommand("react", Thread: thread, Id: id, TargetText: text, TargetMine: mine, TargetIndex: index, Emoji: emoji);
        return true;
    }

    private static bool TryReadThread(JsonElement root, out string? thread, out string? problem)
    {
        thread = null;
        problem = null;
        if (!root.TryGetProperty("thread", out var threadProperty)
            || threadProperty.ValueKind != JsonValueKind.String)
        {
            problem = "History command needs a string \"thread\".";
            return false;
        }

        thread = threadProperty.GetString();
        if (string.IsNullOrWhiteSpace(thread))
        {
            problem = "Thread is empty.";
            return false;
        }

        if (thread.Length > 500)
        {
            problem = "Thread id is too long.";
            return false;
        }

        return true;
    }

    private static bool TryReadHold(JsonElement root)
    {
        if (!root.TryGetProperty("hold", out var holdProperty))
            return false;

        return holdProperty.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            JsonValueKind.String => string.Equals(holdProperty.GetString(), "true", StringComparison.OrdinalIgnoreCase),
            _ => false
        };
    }

    private int BeginHoldAtReceipt(string thread)
    {
        var holdGen = _presenceGeneration;
        _heldThread = thread;
        return holdGen;
    }

    private void BeginReleaseAtReceipt()
    {
        ++_presenceGeneration;
        _heldThread = null;
        ClearOpenPanel();
    }

    private void PublishHistory(string stateJson)
    {
        try
        {
            using var doc = JsonDocument.Parse(stateJson);
            if (!doc.RootElement.TryGetProperty("conversations", out var conversations)
                || conversations.ValueKind != JsonValueKind.Array)
                return;

            foreach (var row in conversations.EnumerateArray())
            {
                var thread = ReadString(row, "thread");
                var preview = ReadString(row, "preview");
                if (thread.Length == 0 || preview.Length == 0 || IsDraft(preview) || IsSending(preview)
                    || IsAttachmentPlaceholder(preview) || IsWeakPreview(preview))
                    continue;

                var unread = row.TryGetProperty("unread", out var unreadProp)
                    && (unreadProp.ValueKind == JsonValueKind.True
                        || (unreadProp.ValueKind == JsonValueKind.Number && unreadProp.GetInt32() != 0));

                HistoryNote[]? snapshot = null;
                lock (_historyGate)
                {
                var known = _previewByThread.TryGetValue(thread, out var previous);
                if (known && previous == preview)
                    continue;

                _previewByThread[thread] = preview;
                var dir = unread || !IsOwnText(preview) ? "in" : "out";
                if (!_history.TryGetValue(thread, out var queue))
                {
                    queue = new Queue<HistoryNote>();
                    _history[thread] = queue;
                }

                queue.Enqueue(new HistoryNote(dir, preview, DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
                while (queue.Count > 20)
                    queue.Dequeue();
                snapshot = queue.ToArray();
            }

            if (snapshot is null)
                continue;

            Broadcast(Serialize(new
            {
                type = "history",
                thread,
                messages = snapshot.Select(item => new { dir = item.Dir, text = item.Text, t = item.T })
            }));
            }
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] history update failed: {ex.Message}");
        }
    }

    private static bool IsOwnText(string preview)
    {
        var text = preview.TrimStart();
        return text.StartsWith("You:", StringComparison.OrdinalIgnoreCase)
            || text.StartsWith("You sent", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsWeakPreview(string preview)
    {
        var t = preview.Trim();
        if (t.Length == 0) return true;
        foreach (var c in t)
        {
            if (char.IsWhiteSpace(c) || c == '.' || c == '·' || c == '…' || c == ':' || c == '-' || c == '—')
                continue;
            return false;
        }
        return true;
    }

    private void ArmPanelWatch(string thread)
    {
        _panelThread = thread;
        var generation = ++_panelGeneration;
        _ = PanelWatchAsync(generation);
    }

    private void RememberPanel(string thread, List<PanelLine> lines)
    {
        if (!LinesSettled(lines))
            return;
        _panelThread = thread;
        _panelLines = lines;
        var generation = ++_panelGeneration;
        BroadcastThread();
        _ = PanelWatchAsync(generation);
    }

    private string? PreviewBody(string thread)
    {
        var key = NormThread(thread);
        string? preview = null;
        lock (_historyGate)
        {
            if (!_previewByThread.TryGetValue(thread, out preview))
            {
                foreach (var pair in _previewByThread)
                {
                    if (NormThread(pair.Key) == key)
                    {
                        preview = pair.Value;
                        break;
                    }
                }
            }
        }

        if (string.IsNullOrWhiteSpace(preview))
            return null;

        var text = preview.Trim();
        if (text.StartsWith("You:", StringComparison.OrdinalIgnoreCase))
            text = text[4..].Trim();
        else if (text.StartsWith("You sent", StringComparison.OrdinalIgnoreCase))
            text = text["You sent".Length..].Trim().TrimStart(':').Trim();

        text = text.TrimEnd('…', '.', ' ');
        if (text.Length == 0 || IsWeakPreview(text) || IsSending(text) || IsAttachmentPlaceholder(text))
            return null;
        if (text.Equals("*image*", StringComparison.OrdinalIgnoreCase))
            return "*image*";
        return text;
    }

    private static bool LineHitsPreview(string text, string needle)
    {
        if (needle.Length < 2 || text.Length == 0)
            return false;
        if (text.Contains(needle, StringComparison.OrdinalIgnoreCase))
            return true;
        if (needle.Length >= 8 && text.StartsWith(needle, StringComparison.OrdinalIgnoreCase))
            return true;
        if (text.Length >= 8 && needle.StartsWith(text, StringComparison.OrdinalIgnoreCase))
            return true;
        return false;
    }

    private static bool LinesHitPreview(List<PanelLine> lines, string? needle)
    {
        if (string.IsNullOrEmpty(needle))
            return true;
        if (needle.Equals("*image*", StringComparison.OrdinalIgnoreCase))
            return lines.Any(line => line.Image.Length > 0 || line.Text.Contains("image", StringComparison.OrdinalIgnoreCase));
        return lines.Any(line => LineHitsPreview(line.Text, needle));
    }

    private async Task<(string? Json, string Raw, bool Sending)> ReadSettledTailAsync(CoreWebView2 core, string thread)
    {
        var needle = PreviewBody(thread);
        string? bestJson = null;
        var bestCount = 0;
        string? shortJson = null;
        var raw = "";
        var sending = false;
        string? signature = null;
        var deadline = DateTime.UtcNow.AddMilliseconds(4000);
        while (DateTime.UtcNow < deadline)
        {
            var scraped = await CallPageAsync(core, new { type = "scrapeMessages", harvest = false });
            raw = scraped.Raw;
            sending = ScrapeSending(scraped.Value);
            if (scraped.Value is not null
                && scraped.Value.Value.TryGetProperty("messages", out var messages)
                && messages.ValueKind == JsonValueKind.Array
                && messages.GetArrayLength() > 0)
            {
                var lines = ReadPanelLines(messages);
                if (LinesSettled(lines))
                {
                    var next = lines.Count + "\n" + lines[^1].IsMe + ":" + lines[^1].Text;
                    var stable = next == signature;
                    signature = next;
                    if (lines.Count > 2)
                    {
                        bestJson = messages.GetRawText();
                        bestCount = lines.Count;
                        if (stable || string.IsNullOrEmpty(needle) || LinesHitPreview(lines, needle))
                            break;
                    }
                    else if (!string.IsNullOrEmpty(needle) && LinesHitPreview(lines, needle))
                    {
                        shortJson = messages.GetRawText();
                        if (stable)
                            break;
                    }
                }
            }

            await Task.Delay(200, _shutdown.Token);
        }

        if (bestCount > 2)
            return (bestJson, raw, sending);
        return (shortJson, raw, sending);
    }

    private void NoteOutgoing(string? thread, string? text)
    {
        if (string.IsNullOrWhiteSpace(thread) || string.IsNullOrWhiteSpace(text))
            return;

        AppendHistory(thread, "out", text);
        if (!IsOpenPanel(thread))
            return;

        _panelPendingText = text;
        _panelPendingAt = Environment.TickCount64;
        if (_panelLines.Any(line => line.IsMe && line.Text == text))
        {
            BroadcastThread();
            return;
        }

        _panelLines.Add(new PanelLine("You", text, true, "", ""));
        BroadcastThread();
    }

    private async Task PanelWatchAsync(int generation)
    {
        _panelWatchActive = true;
        try
        {
            while (generation == _panelGeneration && !_shutdown.IsCancellationRequested)
            {
                try { await Task.Delay(3000, _shutdown.Token); }
                catch (OperationCanceledException) { return; }
                if (generation != _panelGeneration) return;

                var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                if (IsDisposed || !IsHandleCreated)
                    return;
                BeginInvoke(async () =>
                {
                    try
                    {
                        if (generation == _panelGeneration)
                            await PublishPanelSnapshotAsync();
                    }
                    finally { done.TrySetResult(); }
                });
                await done.Task;
            }
        }
        finally
        {
            _panelWatchActive = false;
        }
    }

    private void EnsurePanelWatch()
    {
        if (_panelWatchActive || _panelThread is null)
            return;
        _ = PanelWatchAsync(_panelGeneration);
    }

    private async Task PublishPanelSnapshotAsync()
    {
        var thread = _panelThread;
        var core = _webView.CoreWebView2;
        if (thread is null || core is null)
            return;
        if (!await _pageSendLock.WaitAsync(0, _shutdown.Token))
            return;

        try
        {
            var scraped = await CallPageAsync(core, new { type = "scrapeMessages", harvest = false });
            if (scraped.Value is null
                || !scraped.Value.Value.TryGetProperty("messages", out var messages)
                || messages.ValueKind != JsonValueKind.Array
                || messages.GetArrayLength() == 0)
                return;

            var lines = ReadPanelLines(messages);
            var sending = ScrapeSending(scraped.Value);
            var pending = _panelPendingText;
            var pendingFresh = pending is not null && Environment.TickCount64 - _panelPendingAt < 10000;
            if (pendingFresh && !lines.Any(line => line.IsMe && line.Text == pending))
                lines.Add(new PanelLine("You", pending!, true, "", ""));
            else if (!pendingFresh || lines.Any(line => line.IsMe && line.Text == pending))
                _panelPendingText = null;

            if (!LinesSettled(lines))
                return;

            if (SameLines(_panelLines, lines) && sending == _panelSending)
                return;
            if (SameLines(_panelLines, lines))
            {
                _panelSending = sending;
                BroadcastThread();
                return;
            }

            var needle = PreviewBody(thread);
            if (lines.Count <= 2 && (string.IsNullOrEmpty(needle) || !LinesHitPreview(lines, needle)))
                return;
            if (_panelLines.Count > lines.Count
                && _panelLines.Count > 0
                && !lines.Any(line => line.IsMe == _panelLines[^1].IsMe && line.Text == _panelLines[^1].Text))
                return;

            var previous = _panelLines;
            _panelLines = lines;
            _panelSending = sending;
            BroadcastThread();
            foreach (var line in lines.Where(line => !previous.Any(old => old.IsMe == line.IsMe && old.Text == line.Text)))
                AppendHistory(thread, line.IsMe ? "out" : "in", line.Text);
        }
        finally
        {
            _pageSendLock.Release();
        }
    }

    private void BroadcastThread()
    {
        if (_panelThread is null)
            return;
        Broadcast(Serialize(new
        {
            type = "thread",
            thread = _panelThread,
            messages = _panelLines.Select(line => new
            {
                sender = line.Sender,
                text = line.Text,
                isMe = line.IsMe,
                time = line.Time,
                reaction = line.Reaction,
                quote = line.Quote.Length > 0 ? line.Quote : null,
                image = line.Image.Length > 0 ? line.Image : null,
                call = line.Call,
                callBack = line.CallBack,
                note = line.Note.Length > 0 ? line.Note : null
            }),
            sending = _panelSending
        }));
    }

    private void AppendHistory(string thread, string dir, string text)
    {
        if (string.IsNullOrWhiteSpace(thread) || string.IsNullOrWhiteSpace(text))
            return;

        HistoryNote[] snapshot;
        lock (_historyGate)
        {
            if (!_history.TryGetValue(thread, out var queue))
            {
                queue = new Queue<HistoryNote>();
                _history[thread] = queue;
            }

            if (queue.Count > 0 && queue.Last() is { } last && last.Dir == dir && last.Text == text)
                return;

            queue.Enqueue(new HistoryNote(dir, text, DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
            while (queue.Count > 20)
                queue.Dequeue();
            snapshot = queue.ToArray();
        }

        Broadcast(Serialize(new
        {
            type = "history",
            thread,
            messages = snapshot.Select(item => new { dir = item.Dir, text = item.Text, t = item.T })
        }));
    }

    private static List<PanelLine> ReadPanelLines(JsonElement messages)
    {
        var lines = new List<PanelLine>();
        foreach (var item in messages.EnumerateArray())
        {
            var text = ReadString(item, "text");
            if (text.Length == 0 || IsSending(text) || IsAttachmentPlaceholder(text))
                continue;
            var isMe = item.TryGetProperty("isMe", out var flag) && flag.ValueKind == JsonValueKind.True;
            var sender = ReadString(item, "sender");
            var call = item.TryGetProperty("call", out var callFlag) && callFlag.ValueKind == JsonValueKind.True;
            var callBack = item.TryGetProperty("callBack", out var backFlag) && backFlag.ValueKind == JsonValueKind.True;
            lines.Add(new PanelLine(
                isMe ? "You" : sender,
                text,
                isMe,
                ReadString(item, "time"),
                ReadString(item, "reaction"),
                ReadString(item, "quote"),
                ReadString(item, "image"),
                call,
                callBack,
                ReadString(item, "note")));
        }
        return lines;
    }

    private static bool SameLines(List<PanelLine> left, List<PanelLine> right)
    {
        if (left.Count != right.Count)
            return false;
        for (var i = 0; i < left.Count; i++)
        {
            if (left[i].IsMe != right[i].IsMe || left[i].Text != right[i].Text
                || left[i].Time != right[i].Time || left[i].Reaction != right[i].Reaction
                || left[i].Quote != right[i].Quote || left[i].Image != right[i].Image
                || left[i].Call != right[i].Call || left[i].Note != right[i].Note)
                return false;
        }
        return true;
    }

    private sealed record PanelLine(string Sender, string Text, bool IsMe, string Time, string Reaction = "", string Quote = "", string Image = "", bool Call = false, bool CallBack = false, string Note = "");

    private void ReplayHistory(ClientSlot slot)
    {
        List<(string Thread, HistoryNote[] Notes)> copy;
        lock (_historyGate)
        {
            copy = _history
                .Select(pair => (pair.Key, pair.Value.ToArray()))
                .Where(pair => pair.Item2.Length > 0)
                .ToList();
        }

        foreach (var (thread, notes) in copy)
        {
            Enqueue(slot, Serialize(new
            {
                type = "history",
                thread,
                messages = notes.Select(item => new { dir = item.Dir, text = item.Text, t = item.T })
            }));
        }
    }

    private async Task ExecuteThreadPresenceAsync(
        ClientSlot slot,
        string? id,
        string thread,
        int? holdGen,
        bool replyWithMessages)
    {
        await _pageSendLock.WaitAsync(_shutdown.Token);
        var showed = false;
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, id, "error", "WebView2 is not ready yet.");
                return;
            }

            if (!_loginMode)
            {
                var alreadyLaidOut = Visible && WindowState == FormWindowState.Normal && Width >= 1100;
                EnsureComposerLayout();
                showed = true;
                if (!alreadyLaidOut)
                    await Task.Delay(400, _shutdown.Token);
            }

            var openError = await OpenHeldChatAsync(
                core,
                thread,
                replyWithMessages ? "Chat history did not load." : "Chat did not load.");
            if (openError is not null)
            {
                Reply(slot, id, "error", openError);
                return;
            }

            var tail = await ReadSettledTailAsync(core, thread);
            var messagesJson = tail.Json;
            var raw = tail.Raw;
            _panelSending = tail.Sending;

            if (messagesJson is null)
            {
                if (holdGen is int missed && missed == _presenceGeneration && IsHeldThread(thread))
                    ArmPanelWatch(thread);
                Reply(slot, id, "success", null);
                return;
            }

            using (var parsed = JsonDocument.Parse(messagesJson))
            {
                var stillHeld = holdGen is int gen
                    && gen == _presenceGeneration
                    && IsHeldThread(thread);
                if (stillHeld)
                {
                    var lines = ReadPanelLines(parsed.RootElement);
                    RememberPanel(thread, lines);
                }

                if (replyWithMessages)
                {
                    Enqueue(slot, Serialize(new
                    {
                        type = "response",
                        id,
                        status = "success",
                        sending = _panelSending,
                        messages = parsed.RootElement.Clone()
                    }));
                }
                else
                {
                    Reply(slot, id, "success", null);
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] thread presence failed: {ex}");
            Reply(slot, id, "error", "Could not read that chat.");
        }
        finally
        {
            try
            {
                var core = _webView.CoreWebView2;
                if (core is not null)
                    await ApplyPresenceAsync(core, thread);
            }
            catch (OperationCanceledException)
            {
                // Shutting down.
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"[bridge] presence apply failed: {ex.Message}");
            }

            if (showed && !IsHeldThread(thread))
                HideForBackground();
            _pageSendLock.Release();
        }
    }

    private async Task<string?> OpenHeldChatAsync(CoreWebView2 core, string thread, string missing)
    {
        var error = await TryOpenChatAsync(core, thread, TimeSpan.FromSeconds(12), missing);
        if (error is null)
            return null;
        if (error.Contains("Conversation not found", StringComparison.Ordinal)
            && core.Source?.Contains("/t/", StringComparison.OrdinalIgnoreCase) != true)
            return error;

        await LeaveInboxAsync(core);
        return await TryOpenChatAsync(core, thread, TimeSpan.FromSeconds(8), missing);
    }

    private async Task<string?> TryOpenChatAsync(CoreWebView2 core, string thread, TimeSpan budget, string missing)
    {
        var deadline = DateTime.UtcNow + budget;
        var lastError = missing;
        while (DateTime.UtcNow < deadline)
        {
            PageCall opened;
            try
            {
                opened = await CallPageAsync(core, new { type = "openThread", thread });
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Debug.WriteLine($"[bridge] open chat failed: {ex.Message}");
                lastError = "Messenger is still loading.";
                await Task.Delay(400, _shutdown.Token);
                continue;
            }

            if (!IsOk(opened, out var openError))
            {
                lastError = string.IsNullOrWhiteSpace(openError) ? "Could not open the conversation." : openError;
                await Task.Delay(400, _shutdown.Token);
                continue;
            }

            var composerDeadline = DateTime.UtcNow.AddSeconds(2.5);
            if (composerDeadline > deadline)
                composerDeadline = deadline;
            while (DateTime.UtcNow < composerDeadline)
            {
                var has = await CallPageAsync(core, new { type = "hasComposer" });
                if (IsOk(has, out _))
                    return null;
                await Task.Delay(200, _shutdown.Token);
            }

            lastError = missing;
        }

        return lastError;
    }

    private void ClearOpenPanel()
    {
        _panelThread = null;
        _panelLines.Clear();
        _panelPendingText = null;
        _panelSending = false;
        ++_panelGeneration;
    }

    private async Task ExecuteMarkReadAsync(ClientSlot slot, string id, string thread, bool leave)
    {
        try
        {
            await _pageSendLock.WaitAsync(_shutdown.Token);
            try
            {
                var core = _webView.CoreWebView2;
                if (core is null)
                {
                    Reply(slot, id, "error", "WebView2 is not ready yet.");
                    return;
                }

                for (var attempt = 0; attempt < 8; attempt++)
                {
                    var result = await CallPageAsync(core, new { type = "markThreadRead", thread });
                    if (IsOk(result, out _)
                        && result.Value!.Value.TryGetProperty("x", out var xProp)
                        && result.Value.Value.TryGetProperty("y", out var yProp)
                        && xProp.TryGetDouble(out var x)
                        && yProp.TryGetDouble(out var y))
                    {
                        await DispatchMouseAsync(core, "mouseMoved", x, y, "none", 0);
                        await DispatchMouseAsync(core, "mousePressed", x, y, "left", 1);
                        await DispatchMouseAsync(core, "mouseReleased", x, y, "left", 0);
                        Reply(slot, id, "success", "Marked as read.");
                        return;
                    }

                    if (!leave)
                        break;
                    if (attempt == 0 && await ThreadPageOpenAsync(core))
                        await LeaveInboxAsync(core);
                    try { await Task.Delay(250, _shutdown.Token); }
                    catch (OperationCanceledException) { return; }
                }

                Reply(slot, id, "success", "Inbox row was not marked.");
            }
            finally
            {
                _pageSendLock.Release();
            }
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] mark read failed: {ex}");
            Reply(slot, id, "error", "Could not mark that chat as read.");
        }
    }

    private async Task ExecuteReleaseThreadAsync(ClientSlot slot, string? id)
    {
        try
        {
            await _pageSendLock.WaitAsync(_shutdown.Token);
            try
            {
                var core = _webView.CoreWebView2;
                if (core is not null)
                    await ApplyPresenceAsync(core, null);
                Reply(slot, id, "success", null);
            }
            finally
            {
                _pageSendLock.Release();
            }
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] release thread failed: {ex}");
            Reply(slot, id, "error", "Could not leave the chat.");
        }
    }

    private sealed record HistoryNote(string Dir, string Text, long T);

    private async Task InitializeWebViewAsync()
    {
        var options = new CoreWebView2EnvironmentOptions
        {
            AdditionalBrowserArguments =
                "--disable-background-timer-throttling " +
                "--disable-backgrounding-occluded-windows " +
                "--disable-renderer-backgrounding " +
                "--disable-notifications"
        };

        CoreWebView2Environment environment;
        try
        {
            environment = await CoreWebView2Environment.CreateAsync(null, _userDataFolder, options);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[webview] custom environment failed: {ex.Message}. Retrying without extra arguments.");
            environment = await CoreWebView2Environment.CreateAsync(null, _userDataFolder);
        }

        _environment = environment;
        await _webView.EnsureCoreWebView2Async(environment);
        var core = _webView.CoreWebView2;
        Debug.WriteLine($"[webview] runtime {core.Environment.BrowserVersionString}");

        var settings = core.Settings;
        settings.IsWebMessageEnabled = true;
        settings.AreDevToolsEnabled = _loginMode;
        settings.AreDefaultContextMenusEnabled = _loginMode;
        settings.AreDefaultScriptDialogsEnabled = _loginMode;
        settings.AreBrowserAcceleratorKeysEnabled = _loginMode;
        settings.IsStatusBarEnabled = false;
        settings.IsZoomControlEnabled = false;
        settings.IsPasswordAutosaveEnabled = true;
        settings.IsGeneralAutofillEnabled = true;

        core.WebMessageReceived += OnWebMessageReceived;
        core.WebResourceResponseReceived += OnWebResourceResponseReceived;
        core.NavigationCompleted += OnNavigationCompleted;
        core.NavigationStarting += (_, e) =>
        {
            Debug.WriteLine($"[webview] navigating {e.Uri}");
            if (!IsBlankDocument(e.Uri))
                return;
            var current = "";
            try { current = core.Source ?? ""; }
            catch (Exception ex) { Debug.WriteLine($"[webview] source unread: {ex.Message}"); }
            if (current.Contains("messenger.com", StringComparison.OrdinalIgnoreCase))
            {
                e.Cancel = true;
                Debug.WriteLine("[webview] kept the chat page");
            }
        };
        core.ProcessFailed += (_, e) => OnProcessFailed(core, e);
        core.PermissionRequested += OnPermissionRequested;
        await DenyNotificationSoundsAsync(core);
        core.NewWindowRequested += OnNewWindowRequested;

        await core.AddScriptToExecuteOnDocumentCreatedAsync(_bridgeScript!);
        core.Navigate(MessengerUrl);
    }

    private async void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null || _bridgeScript is null)
                return;

            Debug.WriteLine($"[webview] navigation completed success={e.IsSuccess} status={e.HttpStatusCode} url={core.Source}");
            if (!e.IsSuccess)
            {
                if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled
                    || _navigationRetries >= MaxNavigationRetries
                    || _shutdown.IsCancellationRequested)
                    return;

                _navigationRetries++;
                try { await Task.Delay(TimeSpan.FromSeconds(2 * _navigationRetries), _shutdown.Token); }
                catch (OperationCanceledException) { return; }

                if (!IsDisposed)
                    core.Navigate(MessengerUrl);
                return;
            }

            _navigationRetries = 0;
            if (!IsTrustedMessengerOrigin(core.Source))
                return;

            await core.ExecuteScriptAsync(_bridgeScript);
            if (!string.IsNullOrEmpty(_alertSourceUrl) && string.IsNullOrEmpty(_alertSoundPath))
            {
                byte[]? pending;
                lock (_soundGate)
                    pending = _alertSourceBytes;
                if (pending is not null)
                    await DecodeCapturedAsync(_alertSourceUrl, pending);
                else
                    _ = DownloadAlertSourceAsync(_alertSourceUrl);
            }
            if (!string.IsNullOrEmpty(_alertSoundPath))
                await CallPageAsync(core, new { type = "setAlertMuted", muted = true });
            if (core.Source.Contains("login", StringComparison.OrdinalIgnoreCase))
                Debug.WriteLine("[webview] Messenger is showing a sign-in page. Use --login once. The profile is kept after that.");
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[webview] navigation handler failed: {ex}");
        }
    }

    private void OnProcessFailed(CoreWebView2 core, CoreWebView2ProcessFailedEventArgs e)
    {
        Debug.WriteLine($"[webview] process failed: {e.ProcessFailedKind}");
        if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            return;

        try { core.Reload(); }
        catch (Exception ex) { Debug.WriteLine($"[webview] reload failed: {ex.Message}"); }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            if (!IsTrustedMessengerOrigin(e.Source))
            {
                Debug.WriteLine($"[page] ignored message from {e.Source}");
                return;
            }

            var json = ReadWebMessage(e);
            if (TryHandleAlertMessage(json))
                return;
            if (IsThreadChanged(json))
            {
                _ = PublishPanelSnapshotAsync();
                return;
            }
            if (!TryAcceptPageMessage(json, out var outbound))
                return;

            if (IsStateMessage(outbound))
            {
                _lastStateJson = outbound;
                if (StateShowsInbox(outbound))
                    _inboxSeen = true;
            }

            Debug.WriteLine($"[page] {TrimForLog(outbound)}");
            if (_callWindow is { IsDisposed: false } && IsPageCallStatus(outbound))
                return;
            Broadcast(outbound);
            if (IsStateMessage(outbound))
                PublishHistory(outbound);
            if (_callAwake && IsCallEnded(outbound))
                RunOnUi(ReleaseCallPark);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[page] message handler failed: {ex}");
        }
    }

    private async Task ExecuteOnPageAsync(ClientSlot? slot, PageCommand command)
    {
        var core = _webView.CoreWebView2;
        if (core is null || _bridgeScript is null)
        {
            if (command.Type != "getState")
                Reply(slot, command.Id, "error", "WebView2 is not ready yet.");
            return;
        }

        var payload = JsonSerializer.Serialize(new
        {
            type = command.Type,
            thread = command.Thread,
            id = command.Id,
            list = command.List,
            on = command.Power
        }, ScriptJson);
        var script = $"window.__messengerBridge&&window.__messengerBridge.handleHostMessage({payload})";
        try
        {
            var result = await core.ExecuteScriptAsync(script);
            if (result is "null" or "false" && command.Type is not ("getState" or "focusThread" or "powerSaver"))
                Reply(slot, command.Id, "error", "Messenger is still loading.");
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] ExecuteScriptAsync failed: {ex}");
            Reply(slot, command.Id, "error", "Could not run that command in Messenger.");
        }
    }

    private async Task ExecuteSendAsync(ClientSlot slot, PageCommand command)
    {
        await _pageSendLock.WaitAsync(_shutdown.Token);
        try
        {
            var key = command.Type + "\u001f" + command.Message + "\u001f" + (command.Thread ?? "")
                + "\u001f" + command.TargetIndex + "\u001f" + (command.TargetText ?? "") + "\u001f" + (command.Emoji ?? "");
            if (IsDuplicateSend(slot, key))
            {
                Reply(slot, command.Id, "success", "Duplicate send ignored.");
                return;
            }

            await SendPreparedAsync(slot, command);
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        finally
        {
            _pageSendLock.Release();
        }
    }

    private int _presenceGeneration;
    private int _safetyGeneration;
    private string? _heldThread;
    private int _panelGeneration;
    private volatile bool _panelWatchActive;
    private string? _panelThread;
    private string? _panelPendingText;
    private long _panelPendingAt;
    private List<PanelLine> _panelLines = new();
    private bool _panelSending;

    private static string NormThread(string? value) =>
        (value ?? "").Trim().TrimEnd('/').ToLowerInvariant();

    private bool IsOpenPanel(string? thread) =>
        _panelThread is not null && NormThread(_panelThread) == NormThread(thread);

    private bool IsHeldThread(string? thread)
    {
        if (_heldThread is null || string.IsNullOrWhiteSpace(thread))
            return false;

        return NormThread(_heldThread) == NormThread(thread);
    }

    private async Task SendPreparedAsync(ClientSlot slot, PageCommand command)
    {
        var hideAfterClick = false;
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, command.Id, "error", "WebView2 is not ready yet.");
                return;
            }

            var opened = await CallPageAsync(core, new { type = "openThread", thread = command.Thread });
            if (!IsOk(opened, out var openError))
            {
                Reply(slot, command.Id, "error", WithRaw(openError ?? "Could not open the conversation.", opened.Raw));
                return;
            }

            var deadline = DateTime.UtcNow.AddMilliseconds(string.IsNullOrEmpty(command.Thread) ? 1500 : 5000);
            PageCall focused = default;
            while (true)
            {
                var ready = await CallPageAsync(core, new { type = "hasComposer" });
                if (IsOk(ready, out _))
                {
                    focused = await CallPageAsync(core, new { type = "focusComposer" });
                    break;
                }

                if (DateTime.UtcNow >= deadline)
                {
                    Reply(slot, command.Id, "error", WithRaw(
                        "Composer not found. Open a conversation, or pass a thread.",
                        ready.Raw));
                    return;
                }

                try { await Task.Delay(50, _shutdown.Token); }
                catch (OperationCanceledException) { return; }
            }

            if (!IsOk(focused, out var focusError))
            {
                Reply(slot, command.Id, "error", WithRaw(
                    focusError ?? "Composer not found. Open a conversation, or pass a thread.",
                    focused.Raw));
                return;
            }

            if (command.Type == "reply")
            {
                var replied = false;
                string? replyError = null;
                for (var attempt = 0; attempt < 8 && !replied; attempt++)
                {
                    var began = await CallPageAsync(core, new
                    {
                        type = "beginReply",
                        text = command.TargetText,
                        isMe = command.TargetMine,
                        index = command.TargetIndex
                    });
                    if (!IsOk(began, out replyError))
                    {
                        Reply(slot, command.Id, "error", replyError ?? "Could not reply to that message.");
                        return;
                    }

                    if (!Flag(began, "pending"))
                    {
                        replied = true;
                        break;
                    }

                    try { await Task.Delay(150, _shutdown.Token); }
                    catch (OperationCanceledException) { return; }
                }

                if (!replied)
                {
                    Reply(slot, command.Id, "error", "Reply control not found on that message.");
                    return;
                }
            }

            var previewBefore = ReadString(focused.Value, "preview");
            var expected = Collapse(command.Message!);

            await SelectComposerViaCdpAsync(core);
            await core.CallDevToolsProtocolMethodAsync(
                "Input.insertText",
                JsonSerializer.Serialize(new { text = command.Message }));

            var typed = await ReadComposerUntilAsync(core, expected);
            if (!string.Equals(typed, expected, StringComparison.Ordinal))
            {
                Reply(slot, command.Id, "error",
                    "Composer text did not match the message. Composer: \"" + TrimForLog(typed) + "\".");
                return;
            }

            await DispatchKeyAsync(core, "keyDown", "Enter", "Enter", 13);
            await DispatchKeyAsync(core, "keyUp", "Enter", "Enter", 13);

            var sent = await WaitUntilSentAsync(core, command.Message!, previewBefore, TimeSpan.FromMilliseconds(400));
            if (!sent && await ComposerStillHoldsAsync(core, expected))
            {
                EnsureComposerLayout();
                hideAfterClick = !_loginMode;
                await Task.Delay(500);
                await ClickSendButtonAsync(core);
                sent = await WaitUntilSentAsync(core, command.Message!, previewBefore, TimeSpan.FromSeconds(3));
            }

            if (sent)
            {
                lock (slot.Gate)
                {
                    slot.SendInFlight = false;
                    slot.LastSendSucceeded = true;
                    slot.LastSendAt = Environment.TickCount64;
                }

                NoteOutgoing(command.Thread, command.Message);

                Reply(slot, command.Id, "success", command.Type == "reply" ? "Reply sent." : "Message sent.");
                return;
            }

            Reply(slot, command.Id, "error", await UnsentDetailAsync(core));
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] send failed: {ex}");
            Reply(slot, command.Id, "error", "Could not send that message.");
        }
        finally
        {
            try
            {
                var core = _webView.CoreWebView2;
                if (core is not null)
                    await ApplyPresenceAsync(core, command.Thread);
            }
            catch (OperationCanceledException)
            {
                // Shutting down.
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"[bridge] send leave failed: {ex.Message}");
            }

            if (hideAfterClick && !IsHeldThread(command.Thread))
                HideForBackground();
            lock (slot.Gate)
                slot.SendInFlight = false;
        }
    }

    private async Task ExecuteReactAsync(ClientSlot slot, PageCommand command)
    {
        await _pageSendLock.WaitAsync(_shutdown.Token);
        try
        {
            var key = "react\u001f" + (command.Emoji ?? "") + "\u001f" + command.TargetIndex + "\u001f" + (command.TargetText ?? "");
            if (IsDuplicateSend(slot, key))
            {
                Reply(slot, command.Id, "success", "Duplicate reaction ignored.");
                return;
            }

            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, command.Id, "error", "WebView2 is not ready yet.");
                return;
            }

            var opened = await CallPageAsync(core, new { type = "openThread", thread = command.Thread });
            if (!IsOk(opened, out var openError))
            {
                Reply(slot, command.Id, "error", WithRaw(openError ?? "Could not open the conversation.", opened.Raw));
                return;
            }

            var deadline = DateTime.UtcNow.AddSeconds(5);
            var ready = false;
            while (DateTime.UtcNow < deadline)
            {
                var has = await CallPageAsync(core, new { type = "hasComposer" });
                if (IsOk(has, out _))
                {
                    ready = true;
                    break;
                }

                await Task.Delay(50, _shutdown.Token);
            }

            if (!ready)
            {
                Reply(slot, command.Id, "error", "Chat did not load.");
                return;
            }

            var click = await ClickReactionAsync(core, command);
            var reactId = command.Id ?? "";
            if (click.Emojis.Count >= 6)
                SendReactions(slot, reactId, click.Emojis, null);
            if (!click.Ok && click.Emojis.Count < 6)
            {
                var refreshed = await ReadAccountReactionsCoreAsync(core);
                if (refreshed.Emojis.Count >= 2)
                {
                    SendReactions(slot, reactId, refreshed.Emojis, null);
                    click = click with
                    {
                        Emojis = refreshed.Emojis,
                        Changed = click.Changed || refreshed.Changed,
                        OpenedTray = click.OpenedTray || refreshed.Opened
                    };
                }
            }

            var emojiStillThere = click.Emojis.Exists(emoji => string.Equals(emoji, command.Emoji, StringComparison.Ordinal));
            if (!click.Ok && (click.Changed || IsStaleSet(click.Error)) && emojiStillThere)
            {
                if (click.OpenedTray)
                    await CloseReactionTrayAsync(core);
                click = await ClickReactionAsync(core, command);
                if (click.Emojis.Count >= 6)
                    SendReactions(slot, reactId, click.Emojis, null);
            }

            if (!click.Ok)
            {
                if (click.OpenedTray)
                    await CloseReactionTrayAsync(core);
                Reply(slot, command.Id, "error", click.Error ?? "Could not react to that message.");
                return;
            }

            if (IsHeldThread(command.Thread))
            {
                var scraped = await CallPageAsync(core, new { type = "scrapeMessages", harvest = false });
                if (scraped.Value is not null
                    && scraped.Value.Value.TryGetProperty("messages", out var messages)
                    && messages.ValueKind == JsonValueKind.Array
                    && messages.GetArrayLength() > 2)
                    RememberPanel(command.Thread!, ReadPanelLines(messages));
            }

            Reply(slot, command.Id, "success", "Reaction sent.");
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] react failed: {ex}");
            Reply(slot, command.Id, "error", "Could not react to that message.");
        }
        finally
        {
            try
            {
                var core = _webView.CoreWebView2;
                if (core is not null)
                    await ApplyPresenceAsync(core, command.Thread);
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"[bridge] react leave failed: {ex.Message}");
            }

            lock (slot.Gate)
                slot.SendInFlight = false;
            _pageSendLock.Release();
        }
    }

    private async Task ExecuteLoadReactionsAsync(ClientSlot slot, string id)
    {
        await _pageSendLock.WaitAsync(_shutdown.Token);
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                SendReactions(slot, id, null, "WebView2 is not ready yet.");
                return;
            }

            var deadline = DateTime.UtcNow.AddSeconds(2);
            var ready = false;
            while (DateTime.UtcNow < deadline)
            {
                var has = await CallPageAsync(core, new { type = "hasComposer" });
                if (IsOk(has, out _))
                {
                    ready = true;
                    break;
                }

                await Task.Delay(50, _shutdown.Token);
            }

            if (!ready)
            {
                SendReactions(slot, id, null, "Open a chat to load reactions.");
                return;
            }

            var read = await ReadAccountReactionsCoreAsync(core);
            if (read.Emojis.Count < 2)
            {
                SendReactions(slot, id, null, read.Error ?? "Reaction choices did not open.");
                return;
            }

            SendReactions(slot, id, read.Emojis, null);
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] reaction set failed: {ex}");
            SendReactions(slot, id, null, "Could not read reactions.");
        }
        finally
        {
            _pageSendLock.Release();
        }
    }

    private sealed record ReactClick(bool Ok, string? Error, List<string> Emojis, bool Changed, bool OpenedTray);

    private sealed record ReactionRead(List<string> Emojis, bool Changed, bool Opened, string? Error);

    private async Task<ReactClick> ClickReactionAsync(CoreWebView2 core, PageCommand command)
    {
        var hoverError = await WaitForReactControlAsync(core, command);
        if (hoverError is not null)
            return new ReactClick(false, hoverError, new List<string>(), false, false);

        var openedTray = await CallPageAsync(core, new
        {
            type = "openReaction",
            text = command.TargetText,
            isMe = command.TargetMine,
            index = command.TargetIndex,
            emoji = command.Emoji
        });
        var emojis = ReadEmojiList(openedTray.Value);
        var changed = Flag(openedTray, "changed");
        var opened = Flag(openedTray, "opened") || emojis.Count >= 2;
        if (!IsOk(openedTray, out var reactError))
            return new ReactClick(false, reactError ?? "Could not react to that message.", emojis, changed, opened);

        var picked = !Flag(openedTray, "pending");
        string? choiceError = null;
        for (var attempt = 0; !picked && attempt < 8; attempt++)
        {
            await Task.Delay(80, _shutdown.Token);
            var choice = await CallPageAsync(core, new { type = "pickReaction", emoji = command.Emoji, settle = attempt == 7 });
            var more = ReadEmojiList(choice.Value);
            if (more.Count > emojis.Count)
            {
                emojis = more;
                opened = true;
            }

            if (Flag(choice, "changed"))
                changed = true;
            if (Flag(choice, "pending"))
                continue;
            if (IsOk(choice, out choiceError))
                picked = true;
        }

        if (!picked)
            return new ReactClick(false, choiceError ?? "Reaction choices did not open.", emojis, changed, opened);
        return new ReactClick(true, null, emojis, changed, opened);
    }

    private async Task<ReactionRead> ReadAccountReactionsCoreAsync(CoreWebView2 core)
    {
        var hoverError = await WaitForReactControlAsync(core, null);
        if (hoverError is not null)
            return new ReactionRead(new List<string>(), false, false, hoverError);

        var loaded = await CallPageAsync(core, new { type = "loadReactions" });
        if (!IsOk(loaded, out var loadError))
            return new ReactionRead(new List<string>(), false, Flag(loaded, "opened"), loadError ?? "Could not read reactions.");

        var opened = Flag(loaded, "opened");
        var changed = Flag(loaded, "changed");
        var emojis = ReadEmojiList(loaded.Value);
        var pending = emojis.Count < 6;
        for (var attempt = 0; pending && attempt < 8; attempt++)
        {
            await Task.Delay(80, _shutdown.Token);
            var read = await CallPageAsync(core, new { type = "readReactions", settle = attempt == 7 });
            if (!IsOk(read, out _))
                continue;
            emojis = ReadEmojiList(read.Value);
            if (Flag(read, "changed"))
                changed = true;
            if (emojis.Count >= 6 || (attempt == 7 && !Flag(read, "pending")))
                pending = false;
        }

        if (opened)
            await CloseReactionTrayAsync(core);
        if (emojis.Count < 2)
            return new ReactionRead(emojis, changed, opened, "Reaction choices did not open.");
        return new ReactionRead(emojis, changed, opened, null);
    }

    private static bool IsStaleSet(string? error) =>
        error is not null && error.Contains("not in your set", StringComparison.Ordinal);

    private async Task<string?> WaitForReactControlAsync(CoreWebView2 core, PageCommand? command)
    {
        string? error = null;
        for (var attempt = 0; attempt < 8; attempt++)
        {
            var prep = await CallPageAsync(core, new
            {
                type = "prepareReactions",
                text = command?.TargetText,
                isMe = command?.TargetMine ?? false,
                index = command?.TargetIndex ?? -1
            });
            if (!IsOk(prep, out error))
                return error ?? "React control not found on that message.";
            if (Flag(prep, "ready"))
                return null;
            await Task.Delay(150, _shutdown.Token);
        }

        return "React control not found on that message.";
    }

    private async Task CloseReactionTrayAsync(CoreWebView2 core)
    {
        var dismissed = await CallPageAsync(core, new { type = "dismissReactions" });
        if (Flag(dismissed, "closed"))
            return;

        await DispatchKeyAsync(core, "keyDown", "Escape", "Escape", 27);
        await DispatchKeyAsync(core, "keyUp", "Escape", "Escape", 27);
        var still = await CallPageAsync(core, new { type = "hasComposer" });
        if (!IsOk(still, out _) && _heldThread is not null)
            await CallPageAsync(core, new { type = "openThread", thread = _heldThread });
    }

    private void PublishReactionSet(ClientSlot slot, string? id, JsonElement? value)
    {
        var emojis = ReadEmojiList(value);
        if (emojis.Count >= 2)
            SendReactions(slot, id ?? "", emojis, null);
    }

    private void SendReactions(ClientSlot slot, string id, IReadOnlyList<string>? emojis, string? error)
    {
        Enqueue(slot, Serialize(new
        {
            type = "reactions",
            id,
            emojis = emojis ?? Array.Empty<string>(),
            error
        }));
    }

    private static bool Flag(PageCall call, string name)
    {
        return call.Value is not null
            && call.Value.Value.TryGetProperty(name, out var prop)
            && prop.ValueKind == JsonValueKind.True;
    }

    private static List<string> ReadEmojiList(JsonElement? value)
    {
        var list = new List<string>();
        if (value is null
            || !value.Value.TryGetProperty("emojis", out var emojis)
            || emojis.ValueKind != JsonValueKind.Array)
            return list;

        foreach (var item in emojis.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String)
                continue;
            var glyph = (item.GetString() ?? "").Trim();
            if (glyph.Length == 0 || glyph.Length > 16)
                continue;
            list.Add(glyph);
            if (list.Count >= 8)
                break;
        }

        return list;
    }

    private async Task ApplyPresenceAsync(CoreWebView2 core, string? thread)
    {
        if (IsHeldThread(thread))
            return;

        await LeaveInboxAsync(core);
        SchedulePresenceSafetyCheck();
    }

    private void SchedulePresenceSafetyCheck()
    {
        if (_heldThread is not null)
            return;

        var gen = ++_safetyGeneration;
        _ = PresenceSafetyCheckAsync(gen);
    }

    private async Task PresenceSafetyCheckAsync(int generation)
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(3), _shutdown.Token);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        if (generation != _safetyGeneration || _heldThread is not null || IsDisposed)
            return;

        var core = _webView.CoreWebView2;
        if (core is null)
            return;

        if (!await ThreadPageOpenAsync(core))
            return;

        try
        {
            await _pageSendLock.WaitAsync(_shutdown.Token);
            try
            {
                if (_heldThread is not null || generation != _safetyGeneration)
                    return;
                await LeaveInboxAsync(core);
            }
            finally
            {
                _pageSendLock.Release();
            }
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] presence safety failed: {ex.Message}");
        }

        if (_heldThread is null && !IsDisposed && generation == _safetyGeneration)
        {
            core = _webView.CoreWebView2;
            if (core is not null && await ThreadPageOpenAsync(core))
                SchedulePresenceSafetyCheck();
        }
    }

    private async Task<bool> ThreadPageOpenAsync(CoreWebView2 core)
    {
        if (core.Source?.Contains("/t/", StringComparison.OrdinalIgnoreCase) == true)
            return true;

        var has = await CallPageAsync(core, new { type = "hasComposer" });
        return IsOk(has, out _);
    }

    private async Task LeaveInboxAsync(CoreWebView2 core)
    {
        if (_callOnMain)
            return;
        if (!await ThreadPageOpenAsync(core))
            return;

        await CallPageAsync(core, new { type = "leaveThread" });

        var deadline = DateTime.UtcNow.AddSeconds(3);
        while (DateTime.UtcNow < deadline)
        {
            if (!await ThreadPageOpenAsync(core))
                return;
            try { await Task.Delay(100, _shutdown.Token); }
            catch (OperationCanceledException) { return; }
        }

        if (!await ThreadPageOpenAsync(core))
            return;

        var navigated = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Handler(object? sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            core.NavigationCompleted -= Handler;
            navigated.TrySetResult(e.IsSuccess);
        }

        core.NavigationCompleted += Handler;
        try
        {
            core.Navigate(MessengerUrl);
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            cts.CancelAfter(TimeSpan.FromSeconds(15));
            try { await navigated.Task.WaitAsync(cts.Token); }
            catch (OperationCanceledException) { }
        }
        finally
        {
            core.NavigationCompleted -= Handler;
        }

        deadline = DateTime.UtcNow.AddSeconds(10);
        while (DateTime.UtcNow < deadline)
        {
            if (!await ThreadPageOpenAsync(core))
                return;
            try { await Task.Delay(150, _shutdown.Token); }
            catch (OperationCanceledException) { return; }
        }

        SchedulePresenceSafetyCheck();
    }

    private async Task ReplyLeaveThreadAsync(ClientSlot slot, string? id)
    {
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, id, "error", "WebView2 is not ready yet.");
                return;
            }

            await LeaveInboxAsync(core);
            Reply(slot, id, "success", core.Source);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] leave thread failed: {ex}");
            Reply(slot, id, "error", "Could not return to the inbox.");
        }
    }

    private bool IsDuplicateSend(ClientSlot slot, string key)
    {
        lock (slot.Gate)
        {
            var now = Environment.TickCount64;
            var recent = slot.LastSendKey == key && now - slot.LastSendAt < 2000;
            if (recent && (slot.SendInFlight || slot.LastSendSucceeded))
                return true;

            slot.LastSendKey = key;
            slot.LastSendAt = now;
            slot.LastSendSucceeded = false;
            slot.SendInFlight = true;
            return false;
        }
    }

    private async Task<PageCall> CallPageAsync(CoreWebView2 core, object command)
    {
        var payload = JsonSerializer.Serialize(command, ScriptJson);
        var script = $"window.__messengerBridge&&window.__messengerBridge.handleHostMessage({payload})";
        var raw = await core.ExecuteScriptAsync(script) ?? "";
        if (string.IsNullOrWhiteSpace(raw) || raw is "null" or "false" or "true")
            return new PageCall(raw, null);

        try
        {
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
                return new PageCall(raw, null);
            return new PageCall(raw, doc.RootElement.Clone());
        }
        catch (JsonException)
        {
            return new PageCall(raw, null);
        }
    }

    private static bool IsOk(PageCall call, out string? error)
    {
        error = null;
        if (call.Value is null
            || !call.Value.Value.TryGetProperty("ok", out var okProp)
            || okProp.ValueKind != JsonValueKind.True)
        {
            if (call.Value is not null
                && call.Value.Value.TryGetProperty("error", out var errorProp)
                && errorProp.ValueKind == JsonValueKind.String)
                error = errorProp.GetString();
            return false;
        }

        return true;
    }

    private static string WithRaw(string message, string raw) =>
        string.IsNullOrWhiteSpace(raw) ? message : message + " Script result: " + TrimForLog(raw);

    private readonly record struct PageCall(string Raw, JsonElement? Value);

    private void EnsureComposerLayout()
    {
        _allowShow = true;
        _showWithoutActivation = true;
        WindowState = FormWindowState.Normal;
        Size = new Size(1100, 760);
        Location = new Point(-4000, -4000);
        if (!Visible)
            Show();
        _showWithoutActivation = false;
        if (IsHandleCreated)
        {
            ShowWindow(Handle, 4);
            SetWindowPos(Handle, (IntPtr)1, -4000, -4000, 1100, 760, 0x0010);
        }
    }

    private async Task ClickSendButtonAsync(CoreWebView2 core)
    {
        var point = await CallPageAsync(core, new { type = "sendButton" });
        if (!IsOk(point, out _))
        {
            Debug.WriteLine("[bridge] send button: " + (point.Raw ?? ""));
            return;
        }

        var x = point.Value!.Value.GetProperty("x").GetDouble();
        var y = point.Value.Value.GetProperty("y").GetDouble();
        await DispatchMouseAsync(core, "mouseMoved", x, y, "none", 0);
        await DispatchMouseAsync(core, "mousePressed", x, y, "left", 1);
        await DispatchMouseAsync(core, "mouseReleased", x, y, "left", 0);
    }

    private async Task UserGesturePressAsync(CoreWebView2 core, string kind)
    {
        var expression = "window.__messengerBridge&&window.__messengerBridge.handleHostMessage("
            + JsonSerializer.Serialize(new { type = "pressHeaderCall", kind }, ScriptJson)
            + ")";
        var json = JsonSerializer.Serialize(new
        {
            expression,
            userGesture = true,
            returnByValue = true
        });
        try
        {
            await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", json);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[call] gesture press failed: {ex.Message}");
        }
    }

    private async Task ClickScreenAsync(double cssX, double cssY)
    {
        Activate();
        BringToFront();
        try { _webView.Focus(); }
        catch (Exception ex) { Debug.WriteLine($"[call] focus failed: {ex.Message}"); }
        await Task.Delay(120, _shutdown.Token);
        var screen = _webView.PointToScreen(new Point((int)Math.Round(cssX), (int)Math.Round(cssY)));
        var restore = GetCursorPos(out var previous)
            ? previous
            : new CursorPoint { X = screen.X, Y = screen.Y };
        SetCursorPos(screen.X, screen.Y);
        mouse_event(MouseLeftDown, 0, 0, 0, UIntPtr.Zero);
        await Task.Delay(50, _shutdown.Token);
        mouse_event(MouseLeftUp, 0, 0, 0, UIntPtr.Zero);
        SetCursorPos(restore.X, restore.Y);
    }

    private bool TryAttachCallWindow(CoreWebView2NewWindowRequestedEventArgs e)
    {
        if (_callWindow is not { IsDisposed: false, Core: not null })
            return false;
        e.NewWindow = _callWindow.Core;
        e.Handled = true;
        Debug.WriteLine($"[call] attached popup uri={e.Uri}");
        return true;
    }

    private async Task<bool> CallWindowHasContentAsync(CoreWebView2 core)
    {
        var source = "";
        try { source = core.Source ?? ""; }
        catch (Exception ex) { Debug.WriteLine($"[call] popup source unread: {ex.Message}"); }
        if (!IsBlankDocument(source))
            return true;

        var facts = await CallPageAsync(core, new { type = "callFacts" });
        if (ReadString(facts.Value, "title").Length > 0 || ReadString(facts.Value, "body").Length > 0)
            return true;
        return !string.IsNullOrWhiteSpace(ReadLabelList(facts.Value));
    }

    private static Task DispatchMouseAsync(CoreWebView2 core, string type, double x, double y, string button, int buttons)
    {
        var json = JsonSerializer.Serialize(new
        {
            type,
            x,
            y,
            button,
            buttons,
            clickCount = 1,
            pointerType = "mouse"
        });
        return core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", json);
    }

    private async Task<bool> ComposerStillHoldsAsync(CoreWebView2 core, string expected)
    {
        var snapshot = await CallPageAsync(core, new { type = "deliverySnapshot" });
        return string.Equals(ReadString(snapshot.Value, "composer"), expected, StringComparison.Ordinal);
    }

    private async Task<string> UnsentDetailAsync(CoreWebView2 core)
    {
        var snapshot = await CallPageAsync(core, new { type = "deliverySnapshot" });
        var composer = ReadString(snapshot.Value, "composer");
        var preview = ReadString(snapshot.Value, "preview");
        return "Message was typed but Messenger did not send it."
            + " Composer: \"" + TrimForLog(composer) + "\"."
            + " Preview: \"" + TrimForLog(preview) + "\".";
    }

    private async Task SelectComposerViaCdpAsync(CoreWebView2 core)
    {
        await DispatchKeyAsync(core, "keyDown", "Control", "ControlLeft", 17, modifiers: 2);
        await DispatchKeyAsync(core, "keyDown", "a", "KeyA", 65, modifiers: 2);
        await DispatchKeyAsync(core, "keyUp", "a", "KeyA", 65, modifiers: 2);
        await DispatchKeyAsync(core, "keyUp", "Control", "ControlLeft", 17);
    }

    private static Task DispatchKeyAsync(
        CoreWebView2 core,
        string type,
        string key,
        string code,
        int virtualKey,
        int modifiers = 0,
        string? text = null)
    {
        var payload = new Dictionary<string, object?>
        {
            ["type"] = type,
            ["key"] = key,
            ["code"] = code,
            ["windowsVirtualKeyCode"] = virtualKey,
            ["nativeVirtualKeyCode"] = virtualKey,
            ["modifiers"] = modifiers
        };
        if (text is not null)
        {
            payload["text"] = text;
            payload["unmodifiedText"] = text;
        }

        var json = JsonSerializer.Serialize(payload);
        return core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", json);
    }

    private async Task<string> ReadComposerUntilAsync(CoreWebView2 core, string expected)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(500);
        var latest = "";
        while (true)
        {
            var snapshot = await CallPageAsync(core, new { type = "deliverySnapshot" });
            latest = ReadString(snapshot.Value, "composer");
            if (string.Equals(latest, expected, StringComparison.Ordinal))
                return latest;
            if (expected.Length > 0
                && latest.Contains(expected, StringComparison.Ordinal)
                && !string.Equals(latest, expected, StringComparison.Ordinal))
                return latest;
            if (DateTime.UtcNow >= deadline)
                return latest;

            try { await Task.Delay(50, _shutdown.Token); }
            catch (OperationCanceledException) { return latest; }
        }
    }

    private async Task<bool> WaitUntilSentAsync(CoreWebView2 core, string message, string previewBefore, TimeSpan? limit = null)
    {
        var deadline = DateTime.UtcNow.Add(limit ?? TimeSpan.FromSeconds(3));

        while (DateTime.UtcNow < deadline)
        {
            if (_shutdown.IsCancellationRequested)
                return false;

            var snapshot = await CallPageAsync(core, new { type = "deliverySnapshot" });
            var composer = ReadString(snapshot.Value, "composer");
            var preview = ReadString(snapshot.Value, "preview");
            if (composer.Length == 0 && !IsDraft(preview))
                return true;

            try { await Task.Delay(50, _shutdown.Token); }
            catch (OperationCanceledException) { return false; }
        }

        return false;
    }

    private static bool IsDraft(string? preview) =>
        preview != null && preview.TrimStart().StartsWith("Draft:", StringComparison.OrdinalIgnoreCase);

    private static bool IsSending(string? preview)
    {
        if (string.IsNullOrWhiteSpace(preview))
            return false;
        var text = preview.Trim();
        return text.StartsWith("Sending", StringComparison.OrdinalIgnoreCase)
            || text.Equals("Sent", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsAttachmentPlaceholder(string? preview)
    {
        if (string.IsNullOrWhiteSpace(preview))
            return false;
        var text = preview.Trim();
        if (text.StartsWith("You:", StringComparison.OrdinalIgnoreCase))
            text = text[4..].Trim();
        if (text.StartsWith("You sent ", StringComparison.OrdinalIgnoreCase))
            text = text["You sent ".Length..].Trim();
        return text.Equals("an attachment", StringComparison.OrdinalIgnoreCase)
            || text.Equals("an attachment.", StringComparison.OrdinalIgnoreCase);
    }

    private static bool LinesSettled(List<PanelLine> lines) =>
        lines.Count > 0 && lines.All(line => !IsSending(line.Text) && !IsAttachmentPlaceholder(line.Text));

    private static bool ScrapeSending(JsonElement? scraped) =>
        scraped is { } value
        && value.TryGetProperty("sending", out var flag)
        && flag.ValueKind == JsonValueKind.True;

    private static string Collapse(string value) =>
        string.Join(' ', value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

    private static string CallFailureDetail(JsonElement? facts, string? blocked)
    {
        if (!string.IsNullOrWhiteSpace(blocked))
            return blocked;
        if (facts is null)
            return "The call did not start.";

        var start = ReadString(facts, "startButton");
        if (start.Length > 0)
            return "Clicked, but the voice button is still there.";

        var dialog = "";
        if (facts.Value.TryGetProperty("dialogs", out var dialogs) && dialogs.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in dialogs.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String)
                    continue;
                dialog = (item.GetString() ?? "").Trim();
                if (dialog.Length > 0)
                    break;
            }
        }
        if (dialog.Length > 140)
            dialog = dialog[..140];
        if (dialog.Length > 0)
            return "Clicked. The page says: " + dialog;

        if (facts.Value.TryGetProperty("peers", out var peers)
            && peers.ValueKind == JsonValueKind.Array
            && peers.GetArrayLength() > 0)
            return "Clicked. A call connection opened, but the page showed no call.";

        var title = ReadString(facts, "title");
        if (title.Length > 0)
            return "Clicked. The page stayed on " + title + " and no call appeared.";
        return "The call did not start.";
    }

    private static string ReadLabelList(JsonElement? element)
    {
        if (element is null
            || !element.Value.TryGetProperty("labels", out var labels)
            || labels.ValueKind != JsonValueKind.Array)
            return "";

        var parts = new List<string>();
        foreach (var item in labels.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String)
                continue;
            var text = (item.GetString() ?? "").Trim();
            if (text.Length == 0)
                continue;
            parts.Add(text);
            if (parts.Count >= 4)
                break;
        }

        return string.Join(", ", parts);
    }

    private static string ReadString(JsonElement? element, string name)
    {
        if (element is null)
            return "";
        return element.Value.TryGetProperty(name, out var property) && property.ValueKind == JsonValueKind.String
            ? property.GetString() ?? ""
            : "";
    }

    private async Task ReplyComposerControlsAsync(ClientSlot slot, string? id)
    {
        try
        {
            EnsureComposerLayout();
            await Task.Delay(300);
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, id, "error", "WebView2 is not ready yet.");
                return;
            }

            var call = await CallPageAsync(core, new { type = "composerControls" });
            Reply(slot, id, "success", call.Raw);
            if (!_loginMode)
                HideForBackground();
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] composer controls failed: {ex}");
            Reply(slot, id, "error", "Could not read the composer controls.");
        }
    }

    private void DispatchToPage(ClientSlot? slot, PageCommand command)
    {
        RunOnUi(() => { _ = ExecuteOnPageAsync(slot, command); });
    }

    private void RunOnUi(Action action)
    {
        if (IsDisposed || !IsHandleCreated)
            return;

        try
        {
            if (InvokeRequired)
                BeginInvoke(action);
            else
                action();
        }
        catch (Exception ex) when (ex is ObjectDisposedException or InvalidOperationException)
        {
            Debug.WriteLine($"[bridge] UI marshal skipped: {ex.Message}");
        }
    }

    private const int AsfwAny = -1;

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(int processId);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hwnd, int command);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out CursorPoint point);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);

    private const uint MouseLeftDown = 0x0002;
    private const uint MouseLeftUp = 0x0004;

    [StructLayout(LayoutKind.Sequential)]
    private struct CursorPoint
    {
        public int X;
        public int Y;
    }

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern int mciSendString(string command, StringBuilder? returnValue, int returnLength, IntPtr hwndCallback);

    private void OnWebResourceResponseReceived(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs e)
    {
        string uri;
        try { uri = e.Request.Uri; }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] request uri failed: {ex.Message}");
            return;
        }

        if (e.Response.StatusCode != 200)
            return;

        var contentType = "";
        try
        {
            if (e.Response.Headers.Contains("Content-Type"))
                contentType = e.Response.Headers.GetHeader("Content-Type");
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] content-type failed: {ex.Message}");
        }

        if (MightContainSoundConfig(uri, contentType) && !AlertSoundReady())
        {
            _ = NoteNotificationSoundConfigAsync(e.Response.GetContentAsync());
            return;
        }

        if (!IsStaticAlertUrl(uri) || !IsAlertContentType(uri, contentType))
            return;

        _ = FinishSoundCaptureAsync(uri, e.Response.GetContentAsync());
    }

    private bool AlertSoundReady()
    {
        lock (_soundGate)
            return !string.IsNullOrEmpty(_alertSoundPath) || !string.IsNullOrEmpty(_alertSourceUrl);
    }

    private static bool MightContainSoundConfig(string uri, string contentType)
    {
        if (contentType.StartsWith("audio/", StringComparison.OrdinalIgnoreCase))
            return false;
        if (!contentType.Contains("html", StringComparison.OrdinalIgnoreCase))
            return false;
        if (uri.Contains("rsrc.php", StringComparison.OrdinalIgnoreCase))
            return false;
        return uri.StartsWith("https://www.messenger.com", StringComparison.OrdinalIgnoreCase)
            || uri.StartsWith("https://messenger.com", StringComparison.OrdinalIgnoreCase);
    }

    private static string? FindNotificationSoundUrl(string source)
    {
        var text = source.Replace("\\/", "/", StringComparison.Ordinal);
        foreach (var pattern in new[] { NotificationOggUrl, NotificationMp3Url })
        {
            var match = pattern.Match(text);
            if (!match.Success)
                continue;
            var url = match.Groups[1].Value;
            if (IsNotificationSoundUrl(url))
                return url;
        }

        string? ogg = null;
        string? mp3 = null;
        foreach (Match mapped in AudioResourceMap.Matches(text))
        {
            var url = mapped.Groups[2].Value;
            if (url.Contains("/XFhtdTsftOC.ogg", StringComparison.OrdinalIgnoreCase))
                ogg = url;
            else if (url.Contains("/OC4-KYxmKsR.mp3", StringComparison.OrdinalIgnoreCase))
                mp3 = url;
        }

        if (ogg is not null && IsNotificationSoundUrl(ogg))
            return ogg;
        if (mp3 is not null && IsNotificationSoundUrl(mp3))
            return mp3;
        return null;
    }

    private static bool IsNotificationSoundUrl(string url)
    {
        if (!url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return false;
        if (url.Contains("scontent", StringComparison.OrdinalIgnoreCase)
            || url.Contains("audioclip", StringComparison.OrdinalIgnoreCase)
            || url.Contains("/video", StringComparison.OrdinalIgnoreCase))
            return false;
        return url.Contains("rsrc.php", StringComparison.OrdinalIgnoreCase)
            || url.Contains("static.xx.fbcdn.net", StringComparison.OrdinalIgnoreCase);
    }

    private async Task NoteNotificationSoundConfigAsync(Task<Stream> read)
    {
        try
        {
            await using var content = await read;
            using var copy = new MemoryStream();
            var buffer = new byte[81920];
            int readCount;
            while ((readCount = await content.ReadAsync(buffer)) > 0)
            {
                if (copy.Length + readCount > 6 * 1024 * 1024)
                    return;
                copy.Write(buffer, 0, readCount);
            }

            if (copy.Length < 20)
                return;
            var text = Encoding.UTF8.GetString(copy.ToArray());
            var url = FindNotificationSoundUrl(text);
            if (string.IsNullOrEmpty(url))
                return;

            lock (_soundGate)
            {
                if (!string.IsNullOrEmpty(_alertSourceUrl) || !string.IsNullOrEmpty(_alertSoundPath))
                    return;
                _alertSourceUrl = url;
            }

            Debug.WriteLine($"[sound] notification file {url}");
            _ = DownloadAlertSourceAsync(url);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] config scan failed: {ex.Message}");
        }
    }

    private byte[]? _alertSourceBytes;

    private async Task DownloadAlertSourceAsync(string url)
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
            var bytes = await http.GetByteArrayAsync(url);
            if (bytes.Length < 200 || bytes.Length > 256 * 1024)
                return;
            lock (_soundGate)
                _alertSourceBytes = bytes;
            RunOnUi(() => { _ = DecodeCapturedAsync(url, bytes); });
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] download failed: {ex.Message}");
        }
    }

    private static readonly Regex AudioResourceMap = new(
        @"""(\d+)"":\{""uri"":""(https://[^""]+\.(?:ogg|mp3)[^""]*)""",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex NotificationOggUrl = new(
        @"notif_ogg_url[""']?\s*:\s*[""'](https:[^""']+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex NotificationMp3Url = new(
        @"notif_mp3_url[""']?\s*:\s*[""'](https:[^""']+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static bool IsStaticAlertUrl(string uri)
    {
        if (string.IsNullOrWhiteSpace(uri))
            return false;
        if (uri.Contains("scontent", StringComparison.OrdinalIgnoreCase)
            || uri.Contains("audioclip", StringComparison.OrdinalIgnoreCase)
            || uri.Contains("/video", StringComparison.OrdinalIgnoreCase))
            return false;
        return uri.Contains("rsrc.php", StringComparison.OrdinalIgnoreCase)
            || uri.Contains("fbcdn.net", StringComparison.OrdinalIgnoreCase)
            || uri.Contains("facebook.com", StringComparison.OrdinalIgnoreCase)
            || uri.Contains("messenger.com", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsAlertContentType(string uri, string contentType)
    {
        if (contentType.StartsWith("audio/", StringComparison.OrdinalIgnoreCase))
            return true;
        return uri.Contains(".mp3", StringComparison.OrdinalIgnoreCase)
            || uri.Contains(".ogg", StringComparison.OrdinalIgnoreCase)
            || uri.Contains(".wav", StringComparison.OrdinalIgnoreCase)
            || uri.Contains(".m4a", StringComparison.OrdinalIgnoreCase)
            || uri.Contains(".aac", StringComparison.OrdinalIgnoreCase);
    }

    private async Task FinishSoundCaptureAsync(string uri, Task<Stream> read)
    {
        try
        {
            await using var content = await read;
            using var copy = new MemoryStream();
            await content.CopyToAsync(copy);
            if (copy.Length < 200 || copy.Length > 256 * 1024)
                return;

            var bytes = copy.ToArray();
            var nominated = false;
            lock (_soundGate)
            {
                _capturedSounds[uri] = bytes;
                while (_capturedSounds.Count > 6)
                {
                    string? drop = null;
                    foreach (var key in _capturedSounds.Keys)
                    {
                        if (!string.Equals(key, uri, StringComparison.Ordinal))
                        {
                            drop = key;
                            break;
                        }
                    }
                    if (drop is null)
                        break;
                    _capturedSounds.Remove(drop);
                }

                _latestSoundUri = uri;
                _latestSoundUtc = DateTime.UtcNow;
                nominated = CandidateMatches(uri);
            }

            if (nominated)
                BeginDecode(uri, bytes);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] capture failed: {ex.Message}");
        }
    }

    private bool CandidateMatches(string uri)
    {
        if (string.IsNullOrEmpty(_pendingCandidate))
            return false;
        if (DateTime.UtcNow - _pendingCandidateUtc > TimeSpan.FromSeconds(10))
            return false;
        if (_pendingCandidate.StartsWith("blob:", StringComparison.OrdinalIgnoreCase))
            return true;
        return SameSound(_pendingCandidate, uri);
    }

    private static bool SameSound(string? left, string? right)
    {
        if (string.IsNullOrEmpty(left) || string.IsNullOrEmpty(right))
            return false;
        if (string.Equals(left, right, StringComparison.OrdinalIgnoreCase))
            return true;
        return string.Equals(Stem(left), Stem(right), StringComparison.OrdinalIgnoreCase);
    }

    private static string Stem(string uri)
    {
        var query = uri.IndexOf('?', StringComparison.Ordinal);
        return query >= 0 ? uri[..query] : uri;
    }

    private bool TryHandleAlertMessage(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json.Length > MaxAlertSoundChars)
            return false;

        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeProperty)
                || typeProperty.ValueKind != JsonValueKind.String)
                return false;

            var type = typeProperty.GetString();
            if (type == "messengerAlert")
            {
                var now = DateTime.UtcNow;
                if (_lastMessengerAlertUtc != default && now - _lastMessengerAlertUtc < TimeSpan.FromMilliseconds(800))
                    return true;
                _lastMessengerAlertUtc = now;
                if (_alertVolume > 0)
                    PlaySavedAlert();
                return true;
            }

            if (type == "alertPlaying")
            {
                _pagePlayingAlert = true;
                _alertRequestedUtc = default;
                return true;
            }

            if (type == "alertPlaybackBlocked")
            {
                _pagePlayingAlert = false;
                if (!string.IsNullOrEmpty(_alertSoundPath))
                    PlaySavedAlert();
                return true;
            }

            if (type == "alertCandidate")
            {
                var src = root.TryGetProperty("src", out var srcProperty) && srcProperty.ValueKind == JsonValueKind.String
                    ? srcProperty.GetString()
                    : "";
                NoteAlertCandidate(src ?? "");
                return true;
            }

            if (type != "alertSound")
                return false;

            if (!root.TryGetProperty("data", out var dataProperty) || dataProperty.ValueKind != JsonValueKind.String)
                return true;

            byte[] wav;
            try { wav = Convert.FromBase64String(dataProperty.GetString() ?? ""); }
            catch (FormatException) { return true; }
            SaveAlertWav(wav);
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private void NoteAlertCandidate(string src)
    {
        if (string.IsNullOrWhiteSpace(src))
            return;

        byte[]? bytes = null;
        string? uri = null;
        lock (_soundGate)
        {
            _pendingCandidate = src;
            _pendingCandidateUtc = DateTime.UtcNow;
            if (src.StartsWith("blob:", StringComparison.OrdinalIgnoreCase))
            {
                if (_latestSoundUri is not null
                    && DateTime.UtcNow - _latestSoundUtc <= TimeSpan.FromSeconds(10)
                    && _capturedSounds.TryGetValue(_latestSoundUri, out var latest))
                {
                    uri = _latestSoundUri;
                    bytes = latest;
                }
            }
            else
            {
                foreach (var pair in _capturedSounds)
                {
                    if (!SameSound(pair.Key, src))
                        continue;
                    uri = pair.Key;
                    bytes = pair.Value;
                    break;
                }
            }
        }

        if (uri is not null && bytes is not null)
            BeginDecode(uri, bytes);
    }

    private void BeginDecode(string uri, byte[] bytes)
    {
        RunOnUi(() => { _ = DecodeCapturedAsync(uri, bytes); });
    }

    private async Task DecodeCapturedAsync(string uri, byte[] bytes)
    {
        if (Interlocked.CompareExchange(ref _decodeBusy, 1, 0) != 0)
            return;
        try
        {
            if (SameSound(_decodedSrc, uri) && !string.IsNullOrEmpty(_alertSoundPath))
                return;

            var core = _webView.CoreWebView2;
            if (core is null || _bridgeScript is null)
                return;

            var payload = JsonSerializer.Serialize(Convert.ToBase64String(bytes));
            var result = await core.ExecuteScriptAsync(
                $"window.__messengerBridge&&window.__messengerBridge.decodeAlertSound({payload})");
            if (result == "true")
                _decodedSrc = uri;
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] decode failed: {ex.Message}");
        }
        finally
        {
            Interlocked.Exchange(ref _decodeBusy, 0);
        }
    }

    private void SaveAlertWav(byte[] wav)
    {
        if (wav.Length < 44 || wav.Length > 400 * 1024)
            return;
        if (wav[0] != (byte)'R' || wav[1] != (byte)'I' || wav[2] != (byte)'F' || wav[3] != (byte)'F')
            return;
        if (wav[8] != (byte)'W' || wav[9] != (byte)'A' || wav[10] != (byte)'V' || wav[11] != (byte)'E')
            return;

        try
        {
            Directory.CreateDirectory(_appFolder);
            var path = Path.Combine(_appFolder, "messenger-alert.wav");
            File.WriteAllBytes(path, wav);
            _alertSoundPath = path;
            Debug.WriteLine($"[sound] saved Messenger alert ({wav.Length} bytes)");
            if (_alertRequestedUtc != default && DateTime.UtcNow - _alertRequestedUtc <= TimeSpan.FromSeconds(8) && !_pagePlayingAlert)
            {
                _alertRequestedUtc = default;
                PlaySavedAlert();
                SetPageAlertMuted();
            }
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] save failed: {ex.Message}");
        }
    }

    private void RequestMessengerAlert(int? volume = null)
    {
        if (volume is int level)
            _alertVolume = Math.Clamp(level, 0, 100);
        _pagePlayingAlert = false;
        if (PlaySavedAlert())
        {
            _alertRequestedUtc = default;
            SetPageAlertMuted();
            return;
        }

        _alertRequestedUtc = DateTime.UtcNow;
        _ = PrimeAlertAsync();
    }

    private async Task PrimeAlertAsync()
    {
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
                return;
            if (!string.IsNullOrEmpty(_alertSourceUrl))
                await CallPageAsync(core, new { type = "loadAlertSource", url = _alertSourceUrl });
            await CallPageAsync(core, new { type = "primeAlert", volume = _alertVolume });
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] prime failed: {ex.Message}");
        }
    }

    private void SetPageAlertMuted()
    {
        var core = _webView.CoreWebView2;
        if (core is null || string.IsNullOrEmpty(_alertSoundPath))
            return;
        _ = CallPageAsync(core, new { type = "setAlertMuted", muted = true });
    }

    private static async Task DenyNotificationSoundsAsync(CoreWebView2 core)
    {
        foreach (var origin in new[] { "https://www.messenger.com", "https://messenger.com", "https://www.facebook.com" })
        {
            try
            {
                await core.Profile.SetPermissionStateAsync(
                    CoreWebView2PermissionKind.Notifications,
                    origin,
                    CoreWebView2PermissionState.Deny);
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"[sound] deny notifications for {origin}: {ex.Message}");
            }
        }
    }

    private bool PlaySavedAlert()
    {
        var path = _alertSoundPath;
        if (string.IsNullOrEmpty(path) || !File.Exists(path) || !IsPcmWav(path))
            return false;

        mciSendString("close mbAlert", null, 0, IntPtr.Zero);
        var opened = mciSendString($"open \"{path}\" type waveaudio alias mbAlert", null, 0, IntPtr.Zero);
        if (opened != 0)
        {
            Debug.WriteLine($"[sound] messenger alert did not open ({opened})");
            return false;
        }

        var level = Math.Clamp(_alertVolume, 0, 100) * 10;
        mciSendString($"setaudio mbAlert volume to {level}", null, 0, IntPtr.Zero);
        mciSendString("play mbAlert from 0", null, 0, IntPtr.Zero);
        return true;
    }

    private static bool IsPcmWav(string path)
    {
        try
        {
            using var stream = File.OpenRead(path);
            if (stream.Length < 44 || stream.Length > 400 * 1024)
                return false;
            Span<byte> header = stackalloc byte[44];
            if (stream.Read(header) < 44)
                return false;
            return header[0] == (byte)'R' && header[1] == (byte)'I' && header[2] == (byte)'F' && header[3] == (byte)'F'
                && header[8] == (byte)'W' && header[9] == (byte)'A' && header[10] == (byte)'V' && header[11] == (byte)'E'
                && header[20] == 1 && header[21] == 0;
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[sound] wav check failed: {ex.Message}");
            return false;
        }
    }

    private static bool ThreadUrlMatches(string? href, string? thread)
    {
        if (!TryMessengerThreadUrl(thread, out var url) || string.IsNullOrWhiteSpace(href))
            return false;
        return href.Contains(url.TrimEnd('/'), StringComparison.OrdinalIgnoreCase);
    }

    private static bool TryMessengerThreadUrl(string? thread, out string url)
    {
        url = "";
        if (string.IsNullOrWhiteSpace(thread))
            return false;

        var match = Regex.Match(thread, @"/(?:messages/)?(?:e2ee/)?t/([^/?#]+)", RegexOptions.IgnoreCase);
        if (!match.Success)
            return false;

        var e2ee = thread.Contains("/e2ee/t/", StringComparison.OrdinalIgnoreCase);
        url = "https://www.messenger.com" + (e2ee ? "/e2ee/t/" : "/t/") + match.Groups[1].Value + "/";
        return true;
    }

    private void NavigateToThread(CoreWebView2 core, string? thread)
    {
        if (!TryMessengerThreadUrl(thread, out var url))
            return;

        var source = "";
        try { source = core.Source ?? ""; }
        catch (Exception ex) { Debug.WriteLine($"[bridge] source unread: {ex.Message}"); }
        if (source.Contains(url.TrimEnd('/'), StringComparison.OrdinalIgnoreCase))
            return;

        try { core.Navigate(url); }
        catch (Exception ex) { Debug.WriteLine($"[bridge] thread navigate failed: {ex.Message}"); }
    }

    private async Task ExecuteCallChoiceAsync(ClientSlot slot, string id, string choice, string? thread)
    {
        if (choice is "startVoiceCall" or "startVideoCall")
        {
            await StartHostedCallAsync(slot, id, choice, thread);
            return;
        }

        if (choice is "endCall")
        {
            await EndHostedCallAsync(slot, id);
            return;
        }

        if (choice is "acceptCall" or "declineCall")
        {
            await AnswerIncomingAsync(slot, id, choice);
            return;
        }

        await ClickScraperCallAsync(slot, id, choice, thread);
    }

    private async Task StartHostedCallAsync(ClientSlot slot, string id, string choice, string? thread)
    {
        await _callLock.WaitAsync(_shutdown.Token);
        var tookPage = false;
        try
        {
            if (!TryMessengerThreadUrl(thread, out _))
            {
                Reply(slot, id, "error", "Open a conversation first.");
                return;
            }

            if (_callWindow is { IsDisposed: false } extra)
                CloseCallWindow(extra);

            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, id, "error", "WebView2 is not ready yet.");
                return;
            }

            await _pageSendLock.WaitAsync(_shutdown.Token);
            tookPage = true;
            _hostedCallGeneration++;
            ShowMainForCall();
            var openError = await OpenHeldChatAsync(core, thread!, "The conversation did not open.");
            if (openError is not null)
            {
                Reply(slot, id, "error", openError);
                FinishMainCall();
                return;
            }

            var kind = choice == "startVideoCall" ? "video" : "voice";
            PageCall result = default;
            string? error = null;
            var clicked = false;
            var landed = "";
            var deadline = DateTime.UtcNow.AddSeconds(40);
            while (DateTime.UtcNow < deadline)
            {
                try
                {
                    result = await CallPageAsync(core, new { type = "headerCallPoint", kind });
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    Debug.WriteLine($"[call] button lookup failed: {ex.Message}");
                    error = "Messenger is still loading.";
                    await Task.Delay(500, _shutdown.Token);
                    continue;
                }

                landed = ReadString(result.Value, "href");
                if (!ThreadUrlMatches(landed, thread))
                {
                    error = "Opening the conversation.";
                    await Task.Delay(500, _shutdown.Token);
                    continue;
                }

                if (IsOk(result, out error)
                    && result.Value!.Value.TryGetProperty("x", out var xProp)
                    && result.Value.Value.TryGetProperty("y", out var yProp))
                {
                    var x = xProp.GetDouble();
                    var y = yProp.GetDouble();
                    await EnsureCallWindowAsync();
                    await DispatchMouseAsync(core, "mouseMoved", x, y, "none", 0);
                    await Task.Delay(40, _shutdown.Token);
                    await DispatchMouseAsync(core, "mousePressed", x, y, "left", 1);
                    await Task.Delay(70, _shutdown.Token);
                    await DispatchMouseAsync(core, "mouseReleased", x, y, "left", 0);
                    await Task.Delay(700, _shutdown.Token);
                    clicked = true;
                    error = null;
                    break;
                }

                await Task.Delay(500, _shutdown.Token);
            }

            if (!clicked)
            {
                var saw = ReadLabelList(result.Value);
                if (!string.IsNullOrWhiteSpace(saw))
                    error = "No call button. Saw: " + saw;
                else if (string.IsNullOrWhiteSpace(error) || error == "Opening the conversation.")
                    error = string.IsNullOrWhiteSpace(landed)
                        ? "The call page did not open that conversation."
                        : "The call page did not show a call button.";
                Reply(slot, id, "error", error);
                FinishMainCall();
                return;
            }

            string? liveStatus = null;
            string? blocked = null;
            var liveInPopup = false;
            for (var watch = 0; watch < 24; watch++)
            {
                if (watch > 0)
                    await Task.Delay(500, _shutdown.Token);

                var hostedWindow = _callWindow is { IsDisposed: false } hosted ? hosted : null;
                var popup = hostedWindow?.Core;
                if (popup is not null && hostedWindow is not null)
                {
                    if (!hostedWindow.Visible && await CallWindowHasContentAsync(popup))
                        hostedWindow.ShowForPermission();
                    liveStatus = ReadLiveStatus(await ReadCallProgressAsync(popup));
                    if (!string.IsNullOrWhiteSpace(liveStatus))
                    {
                        liveInPopup = true;
                        break;
                    }

                    var popupBlock = await CallPageAsync(popup, new { type = "callBlock" });
                    var popupMessage = ReadString(popupBlock.Value, "message");
                    if (!string.IsNullOrWhiteSpace(popupMessage))
                    {
                        blocked = popupMessage;
                        break;
                    }
                }

                liveStatus = ReadLiveStatus(await ReadCallProgressAsync(core));
                if (!string.IsNullOrWhiteSpace(liveStatus))
                    break;
                var block = await CallPageAsync(core, new { type = "callBlock" });
                var message = ReadString(block.Value, "message");
                if (!string.IsNullOrWhiteSpace(message))
                {
                    blocked = message;
                    break;
                }
            }

            if (string.IsNullOrWhiteSpace(liveStatus))
            {
                var facts = await CallPageAsync(core, new { type = "callFacts" });
                var raw = facts.Raw ?? "";
                if (_callWindow is { IsDisposed: false, Core: { } popupCore })
                {
                    var popupFacts = await CallPageAsync(popupCore, new { type = "callFacts" });
                    raw += "\n" + (popupFacts.Raw ?? "");
                }
                var detail = CallFailureDetail(facts.Value, blocked);
                try
                {
                    Directory.CreateDirectory(_appFolder);
                    File.WriteAllText(Path.Combine(_appFolder, "call-last.txt"), raw);
                }
                catch (Exception ex)
                {
                    Debug.WriteLine($"[call] fact write failed: {ex.Message}");
                }
                Reply(slot, id, "error", detail);
                if (_callWindow is { IsDisposed: false } failed)
                    CloseCallWindow(failed);
                FinishMainCall();
                return;
            }

            if (liveInPopup && _callWindow is { IsDisposed: false } popupWindow)
            {
                MinimizeCallWindow(popupWindow);
                FinishMainCall();
            }
            else
            {
                if (_callWindow is { IsDisposed: false } unused)
                    CloseCallWindow(unused);
                ParkMainForCall();
            }
            Reply(slot, id, "success", liveStatus);
            BroadcastCall(true, liveStatus);
            var generation = ++_hostedCallGeneration;
            _ = HostedCallWatchAsync(generation);
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[call] start failed: {ex}");
            Reply(slot, id, "error", "Could not use that call control.");
            FinishMainCall();
        }
        finally
        {
            if (tookPage)
                _pageSendLock.Release();
            _callLock.Release();
        }
    }

    private async Task EndHostedCallAsync(ClientSlot slot, string id)
    {
        await _callLock.WaitAsync(_shutdown.Token);
        try
        {
            var core = _callOnMain ? _webView.CoreWebView2 : _callWindow?.Core;
            var window = _callWindow;
            if (core is null || (!_callOnMain && (window is null || window.IsDisposed)))
            {
                Reply(slot, id, "error", "No call is in progress.");
                return;
            }

            _hostedCallGeneration++;
            if (_callOnMain)
                ShowMainForCall();
            else
                PresentCallWindow(window!);
            await Task.Delay(300, _shutdown.Token);
            var point = await CallPageAsync(core, new { type = "endCall", point = true });
            if (IsOk(point, out _)
                && point.Value!.Value.TryGetProperty("x", out var xProp)
                && point.Value.Value.TryGetProperty("y", out var yProp))
            {
                var x = xProp.GetDouble();
                var y = yProp.GetDouble();
                await DispatchMouseAsync(core, "mouseMoved", x, y, "none", 0);
                await DispatchMouseAsync(core, "mousePressed", x, y, "left", 1);
                await DispatchMouseAsync(core, "mouseReleased", x, y, "left", 0);
            }

            BroadcastCall(false, null);
            if (_callOnMain)
                FinishMainCall();
            else if (window is not null)
                CloseCallWindow(window);
            Reply(slot, id, "success", "Call ended.");
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[call] end failed: {ex}");
            Reply(slot, id, "error", "Could not end the call.");
        }
        finally
        {
            _callLock.Release();
        }
    }

    private async Task ClickScraperCallAsync(ClientSlot slot, string id, string choice, string? thread)
    {
        await _pageSendLock.WaitAsync(_shutdown.Token);
        var wasHidden = !_allowShow;
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, id, "error", "WebView2 is not ready yet.");
                return;
            }

            EnsureComposerLayout();
            await Task.Delay(300, _shutdown.Token);
            var pageCommand = string.IsNullOrWhiteSpace(thread)
                ? (object)new { type = choice, point = true }
                : new { type = choice, point = true, thread };
            PageCall result = default;
            string? error = null;
            for (var attempt = 0; attempt < 12; attempt++)
            {
                if (attempt > 0)
                    await Task.Delay(250, _shutdown.Token);
                try
                {
                    result = await CallPageAsync(core, pageCommand);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    Debug.WriteLine($"[bridge] call page attempt failed: {ex.Message}");
                    error = "Could not use that call control.";
                    continue;
                }

                if (!IsOk(result, out error))
                    continue;
                if (result.Value!.Value.TryGetProperty("x", out var xProp)
                    && result.Value.Value.TryGetProperty("y", out var yProp))
                {
                    var x = xProp.GetDouble();
                    var y = yProp.GetDouble();
                    await DispatchMouseAsync(core, "mouseMoved", x, y, "none", 0);
                    await DispatchMouseAsync(core, "mousePressed", x, y, "left", 1);
                    await DispatchMouseAsync(core, "mouseReleased", x, y, "left", 0);
                    break;
                }
            }

            if (!IsOk(result, out error))
            {
                Reply(slot, id, "error", error ?? "Could not use that call control.");
                return;
            }

            var label = result.Value is not null
                && result.Value.Value.TryGetProperty("label", out var labelProp)
                && labelProp.ValueKind == JsonValueKind.String
                ? labelProp.GetString()
                : null;
            Reply(slot, id, "success", string.IsNullOrEmpty(label) ? "Call control clicked." : label);
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[bridge] call choice failed: {ex}");
            Reply(slot, id, "error", "Could not use that call control.");
        }
        finally
        {
            if (wasHidden)
                HideForBackground();
            _pageSendLock.Release();
        }
    }

    private async Task<CallWindow?> EnsureCallWindowAsync()
    {
        if (_environment is null || _bridgeScript is null)
            return null;
        if (_callWindow is { IsDisposed: false } existing)
            return existing;

        var window = new CallWindow(_bridgeScript);
        await window.EnsureAsync(_environment, OnPermissionRequested, OnNewWindowRequested);
        window.FormClosed += (_, _) =>
        {
            if (ReferenceEquals(_callWindow, window))
                _callWindow = null;
        };
        _callWindow = window;
        return window;
    }

    private static void PresentCallWindow(CallWindow window)
    {
        window.ShowInTaskbar = true;
        window.Opacity = 1;
        window.WindowState = FormWindowState.Normal;
        window.Show();
        window.Activate();
        window.FocusPage();
    }

    private static void MinimizeCallWindow(CallWindow window)
    {
        window.ShowInTaskbar = true;
        window.WindowState = FormWindowState.Minimized;
    }

    private void CloseCallWindow(CallWindow window)
    {
        _hostedCallGeneration++;
        if (ReferenceEquals(_callWindow, window))
            _callWindow = null;
        if (!window.IsDisposed)
            window.CloseQuietly();
    }

    private async Task<bool> NavigateCallPageAsync(CoreWebView2 core, string url)
    {
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Handler(object? sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            core.NavigationCompleted -= Handler;
            done.TrySetResult(e.IsSuccess);
        }

        core.NavigationCompleted += Handler;
        try
        {
            core.Navigate(url);
        }
        catch (Exception ex)
        {
            core.NavigationCompleted -= Handler;
            Debug.WriteLine($"[call] navigate failed: {ex.Message}");
            return false;
        }

        var finished = await Task.WhenAny(done.Task, Task.Delay(TimeSpan.FromSeconds(20), _shutdown.Token));
        core.NavigationCompleted -= Handler;
        return ReferenceEquals(finished, done.Task) && done.Task.Result;
    }

    private async Task<PageCall> ReadCallProgressAsync(CoreWebView2 core)
    {
        try
        {
            return await CallPageAsync(core, new { type = "activeCall" });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            Debug.WriteLine($"[call] watch failed: {ex.Message}");
            return default;
        }
    }

    private static string? ReadLiveStatus(PageCall progress)
    {
        if (!IsOk(progress, out _) || progress.Value is null)
            return null;
        var body = progress.Value.Value;
        if (!body.TryGetProperty("active", out var active) || active.ValueKind != JsonValueKind.True)
            return null;
        if (!body.TryGetProperty("status", out var statusProp) || statusProp.ValueKind != JsonValueKind.String)
            return null;
        var status = statusProp.GetString();
        return string.IsNullOrWhiteSpace(status) ? null : status;
    }

    private async Task HostedCallWatchAsync(int generation)
    {
        var misses = 0;
        while (generation == _hostedCallGeneration && !_shutdown.IsCancellationRequested)
        {
            try { await Task.Delay(1000, _shutdown.Token); }
            catch (OperationCanceledException) { return; }
            if (generation != _hostedCallGeneration)
                return;

            var onMain = _callOnMain;
            var window = _callWindow;
            if (!onMain && (window is null || window.IsDisposed))
                return;

            PageCall progress = default;
            var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            try
            {
                BeginInvoke(async () =>
                {
                    try
                    {
                        var core = onMain
                            ? _webView.CoreWebView2
                            : window is { IsDisposed: false } ? window.Core : null;
                        if (generation == _hostedCallGeneration && core is not null)
                            progress = await ReadCallProgressAsync(core);
                    }
                    catch (Exception ex)
                    {
                        Debug.WriteLine($"[call] watch failed: {ex.Message}");
                    }
                    finally
                    {
                        done.TrySetResult();
                    }
                });
            }
            catch (InvalidOperationException)
            {
                return;
            }

            await done.Task;
            if (generation != _hostedCallGeneration)
                return;

            var status = ReadLiveStatus(progress);
            if (status is null)
            {
                if (++misses < 3)
                    continue;
                BroadcastCall(false, null);
                try
                {
                    BeginInvoke(() =>
                    {
                        if (generation != _hostedCallGeneration)
                            return;
                        if (_callOnMain)
                            FinishMainCall();
                        else if (ReferenceEquals(_callWindow, window) && window is not null)
                            CloseCallWindow(window);
                    });
                }
                catch (InvalidOperationException)
                {
                    // The bridge is closing.
                }
                return;
            }

            misses = 0;
            BroadcastCall(true, status);
        }
    }

    private void BroadcastCall(bool active, string? status)
    {
        Broadcast(Serialize(new { type = "callStatus", active, status }));
    }

    private void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        if (e.PermissionKind == CoreWebView2PermissionKind.Notifications)
        {
            e.State = CoreWebView2PermissionState.Deny;
            e.Handled = true;
            return;
        }

        if (e.PermissionKind is not (CoreWebView2PermissionKind.Microphone or CoreWebView2PermissionKind.Camera))
            return;

        e.State = CoreWebView2PermissionState.Allow;
        e.Handled = true;
    }

    private static bool IsCallPopup(string? uri, string? name)
    {
        if (IsCallToken(name))
            return true;
        if (string.IsNullOrWhiteSpace(uri) || !Uri.TryCreate(uri, UriKind.Absolute, out var parsed))
            return false;
        var path = parsed.AbsolutePath.Trim('/');
        if (path.Length == 0)
            return false;
        var head = path.Split('/', 2)[0];
        return head.Equals("call", StringComparison.OrdinalIgnoreCase)
            || head.Equals("calls", StringComparison.OrdinalIgnoreCase)
            || head.Equals("groupcall", StringComparison.OrdinalIgnoreCase)
            || head.Equals("groupcalls", StringComparison.OrdinalIgnoreCase)
            || head.Equals("webrtc", StringComparison.OrdinalIgnoreCase)
            || head.Contains("video-call", StringComparison.OrdinalIgnoreCase)
            || head.Contains("voice-call", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsCallToken(string? name)
    {
        if (string.IsNullOrWhiteSpace(name))
            return false;
        return name.Equals("call", StringComparison.OrdinalIgnoreCase)
            || name.Equals("groupcall", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsBlankDocument(string? uri) =>
        string.IsNullOrWhiteSpace(uri)
        || uri.Equals("about:blank", StringComparison.OrdinalIgnoreCase)
        || uri.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase);

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        Debug.WriteLine($"[webview] new window uri={e.Uri} name={e.Name}");
        var source = sender as CoreWebView2;
        if (_callOnMain || IsCallPopup(e.Uri, e.Name))
        {
            if (TryAttachCallWindow(e))
                return;
            var deferral = e.GetDeferral();
            _ = HostCallPopupAsync(e, deferral);
            return;
        }

        e.Handled = true;
        if (IsBlankDocument(e.Uri))
            return;
        if (source is not null
            && ReferenceEquals(source, _webView.CoreWebView2)
            && !string.IsNullOrWhiteSpace(e.Uri))
            source.Navigate(e.Uri);
    }

    private async Task HostCallPopupAsync(CoreWebView2NewWindowRequestedEventArgs e, CoreWebView2Deferral deferral)
    {
        try
        {
            if (_environment is null || _bridgeScript is null)
            {
                e.Handled = true;
                return;
            }

            if (TryAttachCallWindow(e))
                return;

            var window = new CallWindow(_bridgeScript);
            await window.EnsureAsync(_environment, OnPermissionRequested, OnNewWindowRequested);
            e.NewWindow = window.Core;
            e.Handled = true;
            _callWindow = window;
            window.FormClosed += (_, _) =>
            {
                if (ReferenceEquals(_callWindow, window))
                    _callWindow = null;
            };
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[call] popup failed: {ex.Message}");
            e.Handled = true;
        }
        finally
        {
            deferral.Complete();
        }
    }

    private void ShowForLogin() => PresentBridgeWindow();

    private void PresentBridgeWindow()
    {
        AllowSetForegroundWindow(AsfwAny);
        _allowShow = true;
        ShowInTaskbar = true;
        Opacity = 1;
        WindowState = FormWindowState.Normal;
        if (Location.X < -1000 || Location.Y < -1000)
            CenterToScreen();
        Show();
        TopMost = true;
        Activate();
        BringToFront();
        TopMost = false;
        try { _webView.Focus(); }
        catch (Exception ex) { Debug.WriteLine($"[bridge] webview focus: {ex.Message}"); }
    }

    private void ShowMainForCall()
    {
        _allowShow = true;
        _callOnMain = true;
        _showWithoutActivation = true;
        ShowInTaskbar = false;
        TopMost = false;
        Opacity = 1;
        WindowState = FormWindowState.Normal;
        Size = new Size(1100, 760);
        Location = new Point(-4000, -4000);
        if (!Visible)
            Show();
        _showWithoutActivation = false;
        if (IsHandleCreated)
        {
            ShowWindow(Handle, 4);
            SetWindowPos(Handle, (IntPtr)1, -4000, -4000, 1100, 760, 0x0010);
        }
    }

    private void ParkMainForCall()
    {
        _callOnMain = true;
        _callAwake = true;
        ShowInTaskbar = false;
        TopMost = false;
        if (IsHandleCreated)
            SetWindowPos(Handle, (IntPtr)1, -4000, -4000, 1100, 760, 0x0010);
        Location = new Point(-4000, -4000);
    }

    private async Task AnswerIncomingAsync(ClientSlot slot, string id, string choice)
    {
        await _callLock.WaitAsync(_shutdown.Token);
        var tookPage = false;
        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                Reply(slot, id, "error", "WebView2 is not ready yet.");
                return;
            }

            await _pageSendLock.WaitAsync(_shutdown.Token);
            tookPage = true;
            ShowMainForCall();
            PageCall result = default;
            string? error = null;
            var clicked = false;
            var deadline = DateTime.UtcNow.AddSeconds(8);
            while (DateTime.UtcNow < deadline)
            {
                try
                {
                    result = await CallPageAsync(core, new { type = choice, point = true });
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    Debug.WriteLine($"[call] answer lookup failed: {ex.Message}");
                    error = "Messenger is still loading.";
                    await Task.Delay(300, _shutdown.Token);
                    continue;
                }

                if (IsOk(result, out error)
                    && result.Value!.Value.TryGetProperty("x", out var xProp)
                    && result.Value.Value.TryGetProperty("y", out var yProp))
                {
                    var x = xProp.GetDouble();
                    var y = yProp.GetDouble();
                    await DispatchMouseAsync(core, "mouseMoved", x, y, "none", 0);
                    await Task.Delay(40, _shutdown.Token);
                    await DispatchMouseAsync(core, "mousePressed", x, y, "left", 1);
                    await Task.Delay(70, _shutdown.Token);
                    await DispatchMouseAsync(core, "mouseReleased", x, y, "left", 0);
                    clicked = true;
                    error = null;
                    break;
                }

                await Task.Delay(300, _shutdown.Token);
            }

            if (!clicked)
            {
                Reply(slot, id, "error", string.IsNullOrWhiteSpace(error) ? "No incoming call." : error);
                FinishMainCall();
                return;
            }

            if (choice == "declineCall")
            {
                Reply(slot, id, "success", "Call declined.");
                FinishMainCall();
                return;
            }

            string? liveStatus = null;
            for (var watch = 0; watch < 16; watch++)
            {
                await Task.Delay(400, _shutdown.Token);
                liveStatus = ReadLiveStatus(await ReadCallProgressAsync(core));
                if (!string.IsNullOrWhiteSpace(liveStatus))
                    break;
                var still = await CallPageAsync(core, new { type = "acceptCall", point = true });
                if (!IsOk(still, out _))
                {
                    liveStatus = "Connecting…";
                    break;
                }
            }

            if (string.IsNullOrWhiteSpace(liveStatus))
            {
                Reply(slot, id, "error", "The call was not answered.");
                FinishMainCall();
                return;
            }

            ParkMainForCall();
            Reply(slot, id, "success", liveStatus);
            BroadcastCall(true, liveStatus);
            var generation = ++_hostedCallGeneration;
            _ = HostedCallWatchAsync(generation);
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[call] answer failed: {ex}");
            Reply(slot, id, "error", "Could not answer the call.");
            FinishMainCall();
        }
        finally
        {
            if (tookPage)
                _pageSendLock.Release();
            _callLock.Release();
        }
    }

    private void FinishMainCall()
    {
        _callOnMain = false;
        _callAwake = false;
        HideForBackground();
    }

    private void HideForBackground()
    {
        if (_callOnMain)
            return;
        _allowShow = false;
        ShowInTaskbar = false;
        WindowState = FormWindowState.Minimized;
        Location = new Point(-32000, -32000);
        Hide();
    }

    private void ParkForCall()
    {
        _callAwake = true;
        _allowShow = true;
        ShowInTaskbar = false;
        Opacity = 1;
        WindowState = FormWindowState.Normal;
        Size = new Size(1100, 760);
        Location = new Point(-32000, -32000);
        if (!Visible)
            Show();
    }

    private void ReleaseCallPark()
    {
        if (!_callAwake)
            return;
        _callAwake = false;
        HideForBackground();
    }

    private static bool IsPageCallStatus(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            return root.TryGetProperty("type", out var type)
                && type.ValueKind == JsonValueKind.String
                && type.GetString() == "callStatus";
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool IsCallEnded(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            return root.TryGetProperty("type", out var type)
                && type.ValueKind == JsonValueKind.String
                && type.GetString() == "callStatus"
                && root.TryGetProperty("active", out var active)
                && active.ValueKind == JsonValueKind.False;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private void Heartbeat()
    {
        if (_shutdown.IsCancellationRequested)
            return;

        var now = Environment.TickCount64;
        foreach (var slot in _clients.Values)
        {
            var ping = false;
            var dead = false;
            lock (slot.Gate)
            {
                if (slot.PingOutstanding && now - slot.PingSentAt > 10_000)
                    dead = true;
                else if (!slot.PingOutstanding && now - slot.LastPingAt >= 30_000)
                {
                    slot.PingOutstanding = true;
                    slot.PingSentAt = now;
                    slot.LastPingAt = now;
                    ping = true;
                }
            }

            if (dead)
            {
                Debug.WriteLine($"[ws] heartbeat timeout id={slot.Socket.ConnectionInfo.Id}");
                Drop(slot);
            }
            else if (ping)
            {
                Enqueue(slot, "{\"type\":\"ping\"}");
            }
        }
    }

    private void Drop(ClientSlot slot)
    {
        _clients.TryRemove(slot.Socket.ConnectionInfo.Id, out _);
        try { slot.Socket.Close(); }
        catch (Exception ex) { Debug.WriteLine($"[ws] drop failed: {ex.Message}"); }
    }

    private void Broadcast(string json)
    {
        foreach (var slot in _clients.Values)
        {
            if (!slot.Socket.IsAvailable)
            {
                Drop(slot);
                continue;
            }

            Enqueue(slot, json);
        }
    }

    private void Reply(ClientSlot? slot, string? id, string status, string? message)
    {
        if (slot is null)
        {
            Broadcast(Serialize(new { type = "response", status, message, id }));
            return;
        }

        if (status == "pong")
        {
            Enqueue(slot, Serialize(new
            {
                type = "pong",
                id,
                timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            }));
            return;
        }

        Enqueue(slot, Serialize(new { type = "response", status, message, id }));
    }

    private void Enqueue(ClientSlot slot, string json)
    {
        _ = SendQueuedAsync(slot, json);
    }

    private async Task SendQueuedAsync(ClientSlot slot, string json)
    {
        await slot.SendLock.WaitAsync();
        try
        {
            if (!slot.Socket.IsAvailable)
                return;
            await slot.Socket.Send(json);
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[ws] send failed: {ex.Message}");
            Drop(slot);
        }
        finally
        {
            slot.SendLock.Release();
        }
    }

    private bool TokenOk(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("token", out var property)
            || property.ValueKind != JsonValueKind.String)
            return false;

        var given = Encoding.UTF8.GetBytes(property.GetString() ?? "");
        return given.Length == _tokenBytes.Length
            && CryptographicOperations.FixedTimeEquals(given, _tokenBytes);
    }

    private static string? ReadId(JsonElement root)
    {
        if (root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty("id", out var property)
            && property.ValueKind == JsonValueKind.String)
            return property.GetString();
        return null;
    }

    private static string? ReadWebMessage(CoreWebView2WebMessageReceivedEventArgs e)
    {
        try { return e.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return e.WebMessageAsJson; }
    }

    private static bool TryAcceptPageMessage(string? json, out string outbound)
    {
        outbound = "";
        if (string.IsNullOrWhiteSpace(json) || json.Length > MaxInboundChars)
            return false;

        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("type", out var typeProperty)
                || typeProperty.ValueKind != JsonValueKind.String
                || string.IsNullOrWhiteSpace(typeProperty.GetString()))
                return false;
        }
        catch (JsonException)
        {
            return false;
        }

        outbound = json;
        return true;
    }

    private static bool IsThreadChanged(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json.Length > 200)
            return false;
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("type", out var type)
                && type.ValueKind == JsonValueKind.String
                && type.GetString() == "threadChanged";
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool IsStateMessage(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("type", out var typeProperty)
                && typeProperty.ValueKind == JsonValueKind.String
                && typeProperty.GetString() == "state";
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool StateShowsInbox(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.TryGetProperty("sender", out var sender)
                && sender.ValueKind == JsonValueKind.String
                && !string.IsNullOrWhiteSpace(sender.GetString()))
                return true;

            return root.TryGetProperty("conversations", out var conversations)
                && conversations.ValueKind == JsonValueKind.Array
                && conversations.GetArrayLength() > 0;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool IsTrustedMessengerOrigin(string? source)
    {
        if (!Uri.TryCreate(source, UriKind.Absolute, out var uri))
            return false;
        if (!uri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
            return false;

        return uri.Host.Equals("www.messenger.com", StringComparison.OrdinalIgnoreCase)
            || uri.Host.Equals("messenger.com", StringComparison.OrdinalIgnoreCase)
            || uri.Host.Equals("www.facebook.com", StringComparison.OrdinalIgnoreCase)
            || uri.Host.Equals("facebook.com", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsAllowedClientOrigin(string? origin)
    {
        if (string.IsNullOrWhiteSpace(origin) || origin == "null")
            return true;
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri))
            return false;
        if (uri.Scheme.Equals("file", StringComparison.OrdinalIgnoreCase))
            return true;
        if (uri.Scheme.Equals("http", StringComparison.OrdinalIgnoreCase)
            || uri.Scheme.Equals("https", StringComparison.OrdinalIgnoreCase))
        {
            return uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
                || uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || uri.Host.Equals("[::1]", StringComparison.OrdinalIgnoreCase);
        }

        return false;
    }

    private static string Serialize(object value) => JsonSerializer.Serialize(value, WireJson);

    private static string TrimForLog(string value) =>
        value.Length <= 500 ? value : value[..500] + "…";

    private sealed record PageCommand(
        string Type,
        string? Message = null,
        string? Thread = null,
        string? Id = null,
        bool List = false,
        string? TargetText = null,
        bool TargetMine = false,
        int TargetIndex = -1,
        string? Emoji = null,
        bool Power = false);

    private sealed class ClientSlot(IWebSocketConnection socket)
    {
        public IWebSocketConnection Socket { get; } = socket;
        public SemaphoreSlim SendLock { get; } = new(1, 1);
        public object Gate { get; } = new();
        public long LastPingAt { get; set; }
        public long PingSentAt { get; set; }
        public bool PingOutstanding { get; set; }
        public string? LastSendKey { get; set; }
        public long LastSendAt { get; set; }
        public bool LastSendSucceeded { get; set; }
        public bool SendInFlight { get; set; }
    }
}

internal sealed class CallWindow : Form
{
    private readonly string _script;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    private bool _closing;

    public CallWindow(string script)
    {
        _script = script;
        Text = "Messenger call";
        ShowInTaskbar = true;
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(960, 640);
        Controls.Add(_web);
    }

    public CoreWebView2? Core => _web.CoreWebView2;

    public void FocusPage()
    {
        try { _web.Focus(); }
        catch (Exception ex) { Debug.WriteLine($"[call] focus failed: {ex.Message}"); }
    }

    public void CloseQuietly()
    {
        if (IsDisposed)
            return;
        _closing = true;
        Close();
    }

    public async Task EnsureAsync(
        CoreWebView2Environment environment,
        EventHandler<CoreWebView2PermissionRequestedEventArgs> onPermission,
        EventHandler<CoreWebView2NewWindowRequestedEventArgs> onNewWindow)
    {
        await _web.EnsureCoreWebView2Async(environment);
        var core = _web.CoreWebView2;
        core.Settings.IsWebMessageEnabled = true;
        core.Settings.AreDefaultScriptDialogsEnabled = true;
        await core.AddScriptToExecuteOnDocumentCreatedAsync(_script);
        core.PermissionRequested += onPermission;
        core.NewWindowRequested += onNewWindow;
    }

    public void ShowForPermission()
    {
        Opacity = 1;
        ShowInTaskbar = true;
        if (WindowState == FormWindowState.Minimized)
            WindowState = FormWindowState.Normal;
        Show();
        Activate();
        FocusPage();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (_closing)
        {
            base.OnFormClosing(e);
            return;
        }

        e.Cancel = true;
        _closing = true;
        _ = EndAndCloseAsync();
    }

    private async Task EndAndCloseAsync()
    {
        try
        {
            var core = _web.CoreWebView2;
            if (core is not null)
            {
                var pending = core.ExecuteScriptAsync(
                    "window.__messengerBridge&&window.__messengerBridge.handleHostMessage({type:'endCall'})");
                var finished = await Task.WhenAny(pending, Task.Delay(700));
                if (ReferenceEquals(finished, pending))
                    await pending;
            }
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"[call] end failed: {ex.Message}");
        }

        Close();
    }
}

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        var loginMode = args.Any(arg => string.Equals(arg, "--login", StringComparison.OrdinalIgnoreCase));
        using var instance = new Mutex(false, @"Local\MessengerBridge");

        var ownsInstance = false;
        try
        {
            ownsInstance = instance.WaitOne(0, false);
        }
        catch (AbandonedMutexException)
        {
            ownsInstance = true;
            Debug.WriteLine("[bridge] the previous instance exited uncleanly. Continuing.");
        }

        if (!ownsInstance)
        {
            Debug.WriteLine("[bridge] another instance is already running.");
            return;
        }

        try
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Form1(loginMode));
        }
        finally
        {
            instance.ReleaseMutex();
        }
    }
}
