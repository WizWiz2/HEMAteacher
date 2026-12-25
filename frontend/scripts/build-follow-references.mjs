// Reconstruct the master render in metres once, then film it from both cameras.
// The MediaPipe fixture is deliberately reserved for recognition: occlusion,
// detector jitter and left/right swaps must never become teaching poses.
import { readFileSync, writeFileSync } from "node:fs";

export const JOINTS = ["nose", "left_shoulder", "right_shoulder", "left_elbow", "right_elbow", "left_wrist", "right_wrist",
  "left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle", "left_foot_index", "right_foot_index", "head"];
const DRILLS = ["zornhau", "scheitelhau", "krumphau", "zwerchhau", "schielhau", "advance", "retreat", "passing-step-forward", "passing-step-backward"];
const mean = (a, b) => a.map((v, i) => (v + b[i]) / 2);
const smooth = t => t * t * (3 - 2 * t);
const pack = n => Math.round(n * 1000);

// Blender side camera looks along +Y with a slight downward pitch. depth_m
// is camera-space depth, not the noisy relative z supplied by a live detector.
function reconstruct(source, frame) {
  const { cam_loc: [cx, cy, cz], cam_look: [, ty, tz], sensor_width_mm, lens_mm } = source.camera;
  const pitch = Math.atan2(tz - cz, ty - cy);
  const aspect = source.resolution[1] / source.resolution[0];
  const points = {};
  frame.landmarks.forEach(([x, y, , , depth], i) => {
    const span = depth * sensor_width_mm / lens_mm;
    const up = (.5 - y) * aspect * span;
    points[source.landmark_format.names[i]] = [
      cx + (x - .5) * span,
      cy + depth * Math.cos(pitch) - up * Math.sin(pitch),
      cz + depth * Math.sin(pitch) + up * Math.cos(pitch),
    ];
  });
  points.head = mean(points.left_ear, points.right_ear);
  return points;
}

// Corrections for the master rig in metres. Offsets are lateral and vertical,
// angles are elevation and lateral rotation of the sword in degrees.
const corrections = {
  scheitelhau: {lift: [.11, .19], drop: [.02, .23], finish: [0, .29, -3, 0]},
  schielhau: {extend: [0, .15, 4, -8], finish: [0, .14, -5, -10]},
  krumphau: {k2: [.04, .01, 67, 18], cross: [.12, .06, -8, -16], finish: [.16, .09, -20, -26]},
  zwerchhau: {z2: [0, .10], cross: [0, .17], finish: [-.025, .18]},
};

function segment(source, t) {
  const tl = source.timeline_s;
  const i = tl.findIndex(([end]) => end > t);
  const [start, from] = tl[i - 1], [end, to] = tl[i];
  return {from, to, u: smooth((t - start) / (end - start))};
}

// Solve both arms to the same rigid grip. Bend down and slightly outwards
// throughout the cut so that the elbow never flips at extension.
function elbow(shoulder, hand, side) {
  const delta = hand.map((v, i) => v - shoulder[i]);
  const d = Math.hypot(...delta);
  const upper = .29, lower = .35;
  if (d > upper + lower || d < lower - upper) throw Error("Grip out of reach: " + d);
  const axis = delta.map(v => v / d);
  const pole = [0, side * .42, -1];
  const dot = axis.reduce((sum, v, i) => sum + v * pole[i], 0);
  const bend = pole.map((v, i) => v - dot * axis[i]);
  const along = (upper ** 2 - lower ** 2 + d ** 2) / (2 * d);
  const scale = Math.sqrt(upper ** 2 - along ** 2) / Math.hypot(...bend);
  return shoulder.map((v, i) => v + along * axis[i] + scale * bend[i]);
}

