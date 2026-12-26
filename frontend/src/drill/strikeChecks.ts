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

// In profile the tracker may label a whole pass in reverse. Keep the
// anatomical lead unverified even if the camera clearly saw a crossing.
// A label flip in a wide stance, a shuffle or a camera gap is insufficient.
export function reversePass(samples: Sample[]) {
  if (samples.length < 8 || samples.some((s,i)=>!s.features ||
    (i && s.timeMs-samples[i-1].timeMs>250))) return false;
  const first=samples[0].timeMs, last=samples.at(-1)!.timeMs;
  if (last-first < 450) return false;
  const start=samples.filter(s=>s.timeMs-first<=220);
  const end=samples.filter(s=>last-s.timeMs<=220);
  const a=(k:string)=>value(start,k), b=(k:string)=>value(end,k);
  const scale=b("torso_px")/a("torso_px");
  const travel=b("root_x")*scale-a("root_x");
  const before=a("right_ankle_x")-a("left_ankle_x");
  const after=b("left_ankle_x")-b("right_ankle_x");
  if (!(before>.25 && after>.35 && travel>.45 && Number.isFinite(travel))) return false;
  const gap=samples.map(s=>s.features!.right_ankle_x-s.features!.left_ankle_x);
  if (!gap.every(Number.isFinite) || !gap.some(x=>Math.abs(x)<.25)) return false;
  // Require an approach to the crossing on at least two frames. Reject
  // discontinuous relabelling, or a second crossing during recovery.
  return gap.filter(x=>Math.abs(x)<.45).length>=2 &&
    !gap.some((x,i)=>i && (Math.abs(x-gap[i-1])>.8 || x-gap[i-1]>.45));
}

export const leadCue="Шаг виден. Проверь, что в начале впереди левая нога, а в конце правая.";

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
    const bothHands=view==="side" && Number.isFinite(value(w,"hand_center_x")) && Number.isFinite(value(w,"hand_center_y"));
    const score = (bothHands ? .5 : 0) + (initial * split(w) < 0 ? 1 : 0) + Math.min(travel, .7) - 3 * jitter;
    if (score > bestScore) { bestScore = score; best = w; }
  }
  return best;
}

export function checkStrike(id: string, view: MotionView, samples: Sample[]): StrikeCheck[] {
  if (!id.endsWith("hau")) return [];
  const unknown = (label: string, cue: string): StrikeCheck => ({label, status: "unknown", cue});
  const lost = samples.some((s,i) => !s.features || (i && s.timeMs - samples[i-1].timeMs > (id==="zwerchhau" && view==="side" ? 300 : 250)));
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
  if (view==="side" && before>.10 && after<-.10) {
    if (reversePass(samples.filter(s=>s.timeMs<=end.at(-1)!.timeMs))) {
      checks.push({label:"Смена ног",status:"pass",cue:""},unknown("Ведущая нога",leadCue));
    } else {
      checks.push(unknown("Смена ног","Камера не различила порядок стоп. Покажи шаг целиком."));
    }
    return checks;
  }
  const step = Math.min(-before, after);
  const visible = view === "side" || Math.min(Math.abs(before), Math.abs(after)) > .10;
  add("Смена ног", visible ? step : NaN, step > .10, "Начни с левой ногой впереди и вынеси правую вперёд с ударом.",
    "Для проверки шага покажи обе стопы в профиль.");
  return checks;
}

export function checkHint(rows: StrikeCheck[]) {
  return (rows.find(c => c.status === "adjust") ?? rows.find(c=>c.label==="Ведущая нога") ??
    rows.find(c => c.status === "unknown"))?.cue;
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

// In profile the far wrist is often hidden until extension. For a guided
// high cut, compare the lift and the held height against the actual films.
// This is evidence about the body only. Never infer edge or blade direction.
export function sideHighCut(samples: Sample[], model: import("./motionRecognition").RecognitionModel,
  inspection?:import("../diagnostics/bridge").Inspection) {
  if (samples.length<8 || samples.some((s,i)=>!s.features || (i && s.timeMs-samples[i-1].timeMs>300))) return false;
  const start=samples.filter(s=>s.timeMs-samples[0].timeMs<=220);
  const end=samples.filter(s=>samples.at(-1)!.timeMs-s.timeMs<=220);
  const a=(key:string)=>value(start,key), b=(key:string)=>value(end,key);
  const travel=b("root_x")*b("torso_px")/a("torso_px")-a("root_x");
  const level=b("hand_center_y")-b("nose_y");
  const reach=b("hand_center_x")-(b("left_shoulder_x")+b("right_shoulder_x"))/2;
  const before=a("left_ankle_x")-a("right_ankle_x"), after=b("right_ankle_x")-b("left_ankle_x");
  const closed=samples.some(s=>Math.abs(s.features!.left_ankle_x-s.features!.right_ankle_x)<.25);
  const height=samples.map(s=>s.features!.action_hand_y);
  const peak=Math.max(...height.slice(2).map((_,i)=>[...height.slice(i,i+3)].sort((x,y)=>x-y)[1]));
  const finishHeight=b("action_hand_y"), drop=peak-finishHeight;
  // RMS error in torso lengths. Compare peak, end and descent, so
  // a vertical cut that started higher is not judged on its end alone.
  const scores=model.templates.filter(t=>t.body==="reference").map(t=>{
    const y=t.seq.map(row=>row[1]??NaN);
    const top=Math.max(...y), finish=y.at(-1)!;
    return {id:t.drill,error:Math.hypot(top-peak,finish-finishHeight,top-finish-drop)/Math.sqrt(3)};
  }).sort((x,y)=>x.error-y.error);
  if(inspection) inspection.sideHighCut={travel,level,reach,before,after,closed,peak,finishHeight,drop,scores};
  return Number.isFinite(travel) && scores.length>=2 && scores[0].id==="zwerchhau" && scores[0].error<.15 &&
    scores[1].error-scores[0].error>.05 && height.every(Number.isFinite) &&
    a("action_hand_y")<a("nose_y") && b("hand_center_y")-a("action_hand_y")>.25 &&
    b("hand_center_x")-a("action_hand_x")>.15 && reach>.49 && level>0 &&
    travel>.45 && closed && before>.25 && after>.35;
}
