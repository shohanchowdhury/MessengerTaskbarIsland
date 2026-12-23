---
tags:
  - moc
---

# Architecture

Two processes. Messenger stays in one signed-in page. The taskbar only draws and sends commands.

- [[MessengerBridge]] loads messenger.com in its own window, scrapes the inbox, and serves `ws://127.0.0.1:8765`.
- [[Windhawk mod]] runs inside `explorer.exe`. It draws the island and the hub. It does not host WebView2 and it does not scrape Messenger.
- [[Socket protocol]] is the contract between them.
- [[Account safety ceiling]] limits what the bridge may do on the page.

If Facebook changes the page, [[MessengerBridge]] changes. The mod keeps speaking the same JSON.

## Related

- [[Home]]
- [[Reload and restart]]
- [[Inbox state]]
