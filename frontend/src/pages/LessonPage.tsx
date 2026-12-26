import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getDrill } from "../api";
import { drillDescription } from "../catalog";
import { ReferenceStill, stillBounds } from "../components/ReferenceStill";
import { LessonFilm } from "../components/LessonFilm";
import { ReturnLink, Unavailable } from "../components/ReturnLink";
import { adaptDrillForCameraView } from "../drill/cameraView";
import { CUT_COUNT, forLesson, instruction, recommend, repeatCuts, revisit, startLesson, type Lesson } from "../drill/lesson";
import { withReferencePhases } from "../drill/referencePhases";
import type { Drill } from "../drill/types";
import { loadReferences, type ReferenceSet } from "../follow/reference";
import type { CameraView, Facing } from "../live/normalize";
import { LessonCapture } from "../components/LessonCapture";
import "../lesson.css";

export function LessonPage({id}:{id:string}) {
  const [data,setData]=useState<[Drill,ReferenceSet]>();
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    Promise.all([getDrill(id),loadReferences()]).then(value=>{if(active)setData(value);})
      .catch(()=>{if(active)setError("Не удалось загрузить урок. Обнови страницу.");});
    return ()=>{active=false;};
  },[id]);
  if(error) return <Unavailable message={error}/>;
  return data ? <LessonBook base={data[0]} refs={data[1]}/> : <p>Открываю урок…</p>;
}

