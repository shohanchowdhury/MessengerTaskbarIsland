---
status: current
---

# Reload and restart

- Mod change: bump `// @version` in `MessengerTaskbarIsland.updated.txt`, paste the whole file into Windhawk, and reload the mod. The bridge stays running.
- Bridge change: `dotnet build -c Release`, stop `MessengerBridge.exe`, start the Release exe. Windhawk does not need a reload unless the mod also changed.
- A bridge restart writes a new token. The mod refreshes the token when a command is rejected.

[[Current version]] `18.29.67` is a mod change. Paste and reload the mod. If the running bridge is still older than 18.29.66, rebuild and restart MessengerBridge too.

## Related

- [[MessengerBridge]]
- [[Windhawk mod]]
- [[Home]]