// Interpolate the rig's elevation and lateral angle at the SAME time as the
// body. The fighter's right is -Y (screen left in the front camera).
function blade(source, t) {
  const { from, to, u } = segment(source, t);
  // The Zwerch sweeps in azimuth around the head. Interpolating the
  // original two rig angles independently sent the tip back overhead.
  if (source.sweep && t >= source.sweep.start && t < source.sweep.end) {
    const {start, end, yaw, pitch} = source.sweep;
    const r = smooth((t - start) / (end - start));
    const a = yaw[0] + r * (yaw[1] - yaw[0]), b = pitch[0] + r * (pitch[1] - pitch[0]);
    return [Math.cos(a) * Math.cos(b), Math.sin(a) * Math.cos(b), Math.sin(b)];
  }
  const angle = key => (source.keyframes_used[from][key] * (1 - u) + source.keyframes_used[to][key] * u) * Math.PI / 180;
  const a = angle("sword_ang"), b = angle("sword_lat");
  return [Math.cos(a) * Math.cos(b), -Math.sin(b), Math.sin(a) * Math.cos(b)];
}

// The original rig sometimes moves a foot nearly 40 cm in a single frame.
// Redistribute the same poses within each phase by a blend of elapsed time
// and 3D travel. Both cameras and the sword use the same fractional frame.
function playbackFrames(source, start, end, phases) {
  const frames = source.frames.slice(start, end + 1).map(f => reconstruct(source, f));
  const times = frames.map((_, i) => i);
  for (const [from, to] of phases) {
    const a = Math.round(from * source.fps) - start, b = Math.round(to * source.fps) - start;
    const path = [0];
    for (let i = a + 1; i <= b; i++) {
      const travel = ["left_ankle", "right_ankle", "left_wrist", "right_wrist"].map(name =>
        Math.hypot(...frames[i][name].map((x, j) => x - frames[i - 1][name][j])));
      const before = blade(source, (start + i - 1) / source.fps);
      const after = blade(source, (start + i) / source.fps);
      const sweep = Math.hypot(...after.map((x, j) => x - before[j]));
      path.push(path.at(-1) + .04 + Math.max(...travel, .45 * sweep));
    }
    for (let i = a + 1; i < b; i++) {
      const at = path.at(-1) * (i - a) / (b - a);
      const j = path.findIndex(d => d >= at);
      times[i] = a + j - 1 + (at - path[j - 1]) / (path[j] - path[j - 1]);
    }
  }
  return times.map(time => {
    const i = Math.floor(time), r = time - i;
    const body = {};
    for (const name of JOINTS) {
      const a = frames[i][name], b = frames[Math.min(i + 1, frames.length - 1)][name];
      body[name] = a.map((x, j) => x + (b[j] - x) * r);
    }
    return { body, t: (start + time) / source.fps };
  });
}

