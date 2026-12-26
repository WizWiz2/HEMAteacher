# Local camera diagnostics

Open `/?diagnostics=1#/drills/zornhau` and choose the private key file in the lower right. Arm the next camera session or start recording on an already running camera. The red indicator shows elapsed time and the number of analyzed frames. Stop, save the ZIP and extract all files together. Use the same browser to open `review.html`. Select an event or step through observations. Video is the original unmirrored camera stream, without microphone audio.

The panel lives outside lesson routes so the result survives a switch to the summary. Closing or changing cameras, hiding the page, 120 seconds, 4,800 frames or about 40 MiB of encoded video ends capture. Pausing the lesson keeps recording while visible. Reloading discards the in-memory key grant and any unsaved recording. No upload or persistent capture history. Treat the exported ZIP as sensitive. Keep recordings and the key out of source control.

## Reading trace.json

- Schema `hema-camera-v1`. Frame `t` is the pose input time in milliseconds from the call to MediaRecorder.start. `receivedMs` includes detection and analysis. `gapMs` measures intervals between observations. Camera and encoder latency can shift alignment. Set the viewer offset for visual comparison. A gap in observations does not imply a stationary hold.
- Subtract `originMs` from absolute engine timestamps, including `sample.timeMs`. Each sample includes raw landmarks and visibility, normalized and smoothed features, framing and usability. Missing numeric values can appear as null.
- `info` contains the active task, stage and reason. For guided lessons inspect `expected` before processing and `shown`, `next`, `nextPhase` after. `pose` contains constraints, required misses, hold times and match scores. Motion gates appear in `start`, `onset` and `segment`. For classifier calls inspect `distances`, margin, path ratio and `decision`. A tentative split can be rejected before a subsequent result. The lesson outcome is in `motion.outcome`.
- Follow mode reports counter phase, returns and detected repetitions. Meyer reports the requested sector, direction vector and result. These modes do not use the lesson classifier.

## Access

The static frontend compares a SHA-256 fingerprint locally. It gates normal UI use only. A modified client can bypass the check. Do not use this as authorization for shared data or server operations. For rotation generate a private text file outside the checkout containing the prefix hema-v1- followed by 32 random bytes encoded as 64 lowercase hex digits. Replace only the fingerprint of that trimmed UTF-8 string in src/diagnostics/access.ts and redeploy. Close previously unlocked tabs.
