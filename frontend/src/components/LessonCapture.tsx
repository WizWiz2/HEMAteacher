import { useCallback, type SetStateAction, useEffect, useRef, useState } from "react";
import { assistance, changeProjection, BRIEF_MS, corrections, CUT_COUNT, finish, resetCapture, RETRY_MS, RESULT_MS, revisit, skipPhase, startLesson, stepLesson, type Lesson } from "../drill/lesson";
import type { Drill } from "../drill/types";
import type { ReferenceSet } from "../follow/reference";
import { frameIssue, guide, useLessonVoice } from "../live/lessonGuide";
import type { CameraView, Facing } from "../live/normalize";
import { useLivePose } from "../live/useLivePose";
import { LessonFilm } from "./LessonFilm";
import { LivePoseCanvas } from "./LivePoseCanvas";

interface Props {
  drill:Drill; refs:ReferenceSet; view:CameraView; facing:Facing; initial:Lesson;
  onView:(view:CameraView)=>void; onFacing:(facing:Facing)=>void;
  voice:boolean; onVoice:(enabled:boolean)=>void; onDone:(s:Lesson)=>void; onExit:()=>void;
}

export function LessonCapture({drill,refs,view,facing,initial,voice,onVoice,onDone,onExit,onView,onFacing}:Props) {
  // Commit each sample synchronously, even if React batches renders.
  // The trace must observe exactly the transition used by the lesson.
  const [s,render]=useState(initial);
  const cursor=useRef(initial);
  const set=useCallback((change:SetStateAction<Lesson>)=>{
    cursor.current=typeof change==="function"?change(cursor.current):change;
    render(cursor.current);
  },[]);
  const [mirror,setMirror]=useState(false);
  const [ghost,setGhost]=useState(true);
  const [paused,setPaused]=useState(false);
  const [large,setLarge]=useState(false);
  const [replay,setReplay]=useState(0);
  const [slow,setSlow]=useState(false);
  const [stale,setStale]=useState(false);
  const seen=useRef(0);
  const phase=s.stage==="phase",brief=s.stage==="brief",guard=s.stage==="guard";
  const retry=s.stage==="retry",feedback=s.stage==="feedback",cut=s.stage==="cut";
  const cp=drill.checkpoints[s.index];
  const rawFacing=mirror && view==="side" ? facing==="right"?"left":"right" : facing;
  const live=useLivePose(rawFacing,sample=>{
    seen.current=performance.now();
    if(stale)setStale(false);
    const before=cursor.current, info=sample.inspection;
    const issue=frameIssue(sample,before.stage==="cut");
    if(info) {
      const cue=guide(before,drill,view);
      Object.assign(info,{mode:"lesson",drill:drill.id,stage:before.stage,phase:before.runtime.motion?.phase,
        checkpoint:before.index,attempt:before.attempts.length+1,expected:cue.title,tip:cue.line,
        mirror,facing,rawFacing,issue,paused,elapsedMs:before.elapsed});
    }
    if(paused || document.hidden) {if(info) info.why="Пауза";return;}
    const after=stepLesson(before,drill,{timeMs:sample.timeMs,smoothed:sample.smoothed,features:sample.features,
      enough:sample.enough,view,issue,inspection:info});
    if(info) {
      const cue=guide(after,drill,view);
      Object.assign(info,{next:after.stage,nextPhase:after.runtime.motion?.phase,shown:after.issue??cue.title,
        attempts:after.attempts.length,retries:after.retries,marks:after.marks,
        why:after.issue??after.retryNote??info.why??cue.line});
    }
    set(after);
  },{cameraView:view,trackingMode:"full_body",targetPose:cp.targetPose,projectedCheckpoint:true,
    smoothingMs:cp.smoothingMs??100,targetGhost:ghost && (phase||guard)});
  const {start,live:stream,phase:camera,cameraFacingMode,requestedCamera}=live;
  useEffect(()=>{
    const timer=window.setTimeout(()=>void start(),0);
    return ()=>window.clearTimeout(timer);
  },[start]);
  useEffect(()=>{
    if(stream)setMirror((cameraFacingMode??requestedCamera)==="user");
  },[stream,cameraFacingMode,requestedCamera]);
  useEffect(()=>{
    if(camera!=="ready")return;
    seen.current=performance.now();
    const timer=window.setInterval(()=>{
      if(!paused && !document.hidden && performance.now()-seen.current>1800){
        setStale(true);set(prev=>prev.last==null?prev:resetCapture(prev));
      }
    },500);
    return ()=>window.clearInterval(timer);
  },[camera,paused]);
  useEffect(()=>{
    function background(){if(document.hidden){setPaused(true);set(resetCapture);}}
    function esc(e:KeyboardEvent){if(e.key==="Escape")setLarge(false);}
    document.addEventListener("visibilitychange",background);
    window.addEventListener("keydown",esc);
    return ()=>{document.removeEventListener("visibilitychange",background);window.removeEventListener("keydown",esc);};
  },[]);
  useEffect(()=>{
    if(s.stage==="summary")onDone(s);
  },[s,onDone]);
  useEffect(()=>{setSlow(false);},[s.stage,s.index]);

  const level=assistance(s.elapsed);
  const g=guide(s,drill,view);
  const issue=live.error ? "Камера недоступна" : camera==="requesting" ? "Разреши доступ к камере" :
    camera==="loading"?"Загружаю распознавание…":camera!=="ready"?"Включаю камеру…":
    stale?"Камера не присылает кадры":s.issue;
  const lost=!!issue || paused;
  const holding=(phase||guard) && s.runtime.validSince!=null;
  const checks=!lost && (phase||guard) ? corrections(s,view).filter(c=>c.ok||!holding).slice(0,4) : [];
  const progress=holding ? ((s.runtime.lastPoseMs??0)-s.runtime.validSince!)/cp.holdMs :
    brief?s.elapsed/BRIEF_MS:feedback?s.elapsed/RESULT_MS:retry?s.elapsed/RETRY_MS:0;
  const slowFilm=slow || (phase && level>=3);
  const announce=paused?"Пауза":issue??g.speech;
  const speechKey=lost?announce:[s.stage,s.index,s.tries[s.index],s.attempts.length,s.runtime.motion?.phase,
    phase||guard ? level>=2?level:0 : cut?g.speech:0].join("-");
  useLessonVoice(speechKey,announce,voice && (camera==="ready" || paused),!!issue,!lost && (brief || feedback && !!g.good));

  function again(){
    set(prev=>prev.stage==="phase" || prev.stage==="brief" ? revisit(prev,prev.index) : resetCapture(prev));
    setPaused(false);setReplay(n=>n+1);
  }
  function restartCamera(){
    set(resetCapture); setStale(false); void start();
  }
  const stageTitle=phase||brief?"Фаза "+(s.index+1)+" из "+s.marks.length:
    "Удар "+(feedback?s.attempts.length:Math.min(CUT_COUNT,s.attempts.length+1))+" из "+CUT_COUNT;
  const strikeCue=cut && (s.runtime.motion?.phase==="armed" || s.runtime.motion?.phase==="moving");
  const filmIndex=phase||brief?s.index:guard||retry||cut&&!strikeCue?0:undefined;
  const last=s.attempts.length===CUT_COUNT;
  return <main className={"lesson lesson-active"+(large?" lesson-large":"")}>
    <div className="lesson-top">
      <button className="lesson-text" onClick={onExit}>← К показу</button>
      <strong>{drill.name} · {stageTitle}</strong>
      <button className="lesson-text" onClick={()=>setLarge(!large)}>{large?"Свернуть":"⛶ На весь экран"}</button>
    </div>
    <div className="lesson-track">
      {!s.cutsOnly && drill.checkpoints.map((p,i)=><span key={p.id} className={s.marks[i]??((phase||brief)&&s.index===i?"now":"")}>
        {s.marks[i]==="passed"?"✓ ":s.marks[i]==="skipped"?"– ":(i+1)+" "}{p.title}</span>)}
      <span className={phase||brief?"":"now"}>Удары · {s.attempts.length}/{CUT_COUNT}{s.retries>0?" · без оценки "+s.retries:""}</span>
    </div>
    <div className="lesson-row lesson-angle" role="group" aria-label="Ракурс анализа">
      <span>{view==="side"?"Шаг поперёк кадра":"Шаг к камере"}</span>
      {(["side","front"] as const).map(v=><button key={v} className={s.viewHint===v?"":"ghost"} aria-pressed={view===v}
        onClick={()=>{if(view!==v){set(changeProjection);onView(v);}}}>
        {v==="front"?"Спереди":"Сбоку"}{s.viewHint===v?" · попробовать":""}
      </button>)}
      {view==="side" && <button className="lesson-text" onClick={()=>{set(changeProjection);onFacing(facing==="right"?"left":"right");}}>Лицом {facing==="right"?"→":"←"} ⇄</button>}
    </div>
    <section className={"lesson-command"+(!lost&&g.good?" accepted":"")} role="status">
      <h1>{paused?"Пауза":issue??g.title}</h1>
      <p>{paused?"Продолжи, когда будешь готов.":live.error??(issue? "Встань "+(view==="side"?"боком":"лицом")+" к камере в полный рост. Кисти и стопы должны быть видны.":g.line)}</p>
      {feedback && !lost && <small>{last?"Итоги":"Возврат в стойку"} через {Math.max(1,Math.ceil((RESULT_MS-s.elapsed)/1000))} с</small>}
      {retry && !lost && !s.viewHint && <small>Вернись в Vom Tag и дождись команды «Удар».</small>}
      {!lost && (holding||brief||feedback||retry) && <progress value={Math.min(1,progress)} max={1} aria-label={holding?"Удержание":"Следующий этап"}/>}
      {(live.error||stale) && <button onClick={restartCamera}>Повторить запуск</button>}
    </section>
    <section className="lesson-pair">
      <div className="lesson-demo">
        <LessonFilm refs={refs} id={drill.id} view={view} facing={facing} mirrored={mirror} index={filmIndex} strikeCue={strikeCue}
          slow={slowFilm} paused={paused} replay={replay} title={filmIndex==null?drill.name:cp.title}/>
        <strong>{filmIndex===0?"Исходная позиция":filmIndex==null?"Удар целиком":slowFilm?"Переход медленно":"Переход"}</strong>
      </div>
      <div className="lesson-camera">
        <LivePoseCanvas videoRef={live.videoRef} canvasRef={live.canvasRef} mirrored={mirror}/>
        <span>{camera==="ready"?(mirror?"Камера · зеркало":"Камера"):"Камера · ожидание"}</span>
        {stream && <button className="lesson-swap" disabled={camera!=="ready"} onClick={()=>{set(resetCapture);void live.switchCamera();}}>↺ {(cameraFacingMode??requestedCamera)==="user"?"Основная":"Селфи"}</button>}
      </div>
    </section>
    {!lost && (phase || guard) && <div className="lesson-checks">
      {s.runtime.waitingForChange ? <strong>{guard?"Дождись команды «Удар» в исходной стойке.":"Если уже в этой позе, нажми «Повторить фазу» для новой проверки."}</strong> :
        checks.filter(c=>c.ok||level>0).map(c=><span key={c.name} className={c.ok?"accepted":""}>{c.ok?"✓ ":"△ "}{c.text}</span>)}
    </div>}
    {!lost && level>=4 && (phase||guard||cut) && <div className="lesson-help">
      {phase?"Не получается? Повтори фазу с новой точки или пропусти её без зачёта.":"Вернись в стойку или заверши занятие и посмотри итоги."}
    </div>}
    <div className="lesson-row lesson-actions">
      <button onClick={()=>{set(resetCapture);setPaused(!paused);}}>{paused?"Продолжить":"Пауза"}</button>
      {(phase||brief) && !s.review && <button className="ghost" disabled={s.index===0}
        onClick={()=>{set(revisit(s,s.index-1));setPaused(false);}}>Назад</button>}
      {!feedback && <button className="ghost" onClick={again}>{phase||brief?"Повторить фазу":"Вернуться в стойку"}</button>}
      {filmIndex!==0 && <button className="ghost" onClick={()=>{setReplay(n=>n+1);setSlow(true);setPaused(false);}}>Показать ещё раз</button>}
      {phase && <button className="ghost" onClick={()=>{set(skipPhase);setPaused(false);}}>Пропустить</button>}
      <button className="lesson-text" onClick={()=>{set(startLesson(drill));setPaused(false);}}>Начать заново</button>
      <button className="lesson-text" onClick={()=>onDone(finish(s))}>К итогам</button>
    </div>
    <div className="lesson-row lesson-settings">
      <label><input type="checkbox" checked={voice} onChange={()=>onVoice(!voice)}/> Голос и сигналы</label>
      <label><input type="checkbox" checked={ghost} onChange={()=>setGhost(!ghost)}/> Эталон поверх меня</label>
      <label><input type="checkbox" checked={mirror} onChange={()=>{setMirror(!mirror);set(resetCapture);}}/> Зеркало</label>
      {live.cameraDevices.length>1 && <select aria-label="Устройство камеры" value={live.selectedCameraId} onChange={e=>{set(resetCapture);void live.selectCamera(e.target.value);}}>
        {live.cameraDevices.map((device,i)=><option key={device.deviceId} value={device.deviceId}>{device.label||"Камера "+(i+1)}</option>)}
      </select>}
    </div>
    <small>Камера оценивает видимые движения тела. Хват и ориентацию лезвия проверь с тренером.</small>
  </main>;
}
