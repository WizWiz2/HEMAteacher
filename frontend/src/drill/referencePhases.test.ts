import { describe, expect, it } from "vitest";
import { loadDrills } from "../../test-fixtures/loadFixture.mjs";
import { withReferenceWeapons, type ReferenceSet } from "../follow/reference";
import clips from "../follow/referenceClips.json";
import { projectTargetGhost } from "../live/targetGhost";
import { liveFeatures } from "../live/features";
import { CalibrationGate } from "../live/calibrationGate";
import { LiveSampleProcessor } from "../live/sampleProcessor";
import { adaptDrillForCameraView } from "./cameraView";
import { createDrillRuntime, stepDrill } from "./drillEngine";
import { isolatePose, withReferencePhases } from "./referencePhases";

const refs = withReferenceWeapons(clips as unknown as ReferenceSet);
const cuts = loadDrills().filter(d => d.category === "meisterhau");
const ready = { type:"quality" as const, ok:true };

for (const view of ["front", "side"] as const) describe(view, () => {
  const lessons = cuts.map(d => withReferencePhases(adaptDrillForCameraView(d, view)!, refs, view));
  for (const drill of lessons) it(drill.id + " counts a held frame exactly once per phase", () => {
    let state = stepDrill(createDrillRuntime(), drill, ready);
    let timeMs = 0;
    drill.checkpoints.forEach((cp,i) => {
      const features = liveFeatures(cp.targetPose!.landmarks,0);
      expect(cp.targetPose!.frame!.sword_tip.every(Number.isFinite)).toBe(true);
      for (let n=0;n<24;n++) {
        state = stepDrill(state, drill, {type:"sample",mode:"poses",timeMs,features,enoughSamples:true});
        if (i===0 && timeMs<350) expect(state.checkpointIndex).toBe(0);
        timeMs += 50;
      }
      expect(state.state,cp.title).toBe(i===drill.checkpoints.length-1 ? "completed" : "running");
      expect(state.checkpointIndex,cp.title).toBe(Math.min(i+1,drill.checkpoints.length-1));
    });
  });

  const solo = isolatePose(lessons.find(d => d.id === "zornhau")!,0);
  const pose = solo.checkpoints[0].targetPose!.landmarks;
  it("aligns the guard overlay and blade with the same camera projection as the still", () => {
    const guards = loadDrills().find(d => d.id === "guards-basic")!;
    const target = withReferencePhases(guards,refs,view).checkpoints[0].targetPose!;
    expect(target.frame).toEqual(solo.checkpoints[0].targetPose!.frame);
    const pelvis = {x:.5,y:.5,z:0,visibility:1};
    const ghost = projectTargetGhost({timestampMs:0,width:800,height:600,landmarks:{left_hip:pelvis,right_hip:pelvis}},
      target,"right",100,{x:0,y:0,w:800,h:600},view)!;
    expect(ghost.points.right_wrist[0]).toBeCloseTo(400+100*pose.right_wrist.x);
    expect(ghost.sword?.tip[1]).toBeCloseTo(300-100*target.sword!.tip.y);
  });
  for (const facing of view === "side" ? ["left","right"] as const : ["right"] as const) {
    it("calibrates and accepts Vom Tag without legs facing "+facing, () => {
      const processor = new LiveSampleProcessor(), gate = new CalibrationGate();
      const landmarks = Object.fromEntries(Object.entries(pose)
        .filter(([key]) => !/knee|foot|ankle/.test(key))
        .map(([k,p]) => [k,{...p,x:.5+p.x*(facing==="left"?-.28:.28),y:.76-p.y*.28}]));
      let state = createDrillRuntime();
      for (let timestampMs=0; timestampMs<=1800; timestampMs+=50) {
        const frame = processor.process({width:1000,height:1000,timestampMs,landmarks}, facing,"upper_body",view,100,true);
        if (gate.push(frame,"upper_body")) state = stepDrill(state,solo,ready);
        state = stepDrill(state,solo,{type:"sample",mode:"poses",timeMs:timestampMs,features:frame.smoothed,enoughSamples:frame.enough});
      }
      expect(state.state).toBe("completed");
      const hidden = {...landmarks};
      delete hidden.left_wrist;
      expect(processor.process({width:1000,height:1000,timestampMs:1850,landmarks:hidden},facing,"upper_body",view,100,true).enough).toBe(false);
    });
  }
  it("rejects hands away from the guard even when the arms are bent correctly", () => {
    let state = stepDrill(createDrillRuntime(), solo, ready);
    const features = liveFeatures(pose,0);
    features.hand_center_x! += .8;
    for(let timeMs=0;timeMs<=1500;timeMs+=50)
      state = stepDrill(state,solo,{type:"sample",mode:"poses",timeMs,features,enoughSamples:true});
    expect(state.validSince).toBeNull();
    expect(state.state).toBe("ready");
  });
});
