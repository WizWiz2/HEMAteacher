import type { MotionView } from "./continuousMotion";

type Sample = { timeMs: number; features?: Record<string, number> | null };
export interface StrikeCheck {
  label: string;
  status: "pass" | "adjust" | "unknown";
  cue: string;
}

// Camera coordinates are hip-relative, y up, in torso lengths. Keep missing
// observations distinct from a measured error, including in short phone clips.
function value(samples: Sample[], key: string) {
  const v = samples.map(s => s.features?.[key]).filter((n): n is number => Number.isFinite(n)).sort((a,b) => a-b);
  return v.length >= Math.max(3, samples.length * .7) ? v[Math.floor(v.length / 2)] : NaN;
}

// The counter may include a return to guard. Look for a held position away
// from guard, preferring one after the step. The farthest wrist can be the windup.
function finishWindow(samples: Sample[], start: Sample[], view: MotionView) {
  const x = value(start, "action_hand_x"), y = value(start, "action_hand_y");
  const axis = view === "side" ? "x" : "y";
  const split = (s: Sample[]) => value(s, "right_ankle_" + axis) - value(s, "left_ankle_" + axis);
  const initial = split(start);
  let best: Sample[] = [], bestScore = -Infinity;
  for (let i = start.length, j = 0; i < samples.length; i++) {
    const t = samples[i].timeMs;
    while (samples[j].timeMs < t - 210) j++;
    if (t - samples[j].timeMs < 125 || samples[j].timeMs < start.at(-1)!.timeMs + 80) continue;
    const w = samples.slice(j, i + 1);
    const dx = value(w, "action_hand_x") - x, dy = value(w, "action_hand_y") - y;
    const travel = Math.hypot(dx, dy);
    if (!(travel > .13)) continue;
    const spread = w.map(s => Math.hypot((s.features?.action_hand_x ?? NaN) - x - dx,
      (s.features?.action_hand_y ?? NaN) - y - dy)).sort((a,b) => a-b);
    const jitter = spread[Math.floor(.8 * w.length)];
    if (!(jitter < .105)) continue;
    const score = (initial * split(w) < 0 ? 1 : 0) + Math.min(travel, .7) - 3 * jitter;
    if (score > bestScore) { bestScore = score; best = w; }
  }
  return best;
}

