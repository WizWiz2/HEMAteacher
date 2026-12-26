import { frameCheck, frameRate, type FrameCheckItem } from "../follow/frameCheck";
import { activePoseDelegate } from "../live/poseLandmarker";
import type { FramingAssessment } from "../live/framing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ReturnLink } from "../components/ReturnLink";
import { DRILL_NAMES, type MotionView } from "../drill/continuousMotion";
import { useLivePose, type LiveSample } from "../live/useLivePose";
import type { RawPose } from "../live/landmarks";
import type { Facing } from "../live/normalize";
import { RepCounter, isStrike, summarize, type CounterPhase, type FollowRep, type FollowSummary } from "../follow/repCounter";
import { PANEL_STYLE, REFERENCE_STYLE, drawSkeleton, loadReferences, loopProgress, placePose, poseAt, referenceBounds, referenceKey, type ReferenceClip, type ReferenceSet } from "../follow/reference";
import { bodyAnchor, containBox, followAnchor, placeGhost, type GhostAnchor } from "../follow/ghostAlign";
import { drawMaster, loadAtlas, type Atlas } from "../follow/engravedMotion";
import "../follow/follow.css";

import { strikes, steps } from "../catalog";
const TEMPOS = [{value: 0.5, label: "Медленно · ½"}, {value: 0.75, label: "Спокойно · ¾"}, {value: 1, label: "Как у эталона"}];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pluralRules = new Intl.PluralRules("ru");
function repsLabel(n: number) {
  const form = pluralRules.select(n);
  return `${n} ${form === "one" ? "повтор" : form === "few" ? "повтора" : "повторов"}`;
}

/** Soft reading of the score: renders as references make 40-60 a normal live repetition, so no verdict below that. */
function similarityBand(sim: number): string {
  if (sim >= 70) return "Траектория близка к эталону";
  if (sim >= 35) return "Сравни траекторию с предыдущими повторами";
  return "Движение сильно отличается от эталона";
}

