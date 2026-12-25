import { useId, type ReactNode } from "react";
import { engravingRig, type Layer } from "./engravingRig";
import { CROPS, plateSource } from "./engravingPlates";
import type { TargetPose } from "../drill/types";
import type { CameraView, Facing } from "../live/normalize";
import { retargetPose } from "../live/anatomy";
import { solveElbow } from "../drill/armGeometry";
import { targetPoseFor } from "../drill/posePresets";

type Point = [number, number];
function DrawingLayer({ layer }: { layer: Layer }) {
  const id = useId();
  const transform = `translate(${layer.origin.join(" ")}) rotate(${layer.angle*180/Math.PI}) scale(${layer.mirror ? -1 : 1} ${"invert" in layer && layer.invert ? -1 : 1})`;
  if (!("part" in layer)) {
    return <polygon transform={transform} points={layer.points.join(" ")} fill={layer.color}
      stroke="#342313" strokeWidth={layer.stroke} />;
  }
  const {part,x,y,width,height,clip} = layer;
  const revised = plateSource(part) === "engraving-torso-sleeves";
  return <g transform={transform}>
    {clip && <defs><clipPath id={id}><polygon points={clip.join(" ")} /></clipPath></defs>}
    <g clipPath={clip ? `url(#${id})` : undefined}>
      <g transform={layer.shear ? `matrix(1 ${layer.shear} 0 1 0 0)` : undefined}>
      <svg x={x} y={y} width={width} height={height}
        viewBox={CROPS[part].join(" ")} preserveAspectRatio="none" overflow="hidden">
        <image href={`${import.meta.env.BASE_URL}theme/${plateSource(part)}.png`}
          width={revised ? 1254 : 1024} height={revised ? 1254 : 1536} />
      </svg>
      </g>
    </g>
  </g>;
}

export function engravingProjection(horizontal: number, y: number, view: CameraView): Point {
  return [180 + horizontal * (view === "front" ? 90 : 80), 244 - y * 80];
}

