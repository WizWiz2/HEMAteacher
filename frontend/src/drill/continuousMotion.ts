import { reviewStrikeTracking } from "./strikeTracking";
import { checkStrike, checkHint, sideHighCut, reversePass, leadCue } from "./strikeChecks";
import patternsData from './motionPatterns.json';
import modelData from './motionModel.json';
import frontPatternsData from './motionPatterns.front.json';
import frontModelData from './motionModel.front.json';
import type { DrillRuntime } from './types';
import { decide, resampleTimed, prepareSequence, recognize, type RecognitionModel, type TimedFeatures } from './motionRecognition';

interface Template { body: string; frames: number[][] }
interface Pattern { features: string[]; minMs: number; maxMs: number; templates: Template[] }
export interface MotionSample { timeMs: number; vector: number[]; features?: Record<string, number> }
export interface MotionAttempt {
  phase: 'position' | 'armed' | 'moving' | 'failed' | 'passed';
  message: string;
  baseline?: number[];
  last?: MotionSample;
  samples: MotionSample[];
  settledSince?: number;
  lastTurn?: number;
  quietSince?: number;
  similarity?: number;
  stages?: number[];
  feedback?: string[];
  outcome?: 'recognized' | 'incomplete' | 'tracking_lost' | 'other_drill';
  /** Drill the movement was recognised as, when it was not the selected one. */
  lookedLike?: string;
  /** The last settle was not a recognisable whole movement: wait for more movement before re-checking. */
  awaitMove?: boolean;
  /** The previous settled segment may still continue before the retry timeout. */
  pendingReason?: string;
  pendingAmbiguity?: boolean;
  failureReason?: "ambiguous";
  /** Median used only for the side strike's stationary arming gate. */
  positionVector?: number[];
  highPairAt?: number;
  tempo?: number;
  /** Settle time at which the selected drill's whole movement was already observed (ambiguous, kept open): the tempo
   *  of a later acceptance is measured up to here, so the continuation (e.g. the return) does not count as slowness. */
  completeAt?: number;
}
export type MotionView = 'side' | 'front';
// Side and front camera views have separate trigger patterns and recognition models: the front view uses image-plane
// features only (lateral x, vertical y, apparent size for fore/aft), trained on frontal renders and real frontal reps.
const patternsByView: Record<MotionView, Record<string, Pattern>> = { side: patternsData, front: frontPatternsData as Record<string, Pattern> };
export const motionPatternFor = (id: string, view: MotionView = 'side') => patternsByView[view][id] ?? (view === 'front' ? patternsByView.side[id] : undefined);
const models: Record<MotionView, RecognitionModel> = { side: modelData as unknown as RecognitionModel, front: frontModelData as unknown as RecognitionModel };
/** Swap the recognition model (template evaluation and tests). */
export function setRecognitionModel(next: RecognitionModel, view: MotionView = 'side') { models[view] = next; }
export function recognitionModel(view: MotionView = 'side') { return models[view]; }
export const DRILL_NAMES: Record<string, string> = {
  zornhau: 'Zornhau', scheitelhau: 'Scheitelhau', krumphau: 'Krumphau', zwerchhau: 'Zwerchhau', schielhau: 'Schielhau',
  advance: 'шаг вперёд', retreat: 'шаг назад', 'passing-step-forward': 'проходной шаг вперёд', 'passing-step-backward': 'проходной шаг назад',
};
/** Sanity bound for one attempt (time-invariant matching replaces the old 4 s limit). */
export const MAX_ATTEMPT_MS = 10000;
/** Largest tolerated gap between pose frames inside an attempt. */
export const MAX_GAP_MS = 400;
const PRE_ROLL_MS = 300;
const JUMP_HAND = .6, JUMP_FEET = .3;
const extentOf = (pattern: Pattern) => Math.min(...pattern.templates.map(t => Math.max(...t.frames.map(v => distance(v, t.frames[0])))));
const distance = (a: number[], b: number[]) => Math.sqrt(a.reduce((sum,x,i)=>sum+(x-b[i])**2,0)/a.length);

