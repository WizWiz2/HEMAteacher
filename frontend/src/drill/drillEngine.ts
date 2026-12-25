import { MAX_GAP_MS, motionPatternFor, stepContinuous } from "./continuousMotion";
import { matchCheckpoint } from "./checkpointMatcher";
import type { Drill, DrillRuntime } from "./types";

export type DrillEvent =
  | { type: "quality"; ok: boolean }
  | { type: "sample"; timeMs: number; features: Record<string, number> | null; enoughSamples: boolean; cameraView?: "side" | "front"; mode?: "motion" | "poses" }
  | { type: "retry" };

export function createDrillRuntime(): DrillRuntime {
  return { state: "calibrating", checkpointIndex: 0, validSince: null, match: null };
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
    return stepContinuous(runtime, drill.id, event.timeMs, event.features, event.enoughSamples, drill.checkpoints.length, event.cameraView === "front" ? "front" : "side");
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
  const moved = !strike || (hands && (!prev || Math.hypot(hands[0] - prev[0], hands[1] - prev[1]) >= .05));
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
  if (!matched.match.passed) {
    return { ...runtime, lastPoseMs: event.timeMs, match: matched.match, validSince: matched.state.validSince };
  }
  const startedAt = runtime.startedAt ?? event.timeMs;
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
    previousHands: strike ? hands : undefined,
    checkpointIndex: nextIndex,
    startedAt,
    validSince: null,
    match: null,
  };
}