function build(source, view, id) {
  const { timeline_s: tl, fps } = source;
  const strike = id.endsWith("hau");
  const onset = tl[1][0];
  const target = strike ? "finish" : id.startsWith("passing") ? "settle" : "recover";
  const finish = tl.find(([, name]) => name === target)[0];
  const end = tl.at(-2)[0];
  const startFrame = Math.floor((onset - .55) * fps);
  const lastFrame = Math.ceil((end + .3) * fps);
  const first = reconstruct(source, source.frames[startFrame]);
  const final = reconstruct(source, source.frames[lastFrame]);
  const origin = mean(first.left_hip, first.right_hip);
  // Perspective is important: in front view the advancing foot gets lower and
  // the body gets bigger. Both cameras stay fixed throughout the entire loop.
  const project = ([x, y, z]) => {
    const front = view === "front";
    const depth = front ? x - origin[0] : origin[1] - y;
    const k = 3.6 / (3.6 - depth);
    return [(front ? y - origin[1] : x - origin[0]) * k, (1.25 - z) * k];
  };
  const centre = (points, joint) => mean(project(points["left_" + joint]), project(points["right_" + joint]));
  const hip = centre(first, "hip"), shoulder = centre(first, "shoulder");
  const torso = Math.hypot(shoulder[0] - hip[0], shoulder[1] - hip[1]);
  const xy = p => project(p).map((n, i) => (n - hip[i]) / torso);
  const frames = [], weapon = [];
  const phases = strike ? [[onset, finish], [tl.findLast(([, name]) => name === target)[0], end]] : [];
  for (const { t, body } of playbackFrames(source, startFrame, lastFrame, phases)) {
    // Some renders return a few cm forward of the initial guard. Close that
    // residual translation during recovery, never by jumping on the loop seam.
    const recover = tl.at(-3)[0];
    const blend = smooth(Math.max(0, Math.min(1, (t - recover) / (end - recover))));
    const pose = {};
    for (const joint of JOINTS) {
      pose[joint] = body[joint].map((v, j) => v + blend * (first[joint][j] - final[joint][j]));
    }
    if (strike) {
      const axis = blade(source, t);
      const hands = mean(pose.left_wrist, pose.right_wrist);
      const {from, to, u} = segment(source, t);
      const offsets = corrections[id];
      for (let j = 0; j < 2; j++) {
        hands[j + 1] += (offsets?.[from]?.[j] ?? 0) * (1 - u) + (offsets?.[to]?.[j] ?? 0) * u;
      }
      const onSword = metres => hands.map((n, j) => n + axis[j] * metres);
      // Use grip contact points instead of wrist bone centres in the drawing.
      // Two hands 18 cm apart, right nearest the guard, 95 cm blade.
      pose.left_wrist = onSword(-.09);
      pose.right_wrist = onSword(.09);
      pose.left_elbow = elbow(pose.left_shoulder, pose.left_wrist, 1);
      pose.right_elbow = elbow(pose.right_shoulder, pose.right_wrist, -1);
      const guard = xy(onSword(.15)), tip = xy(onSword(1.10));
      weapon.push([...guard, ...tip].map(pack));
    }
    const row = JOINTS.flatMap(joint => xy(pose[joint]).map(pack));
    if (!row.every(Number.isFinite)) throw new Error("Invalid joints in " + id);
    frames.push(row);
  }
  const moveMs = [onset, finish].map(t => Math.round((t - startFrame / fps) * 1000));
  return { clip: { source: "main/" + id + "/tall_slim_male_master", fps, moveMs, frames }, weapon };
}

const clips = {}, weapons = {};
for (const drill of DRILLS) {
  const file = new URL("../../test-data/mock-videos/" + drill + "/tall_slim_male_master.json", import.meta.url);
  const source = JSON.parse(readFileSync(file, "utf8"));
  for (const [name, [, , sword_ang, sword_lat]] of Object.entries(corrections[drill] ?? {})) {
    if (sword_ang !== undefined) Object.assign(source.keyframes_used[name], {sword_ang, sword_lat});
  }
  if (drill === "zwerchhau") {
    const [start, end] = ["chamber", "finish"].map(k => source.timeline_s.find(([, name]) => name === k)[0]);
    const axes = [blade(source, start), blade(source, end)];
    source.sweep = {start, end, yaw: axes.map(([x, y]) => Math.atan2(y, x)), pitch: axes.map(([, , z]) => Math.asin(z))};
  }
  for (const view of ["front", "side"]) {
    const key = view + ":" + drill;
    const { clip, weapon } = build(source, view, drill);
    clips[key] = clip;
    if (weapon.length) weapons[key] = weapon;
  }
}
function emit(name, data) {
  const file = new URL("../src/follow/" + name + ".json", import.meta.url);
  const json = JSON.stringify(data);
  if (process.argv.includes("--check")) {
    if (readFileSync(file, "utf8") !== json) throw new Error(name + " is stale: run build-follow-references.mjs");
  } else writeFileSync(file, json);
  console.log(name + " verified");
}
emit("referenceClips", { joints: JOINTS, clips });
emit("referenceWeapons", weapons);
