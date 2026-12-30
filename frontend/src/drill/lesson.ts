import { DRILL_NAMES, MAX_GAP_MS } from "./continuousMotion";
import { checkHint, checkStrike, suggestedView, type StrikeCheck } from "./strikeChecks";
import { stepDrill } from "./drillEngine";
import { liveCues } from "./feedback";
import type { Drill, DrillRuntime } from "./types";
import type { CameraView } from "../live/normalize";

export const CUT_COUNT = 3;
export const BRIEF_MS = 1700;
export const RETRY_MS = 3000;
export const RESULT_MS = 4200;
export type Stage = "phase" | "brief" | "guard" | "cut" | "retry" | "feedback" | "summary";
type Mark = "passed" | "skipped";
type Attempt = { ok: boolean; note: string; checks: StrikeCheck[] };
export interface Lesson {
  stage: Stage;
  index: number;
  marks: (Mark | undefined)[];
  tries: number[];
  reviewed: number[];
  attempts: Attempt[];
  retries: number;
  retryReasons: Record<string,number>;
  retryNote?: string;
  viewHint?: CameraView;
  cutsOnly: boolean;
  elapsed: number;
  last?: number;
  issue?: string;
  runtime: DrillRuntime;
  review: boolean;
}
export interface Observation {
  inspection?:import("../diagnostics/bridge").Inspection;
  timeMs: number;
  smoothed: Record<string,number> | null;
  features: Record<string,number> | null;
  enough: boolean;
  issue?: string;
  view: CameraView;
}
function ready(index = 0): DrillRuntime {
  return {state:"ready",checkpointIndex:index,validSince:null,match:null};
}
export function startLesson(drill: Drill): Lesson {
  return {stage:"phase",reviewed:[],index:0,marks:drill.checkpoints.map(()=>undefined),
    tries:drill.checkpoints.map(()=>1),attempts:[],retries:0,retryReasons:{},cutsOnly:false,elapsed:0,runtime:ready(),review:false};
}

// A brief stop is useful at the boundaries. In transit only sample the
// shape briefly, then let the user practise the continuous motion separately.
export function forLesson(drill: Drill): Drill {
  return {...drill,checkpoints:drill.checkpoints.map((cp,i,all) =>
    i > 0 && i < all.length-1 ? {...cp,holdMs:180} : cp)};
}

function enter(s:Lesson, stage:Stage, index = s.index, runtime = ready()): Lesson {
  return {...s,stage,index,elapsed:0,last:undefined,issue:undefined,retryNote:undefined,runtime};
}

export function repeatCuts(s:Lesson): Lesson {
  return {...enter(s,"guard",0),attempts:[],retries:0,retryReasons:{},viewHint:undefined,review:false,cutsOnly:s.marks.every(m=>m===undefined)};
}

export function revisit(s:Lesson, index:number, review = s.review): Lesson {
  if (index<0 || index>=s.marks.length) return s;
  const tries = s.tries.slice();
  tries[index]++;
  // Re-entering a checkpoint explicitly starts a fresh pose check, useful
  // when an earlier wrist estimate left no travel towards the next target.
  return {...enter(s,"phase",index,ready(index)),tries,review,
    marks:s.marks.map((mark,i) => (review ? i===index : i>=index) ? undefined : mark),
    attempts:review ? s.attempts : []};
}

export function finish(s:Lesson): Lesson {
  return {...enter(s,"summary"),review:false};
}

function advance(s:Lesson): Lesson {
  if (s.review) return finish(s);
  if (s.index === s.marks.length-1) return enter(s,"guard",0);
  return enter(s,"phase",s.index+1,s.runtime);
}

export function skipPhase(s:Lesson): Lesson {
  if (s.stage !== "phase") return s;
  const marks = s.marks.slice();
  marks[s.index]="skipped";
  return advance({...s,marks,runtime:ready(s.index+1)});
}

export function resetCapture(s:Lesson): Lesson {
  if (s.stage==="cut" || s.stage==="retry") return enter(s,"guard",0);
  return {...s,last:undefined,issue:undefined,
    runtime:{...s.runtime,validSince:null,lastPoseMs:undefined,match:null,waitingForChange:false}};
}

// Do not compare wrists, holds or motion samples across projections.
export function changeProjection(s:Lesson): Lesson {
  const reset=resetCapture(s);
  const runtime=ready(reset.stage==="brief" ? reset.index+1 : reset.index);
  return {...reset,runtime,viewHint:undefined};
}

export function assistance(ms:number) {
  return ms >= 20000 ? 4 : ms >= 10000 ? 3 : ms >= 5000 ? 2 : ms >= 2000 ? 1 : 0;
}