export function FollowAlongPage() {
  const [params] = useSearchParams();
  const chosen = params.get("drill") ?? "";
  const [drill, setDrill] = useState([...strikes,...steps].includes(chosen) ? chosen : "zornhau");
  const [view, setView] = useState<MotionView>(params.get("view") === "side" ? "side" : "front");
  const [facing, setFacing] = useState<Facing>(params.get("facing") === "left" ? "left" : "right");
  const [tempo, setTempo] = useState(0.75);
  const [illustrated, setIllustrated] = useState(true);
  const [atlas, setAtlas] = useState<Atlas | null>(null);
  const [artError, setArtError] = useState(false);
  const [clipError, setClipError] = useState(false);
  const [ghost, setGhost] = useState(true);
  const [cameraExpanded, setCameraExpanded] = useState(false);
  const [sound, setSound] = useState(true);
  const [refs, setRefs] = useState<ReferenceSet | null>(null);
  const [session, setSession] = useState<"idle" | "running" | "done">("idle");
  const [reps, setReps] = useState<FollowRep[]>([]);
  const [phase, setPhase] = useState<CounterPhase>("waiting");
  const [framing, setFraming] = useState("");
  const [summary, setSummary] = useState<FollowSummary | null>(null);
  const [flash, setFlash] = useState(0);
  const [check, setCheck] = useState<FrameCheckItem[]>([]);
  const lastFraming = useRef<{f: FramingAssessment; at: number} | null>(null);
  const sampleTimes = useRef<number[]>([]);

  const counter = useRef<RepCounter>(new RepCounter(drill, view));
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const lastRaw = useRef<RawPose | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const refCanvas = useRef<HTMLCanvasElement>(null);
  const ghostCanvas = useRef<HTMLCanvasElement>(null);
  const clock = useRef({ at: performance.now(), position: 0 });
  const anchor = useRef<GhostAnchor | null>(null);
  const settings = useRef({drill, view, tempo, ghost, facing, sound});
  settings.current = {drill, view, tempo, ghost, facing, sound};

  useEffect(() => {
    void loadReferences().then(setRefs).catch(() => setClipError(true));
    void loadAtlas().then(setAtlas).catch(() => { setArtError(true); setIllustrated(false); });
  }, []);
  useEffect(() => {
    counter.current = new RepCounter(drill, view);
    clock.current = { at: performance.now(), position: 0 };
    setReps([]); setSummary(null); setPhase("waiting");
    setSession(s => (s === "running" ? "running" : "idle"));
  }, [drill, view, facing]);

  const clip: ReferenceClip | null = refs?.clips[referenceKey(view, drill)] ?? null;
  // Fit the whole loop (steps travel) into the reference panel.
  const bounds = useMemo(() => {
    if (!clip || !refs) return null;
    return referenceBounds(refs, clip);
  }, [clip, refs]);

  useEffect(() => {
    if (!cameraExpanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setCameraExpanded(false); };
    window.addEventListener("keydown", escape);
    return () => { document.body.style.overflow = previous; window.removeEventListener("keydown", escape); };
  }, [cameraExpanded]);

  const beep = useCallback(() => {
    if (!settings.current.sound || !audio.current) return;
    const ctx = audio.current, osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.value = 784;
    gain.gain.setValueAtTime(.1, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .15);
    osc.start(); osc.stop(ctx.currentTime + .16);
  }, []);

  const onSample = useCallback((sample: LiveSample) => {
    lastRaw.current = sample.raw;
    const now = performance.now();
    const handsMissing = isStrike(settings.current.drill) && !Number.isFinite(sample.features?.action_hand_y);
    lastFraming.current = { f: handsMissing && sample.framing.ready
      ? { ...sample.framing, ready: false, missing: ["wrists"], message: "НЕ ВИЖУ КИСТИ · покажи руки в кадре" }
      : sample.framing, at: now };
    sampleTimes.current.push(now);
    while (sampleTimes.current.length && sampleTimes.current[0] < now - 2000) sampleTimes.current.shift();
    const f = handsMissing ? lastFraming.current.f : sample.motionFraming ?? sample.framing;
    setFraming(prev => (prev === f.message ? prev : f.message));
    const usable = sample.motionUsable ?? sample.usable;
    const info=sample.inspection;
    if(info) Object.assign(info,{mode:"follow",drill:settings.current.drill,stage:sessionRef.current,
      phase:counter.current.phase,expected:settings.current.drill,issue:usable?undefined:f.message});
    if (sessionRef.current !== "running") return;
    const returns=counter.current.returns;
    const rep = counter.current.push({timeMs: sample.timeMs, features: usable ? sample.features : null});
    if(info) Object.assign(info,{nextPhase:counter.current.phase,rep,count:counter.current.reps.length,
      why:!usable?f.message:rep?"Повтор засчитан":returns!==counter.current.returns?"Возврат в стойку":
        counter.current.phase==="moving"?"Жду завершения движения":counter.current.phase==="ready"?"Жду начала движения":"Жду устойчивой стойки"});
    setPhase(prev => (prev === counter.current.phase ? prev : counter.current.phase));
    if (rep) {
      setReps([...counter.current.reps]);
      setFlash(n => n + 1);
      beep();
    }
  }, [beep]);

  const [mirrorSide, setMirrorSide] = useState(false);
  const rawFacing = mirrorSide ? (facing === "left" ? "right" : "left") : facing;
  const live = useLivePose(view === "front" ? "right" : rawFacing, onSample, {cameraView: view, trackingMode: "full_body", targetGhost: false});
  // Pre-set frame check, refreshed twice a second while the camera is on and no set is running.
  useEffect(() => {
    if (!live.live || session === "running") return;
    const id = setInterval(() => {
      const now = performance.now(), lf = lastFraming.current;
      const times = sampleTimes.current.filter(t => t >= now - 2000);
      setCheck(frameCheck(lf && now - lf.at < 1000 ? lf.f : null, frameRate(times), activePoseDelegate));
    }, 500);
    return () => clearInterval(id);
  }, [live.live, session]);

  const mirrored = live.live && (live.cameraFacingMode ?? live.requestedCamera) === "user";
  useEffect(() => setMirrorSide(mirrored), [mirrored]);
  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;

  // Animation: the reference panel and the ghost over the camera share one clock.
  useEffect(() => {
    let id = 0;
    const frame = () => {
      id = requestAnimationFrame(frame);
      if (!refs || !clip) return;
      const s = settings.current;
      const now = performance.now();
      clock.current.position += (now - clock.current.at) * s.tempo;
      clock.current.at = now;
      const elapsed = clock.current.position;
      const pose = poseAt(refs, clip, elapsed);
      const flip = s.view === "side" && ((s.facing === "left") !== mirroredRef.current);
      const rc = refCanvas.current;
      if (rc && bounds) {
        const ctx = prepare(rc);
        if (ctx) {
          const {w, h} = ctx;
          const scale = Math.min(w / ((bounds.x1 - bounds.x0) * 1.25), h / ((bounds.y1 - bounds.y0) * 1.15));
          const cx = w / 2 - (flip ? -1 : 1) * (bounds.x0 + bounds.x1) / 2 * scale, cy = h / 2 - (bounds.y0 + bounds.y1) / 2 * scale;
          drawFloor(ctx.ctx, w, cy + bounds.y1 * scale);
          const points = placePose(pose, [cx, cy], scale, flip);
          if (illustrated && atlas) drawMaster(ctx.ctx, atlas, points, s.view, flip);
          else if (!illustrated) drawSkeleton(ctx.ctx, points, PANEL_STYLE);
          const p = loopProgress(clip, elapsed);
          ctx.ctx.fillStyle = "rgba(143, 37, 29, .85)";
          ctx.ctx.fillRect(0, h - 5, w * p, 5);
        }
      }
      const gc = ghostCanvas.current, video = live.videoRef.current, raw = lastRaw.current;
      if (gc) {
        const ctx = prepare(gc);
        if (ctx && s.ghost && video && raw) {
          const box = containBox(video.clientWidth, video.clientHeight, video.videoWidth, video.videoHeight);
          // Anchor on the user's hip centre and torso, updated once per pose sample and smoothed by pose time.
          const body = bodyAnchor(raw.landmarks, box, raw.timestampMs);
          if (body && body.t !== anchor.current?.t) anchor.current = followAnchor(anchor.current, body);
          if (body && anchor.current) drawSkeleton(ctx.ctx, placeGhost(pose, anchor.current, flip), {...REFERENCE_STYLE, width: 2.4});
        }
      }
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [refs, clip, bounds, live.videoRef, illustrated, atlas]);

  function startSession() {
    if (sound) {audio.current ??= new AudioContext(); void audio.current.resume();}
    counter.current.reset();
    clock.current = { at: performance.now(), position: 0 };
    setReps([]); setSummary(null); setPhase("waiting"); setSession("running");
  }
  function finishSession() {
    setSummary(summarize(reps));
    setSession("done");
  }
  function resetCameraSession() {
    counter.current.reset();
    lastRaw.current = null; anchor.current = null; lastFraming.current = null; sampleTimes.current = [];
    setReps([]); setSummary(null); setCheck([]); setPhase("waiting"); setSession("idle");
  }

  const last = reps.at(-1);
  const status = session === "done" ? "Подход завершён"
    : !live.live ? "Включи камеру и встань в полный рост"
    : live.phase !== "ready" ? "Загружаю распознавание…"
    : session === "idle" ? "Проверь кадр и нажми «Начать подход»"
    : phase === "waiting" ? (strikes.includes(drill) ? "Встань в стойку и замри на секунду" : "Встань в стойку и замри")
    : phase === "moving" ? "Движение…"
    : "Повторяй за эталоном";
  const drillName = (id: string) => capital(DRILL_NAMES[id] ?? id);

  return <main className="stack follow-page">
    <section className="manuscript-panel follow-heading">
      <span className="rubric">Nachmachen · за мастером</span>
      <h1>Повторяй за эталоном</h1>
      <p>Выполни серию в темпе эталона. Камера считает повторы и даёт подсказки после каждого удара.</p>
      <ReturnLink />
      {isStrike(drill) && session !== "running" && <Link className="lesson-link" to={`/drills/${drill}?view=${view}&facing=${facing}`}>Разобрать {drillName(drill)} по фазам</Link>}
    </section>

    <section className="follow-picker" aria-label="Упражнение">
      <div><span className="control-label">Удары</span>
        <div className="follow-drills">{strikes.map(id => <button key={id} type="button" aria-pressed={drill === id} className={drill === id ? "active" : "ghost"} onClick={() => setDrill(id)}>{drillName(id)}</button>)}</div></div>
      <div><span className="control-label">Шаги</span>
        <div className="follow-drills">{steps.map(id => <button key={id} type="button" aria-pressed={drill === id} className={drill === id ? "active" : "ghost"} onClick={() => setDrill(id)}>{drillName(id)}</button>)}</div></div>
    </section>

    <section className="follow-stage">
      <figure className="manuscript-panel follow-reference">
        <div className="follow-pane-top"><span className="rubric">Эталон · {drillName(drill)}</span><span className="badge">{TEMPOS.find(t => t.value === tempo)?.label}</span></div>
        <div className="follow-reference-viewport"><canvas ref={refCanvas} className={`follow-reference-canvas ${mirrored ? "follow-mirrored" : ""}`} aria-label={`Анимация эталона: ${drillName(drill)}`} role="img" /></div>
        <figcaption>
          <div className="follow-art" role="group" aria-label="Вид эталона">
            <button type="button" className={illustrated ? "active" : "ghost"} disabled={artError} aria-pressed={illustrated} onClick={() => setIllustrated(true)}>Гравюра</button>
            <button type="button" className={!illustrated ? "active" : "ghost"} aria-pressed={!illustrated} onClick={() => setIllustrated(false)}>Схема</button>
          </div>
          {clipError ? "Не удалось загрузить эталон. Обнови страницу." : artError ? "Гравюра недоступна, включена схема." :
            !refs || (illustrated && !atlas) ? "Загружаю эталон…" : clip ? "Стойка → движение → возврат" : "Для этого вида нет эталона"}
        </figcaption>
      </figure>
      <div className="manuscript-panel follow-camera">
        <div className="follow-pane-top"><span className="rubric">Твоя камера</span><span className="badge">{live.phase === "ready" ? "Камера работает" : "Ожидает запуска"}</span></div>
        <div className={`camera-pane ${cameraExpanded ? "camera-expanded" : ""}`}>
          <button type="button" className="camera-expand-button" aria-expanded={cameraExpanded}
            aria-label={cameraExpanded ? "Свернуть камеру" : "Развернуть камеру на весь экран"}
            onClick={() => setCameraExpanded(value => !value)}>{cameraExpanded ? "✕ Свернуть" : "⛶ На весь экран"}</button>
          <div className={`video-wrap live-frame ${mirrored ? "preview-mirrored" : ""}`}>
            <video ref={live.videoRef} playsInline muted autoPlay />
            <canvas ref={ghostCanvas} className="overlay" />
            <canvas ref={live.canvasRef} className="overlay" />
          </div>
          {live.live && ghost && <div className="ghost-legend"><span><i className="ghost-swatch live" />ты</span><span><i className="ghost-swatch target" />эталон</span></div>}
          {flash > 0 && last && <div key={flash} className="follow-rep-flash" aria-hidden="true">{last.index}</div>}
          {cameraExpanded && <div className="follow-expanded-status">
            <span role="status">{status}</span><strong>{repsLabel(reps.length)}</strong>
            {last?.checks?.length ? <span className="follow-compact" aria-live="polite">№ {last.index} · {last.hint ?? "Видимые признаки совпали"}</span> : null}
            {!live.live ? <button type="button" disabled={live.phase !== "idle"} onClick={() => void live.start("user")}>{live.phase === "requesting" ? "Подключаю камеру…" : "Включить камеру"}</button>
              : session === "running" ? <button type="button" onClick={finishSession}>Завершить подход</button>
              : <button type="button" onClick={startSession} disabled={!live.live || live.phase !== "ready"}>Начать подход</button>}
            {live.error && <span role="alert">{live.error}</span>}
          </div>}
        </div>
        {live.cameraDevices.length > 0 && <label className="follow-device-picker">Устройство камеры
          <select aria-label="Устройство камеры" value={live.selectedCameraId} disabled={live.phase === "requesting" || live.phase === "loading"}
            onChange={e => {resetCameraSession(); void live.selectCamera(e.target.value);}}>
            <option value="">Автоматически</option>
            {live.cameraDevices.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || `Камера ${index + 1}`}</option>)}
          </select>
        </label>}
        <div className="follow-camera-controls">
          {!live.live ? <button type="button" disabled={live.phase !== "idle"} onClick={() => void live.start("user")}>{live.phase === "requesting" ? "Подключаю камеру…" : "Включить камеру"}</button>
            : <button type="button" className="ghost" disabled={live.phase !== "ready"} onClick={() => {resetCameraSession(); void live.switchCamera();}}>Переключить камеру</button>}
          <span className="follow-framing" role="status">{live.error || (live.live && live.phase === "ready" ? framing : "")}</span>
        </div>
        {live.live && session !== "running" && check.length > 0 && <ul className="frame-check" aria-label="Проверка кадра">
          {check.map(i => <li key={i.id} className={i.ok ? "ok" : "bad"}><span aria-hidden="true">{i.ok ? "✓" : "✗"}</span>{i.text}</li>)}
        </ul>}
      </div>
    </section>

    <section className="manuscript-panel follow-board">
      <div className="follow-count"><span className="control-label">Повторы</span><strong>{reps.length}</strong></div>
      <div className="follow-last">
        <div className="follow-status" role="status">{status}</div>
        {last ? <>
          <div className="follow-score"><span>Сходство с эталоном</span><strong>{last.similarity}</strong><span>/ 100</span></div>
          <div className="follow-meter" aria-hidden="true"><i style={{width: `${last.similarity}%`}} /></div>
          {last.checks?.length ? <div className="follow-checks" aria-live="polite">
            <strong>Повтор № {last.index} · Что увидела камера</strong>
            <ul>{last.checks.map(c => <li key={c.label} className={c.status}>
              <span aria-hidden="true">{c.status === "pass" ? "✓" : c.status === "adjust" ? "!" : "?"}</span>
              {c.label} · {c.status === "pass" ? "совпало" : c.status === "adjust" ? "поправь" : "не видно"}
            </li>)}</ul>
          </div> : <p className="follow-band">{similarityBand(last.similarity)}</p>}
          {last.hint && <p className="follow-hint">{last.hint}</p>}
        </> : <p className="follow-hint">{session === "running" ? "Каждое завершённое движение с возвратом в стойку — один повтор." : "Сходство появится после первого повтора."}</p>}
        {reps.length > 1 && <ol className="follow-history" aria-label="Последние повторы">{reps.slice(-8).map(r => <li key={r.index} title={`Повтор ${r.index}`}>{r.similarity}</li>)}</ol>}
      </div>
      <div className="follow-actions">
        {session !== "running" ? <button type="button" onClick={startSession} disabled={!live.live || live.phase !== "ready"}>{session === "done" ? "Ещё подход" : "Начать подход"}</button>
          : <button type="button" onClick={finishSession}>Завершить подход</button>}
      </div>
      {session === "done" && summary && <div className="meyer-result follow-summary">
        <strong>{summary.reps ? `${drillName(drill)}: ${repsLabel(summary.reps)}` : "Повторов не засчитано"}</strong>
        {summary.averageSimilarity !== null && <span>Среднее сходство с эталоном: {summary.averageSimilarity} из 100 · лучший повтор: {summary.best}</span>}
        {summary.consistency !== null && <span>Стабильность (насколько повторы похожи друг на друга): {summary.consistency} из 100</span>}
        {summary.hints.map(h => <span key={h}>Чаще всего: {h.charAt(0).toLowerCase() + h.slice(1)}</span>)}
      </div>}
    </section>

    <section className="manuscript-panel follow-settings">
      <div className="follow-toggle-group" role="group" aria-label="Камера">
        <span className="control-label">Камера</span>
        <button type="button" className={view === "front" ? "ghost active" : "ghost"} onClick={() => setView("front")}>Спереди</button>
        <button type="button" className={view === "side" ? "ghost active" : "ghost"} onClick={() => setView("side")}>Сбоку</button>
        {view === "side" && <button type="button" className="ghost" onClick={() => setFacing(facing === "right" ? "left" : "right")}>{facing === "right" ? "Лицом вправо" : "Лицом влево"}</button>}
      </div>
      <label>Темп эталона <select value={tempo} onChange={e => setTempo(Number(e.target.value))}>
        {TEMPOS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select></label>
      <label className="toggle-control"><input type="checkbox" checked={ghost} onChange={e => setGhost(e.target.checked)} /> Эталон поверх камеры</label>
      <label className="toggle-control"><input type="checkbox" checked={sound} onChange={e => setSound(e.target.checked)} /> Звук на повтор</label>
    </section>

    <details className="meyer-about"><summary>Как считается</summary>
      <p>Счётчик отмечает завершённые движения, в том числе с ошибками. Сходство от 0 до 100 показывает, насколько траектория похожа на записанные образцы. Сравнивай свои повторы в одном ракурсе.</p>
      <p>Для ударов начни из Vom Tag у правого плеча с левой ногой впереди. Задержись на мгновение в конце удара и вернись в стойку. Анфас лучше видно перенос и скрещение кистей, в профиль — вынос рук и смену ног. Если кисти перекрываются или стопы плохо видны, часть проверок останется без оценки.</p>
      <p>Камера в этом режиме не определяет тип удара, положение клинка, работу лезвия и точку попадания. Совпадение видимых признаков не гарантирует правильную технику.</p>
    </details>
  </main>;
}

function prepare(canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);}
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return {ctx, w, h};
}

function drawFloor(ctx: CanvasRenderingContext2D, w: number, y: number) {
  ctx.save();
  ctx.strokeStyle = "rgba(80, 55, 36, .35)"; ctx.lineWidth = 1.5; ctx.setLineDash([6, 6]);
  ctx.beginPath(); ctx.moveTo(w * .08, y + 6); ctx.lineTo(w * .92, y + 6); ctx.stroke();
  ctx.restore();
}