export function checkStrike(id: string, view: MotionView, samples: Sample[]): StrikeCheck[] {
  if (!id.endsWith("hau")) return [];
  const unknown = (label: string, cue: string): StrikeCheck => ({label, status: "unknown", cue});
  const lost = samples.some((s,i) => !s.features || (i && s.timeMs - samples[i-1].timeMs > 250));
  if (lost || samples.length < 6) return [unknown("Отслеживание", "Покажи кисти и обе стопы на протяжении удара.")];
  const start = samples.filter((s, i) => i < 3 || s.timeMs <= samples[0].timeMs + 210);
  const end = finishWindow(samples, start, view);
  if (!end.length) return [unknown("Финиш", "На следующем повторе на мгновение задержись в конце удара.")];
  const checks: StrikeCheck[] = [];
  function add(label: string, metric: number, ok: boolean, cue: string, retry = "Покажи обе кисти в кадре.") {
    checks.push(Number.isFinite(metric) ? {label, status: ok ? "pass" : "adjust", cue: ok ? "" : cue} : unknown(label, retry));
  }
  const a = (name: string) => value(start, name), b = (name: string) => value(end, name);
  const height = a("hand_center_y") - (a("left_shoulder_y") + a("right_shoulder_y")) / 2;
  add("Исходная стойка", height, Math.abs(height) < .35, "Начни с кистями у плеча, как в Vom Tag.");
  const high = id === "zwerchhau" || id === "scheitelhau";
  if (high || id === "schielhau") {
    const level = high ? b("nose_y") : (b("left_shoulder_y") + b("right_shoulder_y")) / 2;
    const diff = b("hand_center_y") - level;
    add("Высота рук", diff, diff >= -.12, high ? "На финише оставь кисти на уровне головы." : "Не опускай кисти ниже плеч на финише.",
      high ? "В кадре должны быть видны лицо и обе кисти." : undefined);
  } else {
    // Krumphau rises before it descends. Compare against the chamber,
    // not the shoulder guard (similar projected height to the finish).
    let top = a("hand_center_y");
    if (id === "krumphau") {
      for (let i = 2; i < samples.length && samples[i].timeMs < end[0].timeMs; i++) {
        const y = value(samples.slice(i - 2, i + 1), "hand_center_y");
        if (y > top) top = y;
      }
    }
    const drop = top - b("hand_center_y");
    add("Снижение рук", drop, drop >= (id === "krumphau" ? .24 : .09), "Проведи кисти сверху вниз от замаха до финиша.");
  }
  if (view === "side") {
    const reach = b("hand_center_x") - (b("left_shoulder_x") + b("right_shoulder_x")) / 2;
    add("Вынос рук", reach, reach > .49, "На финише выведи руки дальше вперёд.");
  } else if (id === "krumphau") {
    const gap = b("right_wrist_x") - b("left_wrist_x");
    const shoulders = b("left_shoulder_x") - b("right_shoulder_x");
    const crossed = Math.abs(gap) > .065 && Math.abs(shoulders) > .35 ? gap * Math.sign(shoulders) : NaN;
    add("Скрещение кистей", crossed, crossed > 0, "Проверь скрещение кистей в конце крумпа.", "Камера не различила обе кисти на финише.");
  } else if (id === "scheitelhau") {
    const offset = b("hand_center_x") - b("nose_x");
    add("Центр", offset, Math.abs(offset) <= .23, "Заверши удар по средней линии перед лицом.", "Покажи лицо и обе кисти.");
  } else {
    const across = (b("hand_center_x") - a("hand_center_x")) * Math.sign(a("left_shoulder_x") - a("right_shoulder_x"));
    add("Перенос рук", across, across > .22, "Проведи кисти от правого плеча через середину, как в эталоне.");
  }
  // Frontal ankle height only indicates depth if the separation is clear.
  const axis = view === "front" ? "y" : "x", sign = view === "front" ? -1 : 1;
  const before = sign * (a("right_ankle_" + axis) - a("left_ankle_" + axis));
  const after = sign * (b("right_ankle_" + axis) - b("left_ankle_" + axis));
  const step = Math.min(-before, after);
  const visible = view === "side" || Math.min(Math.abs(before), Math.abs(after)) > .10;
  add("Смена ног", visible ? step : NaN, step > .10, "Начни с левой ногой впереди и вынеси правую вперёд с ударом.",
    "Для проверки шага покажи обе стопы в профиль.");
  return checks;
}

export function checkHint(rows: StrikeCheck[]) {
  return (rows.find(c => c.status === "adjust") ?? rows.find(c => c.status === "unknown"))?.cue;
}

// A passing step towards the lens reverses the vertical ankle order
// while the stance stays narrow on screen. In profile it reverses the
// horizontal order. Only advise after a failed cut, never change a score.
export function suggestedView(samples: Sample[], view: MotionView): MotionView | undefined {
  if (samples.length < 8 || samples.some((s,i)=>i && s.timeMs-samples[i-1].timeMs>250)) return;
  const first=samples[0].timeMs, last=samples.at(-1)!.timeMs;
  if (last-first<550) return;
  const split=(part:Sample[],axis:string) =>
    value(part,"right_ankle_"+axis)-value(part,"left_ankle_"+axis);
  const start=samples.filter(s=>s.timeMs-first<=250);
  const end=samples.filter(s=>last-s.timeMs<=250);
  const x0=split(start,"x"), x1=split(end,"x"), y0=split(start,"y"), y1=split(end,"y");
  if (view==="side" && Math.max(Math.abs(x0),Math.abs(x1))<.5 && y0>.12 && y1<-.12) return "front";
  if (view==="front" && x0*x1<0 && Math.min(Math.abs(x0),Math.abs(x1))>.55 &&
      Math.max(Math.abs(y0),Math.abs(y1))<.12) return "side";
}
