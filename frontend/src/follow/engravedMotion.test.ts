import { expect, it } from "vitest";
import { drawMaster, type Atlas } from "./engravedMotion";
import { poseAt, placePose, withReferenceWeapons, type ReferenceSet } from "./reference";
import data from "./referenceClips.json";

it("draws the complete engraving at every master frame without moving the reference joints", () => {
  const set = withReferenceWeapons(data as unknown as ReferenceSet);
  let depth = 0, parts = 0, tips = 0;
  function geometry(...nums: number[]) {
    if (!nums.every(Number.isFinite)) throw new Error("Invalid drawing coordinates");
  }
  const ctx = {
    save() { depth++; }, restore() { depth--; },
    translate: geometry, rotate: geometry, scale: geometry, moveTo: geometry, lineTo: geometry, quadraticCurveTo: geometry,
    drawImage(_img: unknown, ...values: number[]) {
      geometry(...values);
      if (values[6] <= 0 || values[7] <= 0) throw new Error("Empty plate");
      parts++;
    },
    arc(...values: number[]) { geometry(...values); tips++; },
    beginPath() {}, closePath() {}, stroke() {}, fill() {},
  } as unknown as CanvasRenderingContext2D;
  for (const [key, clip] of Object.entries(set.clips)) {
    const front = key.startsWith("front:");
    for (const flip of front ? [false] : [false, true]) {
      parts = tips = 0;
      for (let i=0; i<clip.frames.length; i++) {
        const pts = placePose(poseAt(set, clip, i*1000/clip.fps), [160,200], 55, flip);
        Object.values(pts).forEach(p => Object.freeze(p));
        drawMaster(ctx, {} as Atlas, Object.freeze(pts), front ? "front" : "side", flip);
      }
      expect(depth).toBe(0);
      expect(parts, key).toBe(14*clip.frames.length);
      expect(tips, key).toBe(clip.weapon ? clip.frames.length : 0);
    }
  }
});
