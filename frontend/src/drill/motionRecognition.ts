// Discriminative whole-movement recognition for side-view drills.
// Every attempt is compared with the templates of ALL continuous drills (strikes and footwork share
// one candidate pool), using time-invariant matching: the trajectory is re-sampled by path length
// (pauses and tempo disappear) and aligned with banded DTW. The selected drill is accepted only when
// it is the nearest drill, within the acceptance distance, and ahead of the runner-up by a margin.
// All channels are screen-plane coordinates normalised by torso length; MediaPipe depth is never used.

export const CHANNELS = [
  "hand_x", "hand_y", "hand_over_head", "forearm_cos", "forearm_sin", "elbow_angle", "shoulder_offset",
  "wrist_cross_x", "wrist_cross_y", "left_ankle_x", "right_ankle_x", "left_ankle_y", "right_ankle_y",
  "root_dx", "torso_angle", "hand_dir_x", "hand_dir_y",
] as const;
// Channels expressed as displacement from the attempt start: stance width, foot height and torso posture differ
// between bodies far more than between drills, so only their change during the movement is compared.
const RELATIVE_CHANNELS = [6, 9, 10, 11, 12, 13, 14];
// Channels that define path length (and therefore the time-invariant parameterisation).
const PATH_CHANNELS = [0, 1, 9, 10, 13];

export interface RecognitionTemplate { drill: string; body: string; level: string; durationMs: number; seq: (number | null)[][] }
export interface RecognitionModel {
  version: 2; channels: readonly string[]; weights: number[]; scales: number[];
  /** Scales of the path-length parameterisation (overall channel spread). */
  pathScales: number[];
  points: number; band: number; acceptDistance: number; margin: number;
  /** Optional per-drill acceptance distances (fallback: acceptDistance). */
  acceptByDrill?: Record<string, number>;
  /** Per-drill distance = mean of the k nearest templates (default 1). */
  k?: number;
  /** Median path length (sequencePath) of the training templates per drill. */
  typicalPath?: Record<string, number>;
  /** Completion check: an attempt shorter than this fraction of typicalPath is not accepted (strikes stopped half-way). */
  minPathRatio?: Record<string, number>;
  /** End-stance check (advance/retreat): final foot spacing / starting foot spacing must reach this ratio, so a
   *  passing step paused at the crossing (feet together) is not accepted as a simple step. */
  minEndStance?: Record<string, number>;
  /** Median active duration (activeDurationMs) of the training attempts per drill (for the tempo note). */
  typicalMs: Record<string, number>;
  templates: RecognitionTemplate[];
  view?: "front" | "side";
  cutEnds?: Record<string,number[]>;
  finishLean?: Record<string,number>;
}
/** Linear re-sampling of feature samples onto a regular time grid (features missing on either side stay missing). */
export function resampleTimed(samples: TimedFeatures[], stepMs: number): TimedFeatures[] {
  if (samples.length < 2) return samples;
  const t0 = samples[0].timeMs, t1 = samples.at(-1)!.timeMs;
  const median = [...samples.slice(1).map((s, i) => s.timeMs - samples[i].timeMs)].sort((a, b) => a - b)[Math.floor((samples.length - 2) / 2)];
  if (!(median > stepMs * 1.5)) return samples;
  const out: TimedFeatures[] = [];
  let k = 0;
  for (let t = t0; t <= t1 + 1e-6; t += stepMs) {
    while (k < samples.length - 2 && samples[k + 1].timeMs < t) k++;
    const a = samples[k], b = samples[k + 1];
    const r = b.timeMs > a.timeMs ? Math.min(1, Math.max(0, (t - a.timeMs) / (b.timeMs - a.timeMs))) : 0;
    const fa = a.features, fb = b.features;
    let features: Record<string, number> | undefined;
    if (fa && fb) {
      features = {};
      for (const key of Object.keys(fa)) if (Number.isFinite(fa[key]) && Number.isFinite(fb[key])) features[key] = fa[key] + (fb[key] - fa[key]) * r;
    } else features = r < 0.5 ? fa : fb;
    out.push({ timeMs: Math.round(t), features });
  }
  return out;
}

