import { engravingRig, type Layer } from "../components/engravingRig";
import { CROPS, plateSource } from "../components/engravingPlates";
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
  return { "engraving-torso-sleeves": body, "engraving-anatomy": limbs };
}

const span = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const direction = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);

// Use the same illustration plates as the checkpoint cards, driven by the
// projected master joints. Never retarget the live overlay or scoring data.
export function drawMaster(
  ctx: CanvasRenderingContext2D,
  atlas: Atlas,
  p: ReferencePose,
  view: CameraView,
  flip: boolean,
) {
  const { body, hands, unit } = engravingRig(p, view, flip, !!p.sword_grip, true);
  function polygon(points: Point[]) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    ctx.closePath();
  }
  function paint(layer: Layer) {
    ctx.save();
    ctx.translate(...layer.origin);
    ctx.rotate(layer.angle);
    if (layer.mirror) ctx.scale(-1, 1);
    if ("part" in layer) {
      if (layer.invert) ctx.scale(1, -1);
      if (layer.clip) {
        polygon(layer.clip);
        ctx.clip();
      }
      const { part, x, y, width, height } = layer;
      if (layer.shear) ctx.transform(1, layer.shear, 0, 1, 0, 0);
      const [sx, sy, sw, sh] = CROPS[part];
      ctx.drawImage(atlas[plateSource(part)], sx, sy, sw, sh, x, y, width, height);
    } else {
      polygon(layer.points);
      ctx.fillStyle = layer.color;
      ctx.fill();
      if (layer.stroke) {
        ctx.strokeStyle = "#342313";
        ctx.lineWidth = layer.stroke;
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  body.forEach(paint);
  if (p.sword_grip && p.sword_tip) {
    const g = p.sword_grip,
      tip = p.sword_tip,
      length = span(g, tip);
    const rear = span(p.left_wrist, g) + unit * 0.1;
    ctx.save();
    ctx.translate(...g);
    ctx.rotate(direction(g, tip));
    ctx.scale(unit, unit);
    const end = length / unit;
    ctx.strokeStyle = "#402415";
    ctx.lineWidth = 0.028;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.fillStyle = "#fff5d6";
    ctx.beginPath();
    ctx.moveTo(0, -0.037);
    ctx.lineTo(end * 0.88, -0.019);
    ctx.lineTo(end, 0);
    ctx.lineTo(end * 0.88, 0.019);
    ctx.lineTo(0, 0.037);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = "#9b281e";
    ctx.lineWidth = 0.013;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(end, 0);
    ctx.stroke();
    ctx.strokeStyle = "#351c10";
    ctx.lineWidth = 0.051;
    ctx.beginPath();
    ctx.moveTo(-rear / unit, 0);
    ctx.lineTo(0, 0);
    ctx.moveTo(-0.03, -0.225);
    ctx.quadraticCurveTo(0.025, 0, -0.03, 0.225);
    ctx.stroke();
    ctx.fillStyle = "#a77b40";
    ctx.lineWidth = 0.023;
    ctx.beginPath();
    ctx.arc(-rear / unit, 0, 0.054, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  hands.forEach(paint);
  ctx.restore();
}
