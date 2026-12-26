import { MAX_GAP_MS, motionPatternFor, stepContinuous } from "./continuousMotion";
import { matchCheckpoint, checkpointConstraints } from "./checkpointMatcher";
import type { Drill, DrillRuntime } from "./types";

export type DrillEvent =
  | { type: "quality"; ok: boolean }
  | { type: "sample"; inspection?:import("../diagnostics/bridge").Inspection; timeMs: number; features: Record<string, number> | null; enoughSamples: boolean; cameraView?: "side" | "front"; mode?: "motion" | "poses" }
  | { type: "retry" };

export function createDrillRuntime(): DrillRuntime {
  return { state: "calibrating", checkpointIndex: 0, validSince: null, match: null };
}

// The hands can rotate around a stationary grip. Compare both wrists with
// the direction of the reference transition instead of testing only its centre.
function advancedWrists(drill: Drill, index: number, last: number[], now: number[]) {
  const before = drill.checkpoints[index-1].targetPose!.landmarks;
  const after = drill.checkpoints[index].targetPose!.landmarks;
  const delta = ["left_wrist", "right_wrist"].flatMap(k => [after[k].x-before[k].x, after[k].y-before[k].y]);
  const length = Math.hypot(...delta);
  const projection = delta.reduce((sum,d,i) => sum + d * (now[i]-last[i]), 0) / length;
  return projection >= Math.min(.14, Math.max(.055, .25*length));
}

export function stepDrill(runtime: DrillRuntime, drill: Drill, event: DrillEvent): DrillRuntime {
  if (event.type === "retry") {
    return { state: "ready", checkpointIndex: 0, validSince: null, match: null };
  }
  if (runtime.state === "calibrating") {
    if (event.type === "quality" && event.ok) {
      return { ...runtime, state: "ready", checkpointIndex: 0 };
    }
    return runtime;
  }
  if (runtime.state === "completed" || runtime.state === "failed" || event.type !== "sample") return runtime;
  if (motionPatternFor(drill.id) && event.mode !== "poses") {
    return stepContinuous(runtime, drill.id, event.timeMs, event.features, event.enoughSamples, drill.checkpoints.length, event.cameraView === "front" ? "front" : "side", drill.recognition,event.inspection);
  }
  const checkpoint = drill.checkpoints[runtime.checkpointIndex];
  if (!checkpoint) return runtime;
  if (runtime.lastPoseMs != null && event.timeMs <= runtime.lastPoseMs) return runtime;
  const gap = runtime.lastPoseMs != null && event.timeMs - runtime.lastPoseMs > MAX_GAP_MS;
  const strike = drill.category === "meisterhau";
  const x = event.features?.hand_center_x, y = event.features?.hand_center_y;
  const hands: [number, number] | undefined = x != null && y != null && Number.isFinite(x) && Number.isFinite(y)
    ? [x, y] : undefined;
  // Adjacent strike targets overlap by design. A held guard must not also
  // validate the chamber, extension and finish. Measure in torso lengths.
  const prev = runtime.previousHands;
  const wrists = strike && checkpoint.targetPose?.frame
    ? ["left_wrist_x","left_wrist_y","right_wrist_x","right_wrist_y"].map(k => event.features?.[k] ?? NaN) : undefined;
  // In profile the last two Zwerchhau frames have almost identical
  // wrists. If the passing step is already complete, control is a hold.
  const control = drill.id==="zwerchhau" && event.cameraView==="side" &&
    checkpoint.targetPose?.frame && runtime.checkpointIndex===drill.checkpoints.length-1 &&
    !!event.features && event.features.right_ankle_x-event.features.left_ankle_x >= .7 &&
    event.features.hand_center_y >= event.features.nose_y-.12 &&
    event.features.hand_center_x-(event.features.left_shoulder_x+event.features.right_shoulder_x)/2 > .49;
  const moved = control || !strike || (hands && (!prev || (wrists && runtime.previousWrists
    ? advancedWrists(drill, runtime.checkpointIndex, runtime.previousWrists, wrists)
    : Math.hypot(hands[0] - prev[0], hands[1] - prev[1]) >= .05)));
  const matched = matchCheckpoint(
    event.features,
    checkpoint,
    { validSince: gap ? null : runtime.validSince },
    event.timeMs,
    event.enoughSamples && !!moved,
  );
  if (strike && matched.match.features.hand_center_y?.passed === false) {
    matched.match.passed = false;
    matched.state.validSince = null;
  }
  if (event.inspection) {
    const match=matched.match;
    const heldMs=matched.state.validSince==null ? 0 : event.timeMs-matched.state.validSince;
    const threshold=checkpoint.passThreshold??.70;
    const missing=checkpoint.requiredFeatures?.filter(k=>!match.features[k]?.passed)??[];
    event.inspection.pose={title:checkpoint.title,threshold,holdMs:checkpoint.holdMs,heldMs,
      constraints:checkpointConstraints(checkpoint),missing,match,moved:!!moved,gap,enough:event.enoughSamples};
    event.inspection.why=event.inspection.nearerGuard===false ? "Кисти ближе к завершению, чем к стойке" :
      !event.enoughSamples ? "Мало достоверных кадров" : !moved ? "Нет перехода от предыдущей позы" :
      match.passed ? "Поза зачтена" : missing.length ? "Вне допуска · "+missing.join(", ") :
      strike && match.features.hand_center_y?.passed===false ? "Высота кистей вне допуска" :
      match.passScore<threshold ? "Оценка ниже порога" : "Удерживай позу";
  }
  if (!matched.match.passed) {
    return { ...runtime, waitingForChange: Boolean(prev && hands && !moved && event.enoughSamples), lastPoseMs: event.timeMs, match: matched.match, validSince: matched.state.validSince };
  }
  const startedAt = runtime.startedAt ?? (checkpoint.targetPose?.frame ? matched.state.validSince : null) ?? event.timeMs;
  const nextIndex = runtime.checkpointIndex + 1;
  if (nextIndex >= drill.checkpoints.length) {
    return {
      state: "completed",
      checkpointIndex: runtime.checkpointIndex,
      startedAt,
      finishedAt: event.timeMs,
      validSince: null,
      match: matched.match,
    };
  }
  return {
    state: "running",
    lastPoseMs: event.timeMs,
    previousWrists: wrists,
    previousHands: strike ? hands : undefined,
    checkpointIndex: nextIndex,
    startedAt,
    validSince: null,
    match: null,
  };
}
