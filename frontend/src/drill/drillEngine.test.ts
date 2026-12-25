import { describe, expect, it } from "vitest";
import { loadDrills } from "../../test-fixtures/loadFixture.mjs";
import { liveFeatures } from "../live/features";
import { targetPoseFor } from "./posePresets";
import { adaptDrillForCameraView } from "./cameraView";
import { createDrillRuntime, stepDrill } from "./drillEngine";
import type { Checkpoint, Drill } from "./types";

function drillWith(count: number): Drill {
  const checkpoints: Checkpoint[] = Array.from({ length: count }, (_, index) => ({
    id: `cp-${index}`,
    title: `Точка ${index + 1}`,
    holdMs: 100,
    constraints: { foot_distance: { target: 1, tolerance: 0.2 } },
  }));
  return {
    id: "synthetic",
    name: "Synthetic",
    description: "",
    cameraView: "side",
    checkpoints,
  };
}

const good = { type: "sample" as const, features: { foot_distance: 1 }, enoughSamples: true };

describe("drill state machine", () => {
  it.each([2, 5, 7])("runs %i checkpoints without a fixed count", (count) => {
    const drill = drillWith(count);
    let runtime = createDrillRuntime();
    expect(runtime.state).toBe("calibrating");
    runtime = stepDrill(runtime, drill, { type: "quality", ok: true });
    expect(runtime.state).toBe("ready");
    expect(runtime.startedAt).toBeUndefined();

    runtime = stepDrill(runtime, drill, { ...good, timeMs: 0 });
    expect(runtime.state).toBe("ready");

    let time = 0;
    for (let index = 0; index < count; index += 1) {
      time += 100;
      runtime = stepDrill(runtime, drill, { ...good, timeMs: time });
      if (index < count - 1) {
        expect(runtime.state).toBe("running");
        expect(runtime.checkpointIndex).toBe(index + 1);
        time += 1;
        runtime = stepDrill(runtime, drill, { ...good, timeMs: time });
        expect(runtime.match?.passed).toBe(false);
      }
    }
    expect(runtime.state).toBe("completed");
    expect(runtime.startedAt).toBe(100);
    expect(runtime.finishedAt).toBe(time);
    runtime = stepDrill(runtime, drill, { type: "retry" });
    expect(runtime.state).toBe("ready");
    expect(runtime.checkpointIndex).toBe(0);
    expect(runtime.startedAt).toBeUndefined();
  });
});

describe("strike pose mode", () => {
  for (const view of ["side", "front"] as const) {
    for (const base of loadDrills().filter(d => d.category === "meisterhau")) {
      it(view + " " + base.id + " requires a new pose for every phase", () => {
        const drill = adaptDrillForCameraView(base, view)!;
        let runtime = stepDrill(createDrillRuntime(), drill, {type: "quality", ok: true});
        let timeMs = 0;
        for (const [i, cp] of drill.checkpoints.entries()) {
          const features = liveFeatures(targetPoseFor(cp.targetPoseId)!.landmarks, 0);
          for (let n = 0; n < 40; n++) {
            timeMs += 50;
            runtime = stepDrill(runtime, drill, {type: "sample", timeMs, cameraView: view, mode: "poses", features, enoughSamples: true});
          }
          const last = i === drill.checkpoints.length - 1;
          expect(runtime.checkpointIndex, cp.id).toBe(last ? i : i + 1);
          expect(runtime.state, cp.id).toBe(last ? "completed" : "running");
        }
      });
    }
  }
  it("does not count a camera interruption as holding the target", () => {
    const drill = drillWith(2);
    let state = stepDrill(createDrillRuntime(), drill, {type: "quality", ok: true});
    for (const timeMs of [0, 500, 500, 490]) state = stepDrill(state, drill, {...good, timeMs});
    expect(state.checkpointIndex).toBe(0);
    expect(state.validSince).toBe(500);
  });
});