function record(s:Lesson, runtime:DrillRuntime, checks:StrikeCheck[]):Lesson {
  const ok = runtime.state==="completed";
  const other=runtime.motion?.lookedLike;
  const detail=checkHint(checks)??"Все отдельные проверки пройдены. По ним одним тип удара определить нельзя.";
  const note = ok ? runtime.motion?.feedback?.[0] ?? "Движение распознано."
    : other ? "Траектория ближе к "+(DRILL_NAMES[other]??other)+". "+detail : "Не удалось распознать удар.";
  return {...enter(s,"feedback"),viewHint:undefined, attempts:[...s.attempts,{ok,note,checks}]};
}

// Broad tolerances overlap for a few cuts. A stationary finish can satisfy
// the guard checklist, especially in profile. Require a genuine return.
function nearerGuard(drill:Drill, features:Observation["smoothed"]) {
  const distance = (i:number) => {
    const p=drill.checkpoints[i].targetPose!.landmarks;
    return Math.hypot(...["left_wrist","right_wrist"].flatMap(k=>[
      (features?.[k+"_x"] ?? NaN)-p[k].x,(features?.[k+"_y"] ?? NaN)-p[k].y,
    ]));
  };
  return distance(0)<distance(drill.checkpoints.length-1);
}

function retry(s:Lesson,retryNote:string,viewHint?:CameraView):Lesson {
  const retryReasons={...s.retryReasons,[retryNote]:(s.retryReasons[retryNote]??0)+1};
  return {...enter(s,"retry",0),retries:s.retries+1,retryReasons,retryNote,viewHint};
}

export function stepLesson(s:Lesson, drill:Drill, o:Observation):Lesson {
  if (s.stage==="summary" || (s.last!=null && o.timeMs<=s.last)) return s;
  const dt = s.last==null ? 0 : o.timeMs-s.last;
  const gap = dt > MAX_GAP_MS;
  if (gap && s.stage==="cut" && s.runtime.motion?.phase==="moving") {
    return retry(s,"Камера потеряла движение больше чем на 0,4 с. Вернись в Vom Tag.");
  }
  // Never count a missing observation as a bad attempt. In particular,
  // re-arm from the guard rather than appending a return to a broken cut.
  if (s.stage==="cut" && o.issue && s.last!=null && !gap) return {...s,issue:o.issue};
  if ((o.issue && s.stage!=="feedback" && s.stage!=="retry" && s.stage!=="brief") || gap && s.stage==="cut") {
    const reset = resetCapture(s);
    return {...reset,issue:o.issue ?? "Пропали кадры. Вернись в Vom Tag."};
  }
  const next = {...s,issue:undefined,last:o.timeMs,elapsed:s.elapsed+(gap?0:dt)};
  if (s.stage==="brief") return next.elapsed>=BRIEF_MS ? advance(next) : next;
  if (s.stage==="retry") return next.elapsed>=RETRY_MS ? enter(next,"guard",0) : next;
  if (s.stage==="feedback") {
    if (next.elapsed<RESULT_MS) return next;
    return s.attempts.length>=CUT_COUNT ? finish(next) : enter(next,"guard",0);
  }
  const sample = {inspection:o.inspection,type:"sample" as const,timeMs:o.timeMs,cameraView:o.view};
  if (s.stage==="phase") {
    const r = stepDrill(s.runtime,drill,{...sample,mode:"poses",features:o.smoothed,enoughSamples:o.enough});
    if (r.state!=="completed" && r.checkpointIndex===s.index) return {...next,runtime:r};
    const marks = s.marks.slice();
    marks[s.index]="passed";
    return {...enter(next,"brief",s.index,r),marks,reviewed:s.review?[...s.reviewed,s.index]:s.reviewed};
  }
  // Re-arm each time from an actual shoulder guard. The continuous
  // recognizer by itself also accepts a stationary high finish as a start.
  if (s.stage==="guard") {
    const back=nearerGuard(drill,o.smoothed);
    if(o.inspection) o.inspection.nearerGuard=back;
    // A compact guard can sit directly by the shoulder in profile.
    // Only extend the rear bound, for re-arming with both hands visible.
    const f=o.smoothed, guard=drill.checkpoints[0];
    const compact=drill.id==="zwerchhau" && o.view==="side" && f && f.hand_center_x>=0 && f.hand_center_x<.26 &&
      Math.abs(f.hand_center_y-(f.left_shoulder_y+f.right_shoulder_y)/2)<.25 && f.hand_distance<.45;
    const target=compact ? {...drill,checkpoints:[{...guard,featureTolerances:{
      ...guard.featureTolerances,hand_center_x:.74}},...drill.checkpoints.slice(1)]} : drill;
    const r = stepDrill(s.runtime,target,{...sample,mode:"poses",features:o.smoothed,enoughSamples:o.enough && back});
    if (r.checkpointIndex===0) return {...next,runtime:{...r,waitingForChange:o.enough && !back}};
    return enter(next,"cut",0,stepDrill(ready(),drill,{...sample,mode:"motion",features:o.features,enoughSamples:true}));
  }
  // The user can move out of the guard during the second stability
  // check. Never arm on the held finish and then score the recovery.
  if (o.view==="side" && s.runtime.motion?.phase==="position" && o.features &&
      o.features.action_hand_x > .55 && o.features.action_hand_y > o.features.nose_y &&
      (!Number.isFinite(o.features.hand_center_x) || !nearerGuard(drill,o.features))) {
    if(o.inspection) o.inspection.why="Выход до команды. Вернись в Vom Tag.";
    return enter(next,"guard",0);
  }
  const r = stepDrill(s.runtime,drill,{...sample,mode:"motion",features:o.features,enoughSamples:true});
  if(o.inspection && r.motion) {
    const {phase,message,outcome,lookedLike,feedback,similarity,tempo}=r.motion;
    o.inspection.motion={phase,message,outcome,lookedLike,feedback,similarity,tempo};
    if(outcome) o.inspection.why=message;
  }
  if (r.state==="completed" || r.state==="failed") {
    if (r.motion?.outcome==="tracking_lost") return {...enter(next,"guard",0),issue:"Потерял движение. Вернись в Vom Tag."};
    const samples=r.motion?.samples??[];
    const checks=checkStrike(drill.id,o.view,samples);
    if (o.inspection) o.inspection.checks=checks;
    if (r.motion?.outcome==="recognized" || r.motion?.outcome==="other_drill") return record(next,r,checks);
    const viewHint=suggestedView(samples,o.view);
    if (o.inspection) o.inspection.viewHint=viewHint;
    // Missing endpoints and low-confidence segments are acquisition
    // problems. Only a classified movement takes a slot in the series.
    const correction=checks.find(c=>c.status==="adjust");
    const step=checks.find(c=>c.label==="Смена ног");
    const lead=checks.find(c=>c.label==="Ведущая нога");
    const retryNote=r.motion?.failureReason==="ambiguous" ? r.motion.message+(correction?" "+correction.cue:"") :
      viewHint==="front" ? "Похоже, ты шагаешь к камере. Выбери «Спереди» или встань боком." :
      viewHint==="side" ? "Похоже, ты шагаешь поперёк кадра. Выбери «Сбоку» или встань лицом к камере." :
      correction ? correction.cue :
      lead ? lead.cue :
      o.view==="side" && step?.status==="unknown" ? step.cue :
      r.motion?.message??"Не удалось выделить удар.";
    return retry(next,retryNote,viewHint);
  }
  if (r.motion?.phase==="position" && next.elapsed>2500) return enter(next,"guard",0);
  return {...next,runtime:r};
}

