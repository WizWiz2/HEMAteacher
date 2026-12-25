import { describe, expect, it } from "vitest";
import { matchWeaponAngle } from "./weaponMatch";
import type { TargetPose, WeaponMarkers } from "./types";

const pose: TargetPose = {
  landmarks: {},
  sword: {
    grip: { x: 0, y: 0 },
    tip: { x: 1, y: 0 },
  },
};

describe("weapon angle matcher", () => {
  it("matches a horizontal marked weapon", () => {
    const markers: WeaponMarkers = {
      detected: true,
      grip: { x: 0.2, y: 0.5, confidence: 1 },
      tip: { x: 0.8, y: 0.5, confidence: 1 },
    };
    const result = matchWeaponAngle(markers, pose, "right", 20);
    expect(result.available).toBe(true);
    expect(result.passed).toBe(true);
    expect(Math.abs(result.deltaDeg ?? 999)).toBeLessThan(1);
  });

  it("refuses to invent a weapon result without both markers", () => {
    const result = matchWeaponAngle({ detected: false }, pose, "right");
    expect(result.available).toBe(false);
    expect(result.passed).toBe(false);
  });
});

it("measures angles in pixels, including portrait and left-facing views", () => {
  const diagonal = { landmarks: {}, sword: { grip: { x: 0, y: 0 }, tip: { x: 1, y: 1 } } };
  for (const aspectRatio of [16 / 9, 9 / 16]) for (const facing of ["left", "right"] as const) {
    const grip = { x: .5, y: .7, confidence: 1 };
    const tip = { x: .5 + (facing === "right" ? .2 : -.2) / aspectRatio, y: .5, confidence: 1 };
    expect(matchWeaponAngle({detected: true, grip, tip, aspectRatio}, diagonal, facing, 1).passed).toBe(true);
    expect(matchWeaponAngle({detected: true, grip, tip: grip, aspectRatio}, pose, facing).available).toBe(false);
  }
});