function LessonBook({base,refs}:{base:Drill;refs:ReferenceSet}) {
  const [params]=useSearchParams();
  const [view,setView]=useState<CameraView>(params.get("view")==="front"?"front":"side");
  const [facing,setFacing]=useState<Facing>(params.get("facing")==="left"?"left":"right");
  const [session,setSession]=useState<Lesson|null>(null);
  const [preview,setPreview]=useState<number>();
  const [slow,setSlow]=useState(false);
  const [paused,setPaused]=useState(false);
  const [voice,setVoice]=useState(true);
  const [replay,setReplay]=useState(0);
  const drill=useMemo(()=>forLesson(withReferencePhases(adaptDrillForCameraView(base,view)!,refs,view)),[base,view,refs]);
  const {id,name,checkpoints}=drill;
  const bounds=useMemo(()=>stillBounds(checkpoints.map(cp=>cp.targetPose!.frame!)),[checkpoints]);
  const query="view="+view+"&facing="+facing;
  const series="/follow?drill="+id+"&"+query;
  const practice="/drills/"+id+"?"+query+"&practice=";
  const focus=preview==null ? null : checkpoints[preview];
  const stage=session?.stage;
  useEffect(()=>{window.scrollTo(0,0);},[stage==="summary",session===null]);
  function show(i?:number) {
    setPreview(i); setPaused(false); setReplay(n=>n+1);
  }
  if (session && stage!=="summary") return <LessonCapture
    drill={drill} refs={refs} initial={session} view={view} facing={facing} onView={setView} onFacing={setFacing}
    voice={voice} onVoice={setVoice} onDone={s=>setSession(s)} onExit={()=>{setSession(null);show();}}/>;
  if (session) {
    const weak=recommend(session);
    const hits=session.attempts.filter(a=>a.ok).length;
    const complete=session.attempts.length===CUT_COUNT;
    const passed=session.marks.filter(m=>m==="passed").length;
    return <main className="lesson stack">
      <div className="lesson-top"><ReturnLink group="meisterhau"/><span className="rubric">{name} · ИТОГИ</span></div>
      <section className="manuscript-panel lesson-results">
        <h1>{complete?(session.cutsOnly?"Серия завершена":"Урок завершён"):"Итоги занятия"}</h1>
        <div className="lesson-report">
          <div><h2>{session.cutsOnly?"Фазы вне серии":<>Фазы · {passed} из {checkpoints.length}</>}</h2>
            {checkpoints.map((cp,i)=><div key={cp.id} className="lesson-line">
              <button className="lesson-text" onClick={()=>setSession(revisit(session,i,true))}>{cp.title} ↻</button>
              <strong className={session.marks[i]==="passed"?"accepted":""}>{session.marks[i]==="passed"
                ? session.tries[i]===1?"✓ Зачтено":"✓ С попытки № "+session.tries[i]
                : session.marks[i]==="skipped"?"Пропущено":"Без проверки"}</strong>
            </div>)}
          </div>
          <div><h2>Удары · {session.attempts.length ? hits+" из "+session.attempts.length : session.retries?"нет оценки":"без попыток"}</h2>
            {session.attempts.map((a,i)=><div key={i} className="lesson-note"><strong className={a.ok?"accepted":""}>
              {i+1}. {a.ok?"Зачтён":"Похож на другой удар"}</strong> {a.note}
              <div className="lesson-checks">{a.checks.map(c=><span key={c.label} className={c.status==="pass"?"accepted":""}>
                {c.status==="pass"?"✓ ":c.status==="adjust"?"△ ":"? "}{c.label}
              </span>)}</div>
            </div>)}
            {session.retries>0 && <div className="lesson-note">
              <strong>Без оценки · {session.retries}</strong> Эти повторы не расходуют попытки.
              {Object.entries(session.retryReasons).map(([text,count])=><p key={text}>{count} × {text}</p>)}
            </div>}
            {!session.attempts.length && !session.retries && <p>Камера ещё не проверяла слитное движение.</p>}
          </div>
        </div>
        <p>{weak!==null?"Стоит повторить фазу «"+checkpoints[weak].title+"».":
          session.viewHint?"Проверь ракурс камеры перед новой серией. Для шага к камере выбери «Спереди», для шага поперёк кадра — «Сбоку».":
          hits<CUT_COUNT?"Дождись команды «Удар». Задержись в конце удара на полсекунды.":"Закрепи движение в серии с эталоном."}</p>
        <div className="lesson-row">
          {weak!==null && <button onClick={()=>setSession(revisit(session,weak,true))}>Повторить фазу «{checkpoints[weak].title}»</button>}
          <button onClick={()=>setSession(repeatCuts(session))}>Повторить три удара</button>
          <button className="ghost" onClick={()=>setSession(startLesson(drill))}>Повторить урок</button>
          <Link className="button" to={series}>Серия с эталоном →</Link>
          <button className="lesson-text" onClick={()=>{setSession(null);show();}}>К демонстрации</button>
        </div>
      </section>
    </main>;
  }

  return <main className="lesson stack">
    <div className="lesson-top"><ReturnLink group="meisterhau"/><span className="rubric">Школа мастер-ударов</span></div>
    <section className="lesson-intro manuscript-panel">
      <div className="lesson-screen">
        <div className="lesson-row lesson-view">
          <span>Ракурс камеры</span>
          <button className="ghost" aria-pressed={view==="side"} onClick={()=>setView("side")}>Сбоку</button>
          <button className="ghost" aria-pressed={view==="front"} onClick={()=>setView("front")}>Спереди</button>
          {view==="side" && <button className="lesson-text" onClick={()=>setFacing(facing==="right"?"left":"right")}>Лицом {facing==="right"?"→":"←"} ⇄</button>}
        </div>
        {focus && <div className="lesson-selected">{focus.title} · <button className="lesson-text" onClick={()=>show()}>Весь удар</button></div>}
        <LessonFilm {...{refs,id,view,facing,slow,paused,replay}} index={preview} title={focus?.title??name}/>
        <div className="lesson-row lesson-player">
          <button className="ghost" onClick={()=>setPaused(!paused)} disabled={preview===0}>{paused?"▶ Продолжить":"Ⅱ Пауза"}</button>
          <button className="ghost" onClick={()=>show(preview)}>↻ Повторить</button>
          <button className="ghost" disabled={preview===0} aria-pressed={slow} onClick={()=>{setSlow(!slow);setPaused(false);}}>{preview===undefined?"½ скорости":"Медленнее"}</button>
        </div>
      </div>
      <div className="lesson-plan">
        <span className="rubric">MEISTERHAU · {checkpoints.length} ФАЗЫ</span>
        <h1>{name}</h1><p>{drillDescription(base)}</p>
        {preview!=null && focus ? <div className="lesson-focus"><span className="rubric">ФАЗА {preview+1} ИЗ {checkpoints.length}</span>
          <h2>{focus.title}</h2><p>{instruction(id,preview)}</p>
          <div className="lesson-row"><button className="ghost" disabled={preview===0} onClick={()=>show(preview-1)}>← Назад</button>
            <button className="ghost" disabled={preview===checkpoints.length-1} onClick={()=>show(preview+1)}>Дальше →</button>
          </div>
          <Link to={practice+"pose&pose="+preview}>Проверить только эту позу →</Link>
        </div> : <ol>
          <li><strong>Посмотри удар</strong>Шагаешь к камере — выбери «Спереди». Шагаешь поперёк кадра — «Сбоку».</li>
          <li><strong>Пройди по фазам</strong>Здесь проверяются отдельные позы. После сигнала переходи к следующей.</li>
          <li><strong>Сделай три удара</strong>Теперь проверяется вся траектория. Бей по команде, замри на полсекунды и дождись оценки.</li>
        </ol>}
        <div className="lesson-row">
          <button onClick={()=>setSession(startLesson(drill))}>Начать разучивание →</button>
          <button className="ghost" onClick={()=>setSession(repeatCuts(startLesson(drill)))}>Сразу три удара</button>
        </div>
        <p className="muted">Понадобится камера. Встань в полный рост, чтобы были видны кисти и стопы.</p>
        <div className="lesson-row">
          <Link to={practice+"pose&pose=0"}>Только Vom Tag</Link>
          <Link to={practice+"motion"}>Удар целиком</Link>
          <Link to={series}>Серия с эталоном</Link>
        </div>
      </div>
    </section>
    <section aria-label="Просмотр фаз" className="lesson-preview">
      <div className="lesson-top"><h2>Разбор по фазам</h2>
        <button className="lesson-text" onClick={()=>show()}>↻ Весь удар</button>
      </div>
      <div className="lesson-plates">
        {checkpoints.map((cp,i)=><button className="ghost" key={cp.id} aria-pressed={preview===i} onClick={()=>{
          show(i);
          document.querySelector(".lesson-intro")?.scrollIntoView({block:"nearest"});
        }}>
          <ReferenceStill frame={cp.targetPose!.frame!} title={cp.title} view={view} facing={facing} bounds={bounds}/>
          <span>{i+1} · {cp.title}</span>
        </button>)}
      </div>
    </section>
  </main>;
}
