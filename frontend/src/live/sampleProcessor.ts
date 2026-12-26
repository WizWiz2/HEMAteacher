import { assessFraming } from './framing';
import { liveFeatures, poseUsable } from './features';
import { normalizePose, torsoPixels, TorsoScale, type Facing, type CameraView } from './normalize';
import { smoothFeatures, trimHistory, type TimedSample } from './smoothing';
import type { RawPose } from './landmarks';
import type { TrackingMode } from '../drill/types';

/** Front view: torso-size change (log) per unit of root_x; a 0.6 m step at ~3 m changes it by ~0.2. */
export const FRONT_APPROACH = 2;

/** Stateful preprocessing shared by live camera, replay and batch video tests. */
export class LiveSampleProcessor {
  readonly scale = new TorsoScale();
  private history: TimedSample[] = [];
  process(raw: RawPose, facing: Facing, trackingMode: TrackingMode, cameraView: CameraView, smoothingMs = 100, projected = false) {
    const size = this.scale.push(torsoPixels(raw));
    const normalized = size ? normalizePose(raw, facing, size, .42, cameraView) : null;
    // Compare projected reference frames and detections in the same plane.
    // Keep 3D landmarks for calibration and all original motion models.
    const points = normalized?.landmarks;
    const flat = projected && cameraView === "side" && points
      ? Object.fromEntries(Object.entries(points).map(([k,p]) => [k,{...p,z:0}])) : points;
    const features = flat ? liveFeatures(flat) : null;
    if (features && size) features.torso_px = size;
    if (features && size && cameraView === "front") {
      // Front camera: walking toward the camera makes the body larger in the image. root_x is the fore/aft proxy
      // FRONT_APPROACH * ln(current torso length in pixels) (only its change during an attempt is used).
      const now = torsoPixels(raw, .42);
      if (now) features.root_x = FRONT_APPROACH * Math.log(now);
    } else if (features && size && raw.landmarks.left_hip?.visibility >= .42 && raw.landmarks.right_hip?.visibility >= .42)
      features.root_x = (raw.landmarks.left_hip.x + raw.landmarks.right_hip.x) * .5 * raw.width / size * (facing === "right" ? 1 : -1);
    this.history = trimHistory([...this.history, {timeMs: raw.timestampMs, features}], raw.timestampMs);
    // At 10–15 fps a fixed 80 ms window never contains three samples.
    // Allow the last three frames but never bridge a tracking interruption.
    const span = raw.timestampMs - (this.history.at(-3)?.timeMs ?? raw.timestampMs);
    const windowMs = Math.max(smoothingMs, Math.min(250, span));
    const smoothed = smoothFeatures(this.history, raw.timestampMs, windowMs, 3, trackingMode);
    const framing = assessFraming(raw, trackingMode);
    const motionFraming = assessFraming(raw, trackingMode, true);
    return {cameraView, timeMs: raw.timestampMs, raw, normalized, features, smoothed: smoothed.features,
      enough: smoothed.enough && framing.ready && poseUsable(features, trackingMode), usable: poseUsable(features, trackingMode) && framing.ready, motionUsable: poseUsable(features, trackingMode) && motionFraming.ready, framing, motionFraming, weapon: null};
  }
}
