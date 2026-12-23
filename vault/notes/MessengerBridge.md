---
status: current
file: Form1.cs
---

# MessengerBridge

Hidden .NET 8 WinForms app. WebView2 keeps the Messenger login. Fleck publishes the inbox on loopback.

- Profile: `%LOCALAPPDATA%\MessengerBridge\MessengerBridge_Profile`
- Token: `%LOCALAPPDATA%\MessengerBridge\token.txt`, new GUID each launch, current user only
- Socket: `ws://127.0.0.1:8765`
- `--login` is the visible sign-in window. Later launches stay hidden.
- A second launch exits if one instance is already running.

The page script is `bridge.js`. The host is `Form1.cs`. See [[Bridge map]].

Rebuild and restart when the bridge changes. See [[Reload and restart]].

## Related

- [[Architecture]]
- [[Socket protocol]]
- [[Account safety ceiling]]