export function trajectoryError(samples: MotionSample[], reference: number[][]): number {
  // Time-resample first: frames duplicated by a slow camera cannot dominate DTW.
  const start=samples[0].timeMs, end=samples.at(-1)!.timeMs;
  if(end<=start)return Infinity;
  let index=0;
  const points=reference.map((_,i)=>{
    const t=start+(end-start)*i/(reference.length-1);
    while(index<samples.length-2 && samples[index+1].timeMs<t)index++;
    const a=samples[index],b=samples[Math.min(index+1,samples.length-1)];
    const ratio=b.timeMs===a.timeMs?0:(t-a.timeMs)/(b.timeMs-a.timeMs);
    return a.vector.map((v,j)=>v+(b.vector[j]-v)*ratio);
  });
  const n=reference.length;
  const costs=Array.from({length:n+1},()=>Array(n+1).fill(Infinity));costs[0][0]=0;
  for(let i=1;i<=n;i++)for(let j=Math.max(1,i-5);j<=Math.min(n,i+5);j++)
    costs[i][j]=distance(points[i-1],reference[j-1])+Math.min(costs[i-1][j],costs[i][j-1],costs[i-1][j-1]);
  return costs[n][n]/n;
}

// A return can start before the settle timer fires. Try the outbound
// portion alone only after a reversal close to the demonstrated finish.
function outboundEnd(samples:MotionSample[],goal:number[],baseline:number[],lastTurn=0) {
  const now=samples.at(-1)!;
  if (now.timeMs-lastTurn<240) return -1;
  let best=samples.length-1;
  for (let i=best-1;i>=0 && now.timeMs-samples[i].timeMs<=360;i--) {
    if(distance(samples[i].vector,goal)<=distance(samples[best].vector,goal)) best=i;
  }
  const end=samples[best];
  if(best<5 || now.timeMs-end.timeMs<90 || end.timeMs<=lastTurn) return -1;
  const error=distance(end.vector,goal);
  if (error>distance(baseline,goal)*.55 || distance(now.vector,goal)-error<.055) return -1;
  const before=samples.slice(0,best).reverse().find(f=>end.timeMs-f.timeMs>=200);
  if(!before) return -1;
  const dot=end.vector.reduce((v,x,i)=>v+(x-before.vector[i])*(now.vector[i]-x),0);
  return dot<0 ? best : -1;
}

// A side-on crossing can be clear while anatomical lead is ambiguous.
// Try a single consistent permutation for the entire segment. Preserve the
// original samples for assessment. Never flip individual noisy frames.
function reviewPass(id:string, samples:MotionSample[], model:RecognitionModel,
  inspection?:import("../diagnostics/bridge").Inspection) {
  if (!reversePass(samples)) return;
  const checks=checkStrike(id,"side",samples);
  if (!checks.some(c=>c.label==="Ведущая нога") ||
      checks.some(c=>c.status!=="pass" && c.label!=="Ведущая нога" && c.label!=="Исходная стойка")) return;
  const aligned=samples.map(s=>{
    const f=s.features!;
    return {timeMs:s.timeMs,features:{...f,left_ankle_x:f.right_ankle_x,right_ankle_x:f.left_ankle_x,
      left_ankle_y:f.right_ankle_y,right_ankle_y:f.left_ankle_y}};
  });
  const frames=resampleTimed(aligned,1000/30);
  const detail:import("../diagnostics/bridge").Inspection={};
  const result=decide(id,frames,model,frames,detail);
  if (inspection) inspection.leadRecovery={result,classifier:detail.classifier};
  if (result.kind==="accepted") return leadCue;
  // The two high cuts overlap in profile. Credit only the observable
  // high exit if the original whole path favoured this pair, the selected
  // template is in range after alignment, and the lift is distinctive.
  if (id!=="zwerchhau" || (result.kind==="other" ? result.drill!=="scheitelhau" : result.incomplete) ||
      !sideHighCut(aligned,model,inspection)) return;
  const seq=prepareSequence(frames,model.pathScales,model.points);
  const own=seq && recognize(seq,model,model.templates.filter(t=>t.drill===id));
  if (own && own.bestDistance<=(model.acceptByDrill?.[id]??model.acceptDistance))
    return leadCue+" Зачтён высокий выход. Клинок не проверен.";
}

