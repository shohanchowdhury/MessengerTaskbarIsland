---
status: current
---

# Reload and restart

- Mod change: bump `// @version` in `MessengerTaskbarIsland.updated.txt`, paste the whole file into Windhawk, and reload the mod. The bridge stays running.
- Bridge change: `dotnet build -c Release`, stop `MessengerBridge.exe`, start the Release exe. Windhawk does not need a reload unless the mod also changed.
- A bridge restart writes a new token. The mod refreshes the token when a command is rejected.

[[Current version]] `18.29.63` changes both the mod and the bridge. Paste and reload the mod, then rebuild and restart MessengerBridge.

## Related

- [[MessengerBridge]]
- [[Windhawk mod]]
- [[Home]]