export interface TimedFeatures { timeMs: number; features?: Record<string, number> }
export interface Recognition {
  distances: Record<string, number>; best: string; bestDistance: number; runnerUp: string; runnerUpDistance: number;
}

const finite = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v);

/** Per-frame channels (NaN where a landmark is not observed). RELATIVE_CHANNELS become relative to the attempt start. */
export function frameChannels(f: Record<string, number> = {}): number[] {
  const right = finite(f.right_wrist_x);
  const hx = f.action_hand_x, hy = f.action_hand_y;
  const ex = right ? f.right_elbow_x : f.left_elbow_x, ey = right ? f.right_elbow_y : f.left_elbow_y;
  const wx = right ? f.right_wrist_x : f.left_wrist_x, wy = right ? f.right_wrist_y : f.left_wrist_y;
  let fc = NaN, fs = NaN;
  if (finite(ex) && finite(ey) && finite(wx) && finite(wy)) {
    const l = Math.hypot(wx - ex, wy - ey); if (l > 1e-3) { fc = (wx - ex) / l; fs = (wy - ey) / l; }
  }
  // elbow angle in the screen plane (the live *_elbow_angle features include MediaPipe depth)
  const sx = right ? f.right_shoulder_x : f.left_shoulder_x, sy = right ? f.right_shoulder_y : f.left_shoulder_y;
  let elbow = NaN;
  if (finite(sx) && finite(sy) && finite(ex) && finite(ey) && finite(wx) && finite(wy)) {
    const ax = sx - ex, ay = sy - ey, bx = wx - ex, by = wy - ey, d = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (d > 1e-8) elbow = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / d))) * 180 / Math.PI;
  }
  const v = (x: number | undefined) => (finite(x) ? x : NaN);
  return [
    v(hx), v(hy), finite(hy) && finite(f.nose_y) ? hy - f.nose_y : NaN, fc, fs, finite(elbow) ? elbow / 180 : NaN,
    finite(f.right_shoulder_x) && finite(f.left_shoulder_x) ? f.right_shoulder_x - f.left_shoulder_x : NaN,
    finite(f.left_wrist_x) && finite(f.right_wrist_x) ? f.left_wrist_x - f.right_wrist_x : NaN,
    finite(f.left_wrist_y) && finite(f.right_wrist_y) ? f.left_wrist_y - f.right_wrist_y : NaN,
    v(f.left_ankle_x), v(f.right_ankle_x), v(f.left_ankle_y), v(f.right_ankle_y),
    v(f.root_x), finite(f.torso_angle) ? f.torso_angle / 45 : NaN, NaN, NaN,
  ];
}

/** Smoothed channels and cumulative (scaled) path length of an attempt. */
function pathProfile(samples: TimedFeatures[], pathScales: number[]) {
  let rows = samples.map(s => frameChannels(s.features));
  const start = RELATIVE_CHANNELS.map(j => {
    const v = rows.slice(0, 5).map(r => r[j]).filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? v[Math.floor((v.length - 1) / 2)] : rows.map(r => r[j]).find(Number.isFinite) ?? NaN;
  });
  rows = rows.map(r => { const c = [...r]; RELATIVE_CHANNELS.forEach((j, k) => { c[j] = c[j] - start[k]; }); return c; });
  // centred moving average (NaN-aware) suppresses per-frame landmark jitter before measuring path length
  const smooth = rows.map((_, i) => rows[0].map((__, j) => {
    const w = rows.slice(Math.max(0, i - 2), i + 3).map(r => r[j]).filter(Number.isFinite);
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length : NaN;
  }));
  const cum = [0];
  for (let i = 1; i < smooth.length; i++) {
    let s = 0, n = 0;
    for (const j of PATH_CHANNELS) { const d = (smooth[i][j] - smooth[i - 1][j]) / pathScales[j]; if (Number.isFinite(d)) { s += d * d; n++; } }
    cum.push(cum[i - 1] + (n ? Math.sqrt(s / n) : 0));
  }
  return { smooth, cum };
}