export function stepContinuous(runtime: DrillRuntime, id: string, timeMs: number,
  features: Record<string,number> | null, enough: boolean, count: number, view: MotionView = 'side', model: RecognitionModel = models[view], inspection?:import("../diagnostics/bridge").Inspection): DrillRuntime {
  const pattern=motionPatternFor(id,view)!;
  let attempt=runtime.motion ?? {phase:'position' as const,message:'Прими исходную позицию',samples:[]};
  if(attempt.phase==='failed' || attempt.phase==='passed')return runtime;
  const fail=(message:string,outcome:'tracking_lost'|'incomplete'='incomplete',failureReason?:MotionAttempt["failureReason"]):DrillRuntime=>({...runtime,state:'failed',finishedAt:timeMs,match:null,validSince:null,
    motion:{...attempt,phase:'failed',message,outcome,failureReason}});
  if(attempt.last && timeMs<=attempt.last.timeMs)return runtime;
  const vector=pattern.features.map(name=>features?.[name] ?? NaN);
  if(!enough || !vector.every(Number.isFinite)) {
    if(attempt.phase==='moving' && attempt.last && timeMs-attempt.last.timeMs>MAX_GAP_MS)return fail('Камера потеряла движение. Повтори попытку','tracking_lost');
    return {...runtime,validSince:null,motion:attempt.phase==='moving'?{...attempt,message:'Покажи камере руки и стопы'}:{phase:'position',samples:[],message:'Покажи камере руки и стопы'}};
  }
  if(attempt.last && timeMs-attempt.last.timeMs>MAX_GAP_MS) {
    if(attempt.phase==='moving')return fail('Слишком большой разрыв кадров. Повтори попытку','tracking_lost');
    attempt={phase:'position',message:'Прими исходную позицию',samples:[]};
  }
  const sample={timeMs,vector,features:features ?? undefined};
  // Frontal ankles can cross or swap in projection. For a cut, use the
  // visible hand for stillness, keeping feet in the recognition features.
  const frontStrike = view === 'front' && id.endsWith('hau');
  const goal=model.cutEnds?.[id];
  const stillDistance = (a: number[], b: number[]) =>
    frontStrike ? distance(a.slice(0, 2), b.slice(0, 2)) : distance(a, b);
  if(attempt.phase==='position') {
    const nearStart=!id.endsWith('hau') || vector[1] > .55;
    const sideStrike=view==="side"&&id.endsWith("hau");
    // A side ankle landmark can jitter even after the actual guard was held.
    // Use the static pose gate's 100ms / at least three observations
    // (at most 250ms) median only for the ankle coordinates. Keep raw
    // hand stability and the original full-vector bound: actual hand
    // travel and sustained steps still reset the hold. No smoothing
    // of onset, motion or classification.
    const history=sideStrike?[...attempt.samples.filter(s=>timeMs-s.timeMs<=250),sample]:[];
    const span=timeMs-(history.at(-3)?.timeMs??timeMs);
    const windowMs=Math.max(100,Math.min(250,span));
    const recent=history.filter(s=>timeMs-s.timeMs<=windowMs);
    const positionVector=sideStrike&&recent.length>=3?vector.map((v,j)=>{
      if (!pattern.features[j].includes("_ankle_")) return v;
      const values=recent.map(s=>s.vector[j]).sort((a,b)=>a-b);
      return (values[Math.floor((values.length-1)/2)]+values[Math.ceil((values.length-1)/2)])/2;
    }):vector;
    const previous=attempt.positionVector??attempt.last?.vector;
    const stable = !previous || stillDistance(positionVector,previous) < (frontStrike ? .07 : .035);
    const since=nearStart&&stable?(runtime.validSince??timeMs):null;
    if(inspection) {
      inspection.start={nearStart,stable,stillMs:since==null?0:timeMs-since,requiredMs:200,
        ...(sideStrike?{stabilitySamples:recent.length,stabilityWindowMs:windowMs}: {})};
      inspection.why=!nearStart?"Кисти ниже исходного положения":!stable?"Поза меняется":"Проверяю устойчивость";
    }
    const armed=since!==null && timeMs-since>=200;
    return {...runtime,validSince:since,match:null,motion:{phase:armed?'armed':'position',message:armed?'Готов. Выполни движение целиком':'Прими исходную позицию',baseline:vector,last:sample,samples:armed?[]:history,positionVector:!armed&&sideStrike?positionVector:undefined}};
  }
  if(attempt.phase==='armed') {
    // keep a short pre-roll: onset is detected only after the pose has left the baseline, but the movement's start
    // (windup, weight shift) belongs to the attempt for recognition.
    const windowMs=goal ? Math.max(450,4*(timeMs-attempt.last!.timeMs)) : PRE_ROLL_MS;
    const preRoll=[...attempt.samples.filter(s=>s.timeMs>=timeMs-windowMs),attempt.last!];
    // Require sustained hand travel, not a foot shuffle or a noisy frame.
    const handDelta=(a:number[],b:number[])=>Math.hypot(a[0]-b[0],a[1]-b[1]);
    const recent=preRoll.find(f=>timeMs-f.timeMs<=300) ?? attempt.last!;
    // A small adjustment of a compact guard without a step is not
    // the beginning of a passing cut. Keep the pre-roll for the lift.
    const adjusting=goal && view==="side" && id==="zwerchhau" &&
      handDelta(vector,attempt.baseline!)<.3 &&
      Math.abs((features?.root_x??NaN)-(recent.features?.root_x??NaN))<.09;
    const waiting=goal ? adjusting || handDelta(vector,attempt.baseline!)<.12 ||
      handDelta(attempt.last!.vector,attempt.baseline!)<.12 || handDelta(vector,recent.vector)<.07
      : distance(vector,attempt.baseline!)<.045;
    if(inspection) inspection.onset={waiting,adjusting,vector,baseline:attempt.baseline,
      displacement:goal?handDelta(vector,attempt.baseline!):distance(vector,attempt.baseline!),min:goal ? .12 : .045,
      previous:handDelta(attempt.last!.vector,attempt.baseline!),recent:handDelta(vector,recent.vector),recentMin:goal ? .07 : undefined};
    if(inspection) inspection.why=waiting?"Жду выхода из стойки":"Зафиксировано начало движения";
    if(waiting)return {...runtime,motion:{...attempt,last:sample,samples:preRoll}};
    // A landmark teleport (e.g. a left/right ankle swap) at onset, not a fast but real movement: bounded in torso
    // lengths per frame rather than by the template extent (a quick step moves the feet ~0.15 torso per frame).
    if(distance(vector,attempt.last!.vector)>(id.endsWith('hau')?JUMP_HAND:JUMP_FEET) && timeMs-attempt.last!.timeMs<180)return fail('Поза резко перескочила. Повтори движение перед камерой','tracking_lost');
    attempt={...attempt,phase:'moving',message:'Двигайся без остановок',samples:[...preRoll,sample],last:sample};
    return {...runtime,state:'running',startedAt:attempt.samples[0].timeMs,validSince:null,checkpointIndex:1,motion:attempt};
  }
  const startedAt=runtime.startedAt!;
  if(timeMs-startedAt>MAX_ATTEMPT_MS)return fail('Слишком долго: попытка длиннее 10 секунд. Выполни одно движение целиком');
  const samples=[...attempt.samples,sample].slice(-600);
  // Estimate settling over a camera-time window: single-frame wrist jitter
  // must not keep an otherwise finished movement running indefinitely.
  const anchor=attempt.samples.find(s=>s.timeMs>=timeMs-200) ?? attempt.last!;
  const speed=stillDistance(vector,anchor.vector)/Math.max(1,timeMs-anchor.timeMs)*1000;
  const extent=extentOf(pattern);
  // Excursion prevents a frozen pose or an almost stationary wobble from being judged at all.
  const excursion=Math.max(...samples.map(s=>distance(s.vector,attempt.baseline!)));
  const movingFrames=samples.filter((s,i)=>i>0 && distance(s.vector,samples[i-1].vector)>.015).length;
  // Passing steps must swap the feet: in profile their fore/aft order (ankle x), facing the camera their image height
  // (the foot nearer the camera is lower in the image; ankle y).
  const [ca,cb]=view==='front'?[2,3]:[0,1];
  const crossed=!id.startsWith('passing') || (attempt.baseline![ca]-attempt.baseline![cb])*(vector[ca]-vector[cb])<0 && Math.abs(vector[ca]-vector[cb])>.2;
  // In profile a wide mid-step pause can look like a completed step to DTW.
  // Check travel in the camera frame, not ankle x relative to the moving hip.
  // Both feet move in these drills, including the small trailing adjustment.
  const direction = id === 'advance' || id === 'passing-step-forward' ? 1 : -1;
  // Undo the change of torso scale between frames before subtracting
  // absolute positions. Otherwise a camera angle change alone moves the feet.
  const start = samples[0];
  const scaleRatio = (features?.torso_px ?? 1) / (start.features?.torso_px ?? 1);
  const stepped = view !== 'side' || id.endsWith('hau') || [0, 1].every(i =>
    direction * ((vector[4] + vector[i]) * scaleRatio - start.vector[4] - start.vector[i]) > .14);
  const awaitMove=attempt.awaitMove===true && speed<(goal ? .65 : 1);
  const canFinish=stepped && crossed && movingFrames>=4 && excursion>Math.max(.08,extent*.45);
  const quietSince=goal && speed<.65 ? (attempt.quietSince??timeMs) : undefined;
  const settledSince=!awaitMove&&canFinish&&speed<.65?(attempt.settledSince??timeMs):undefined;
  const progressIndex=Math.max(runtime.checkpointIndex,excursion>extent*.6?Math.min(2,count-1):1);
  const settled=settledSince!==undefined && timeMs-settledSince>=200;
  const turn=goal && canFinish && !settled ? outboundEnd(samples,goal,attempt.baseline!,attempt.lastTurn) : -1;
  if(inspection) {
    inspection.segment={durationMs:timeMs-startedAt,limitMs:MAX_ATTEMPT_MS,minMs:pattern.minMs,
      movingFrames,minMovingFrames:4,speed,settleSpeed:.65,excursion,minExcursion:Math.max(.08,extent*.45),
      settledMs:settledSince==null?0:timeMs-settledSince,requiredMs:200,awaitMove,stepped,crossed,
      turnAt:turn>=0?samples[turn].timeMs:undefined,goal,vector};
    inspection.why=!crossed?"Стопы не поменялись местами":!stepped?"Шаг не завершён":
      movingFrames<4?"Недостаточно кадров движения":!canFinish?"Малая амплитуда":
      awaitMove?"Жду продолжения движения":speed>=.65?"Движение продолжается":"Проверяю остановку";
  }
  if((settled || turn>=0) && timeMs-startedAt>=pattern.minMs) {
    // Time-invariant, discriminative decision over the whole attempt (all drills compete).
    if (goal && settled && distance(vector,attempt.baseline!)<extent*.3)
      return fail("Вижу возврат в стойку. Задержись в конце удара на полсекунды.");
    const outbound=turn>=0 ? samples.slice(0,turn+1) : samples;
    // Match the training cadence only after checking real frame gaps.
    const frames=goal ? resampleTimed(outbound,1000/30) : outbound as TimedFeatures[];
    // At a reversal the centred five-frame smoother would pull the
    // endpoint back towards the windup. Extend that boundary by its
    // radius, with no extra time or travel. Never pad the capture itself.
    const end=outbound.at(-1)!;
    const segment=turn>=0 ? [...frames,end,end] : frames;
    const review=id.endsWith("hau") ? reviewStrikeTracking(id,outbound,model,turn>=0,attempt.completeAt,inspection,!!goal) : undefined;
    const decision=review?.original??decide(id,segment,model,attempt.completeAt!==undefined?segment.filter(s=>s.timeMs<=attempt.completeAt!):segment,inspection);
    // A provisional split is not a decision. If the two observed-track
    // interpretations disagree, wait for the finish; a settled
    // disagreement cannot consume a technique attempt.
    if(review&&!review.consistent){
      if(inspection) inspection.why="Несогласованное отслеживание кистей";
      if(turn>=0)return {...runtime,motion:{...attempt,samples,last:sample,lastTurn:timeMs,settledSince,quietSince}};
      return fail("Камера потеряла согласованность кистей. Повтори удар перед камерой","tracking_lost");
    }
    if(inspection) {
      inspection.decision=decision;
      inspection.why=decision.kind==="accepted"?"Распознано":decision.kind==="other"?"Ближе к "+decision.drill:
        decision.incomplete==="path"?"Траектория слишком короткая":decision.incomplete==="stance"?"Стойка не завершена":"Нет уверенного совпадения";
    }
    // A near tie during extension needs a real held finish. Do not
    // carry candidates across another movement or a long pause.
    const highPairAt=decision.kind==="unknown" && decision.highPair ? timeMs : attempt.highPairAt;
    // A tentative split must never penalise an unfinished stroke.
    if(turn>=0 && decision.kind!=="accepted") {
      if(inspection) inspection.why="Проверка разворота · "+inspection.why+". Жду продолжения";
      return {...runtime,motion:{...attempt,samples,last:sample,lastTurn:timeMs,highPairAt,settledSince,quietSince}};
    }
    if (settled && goal && view==="side" && decision.kind==="unknown" && !decision.incomplete &&
        decision.leadCandidate) {
      const message=reviewPass(id,outbound,model,inspection);
      if (message) {
        if (inspection) {
          inspection.classifierDecision=decision;
          inspection.decision={kind:"accepted",basis:"passWithUnverifiedLead"};
          inspection.why=message;
        }
        return {...runtime,state:"completed",checkpointIndex:count-1,finishedAt:timeMs,validSince:null,match:null,
          motion:{...attempt,phase:"passed",samples:outbound,last:end,message,outcome:"recognized",feedback:[message]}};
      }
    }
    // Only resolve an uncertain high-cut pair on a settled side view.
    // Never override another classified cut, a short path or a turn.
    if (decision.kind==="unknown" && !decision.incomplete && settled && view==="side" &&
        id==="zwerchhau" && goal && highPairAt!=null && timeMs-highPairAt<=400 && sideHighCut(outbound,model,inspection)) {
      const message="Высокий выход и проходной шаг зачтены. Направление клинка сбоку не проверено.";
      if (inspection) {
        inspection.classifierDecision=decision;
        inspection.decision={kind:"accepted",basis:"sideHighCut"};
        inspection.why=message;
      }
      return {...runtime,state:"completed",checkpointIndex:count-1,finishedAt:timeMs,validSince:null,match:null,
        motion:{...attempt,phase:"passed",samples:outbound,last:end,message,outcome:"recognized",feedback:[message]}};
    }
    if(decision.kind==='accepted') {
      // The frontal projection can make a return look like a new cut. Use
      // the same trained templates and margin to check the opposite direction.
      if (frontStrike) {
        // A frozen wind-up can already resemble a full cut. The frontal
        // cut must also travel inward from the outside guard. Use the
        // settled median so a single swapped wrist cannot finish the cut.
        const lastX = outbound.filter(s => s.timeMs >= outbound.at(-1)!.timeMs - (turn>=0?90:200)).map(s => s.vector[0]).sort((a,b) => a-b);
        const fromX = attempt.baseline![0], toX = lastX[Math.floor(lastX.length / 2)];
        const minTravel = id === 'zwerchhau' ? .22 : id === 'krumphau' ? .13 : 0;
        if(inspection) inspection.inward={fromX,toX,minTravel};
        if (minTravel && Math.abs(fromX) > .2 && (fromX - toX) * Math.sign(fromX) < minTravel) {
          if(inspection) inspection.why="Недостаточный перенос кистей к центру";
          return {...runtime, motion: {...attempt, samples, last: sample, awaitMove: true,
            settledSince: undefined, message: 'Доведи движение рук до конца удара'}};
        }
        const reverse = [...segment].reverse().map(s => ({ timeMs: timeMs - s.timeMs, features: s.features }));
        const seq = prepareSequence(reverse, model.pathScales, model.points);
        const back = seq && recognize(seq, model, model.templates.filter(t => t.drill === id));
        if(inspection) inspection.reverseDistance=back?.bestDistance;
        if (back && back.bestDistance * model.margin < decision.distance)
          return fail('Похоже на возврат в стойку. Начни удар из исходного положения');
      }
      const measured=review?.affected?review.samples:outbound;
      const feedback=motionFeedback(id,measured,pattern,view,model.finishLean?.[id]);
      if(decision.slow) feedback.unshift(`Движение распознано, но выполнено слишком медленно (примерно в ${decision.tempo.toFixed(1)} раза дольше образцов). Попробуй выполнить его слитно, без пауз.`);
      return {...runtime,state:'completed',checkpointIndex:count-1,finishedAt:timeMs,validSince:null,match:null,
        motion:{...attempt,phase:'passed',samples:measured,last:measured.at(-1),similarity:decision.similarity,tempo:decision.tempo,message:'Движение распознано',outcome:'recognized',feedback:feedback.slice(0,2)}};
    }
    // A partial trajectory can be nearest to a different cut without
    // completing that cut. Require its own completion check as well.
    const rivalDecision=decision.kind==="other"&&goal ? decide(decision.drill,segment,model) : undefined;
    if(inspection&&rivalDecision)inspection.rivalDecision=rivalDecision;
    if(decision.kind==='other' && (!goal || rivalDecision?.kind==='accepted')) {
      return {...runtime,state:'failed',finishedAt:timeMs,match:null,validSince:null,
        motion:{...attempt,phase:'failed',samples,last:sample,lookedLike:decision.drill,outcome:'other_drill',
          message:`Похоже на ${DRILL_NAMES[decision.drill] ?? decision.drill}, а не ${DRILL_NAMES[id] ?? id}. Повтори выбранное движение`}};
    }
    if(distance(vector,attempt.baseline!)<extent*.3)return fail('Движение не удалось уверенно распознать. Повтори цельную попытку');
    // Not a recognisable whole movement yet (e.g. a pause mid-movement): keep the attempt open.
    if(decision.kind==="other") {
      if(rivalDecision?.kind==="unknown"&&!rivalDecision.incomplete)
        return fail(rivalDecision.complete?"Движение завершено, но несколько образцов слишком похожи. Попробуй другой ракурс."
          :"Не удалось уверенно определить тип удара. Попробуй другой ракурс.","incomplete","ambiguous");
      return fail("Вижу только часть движения. Заверши удар и задержись на полсекунды.");
    }
    const completeAt=attempt.completeAt ?? (decision.complete ? timeMs : undefined);
    // A step that has not yet come back into stance is re-checked at the next settle without requiring a new movement
    // burst; a strike stopped short or an ambiguous movement waits for more movement.
    const pendingReason=decision.incomplete==="path" ? "Камера увидела слишком короткую траекторию. Заверши движение и задержись." :
      decision.incomplete==="stance" ? "Камера не увидела завершения шага. Покажи обе стопы." :
      decision.hiddenGrip ? "Покажи обе кисти на финише. Слегка развернись к камере и повтори." :
      decision.complete ? "Два образца слишком похожи. Попробуй другой ракурс." :
      "Движение видно, но нет уверенного совпадения. Проверь ракурс и повтори.";
    return {...runtime,checkpointIndex:progressIndex,motion:{...attempt,pendingReason,pendingAmbiguity:!!decision.complete&&!decision.incomplete&&!decision.hiddenGrip,samples,last:sample,quietSince,settledSince:undefined,awaitMove:decision.incomplete!=='stance',completeAt,message:'Продолжай движение до конца'}};
  }
  if(quietSince!=null && timeMs-quietSince>=1600)
    return fail(attempt.pendingReason ?? (movingFrames<4 ? "Слишком мало кадров движения. Повтори чуть медленнее." :
      !canFinish ? "Камера видит слишком мало движения. Начни из стойки и заверши удар." :
      "Не удалось выделить полный удар. Вернись в стойку и повтори после команды."),
      "incomplete",attempt.pendingReason&&attempt.pendingAmbiguity?"ambiguous":undefined);
  return {...runtime,checkpointIndex:progressIndex,motion:{...attempt,pendingReason:quietSince==null?undefined:attempt.pendingReason,pendingAmbiguity:quietSince==null?undefined:attempt.pendingAmbiguity,samples,last:sample,settledSince,quietSince,awaitMove,message:awaitMove?'Продолжай движение до конца':'Двигайся без остановок'}};
}

