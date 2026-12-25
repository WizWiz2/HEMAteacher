import { expect, it } from "vitest";
import { drawMaster, type Atlas } from "./engravedMotion";
import { poseAt, placePose, withReferenceWeapons, type ReferenceSet } from "./reference";
import { CROPS } from "../components/engravingPlates";
import data from "./referenceClips.json";

it("draws the complete engraving at every master frame without moving the reference joints", () => {
  const set = withReferenceWeapons(data as unknown as ReferenceSet);
  let depth = 0,
    parts = 0,
    tips = 0;
  const draws: string[] = [];
  const plates = new Map(Object.entries(CROPS).map(([part, crop]) => [crop.join(","), part]));
  function geometry(...nums: number[]) {
    if (!nums.every(Number.isFinite)) throw new Error("Invalid drawing coordinates");
  }
  const ctx = {
    save() {
      depth++;
    },
    restore() {
      depth--;
    },
    transform: geometry,
    translate: geometry,
    rotate: geometry,
    scale: geometry,
    moveTo: geometry,
    lineTo: geometry,
    quadraticCurveTo: geometry,
    drawImage(_img: unknown, ...values: number[]) {
      geometry(...values);
      if (values[6] <= 0 || values[7] <= 0) throw new Error("Empty plate");
      draws.push(plates.get(values.slice(0, 4).join(",")) ?? "unknown");
      parts++;
    },
    arc(...values: number[]) {
      geometry(...values);
      tips++;
      draws.push("sword");
    },
    clip() {},
    beginPath() {},
    closePath() {},
    stroke() {},
    fill() {},
  } as unknown as CanvasRenderingContext2D;
  for (const [key, clip] of Object.entries(set.clips)) {
    const front = key.startsWith("front:");
    for (const flip of front ? [false] : [false, true]) {
      parts = tips = 0;
      for (let i = 0; i < clip.frames.length; i++) {
        const pts = placePose(poseAt(set, clip, (i * 1000) / clip.fps), [160, 200], 55, flip);
        Object.values(pts).forEach((p) => Object.freeze(p));
        draws.length = 0;
        drawMaster(ctx, {} as Atlas, Object.freeze(pts), front ? "front" : "side", flip);
        if (draws.filter((d) => d === "hand").length !== 2 || draws.filter((d) => d === "shoe").length !== 2)
          throw new Error(`Missing or duplicate hands or feet at ${key} frame ${i}`);
        if (
          draws.indexOf("neck") <= draws.indexOf(front ? "front" : "side") ||
          draws.indexOf("head") <= draws.indexOf("neck")
        )
          throw new Error(`Collar obscures neck at ${key} frame ${i}`);
        if (clip.weapon && draws.slice(-3).join() !== "sword,hand,hand")
          throw new Error(`Hilt overlays fingers at ${key} frame ${i}`);
      }
      expect(depth).toBe(0);
      expect(parts, key).toBe((front ? 15 : 16) * clip.frames.length);
      expect(tips, key).toBe(clip.weapon ? clip.frames.length : 0);
    }
  }
});
