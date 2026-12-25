import { describe, expect, it } from "vitest";
import { RepCounter } from "./repCounter";
import { LiveSampleProcessor } from "../live/sampleProcessor";
import data from "./referenceClips.json";
import { CONTINUOUS_DRILLS } from "../drill/motionTraining";
import { clipDurationMs, loopProgress, placePose, poseAt, referenceBounds, referenceKey, withReferenceWeapons, type ReferenceSet } from "./reference";

const set = data as unknown as ReferenceSet;

describe("follow-along reference skeletons", () => {
  it("has a front and a side reference for every drill", () => {
    for (const view of ["front", "side"] as const) for (const drill of CONTINUOUS_DRILLS) {
      const clip = set.clips[referenceKey(view, drill)];
      expect(clip, `${view}:${drill}`).toBeTruthy();
      expect(clipDurationMs(clip)).toBeGreaterThan(1500);
    }
  });

  it("starts at the hip centre and loops at the selected tempo", () => {
    const clip = set.clips["front:zornhau"];
    const first = poseAt(set, clip, 0);
    const hip = [(first.left_hip[0] + first.right_hip[0]) / 2, (first.left_hip[1] + first.right_hip[1]) / 2];
    expect(Math.abs(hip[0])).toBeLessThan(0.01);
    expect(Math.abs(hip[1])).toBeLessThan(0.01);
    const d = clipDurationMs(clip);
    expect(poseAt(set, clip, d * 2 + 100).left_wrist).toEqual(poseAt(set, clip, 100).left_wrist);
    expect(poseAt(set, clip, 200, 0.5).left_wrist).toEqual(poseAt(set, clip, 100, 1).left_wrist);
    expect(loopProgress(clip, d / 2)).toBeCloseTo(0.5, 5);
  });

  it("places and mirrors a pose on screen", () => {
    const pose = { a: [1, 2] as [number, number] };
    expect(placePose(pose, [100, 50], 10)).toEqual({ a: [110, 70] });
    expect(placePose(pose, [100, 50], 10, true)).toEqual({ a: [90, 70] });
  });

  it("keeps the animated blade attached to the hands and inside the fixed reference bounds", () => {
    const armed = withReferenceWeapons(set);
    for (const [key, clip] of Object.entries(armed.clips)) {
      if (!key.split(":")[1].endsWith("hau")) { expect(clip.weapon).toBeUndefined(); continue; }
      expect(clip.weapon?.length, key).toBe(clip.frames.length);
      const bounds = referenceBounds(armed, clip);
      for (let i = 0; i < clip.frames.length - 1; i++) {
        const pose = poseAt(armed, clip, i * 1000 / clip.fps);
        expect(pose.left_wrist && pose.right_wrist, key).toBeDefined();
        expect(pose.sword_tip, key).toBeDefined();
        const dx = pose.sword_tip[0] - pose.sword_grip[0], dy = pose.sword_tip[1] - pose.sword_grip[1];
        // Perspective changes the apparent grip length, but both hands
        // must lie on the hilt with the right hand nearer the crossguard.
        for (const hand of [pose.left_wrist, pose.right_wrist]) {
          const x = hand[0] - pose.sword_grip[0], y = hand[1] - pose.sword_grip[1];
          expect(Math.abs(x * dy - y * dx), key).toBeLessThan(.01);
          expect(x * dx + y * dy, key).toBeLessThanOrEqual(.001);
        }
        const toGuard = (hand: number[]) => Math.hypot(hand[0] - pose.sword_grip[0], hand[1] - pose.sword_grip[1]);
        expect(toGuard(pose.right_wrist)).toBeLessThanOrEqual(toGuard(pose.left_wrist) + .002);
        expect(pose.sword_tip[0]).toBeGreaterThanOrEqual(bounds.x0);
        expect(pose.sword_tip[0]).toBeLessThanOrEqual(bounds.x1);
        expect(pose.sword_tip[1]).toBeGreaterThanOrEqual(bounds.y0);
        expect(pose.sword_tip[1]).toBeLessThanOrEqual(bounds.y1);
        const mirrored = placePose(pose, [100, 80], 10, true);
        expect(mirrored.sword_tip[0]).toBeCloseTo(100 - pose.sword_tip[0] * 10);
      }
    }
  });

  it("shows distinct lines of attack at contact", () => {
    const refs = withReferenceWeapons(set);
    function contact(key: string) {
      const c = refs.clips[key];
      return poseAt(refs, c, c.moveMs[1]);
    }
    const high = contact("side:zwerchhau");
    expect(high.left_wrist[1]).toBeLessThan(high.head[1]);
    expect(Math.abs(high.sword_tip[1] - high.sword_grip[1])).toBeLessThan(.2);
    const vertical = contact("front:scheitelhau");
    expect(Math.abs(vertical.sword_tip[0] - vertical.head[0])).toBeLessThan(.05);
    expect(vertical.sword_grip[1]).toBeLessThan(vertical.head[1]);
    const turned = contact("side:schielhau");
    expect(turned.sword_tip[1]).toBeLessThan(turned.right_shoulder[1]);
    const crossed = contact("front:krumphau");
    expect(crossed.right_wrist[0]).toBeGreaterThan(crossed.left_wrist[0] + .1);
    const diagonal = contact("front:zornhau");
    expect(diagonal.sword_tip[0]).toBeGreaterThan(diagonal.sword_grip[0] + .4);
    expect(diagonal.sword_tip[1]).toBeGreaterThan(diagonal.sword_grip[1] + .4);
  });

  it("closes every loop without dropped joints, camera cuts or a blade jump", () => {
    for (const [key, c] of Object.entries(withReferenceWeapons(set).clips)) {
      expect(c.frames[0], key).toEqual(c.frames.at(-1));
      expect(c.frames.every(row => row.length === 2 * set.joints.length && row.every(Number.isFinite)), key).toBe(true);
      if (c.weapon) expect(c.weapon[0], key).toEqual(c.weapon.at(-1));
      for (let i = 1; i < c.frames.length; i++) {
        expect(c.frames[i].every((x, j) => Math.abs(x! - c.frames[i - 1][j]!) < 350), key).toBe(true);
      }
    }
  });

  it("shows the same strike and counts one rep per loop in each camera view", () => {
    const refs = withReferenceWeapons(set);
    for (const drill of CONTINUOUS_DRILLS.filter(d => d.endsWith("hau"))) {
      const front = refs.clips["front:" + drill], side = refs.clips["side:" + drill];
      expect(front.source).toBe(side.source);
      expect(front.moveMs).toEqual(side.moveMs);
      expect(clipDurationMs(front)).toEqual(clipDurationMs(side));
      for (const view of ["front", "side"] as const) {
        const c = refs.clips[referenceKey(view, drill)];
        const counter = new RepCounter(drill, view), processor = new LiveSampleProcessor();
        for (let i = 0; i < 2 * (c.frames.length - 1); i++) {
          const timeMs = i * 1000 / c.fps;
          const landmarks = Object.fromEntries(Object.entries(poseAt(refs, c, timeMs)).map(([name, [x, y]]) =>
            [name, {x: .5 + x * .1, y: .45 + y * .1 * 1280 / 720, z: 0, visibility: 1}]));
          const sample = processor.process({timestampMs: timeMs, width: 1280, height: 720, landmarks}, "right", "full_body", view);
          counter.push({timeMs, features: sample.motionUsable ? sample.features : null});
        }
        for (const rep of counter.reps) {
          expect(rep.checks?.length, view + ":" + drill).toBe(4);
          expect(rep.checks?.filter(c => c.status !== "pass"), view + ":" + drill).toEqual([]);
        }
        expect(counter.reps, view + ":" + drill).toHaveLength(2);
      }
    }
  });
});
