import { referenceModel } from "./referenceModel";
import { poseAt, referenceKey, type Point, type ReferenceSet } from "../follow/reference";
import type { CameraView } from "../live/normalize";
import type { Checkpoint, Drill, TargetPose } from "./types";

// Fractions of the outbound cut, before the hold and recovery. The weapon
// travels at different rates across these cuts. Use the same instant for
// both cameras, including the corrected elbow and blade tracks.
export const beats: Record<string, number[]> = {
  zornhau: [0, .34, .64, 1],
  krumphau: [0, .29, .73, 1],
  zwerchhau: [0, .28, .66, 1],
  schielhau: [0, .32, .72, 1],
  scheitelhau: [0, .48, 1],
};

function frameTarget(set: ReferenceSet, drill: string, view: CameraView, beat: number): TargetPose {
  const clip = set.clips[referenceKey(view, drill)];
  const [start, finish] = clip.moveMs;
  const frame = poseAt(set, clip, start + beat * (finish - start));
  const center = (joint: string) => frame["left_"+joint].map((v,i) => (v + frame["right_"+joint][i])/2);
  const [x,y] = center("hip"), [sx,sy] = center("shoulder");
  const unit = Math.hypot(sx-x, sy-y);
  // Live pose matching uses hip-relative coordinates, torso units and y up.
  // These frames are already projected. Never substitute depth for front x.
  const point = ([u,v]: Point) => ({x:(u-x)/unit, y:(y-v)/unit, z:0, visibility:1});
  return {
    frame,
    landmarks: Object.fromEntries(set.joints.map(name => [name, point(frame[name])])),
    sword: { grip: point(frame.sword_grip), tip: point(frame.sword_tip) },
  };
}

export function withReferencePhases(drill: Drill, set: ReferenceSet, view: CameraView): Drill {
  const strike = drill.category === "meisterhau";
  const phases = beats[drill.id];
  if (strike && phases?.length !== drill.checkpoints.length) throw Error("Не удалось сопоставить фазы удара");
  const checkpoints = drill.checkpoints.map((cp, index) => {
    if (!strike && cp.id !== "vom-tag") return cp;
    const targetPose = frameTarget(set, strike ? drill.id : "zornhau", view, strike ? phases[index] : 0);
    const requiredFeatures = new Set(cp.requiredFeatures);
    requiredFeatures.add("hand_center_y");
    requiredFeatures.add("hand_center_x");
    return {
      ...cp, targetPose, requiredFeatures: [...requiredFeatures],
      // Short transitions in the video are deliberate stops in the lesson.
      holdMs: Math.max(350, cp.holdMs),
      featureTolerances: {...cp.featureTolerances, hand_center_x: view === "front" ? .38 : index === 0 ? .48 : .42},
    };
  });
  return {...drill, checkpoints, recognition: strike ? referenceModel(set,view) : undefined};
}

export function isolatePose(drill: Drill, index: number): Drill {
  const cp = drill.checkpoints[index];
  if (cp.targetPoseId !== "vom-tag" && cp.id !== "guard" && cp.id !== "vom-tag") return {...drill, checkpoints:[cp]};
  // A standalone shoulder guard only needs the upper body. Exclude leg
  // metrics from the denominator as well as from the framing requirements.
  const featureTolerances = {...cp.featureTolerances};
  delete featureTolerances.foot_distance;
  delete featureTolerances.pelvis_height;
  return {...drill, trackingMode:"upper_body", checkpoints:[{...cp, featureTolerances}]};
}

export const holdText = (cp: Checkpoint) => (cp.holdMs / 1000).toLocaleString("ru-RU", {maximumFractionDigits:3}) + " с";