/** Path length of a re-sampled sequence over the path channels (same metric as the path-length parameterisation). */
export function sequencePath(seq: (number | null)[][], pathScales: number[]): number {
  let total = 0;
  for (let i = 1; i < seq.length; i++) {
    let s = 0, n = 0;
    for (const j of PATH_CHANNELS) {
      const a = seq[i][j], b = seq[i - 1][j];
      if (a !== null && b !== null && Number.isFinite(a) && Number.isFinite(b)) { s += ((a - b) / pathScales[j]) ** 2; n++; }
    }
    total += n ? Math.sqrt(s / n) : 0;
  }
  return total;
}

/** Duration of the active part of the movement: from 5% to 95% of its path length (holds before/after excluded). */
export function activeDurationMs(samples: TimedFeatures[], pathScales: number[]): number {
  if (samples.length < 3) return 0;
  const { cum } = pathProfile(samples, pathScales), total = cum.at(-1)!;
  if (!(total > 1e-6)) return 0;
  const at = (f: number) => samples[cum.findIndex(c => c >= total * f)].timeMs;
  return at(.95) - at(.05);
}

/** Attempt samples -> path-length re-sampled sequence of `points` x CHANNELS (null for unobserved). */
export function prepareSequence(samples: TimedFeatures[], pathScales: number[], points: number): number[][] | null {
  if (samples.length < 3) return null;
  const { smooth, cum } = pathProfile(samples, pathScales);
  const total = cum.at(-1)!;
  if (!(total > 1e-6)) return null;
  const out: number[][] = [];
  let k = 0;
  for (let p = 0; p < points; p++) {
    const target = total * p / (points - 1);
    while (k < cum.length - 2 && cum[k + 1] < target) k++;
    const span = cum[k + 1] - cum[k], r = span > 0 ? (target - cum[k]) / span : 0;
    out.push(smooth[k].map((a, j) => { const b = smooth[k + 1][j]; return Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * r : Number.isFinite(a) ? a : b; }));
  }
  // hand path direction along the re-sampled path (vertical vs horizontal vs diagonal strokes)
  for (let p = 0; p < points; p++) {
    const a = out[Math.max(0, p - 1)], b = out[Math.min(points - 1, p + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    out[p][15] = l > 1e-4 ? dx / l : NaN; out[p][16] = l > 1e-4 ? dy / l : NaN;
  }
  return out;
}

function frameDistance(a: (number | null)[], b: (number | null)[], m: RecognitionModel): number {
  let s = 0, w = 0;
  for (let j = 0; j < a.length; j++) {
    const x = a[j], y = b[j];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const d = (x - y) / m.scales[j]; s += m.weights[j] * d * d; w += m.weights[j];
  }
  return w > 0 ? Math.sqrt(s / w) : Infinity;
}

/** Banded DTW with anchored ends, mean cost per aligned step. */
export function dtwDistance(a: (number | null)[][], b: (number | null)[][], m: RecognitionModel): number {
  const n = a.length, band = m.band;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const steps = Array.from({ length: n + 1 }, () => new Int32Array(n + 1));
  cost[0][0] = 0;
  for (let i = 1; i <= n; i++) for (let j = Math.max(1, i - band); j <= Math.min(n, i + band); j++) {
    const d = frameDistance(a[i - 1], b[j - 1], m);
    let best = cost[i - 1][j - 1], st = steps[i - 1][j - 1];
    if (cost[i - 1][j] < best) { best = cost[i - 1][j]; st = steps[i - 1][j]; }
    if (cost[i][j - 1] < best) { best = cost[i][j - 1]; st = steps[i][j - 1]; }
    cost[i][j] = best + d; steps[i][j] = st + 1;
  }
  return cost[n][n] / Math.max(1, steps[n][n]);
}

/** Mean of the k smallest distances (k-nearest templates of one drill). */
export function kNearestMean(v: number[], k: number): number {
  const s = [...v].sort((a, b) => a - b).slice(0, Math.max(1, Math.min(k, v.length)));
  return s.reduce((a, b) => a + b, 0) / s.length;
}

export function recognize(seq: number[][], m: RecognitionModel, templates = m.templates): Recognition | null {
  const all: Record<string, number[]> = {};
  for (const t of templates) (all[t.drill] ??= []).push(dtwDistance(seq, t.seq, m));
  const distances = Object.fromEntries(Object.entries(all).map(([d, v]) => [d, kNearestMean(v, m.k ?? 1)]));
  const ranked = Object.entries(distances).sort((x, y) => x[1] - y[1]);
  if (ranked.length < 1) return null;
  const [best, bestDistance] = ranked[0];
  const [runnerUp, runnerUpDistance] = ranked[1] ?? ["", Infinity];
  return { distances, best, bestDistance, runnerUp, runnerUpDistance };
}

export type Decision =
  | { kind: "accepted"; distance: number; similarity: number; slow: boolean; tempo: number }
  | { kind: "other"; drill: string }
  /** complete: the selected drill was nearest, within the accept distance and its whole path was there (ambiguous only). */
  | { kind: "unknown"; hiddenGrip?: boolean; leadCandidate?: boolean; highPair?: boolean; complete?: boolean; incomplete?: "path" | "stance" };

/** Final / starting foot spacing (medians of the first and last 5 observed frames); NaN without ankles. */
export function endStanceRatio(samples: TimedFeatures[]): number {
  const fd = samples.map(x => x.features?.foot_distance).filter((x): x is number => finite(x));
  if (fd.length < 3) return NaN;
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)];
  const start = med(fd.slice(0, 5));
  return start > 1e-6 ? med(fd.slice(-5)) / start : NaN;
}

