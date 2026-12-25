import { CROPS, plateSource, type Part } from "../components/engravingPlates";
import type { Point, ReferencePose } from "./reference";
import type { CameraView } from "../live/normalize";

export type Atlas = Record<ReturnType<typeof plateSource>, HTMLImageElement>;
export async function loadAtlas(): Promise<Atlas> {
  const load = async (name: keyof Atlas) => {
    const image = new Image();
    image.src = `${import.meta.env.BASE_URL}theme/${name}.png`;
    await image.decode();
    return image;
  };
  const [body, limbs] = await Promise.all([load("engraving-torso-sleeves"), load("engraving-anatomy")]);
  return {"engraving-torso-sleeves": body, "engraving-anatomy": limbs};
}

const midpoint = (a: Point, b: Point): Point => [(a[0]+b[0])/2, (a[1]+b[1])/2];
const span = (a: Point, b: Point) => Math.hypot(b[0]-a[0], b[1]-a[1]);
const direction = (a: Point, b: Point) => Math.atan2(b[1]-a[1], b[0]-a[0]);

// Use the same illustration plates as the checkpoint cards, driven by the
// projected master joints. Never retarget the live overlay or scoring data.
export function drawMaster(ctx: CanvasRenderingContext2D, atlas: Atlas, p: ReferencePose, view: CameraView, flip: boolean) {
  const shoulder = midpoint(p.left_shoulder, p.right_shoulder), hip = midpoint(p.left_hip, p.right_hip);
  const unit = span(shoulder, hip);
  const front = view === "front";
  const plate = (part: Part, anchor: Point, angle: number, width: number, height: number, top: number, mirror = false) => {
    const [x,y,w,h] = CROPS[part];
    ctx.save();
    ctx.translate(...anchor);
    ctx.rotate(angle);
    if (mirror) ctx.scale(-1,1);
    ctx.drawImage(atlas[plateSource(part)], x, y, w, h, -width/2, top, width, height);
    ctx.restore();
  };
  function segment(part: Part, a: Point, b: Point, width: number) {
    const length = span(a,b);
    // Overlap at the joint and preserve sleeve volume when seen end-on.
    const height = Math.max(length + unit * .16, unit * width * .83);
    plate(part, midpoint(a,b), direction(a,b) - Math.PI/2, width * unit, height, -height/2);
  }
  function leg(side: string) {
    const knee = p[side+"_knee"], ankle = p[side+"_ankle"];
    segment("thigh", p[side+"_hip"], knee, .46);
    segment("calf", knee, ankle, .29);
    const out = front ? side === "right" ? -1 : 1 : flip ? -1 : 1;
    const foot: Point = [ankle[0]+out*unit*.11, ankle[1]];
    plate("shoe", foot, 0, (front ? .38 : .54)*unit, .255*unit, -.075*unit, out < 0);
  }
  function arm(side: string) {
    const elbow = p[side+"_elbow"];
    // In profile the socket on the doublet sits just behind and below
    // the rig's neck. Attach the near sleeve to it, keeping the grip fixed.
    const socket: Point = front ? p[side+"_shoulder"] :
      [shoulder[0] + (flip ? .095 : -.095)*unit, shoulder[1]+unit*.12];
    segment("upperArm", socket, elbow, .39);
    segment("forearm", elbow, p[side+"_wrist"], .245);
  }
  function hand(side: string) {
    const wrist = p[side+"_wrist"];
    plate("hand", wrist, direction(p[side+"_elbow"],wrist), .245*unit, .19*unit, -.095*unit);
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  leg("left"); leg("right");
  if (!front) arm("left");
  const lean = direction(shoulder,hip) - Math.PI/2;
  const head: Point = [p.head[0], Math.max(p.head[1], shoulder[1] - unit*.405)];
  plate("head", head, lean, unit*.42, unit*.625, -unit*.295, flip);
  plate(front ? "front" : "side", shoulder, lean, unit*(front ? .99 : .70), unit*1.43, -unit*.22, flip);
  if (front) arm("left");
  arm("right");
  if (p.sword_grip && p.sword_tip) {
    const g = p.sword_grip, tip = p.sword_tip, length = span(g,tip);
    const rear = span(p.left_wrist,g) + unit*.10;
    ctx.save();
    ctx.translate(...g);
    ctx.rotate(direction(g,tip));
    ctx.scale(unit,unit);
    const end = length / unit;
    ctx.strokeStyle = "#402415";
    ctx.lineWidth = .028;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.fillStyle = "#fff5d6";
    ctx.beginPath();
    ctx.moveTo(0,-.037); ctx.lineTo(end*.88,-.019); ctx.lineTo(end,0);
    ctx.lineTo(end*.88,.019); ctx.lineTo(0,.037); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.strokeStyle = "#9b281e"; ctx.lineWidth = .013;
    ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(end,0); ctx.stroke();
    ctx.strokeStyle = "#351c10"; ctx.lineWidth = .051;
    ctx.beginPath(); ctx.moveTo(-rear/unit,0); ctx.lineTo(0,0);
    ctx.moveTo(-.03,-.225); ctx.quadraticCurveTo(.025,0,-.03,.225); ctx.stroke();
    ctx.fillStyle = "#a77b40"; ctx.lineWidth = .023;
    ctx.beginPath(); ctx.arc(-rear/unit,0,.054,0,2*Math.PI); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  hand("left"); hand("right");
  ctx.restore();
}
