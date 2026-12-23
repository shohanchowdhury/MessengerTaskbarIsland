---
status: current
version: 18.29.62
---

# Notification sound

The sound is Messenger's own short message ding, saved as `messenger-alert.wav` under `%LOCALAPPDATA%\MessengerBridge`. It is not the Windows default notification sound.

[[MessengerBridge]] plays that wav when Messenger itself tries to play the message sound. A muted chat with the bell icon already stays silent in Messenger, so that play does not happen. The bridge plays one wav for that moment, including chats that are not pinned. Volume 0 is silent. The volume slider tells the bridge the level.

The island does not play a second sound for the same message. The sound test in quick settings still plays the saved wav through MCI. The mod plays that test with `mciSendStringW`. Do not redeclare that function. `mciapi.h` already declares it. The mod links `winmm`.

The island still decides what to show. See [[People list seen]], [[Call ended wording]], and [[Pinned chat]].

## Related

- [[Alerts map]]
- [[MessengerBridge]]
- [[Windhawk mod]]
- [[Reload and restart]]