/** Share of the selected drill's typical path covered by the attempt (NaN when the model has no typicalPath). */
export const COMPLETE_PATH_RATIO = 0.85;

/** Decide for the drill the user selected. tempoSamples: the part of the attempt the tempo is measured on (default:
 *  all samples), e.g. up to the settle at which the whole movement was already observed. */
export function decide(selected: string, samples: TimedFeatures[], m: RecognitionModel, tempoSamples = samples, inspection?:import("../diagnostics/bridge").Inspection): Decision {
  const seq = prepareSequence(samples, m.pathScales, m.points);
  const r = seq && recognize(seq, m);
  if (!r) return { kind: "unknown" };
  const own = r.distances[selected] ?? Infinity;
  const rival = Math.min(...Object.entries(r.distances).filter(([d]) => d !== selected).map(([, v]) => v));
  const accept = (d: string) => m.acceptByDrill?.[d] ?? m.acceptDistance;
  // A smooth projected demonstration has less path length than tracked
  // recordings. Only use its own length when it actually won the match.
  const demo = m.templates.find(t=>t.drill===selected && t.body==="reference");
  const matchesDemo = demo && r.best===selected && dtwDistance(seq!,demo.seq,m)===own;
  let typical = matchesDemo ? sequencePath(demo.seq,m.pathScales) : m.typicalPath?.[selected];
  // A compact frontal cut can have a shorter full path than the median
  // of all bodies. Use the winning recording's length only when the hand
  // actually traversed its guard-to-finish line in the right direction.
  if (m.view==="front" && m.cutEnds?.[selected] && !matchesDemo && typical && r.best===selected && rival>=own*1.5) {
    const winner=m.templates.find(t=>t.drill===selected && dtwDistance(seq!,t.seq,m)===own);
    if (winner && [winner.seq[0],winner.seq.at(-1)!].every(row=>row[0]!=null && row[1]!=null)) {
      const a=winner.seq[0], b=winner.seq.at(-1)!;
      const first=seq![0], last=seq!.at(-1)!;
      const dx=b[0]!-a[0]!, dy=b[1]!-a[1]!;
      const along=(last[0]-first[0])*dx+(last[1]-first[1])*dy;
      if (Math.hypot(dx,dy)>.2 && along>=.75*(dx*dx+dy*dy) &&
          Math.hypot(first[0]-a[0]!,first[1]-a[1]!)<.15 &&
          Math.hypot(last[0]-b[0]!,last[1]-b[1]!)<.15)
        typical=Math.min(typical,sequencePath(winner.seq,m.pathScales));
    }
  }
  const pathRatio = typical ? sequencePath(seq!,m.pathScales)/typical : NaN;
  const incomplete = pathRatio < (matchesDemo ? COMPLETE_PATH_RATIO : m.minPathRatio?.[selected] ?? 0) ? "path" as const
    : endStanceRatio(samples) < (m.minEndStance?.[selected] ?? 0) ? "stance" as const : undefined;
  // A single wrist can still describe a distinctive stroke. When the
  // grip is hidden throughout the finish, require a margin on both
  // distances before either crediting a cut or calling it another one.
  const hiddenGrip=m.view==="side" && !!m.cutEnds?.[selected] &&
    samples.every(s=>samples.at(-1)!.timeMs-s.timeMs>200 || !finite(s.features?.hand_center_y));
  const margin=hiddenGrip ? m.margin*m.margin : m.margin;
  if(inspection) inspection.classifier={selected,best:r.best,distances:r.distances,own,rival,
    maxDistance:accept(selected),hiddenGrip,margin,requiredRival:own*margin,pathRatio,
    requiredPathRatio:matchesDemo?COMPLETE_PATH_RATIO:m.minPathRatio?.[selected]??0,
    reference:!!matchesDemo,incomplete};
  if (r.best === selected && own <= accept(selected) && rival >= own * margin && !incomplete) {
    const durationMs = activeDurationMs(tempoSamples, m.pathScales);
    const tempo = m.typicalMs[selected] ? durationMs / m.typicalMs[selected] : 1;
    const masters = m.templates.filter(t => t.drill === selected && t.level === "master");
    const quality = masters.length ? Math.min(...masters.map(t => dtwDistance(seq!, t.seq, m))) : own;
    let similarity = 100 * (1 - 0.5 * quality / accept(selected));
    if (tempo > 1.4) similarity -= Math.min(20, 25 * (tempo - 1.4));
    return { kind: "accepted", distance: own, similarity: Math.round(Math.max(0, Math.min(100, similarity))), slow: tempo > 1.6, tempo };
  }
  if (r.best !== selected && r.bestDistance <= accept(r.best) && own >= r.bestDistance * margin) return { kind: "other", drill: r.best };
  const highPair = m.view==="side" && selected==="zwerchhau" && !incomplete &&
    own<=accept(selected) && [r.best,r.runnerUp].includes("scheitelhau") &&
    [r.best,r.runnerUp].includes(selected);
  const leadCandidate=m.view==="side" && !!m.cutEnds?.[selected] && !incomplete &&
    r.best===selected && (selected!=="zwerchhau" || r.runnerUp==="scheitelhau");
  // A turn may briefly hide one hand. Retain the candidate for the next
  // settle, which must independently verify both wrists before credit.
  return { kind: "unknown", ...(hiddenGrip ? {hiddenGrip} : {}),
    ...(leadCandidate ? {leadCandidate} : {}), ...(highPair ? {highPair} : {}), incomplete, complete: r.best === selected && own <= accept(selected) && pathRatio >= COMPLETE_PATH_RATIO };
}
