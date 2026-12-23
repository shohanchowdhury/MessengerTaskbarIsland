---
tags:
  - moc
---

# Bridge map

[[MessengerBridge]] is the hidden WinForms app.

- [[Socket protocol]] — hello, state, send, history, calls
- [[Inbox state]] — what a conversation row means
- [[Reply and react]] — send, reply, and reactions stay on the open chat
- [[Calls]] — incoming strip, and call buttons on the open chat
- [[Account safety ceiling]]
- [[Reload and restart]]

Source files:

- `Form1.cs` — window, WebView2, socket, sound file
- `bridge.js` — page scraper and clicks
- `test/readRow.test.js` — scraper tests

## Related

- [[Architecture]]
- [[Mod map]]
