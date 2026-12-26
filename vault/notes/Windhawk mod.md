---
status: current
file: MessengerTaskbarIsland.updated.txt
---

# Windhawk mod

One file, `MessengerTaskbarIsland.updated.txt`, injected into `explorer.exe`. It connects to [[MessengerBridge]], draws the island, and hosts the hub: people list, open chat, quick settings.

It must not load Messenger, scrape the DOM, or host WebView2.

Paste the whole file into Windhawk and reload after the version changes. See [[Current version]] and [[Reload and restart]].

Each taskbar island keeps its own side and nudge. The saved key is the monitor device, not `\\.\DISPLAY1`, so two monitors keep their placements after a restart.

## Related

- [[Mod map]]
- [[Pinned chat]]
- [[People list seen]]
