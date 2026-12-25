import type { Part } from "./engravingPlates";
import type { CameraView } from "../live/normalize";

type Point = [number, number];
type Transform = { origin: Point; angle: number; mirror: boolean };
export type Plate = Transform & {
  part: Part;
  x: number;
  y: number;
  width: number;
  height: number;
  clip?: Point[];
  invert?: boolean;
  shear?: number;
};
export type Ink = Transform & { points: Point[]; color: string; stroke: number };
export type Layer = Plate | Ink;
const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const span = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const direction = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);

// Actual pivots in each plate, as fractions of its crop. The painted bones
// aren't vertical: the knee band, cuffs and shoulder seam are off centre.
const pivots = {
  upperArm: [0.427, 0.23, 0.51, 0.96],
  forearm: [0.37, 0.09, 0.655, 0.934],
  thigh: [0.525, 0.104, 0.61, 0.95],
  calf: [0.52, 0.086, 0.515, 0.92],
};

export function engravingRig(
  p: Record<string, Point>,
  view: CameraView,
  flip: boolean,
  armed: boolean,
  motion: boolean,
) {
  const front = view === "front";
  const shoulder = mid(p.left_shoulder, p.right_shoulder),
    hip = mid(p.left_hip, p.right_hip);
  const unit = span(shoulder, hip);
  const body: Layer[] = [],
    hands: Plate[] = [];
  const lean = direction(shoulder, hip) - Math.PI / 2;
  const frame = { origin: shoulder, angle: lean, mirror: flip };
  const local = (x: number, y: number): Point => [
    shoulder[0] + unit * (x * Math.cos(lean) - y * Math.sin(lean)),
    shoulder[1] + unit * (x * Math.sin(lean) + y * Math.cos(lean)),
  ];
  const frontSign = flip ? -1 : 1;
  function segment(part: keyof typeof pivots, a: Point, b: Point, size: number, mirror: boolean) {
    const [x1, y1, x2, y2] = pivots[part];
    const width = size * unit;
    const dx = (x2 - x1) * width * (mirror ? -1 : 1);
    const length = Math.max(span(a, b), width * (part === "upperArm" ? 0.78 : 0.58));
    const dy = Math.sqrt(length * length - dx * dx);
    const height = dy / (y2 - y1);
    const angle = direction(a, b) - Math.atan2(dy, dx);
    // When looking down a bone use the midpoint to keep both ends overlapped.
    body.push({
      part,
      origin: mid(a, b),
      angle,
      mirror,
      width,
      height,
      x: (-(x1 + x2) * width) / 2,
      y: (-(y1 + y2) * height) / 2,
    });
  }

  function leg(side: string, sign: number) {
    const root = p[side + "_hip"],
      knee = p[side + "_knee"],
      ankle = p[side + "_ankle"];
    if (!root || !knee || !ankle) return;
    const out = front ? sign : frontSign;
    const toe = p[side + "_foot_index"];
    // Perspective shortens the rear leg. Spread the shortening across both
    // bones and keep the knee tracking the foot in the frontal projection.
    const centre = mid(root, ankle);
    const pivot: Point =
      front && motion
        ? [centre[0] + (knee[0] - centre[0]) * 0.48, centre[1] + (knee[1] - centre[1]) * 0.55]
        : knee;
    segment("thigh", root, pivot, 0.465, out < 0);
    segment("calf", pivot, ankle, 0.278, out < 0);
    const toeX = toe ? ((toe[0] - ankle[0]) * out) / unit : 0.4;
    const width = unit * (front ? 0.31 + 0.32 * Math.min(0.4, Math.max(0, toeX)) : 0.53);
    const pitch =
      !front && toe && toeX > 0.12
        ? out * Math.max(-0.22, Math.min(0.32, (Math.atan2(toe[1] - ankle[1], toeX * unit) - 0.38) * 0.61))
        : 0;
    body.push({
      part: "shoe",
      origin: ankle,
      angle: pitch,
      mirror: out < 0,
      width,
      height: 0.244 * unit,
      x: -0.231 * width,
      y: -0.046 * unit,
    });
  }

  function arm(side: string, sign: number) {
    let elbow = p[side + "_elbow"];
    const wrist = p[side + "_wrist"];
    if (!elbow || !wrist) return;
    const lift = Math.min(1, Math.max(0, 0.65 - (elbow[1] - shoulder[1]) / unit) * 1.8);
    const socket = front
      ? local(sign * 0.398, 0.127 + 0.1 * lift)
      : local(frontSign * (sign > 0 ? 0.065 : -0.15), 0.24);
    // In profile the near shoulder is projected behind its position on the
    // recorded skeleton. Distribute the extra reach between the two sleeves.
    if (!front && motion) {
      const upper = span(socket, elbow);
      const fraction = (Math.max(0, upper - 0.545 * unit) / Math.max(upper, 1)) * 0.77;
      elbow = [elbow[0] + (socket[0] - elbow[0]) * fraction, elbow[1] + (socket[1] - elbow[1]) * fraction];
    }
    const angle = direction(elbow, wrist);
    const reach = armed ? Math.min(0.102 * unit, span(elbow, wrist) * 0.43) : 0;
    const cuff: Point = [wrist[0] - reach * Math.cos(angle), wrist[1] - reach * Math.sin(angle)];
    const mirror = front ? sign < 0 : flip;
    // The opening belongs to the doublet. Keep a fixed gathered sleeve
    // inside it as the upper arm rotates, even when it points up at the viewer.
    if (!front && sign < 0) {
      const w = 0.336 * unit,
        h = 0.35 * unit;
      const centre = local(frontSign * -0.17, 0.226);
      body.push({
        part: "upperArm",
        origin: centre,
        angle: lean,
        mirror,
        x: -w * 0.5,
        y: -h * 0.5,
        width: w,
        height: h,
      });
    }
    segment("upperArm", socket, elbow, front ? 0.382 : 0.409, mirror);
    segment("forearm", elbow, cuff, 0.224, mirror);
    const width = unit * (armed ? 0.246 : 0.232);
    const hilt = armed ? direction(p.left_wrist, p.right_wrist) : 0;
    // The wrist landmarks on armed clips are the centres of the closed fists.
    // On unarmed clips the same landmarks are where skin meets the cuff.
    hands.push({
      part: "hand",
      origin: wrist,
      angle,
      mirror: false,
      x: -(armed ? 0.62 : 0.19) * width,
      y: -0.091 * unit,
      width,
      height: 0.182 * unit,
      invert: armed ? Math.sin(hilt - angle) > 0 : front ? sign > 0 : flip,
    });
  }

  function portrait() {
    body.push({
      ...frame,
      part: front ? "front" : "side",
      x: (front ? -0.49 : -0.35) * unit,
      y: -0.22 * unit,
      width: (front ? 0.98 : 0.7) * unit,
      height: 1.43 * unit,
    });
    // Join the nape to the inside rim of the doublet. The head atlas has
    // its own ruff, so trim along the jaw and leave the doublet's ruff visible.
    const neckX = front ? 0 : -0.031;
    const xy = (x: number, y: number): Point => [(neckX + x) * unit, y * unit];
    const rim = front
      ? [xy(0.102, -0.107), xy(0.051, -0.09), xy(0, -0.08), xy(-0.05, -0.09), xy(-0.111, -0.11)]
      : [xy(0.102, -0.094), xy(0.05, -0.103), xy(-0.052, -0.137), xy(-0.11, -0.157)];
    const outline = [xy(-0.106, -0.301), xy(0.105, -0.301), ...rim];
    body.push({ ...frame, points: outline, color: "#f3dab6", stroke: 0.009 * unit });
    // Extend just the copperplate shading under the chin into the opening.
    // The source ruff runs diagonally; straighten this patch, not the face.
    const shear = front ? -0.8 : -0.59;
    const x0 = neckX - 0.107;
    body.push({
      ...frame,
      part: "neck",
      clip: outline,
      shear,
      x: x0 * unit,
      y: ((front ? -0.296 : -0.339) - x0 * shear) * unit,
      width: 0.215 * unit,
      height: 0.382 * unit,
    });
    const x = neckX - 0.197,
      y = -0.689,
      w = 0.434,
      h = 0.688;
    const clip: Point[] = [
      [0, 0],
      [1, 0],
      [1, 0.73],
      [0.84, 0.74],
      [0.71, 0.756],
      [0.68, 0.807],
      [0.5, 0.786],
      [0.34, 0.73],
      [0.215, 0.677],
      [0.19, 0.65],
      [0, 0.65],
    ];
    body.push({
      ...frame,
      part: "head",
      x: x * unit,
      y: y * unit,
      width: w * unit,
      height: h * unit,
      clip: clip.map(([u, v]) => [(x + u * w) * unit, (y + v * h) * unit]),
    });
  }

  const leftNear = front && p.left_ankle?.[1] > p.right_ankle?.[1];
  if (leftNear) {
    leg("right", -1);
    leg("left", 1);
  } else {
    leg("left", 1);
    leg("right", -1);
  }
  if (!front) {
    arm("left", 1);
    // A relaxed far hand passes behind the doublet, even when the torso turns.
    if (!armed && hands.length) body.push(hands.pop()!);
  }
  portrait();
  if (front) arm("left", 1);
  arm("right", -1);
  return { body, hands, unit };
}