// The training coordinates describe a centre-line, not the visible body surface.
// Retarget only this illustration: the camera analysis and pose data stay intact.
export function engravingJoints(pose: TargetPose, view: CameraView, facing: Facing): Record<string, Point> {
  const points: Record<string, Point> = {};
  const mirror = facing === "right" ? 1 : -1;
  // A fixed anatomical illustration rig follows the pose's joint directions.
  // Calibrated measurements belong to scoring, not to stretching painted limbs.
  const drawingPose = retargetPose(pose, {
    version: 1, updatedAt: "illustration", samples: 1,
    shoulderWidth: .6, hipWidth: .36,
    leftUpperArm: .525, rightUpperArm: .525, leftForearm: .4625, rightForearm: .4625,
    leftThigh: .83, rightThigh: .83, leftShin: .78, rightShin: .78,
    leftFoot: .2, rightFoot: .2,
  });
  for (const [name, p] of Object.entries(drawingPose.landmarks)) {
    points[name] = engravingProjection(view === "front" ? -p.z : p.x * mirror, p.y, view);
  }
  if (view === "front" && points.left_shoulder && points.right_shoulder) {
    const center = (points.left_shoulder[0] + points.right_shoulder[0]) / 2;
    const span = Math.abs(points.left_shoulder[0] - points.right_shoulder[0]);
    const scale = 54 / Math.max(span, 1);
    for (const p of Object.values(points)) p[0] = 180 + (p[0] - center) * scale;
    for (const side of ["left", "right"]) {
      const hip = points[`${side}_hip`];
      if (!hip) continue;
      const offset = 180 + (side === "left" ? 18 : -18) - hip[0];
      for (const joint of ["hip", "knee", "ankle", "heel", "foot_index"]) {
        if (points[`${side}_${joint}`]) points[`${side}_${joint}`][0] += offset;
      }
    }
  }
  for (const side of ["left", "right"]) {
    const direction = side === "left" ? 1 : -1;
    const shoulder = points[`${side}_shoulder`], hip = points[`${side}_hip`];
    if (shoulder) shoulder[1] += 12;
    if (view === "side") {
      if (shoulder) shoulder[0] -= direction * 10 * mirror;
      if (hip) hip[0] += direction * 10 * mirror;
      for (const name of ["knee", "ankle", "heel", "foot_index"]) {
        if (points[`${side}_${name}`]) points[`${side}_${name}`][0] += direction * 5 * mirror;
      }
    }
  }
  // This guard uses a spatial arm rig: forcing equal SCREEN lengths would
  // undo foreshortening and turn a folded elbow into an outward wing.
  if (pose.illustration === "right-shoulder-guard") {
    const reference = targetPoseFor("vom-tag")!;
    for (const side of ["left", "right"]) {
      const direction = side === "left" ? 1 : -1;
      const shoulder = { x: .02 - direction * .125, y: 1, z: -direction * .3, visibility: 1 };
      const wrist = reference.landmarks[`${side}_wrist`];
      const pole = { x: side === "left" ? .4 : .15, y: .3, z: side === "left" ? -.08 : .36, visibility: 1 };
      const elbow = solveElbow(shoulder, wrist, pole);
      for (const [name, p] of Object.entries({ shoulder, elbow, wrist })) {
        const projected = engravingProjection(view === "front" ? -p.z : p.x * mirror, p.y, view);
        points[`${side}_${name}`] = [projected[0], projected[1] + 12];
      }
    }
    return points;
  }
  // Solve a shared reachable grip first. Keep room for a natural elbow bend
  // instead of lengthening either arm to reach an impossible calibrated point.
  if (pose.sword && points.left_wrist && points.right_wrist) {
    let x = (points.left_wrist[0] + points.right_wrist[0]) / 2;
    let y = (points.left_wrist[1] + points.right_wrist[1]) / 2;
    for (let i = 0; i < 4; i++) for (const side of ["left", "right"]) {
      const shoulder = points[`${side}_shoulder`];
      if (!shoulder) continue;
      const dx = x - shoulder[0], dy = y - shoulder[1], distance = Math.hypot(dx, dy);
      if (distance > 69) { x = shoulder[0] + dx / distance * 69; y = shoulder[1] + dy / distance * 69; }
    }
    const dx = view === "front" ? -((pose.sword.tip.z ?? 0) - (pose.sword.grip.z ?? 0)) * 90 / 80
      : (pose.sword.tip.x - pose.sword.grip.x) * mirror;
    const dy = -(pose.sword.tip.y - pose.sword.grip.y);
    const length = Math.hypot(dx, dy) || 1;
    points.right_wrist = [x + dx / length * 5, y + dy / length * 5];
    points.left_wrist = [x - dx / length * 5, y - dy / length * 5];
  }
  for (const side of ["left", "right"]) {
    const direction = side === "left" ? 1 : -1;
    const shoulder = points[`${side}_shoulder`];
    const wrist = points[`${side}_wrist`];
    const elbow = points[`${side}_elbow`];
    if (shoulder && wrist && elbow) {
      // Preserve the target hand position, with a human upper-arm/forearm ratio.
      // Bend outwards in front view. In profile favour the lower solution so
    // the far forearm cannot emerge from the face or cross the neck.
      const dx = wrist[0] - shoulder[0], dy = wrist[1] - shoulder[1];
      const distance = Math.max(1, Math.hypot(dx, dy));
      const upper = 42, lower = 37;
      const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
      const height = Math.sqrt(Math.max(0, upper * upper - along * along));
      const bx = shoulder[0] + dx * along / distance, by = shoulder[1] + dy * along / distance;
      const candidates: Point[] = [
        [bx - dy * height / distance, by + dx * height / distance],
        [bx + dy * height / distance, by - dx * height / distance],
      ];
      points[`${side}_elbow`] = candidates.sort((a, b) => view === "front"
        ? direction * (b[0] - a[0])
        : b[1] - a[1])[0];
    }
  }
  return points;
}

export function EngravingFigure({ joints, view, facing, children }: {
  joints: Record<string, Point>; view: CameraView; facing: Facing; children?: ReactNode;
}) {
  const ls = joints.left_shoulder, rs = joints.right_shoulder;
  if (!ls || !rs || !joints.left_hip || !joints.right_hip) return null;
  // Checkpoint shoulders include the 12-unit offset to the visible sleeve.
  const pose = {...joints, left_shoulder:[ls[0],ls[1]-12] as Point, right_shoulder:[rs[0],rs[1]-12] as Point};
  const rig = engravingRig(pose,view,view === "side" && facing === "left",!!children,false);
  return <g className="engraved-figure">
    {rig.body.map((layer,i) => <DrawingLayer key={i} layer={layer} />)}
    {children}
    {rig.hands.map((layer,i) => <DrawingLayer key={i} layer={layer} />)}
  </g>;
}
