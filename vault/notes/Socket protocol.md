---
status: current
---

# Socket protocol

`ws://127.0.0.1:8765`. Loopback only. Each message is one JSON object with a string `type`. Names are camelCase. Unknown fields are ignored.

Every command from the mod, including `pong`, carries the token from `token.txt`. `hello` and `state` from the bridge do not.

The bridge pings about every 30 seconds. The mod answers `pong` within 10 seconds. The mod does not answer that ping with a second ping.

## Bridge to mod

- `hello` on connect, then the last `state` if one exists
- `state` when the inbox changes
- `history` for rolling preview lines
- `thread` for the open chat transcript, including `sending` while Messenger still shows Sending
- `response` for a command result, matched by `id`
- `incomingCall` and `callStatus`

## Mod to bridge

- `getState`, `send`, `getThreadHistory`, `holdThread`, `releaseThread`
- `focusThread`, `powerSaver`, `markThreadRead`
- `playAlert`, `alertVolume`, `show`, `openBridge`, `hide`

The page tells the bridge `messengerAlert` when Messenger tries to play its message sound. The bridge plays the wav and does not forward that message to the mod. `state` is sent before `history`.
- `startVoiceCall`, `startVideoCall`, `acceptCall`, `declineCall`, `endCall`

`send` needs an `id`. A partial contact name is rejected. Prefer `conversations[].thread`.

The older handoff in [[Source notes]] has the field tables. When that file and the code disagree, the code wins.

## Related

- [[MessengerBridge]]
- [[Windhawk mod]]
- [[Inbox state]]
