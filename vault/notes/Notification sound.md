---
status: current
---

# Notification sound

The sound is Messenger's own short message ding, saved as `messenger-alert.wav` under `%LOCALAPPDATA%\MessengerBridge`. It is not the Windows default notification sound.

Sound plays for a real new incoming message. It does not replay for a clock tick, a blank preview, or an inbox redraw. The volume slider controls it. Volume 0 is silent. The sound test in quick settings plays the saved wav through MCI at that volume.

The mod plays the file with `mciSendStringW`. Do not redeclare that function. `mciapi.h` already declares it. The mod links `winmm`.

See [[People list seen]] and [[Call ended wording]] for the cases that must stay quiet.

## Related

- [[Alerts map]]
- [[Windhawk mod]]
- [[Reload and restart]]
