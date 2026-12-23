---
status: current
---

# Inbox state

A `state` snapshot lists conversations. Each row has sender, preview, thread href, time label, badge, unread, and mute.

- `thread` is `/t/{id}/` or `/e2ee/t/{id}/`.
- `sender` is the contact name, never the word You.
- A preview that starts with `You:` means you sent last.
- `time` is the row label, such as `Now` or `10:31 AM`. A new message can update the time even when the preview text stays the same.
- `unread` is Messenger's own unread mark: Mark as read, a numeric badge, or an accessible name that contains unread.

The inbox is virtualized. The bridge publishes the visible rows it already has. It does not scroll-harvest the list. Refresh is the command that rescans.

See [[People list seen]] for how the mod treats a row the user has already looked at.

## Related

- [[Socket protocol]]
- [[Alerts map]]
- [[Pinned chat]]