export function recommend(s:Lesson) {
  if (s.cutsOnly) return null;
  const skip = s.marks.findIndex(m=>m!=="passed");
  if (skip>=0) return skip;
  const pending=s.tries.map((count,i)=>s.reviewed.includes(i)?0:count);
  const hardest=Math.max(...pending);
  return hardest>1 ? pending.indexOf(hardest) : null;
}

const steps:Record<string,string[]> = {
  zornhau:["Начни рубку от плеча. Проведи клинок по диагонали.","Выведи руки вперёд с проходным шагом.","Заверши диагональ и закончи шаг."],
  zwerchhau:["Подними руки к голове.","Проведи клинок поперёк с шагом.","Заверши шаг, сохраняя руки высоко."],
  schielhau:["Подними руки и начни разворот клинка.","Выведи руки вперёд с шагом.","Заверши шаг и удержи линию клинка."],
  scheitelhau:["Подними руки над головой.","Шагни и направь клинок вниз по центру."],
  krumphau:["Подними руки для замаха.","Проведи клинок по дуге, скрещивая кисти.","Заверши шаг и останови клинок."],
};
export function instruction(id:string,i:number) {
  return i===0 ? "Прими Vom Tag. Меч у правого плеча." : steps[id][i-1];
}

export function corrections(s:Lesson, view:CameraView) {
  const match=s.runtime.match;
  return liveCues(match,8).map(c => {
    if (view!=="front" || c.ok) return c;
    if (c.name==="hand_center_x") return {...c,text:(match?.features.hand_center_x.delta ?? 0)>0 ? "Кисти к правому плечу" : "Кисти к левому плечу"};
    if (c.name==="torso_angle") return {...c,text:"Выровняй наклон корпуса"};
    return c;
  });
}