/** Observable differences, separate from recognition; no claims about blade/edge. */
function motionFeedback(id: string, samples: MotionSample[], pattern: Pattern, view: MotionView, expectedLean=0): string[] {
  const notes: string[] = [];
  const ranges=(frames:number[][])=>pattern.features.map((_,i)=>Math.max(...frames.map(v=>v[i]))-Math.min(...frames.map(v=>v[i])));
  const measured=ranges(samples.map(s=>s.vector));
  const expected=pattern.templates.map(t=>ranges(t.frames));
  const torso=samples.map(s=>s.features?.torso_angle).filter((v):v is number=>v!==undefined && Number.isFinite(v));
  const finishTorso=torso.slice(-8).sort((a,b)=>a-b);
  if(view==='side' && torso.length>=samples.length*.8 && finishTorso.length>=4 && finishTorso[Math.floor(finishTorso.length/2)]>Math.max(9,expectedLean+5))
    notes.push('К концу движения корпус заметно наклонён вперёд. Попробуй завершить следующую попытку с более вертикальным корпусом.');
  if(id.endsWith('hau')) {
    const hint = checkHint(checkStrike(id, view, samples));
    if (hint) notes.push(hint);
  } else {
    if(Math.max(measured[0],measured[1])<Math.min(...expected.map(v=>Math.max(v[0],v[1])))*.7)
      notes.push('Перемещение стоп меньше, чем в образцах. Попробуй сделать шаг более отчётливо, сохраняя равновесие.');
  }
  if(!notes.length) notes.push('В проверяемых параметрах заметного отклонения не найдено. Остальные детали техники по этому результату не оценены.');
  return notes.slice(0,2);
}
