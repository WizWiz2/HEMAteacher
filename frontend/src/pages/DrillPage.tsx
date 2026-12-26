import { motionPatternFor } from "../drill/continuousMotion";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadReferences, type ReferenceSet } from "../follow/reference";
import { LessonPage } from "./LessonPage";
import { beats, withReferencePhases, isolatePose, holdText } from "../drill/referencePhases";
import { drillDescription, strikes } from "../catalog";
import { ReturnLink, Unavailable } from "../components/ReturnLink";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { getDrill } from "../api";
import { CheckpointStoryboard } from "../components/CheckpointStoryboard";
import { LiveFeedback } from "../components/LiveFeedback";
import { LivePoseCanvas } from "../components/LivePoseCanvas";
import { TargetPose } from "../components/TargetPose";
import { createDrillRuntime, stepDrill } from "../drill/drillEngine";
import { scheduleAttemptRetry } from "../drill/attemptRetry";
import { primaryCue } from "../drill/feedback";
import { targetPoseFor } from "../drill/posePresets";
import { personalizeDrill } from "../drill/personalize";
import { adaptDrillForCameraView } from "../drill/cameraView";
import type { Drill, DrillRuntime, WeaponMarkers } from "../drill/types";
import { matchWeaponAngle } from "../drill/weaponMatch";
import type { CameraView, Facing } from "../live/normalize";
import { profileCoverage, type BodyProfile } from "../live/anatomy";
import { clearBodyProfile, loadBodyProfile, saveBodyProfile } from "../live/bodyProfileStorage";
import { useCoachVoice } from "../live/useCoachVoice";
import { CalibrationGate } from "../live/calibrationGate";
import { useLivePose, type LiveSample } from "../live/useLivePose";
import { DrillResultPage, formatElapsed } from "./DrillResultPage";

export function DrillPage() {
  const {id=""}=useParams();
  const [params]=useSearchParams();
  const practice=params.get("practice");
  if (strikes.includes(id) && practice!=="motion" && practice!=="pose") return <LessonPage id={id}/>;
  return <IndependentDrill key={params.toString()}/>;
}

function IndependentDrill() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const strike = strikes.includes(id);
  const canIsolate = strike || id === "guards-basic";
  const [trainingMode, setTrainingMode] = useState<"motion" | "poses">(canIsolate && params.get("practice")!=="motion" ? "poses" : "motion");
  const requested=Number(params.get("pose"));
  const [single,setSingle]=useState<number|null>(strike && params.get("practice")==="pose" &&
    Number.isInteger(requested) && requested>=0 && requested<beats[id].length ? requested : null);
  const [refs, setRefs] = useState<ReferenceSet | null>(null);
  const preview = useRef(false);
  const [frameIssue, setFrameIssue] = useState<string>();
  const [passed, setPassed] = useState<string>();
  const noticeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<DrillRuntime>(createDrillRuntime());
  const [facing, setFacing] = useState<Facing>(params.get("facing") === "left" ? "left" : "right");
  const [cameraView, setCameraView] = useState<CameraView>(params.get("view") === "front" ? "front" : "side");
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [cameraExpanded, setCameraExpanded] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [bodyProfile, setBodyProfile] = useState<BodyProfile | null>(() => loadBodyProfile());
  const [targetGhostEnabled, setTargetGhostEnabled] = useState(true);
  const [weaponMarkersEnabled, setWeaponMarkersEnabled] = useState(false);
  const [framingMessage, setFramingMessage] = useState("ПОКАЖИСЬ КАМЕРЕ");
  const [framingReady, setFramingReady] = useState(false);
  const [weaponMarkers, setWeaponMarkers] = useState<WeaponMarkers | null>(null);
  const [flash, setFlash] = useState(false);
  const [now, setNow] = useState(0);

  const runtimeRef = useRef(runtime);
  const cameraPaneRef = useRef<HTMLDivElement>(null);
  const drillRef = useRef<Drill | null>(null);
  const bodyProfileRef = useRef(bodyProfile);
  const calibratorRef = useRef(new CalibrationGate());
  const profileRefinedRef = useRef(false);
  const lastFraming = useRef("");
  runtimeRef.current = runtime;
  bodyProfileRef.current = bodyProfile;

  useEffect(() => {
    Promise.all([getDrill(id), canIsolate ? loadReferences() : null])
      .then(([value, references]) => {
        setRefs(references);
        setDrill(value);
        setRuntime(createDrillRuntime());
        setWeaponMarkersEnabled(false);
        calibratorRef.current.reset();
        profileRefinedRef.current = false;
      })
      .catch((reason: Error) => setError(reason.message));
  }, [id]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 50);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!cameraExpanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [cameraExpanded]);

  const personalizedDrill = useMemo(() => personalizeDrill(drill, bodyProfile), [drill, bodyProfile]);
  const lesson = useMemo(() => {
    const adapted = adaptDrillForCameraView(personalizedDrill, cameraView);
    return adapted && refs ? withReferencePhases(adapted,refs,cameraView) : adapted;
  },[personalizedDrill,cameraView,refs]);
  const activeDrill = useMemo(() => lesson && single !== null ? isolatePose(lesson,single) : lesson, [lesson,single]);
  const continuous = Boolean(motionPatternFor(id)) && trainingMode === "motion";
  // Direction buttons refer to the user's preview. The detector sees the original pixels.
  const rawFacing = cameraView === "side" && mirrorPreview ? (facing === "right" ? "left" : "right") : facing;
  drillRef.current = activeDrill;

  useEffect(() => scheduleAttemptRetry(runtime.state, () => {
    // A manual retry, recalibration or navigation must invalidate the old attempt.
    if (runtimeRef.current.state !== "failed" || drillRef.current !== activeDrill) return;
    retry();
  }), [runtime.state, activeDrill, id]);

  const checkpoint = activeDrill?.checkpoints[runtime.checkpointIndex];
  const smoothingMs = checkpoint?.smoothingMs ?? 100;
  const trackingMode = activeDrill?.trackingMode ?? "full_body";
  const activeWeaponTracking = cameraView === "side" && weaponMarkersEnabled ? activeDrill?.weaponTracking ?? "none" : "none";
  const targetPose = checkpoint?.targetPose ?? targetPoseFor(checkpoint?.targetPoseId);

  const live = useLivePose(
    rawFacing,
    (sample) => onSample(sample),
    {
      smoothingMs,
      trackingMode,
      weaponTracking: activeWeaponTracking,
      targetPose,
      projectedCheckpoint: !continuous && !!targetPose?.frame,
      targetGhost: targetGhostEnabled && (!motionPatternFor(id) || trainingMode === "poses" || runtime.state === "calibrating"),
      cameraView,
    },
  );

  useEffect(() => {
    if (!live.live) return;
    const facingMode = live.cameraFacingMode ?? live.requestedCamera;
    setMirrorPreview(facingMode === "user");
  }, [live.live, live.cameraFacingMode, live.requestedCamera]);

  function onSample(sample: LiveSample) {
    const current = drillRef.current;
    if (!current || preview.current) return;

    const calibrated = calibratorRef.current.push(sample, current.trackingMode ?? "full_body", bodyProfileRef.current);
    if (!profileRefinedRef.current && calibratorRef.current.refined) {
      const profile = calibratorRef.current.profile;
      bodyProfileRef.current = profile;
      setBodyProfile(profile);
      if (profile) saveBodyProfile(profile);
      profileRefinedRef.current = true;
    }

    const framing = trainingMode === "motion" && motionPatternFor(current.id) && runtimeRef.current.state !== "calibrating" ? sample.motionFraming ?? sample.framing : sample.framing;
    const needsHands = strike || current.category === "guards";
    const visible = (side: string, joint = "wrist") => {
      const point = sample.raw.landmarks[side+"_"+joint];
      return point && point.visibility >= .42 && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
    };
    const left = visible("left"), right = visible("right");
    const handsLost = needsHands && (continuous ? !left && !right : !left || !right);
    const elbowsHidden = !calibratorRef.current.refined && !visible("left","elbow") && !visible("right","elbow");
    const issue = !framing.ready ? framing.message : handsLost
      ? !left && !right ? "Не вижу кисти · покажи руки в кадре" : "Кисти перекрылись · покажи обе руки"
      : elbowsHidden ? "Не вижу локти · покажи руки для калибровки" : undefined;
    const info=sample.inspection;
    if(info) Object.assign(info,{mode:trainingMode,drill:current.id,issue,facing,rawFacing,mirror:mirrorPreview,
      stage:runtimeRef.current.motion?.phase??runtimeRef.current.state,checkpoint:runtimeRef.current.checkpointIndex,
      expected:continuous?current.name:current.checkpoints[runtimeRef.current.checkpointIndex]?.title});
    setFrameIssue(issue);
    if (framing.message !== lastFraming.current) {
      lastFraming.current = framing.message;
      setFramingMessage(framing.message);
      setFramingReady(framing.ready);
    }
    if (current.weaponTracking === "optional") setWeaponMarkers(sample.weapon);

    let next = runtimeRef.current;
    if (next.state === "calibrating" && calibrated) next = stepDrill(next, current, {type: "quality", ok: true});

    if (next.state === "ready" || next.state === "running") {
      const beforeIndex = next.checkpointIndex;
      const beforeState = next.state;
      next = stepDrill(next, current, {
        type: "sample",
        timeMs: sample.timeMs,inspection:info,
        features: motionPatternFor(current.id) && trainingMode === "motion" ? sample.features : sample.smoothed,
        enoughSamples: !issue && (continuous ? sample.motionUsable ?? sample.usable : sample.enough),
        cameraView, mode: trainingMode,
      });
      if ((!(motionPatternFor(current.id) && trainingMode === "motion") && next.checkpointIndex !== beforeIndex) || (beforeState !== next.state && next.state === "completed")) {
        if (!continuous && next.checkpointIndex !== beforeIndex) {
          setPassed(current.checkpoints[beforeIndex].title);
          window.clearTimeout(noticeTimer.current);
          noticeTimer.current = window.setTimeout(() => setPassed(undefined), 1100);
        }
        chime();
        setFlash(true);
        window.setTimeout(() => setFlash(false), 350);
      }
    }

    if(info) Object.assign(info,{next:next.motion?.phase??next.state,nextCheckpoint:next.checkpointIndex,
      why:issue??(next.motion?.outcome?next.motion.message:info.why??next.motion?.message??next.state),
      outcome:next.motion?.outcome,feedback:next.motion?.feedback});
    runtimeRef.current = next;
    setRuntime(next);
  }

  function restart() {
    const next = createDrillRuntime();
    calibratorRef.current.reset();
    profileRefinedRef.current = false;
    lastFraming.current = "";
    setFramingReady(false);
    setFramingMessage("ПОКАЖИСЬ КАМЕРЕ");
    setFrameIssue(undefined);
    setPassed(undefined);
    runtimeRef.current = next;
    setRuntime(next);
  }

  function chooseMode(mode: "motion" | "poses", selected: number | null = null) {
    if (trainingMode === mode && single === selected && runtimeRef.current.state !== "completed") return;
    setTrainingMode(mode);
    setSingle(selected);
    restart();
  }

  function changeCameraView(nextView: CameraView) {
    if (nextView === cameraView) return;
    setCameraView(nextView);
    setWeaponMarkersEnabled(false);
    restart();
  }

  async function switchPhysicalCamera() {
    restart();
    await live.switchCamera();
  }

  function retry() {
    const current = drillRef.current;
    if (!current) return;
    const next = runtimeRef.current.state === "calibrating" ? createDrillRuntime() : stepDrill(runtimeRef.current, current, { type: "retry" });
    runtimeRef.current = next;
    setRuntime(next);
  }

  const anatomyCoverage = profileCoverage(bodyProfile, trackingMode);
  const anatomyReady = anatomyCoverage >= 0.8 && profileRefinedRef.current;

  function recalibrateBody() {
    clearBodyProfile();
    setBodyProfile(null);
    bodyProfileRef.current = null;
    restart();
  }

  const weaponMatch = useMemo(
    () => cameraView === "side"
      ? matchWeaponAngle(weaponMarkersEnabled ? weaponMarkers : null, targetPose, rawFacing)
      : { available: false, passed: false },
    [cameraView, weaponMarkersEnabled, weaponMarkers, targetPose, rawFacing],
  );

  const hold = !continuous && checkpoint && runtime.validSince != null && runtime.lastPoseMs != null
    ? Math.min(1, (runtime.lastPoseMs - runtime.validSince) / checkpoint.holdMs) : undefined;
  const hint = continuous || hold != null || runtime.waitingForChange ? null : primaryCue(runtime.match);
  const frontHint = hint && !hint.ok && cameraView === "front" && targetPose?.frame;
  const cue = frontHint && hint.name === "hand_center_x"
    ? {...hint,text: (runtime.match?.features.hand_center_x.delta ?? 0) > 0 ? "КИСТИ К ПРАВОМУ ПЛЕЧУ" : "КИСТИ К ЛЕВОМУ ПЛЕЧУ"}
    : frontHint && hint.name === "torso_angle" ? {...hint,text:"ВЫРОВНЯЙ НАКЛОН КОРПУСА"} : hint;
  const calibrationMessage = runtime.state === "calibrating" && framingReady && !anatomyReady
    ? "СТОЙ СПОКОЙНО · ОПРЕДЕЛЯЮ ПРОПОРЦИИ"
    : framingMessage;
  const spokenText = runtime.state === "completed"
    ? "Готово"
    : frameIssue ? frameIssue
    : passed ? passed + " зачтено"
    : runtime.state === "calibrating" && (!framingReady || !anatomyReady)
      ? calibrationMessage
      : continuous && runtime.motion
        ? runtime.motion.message
      : cue && !cue.ok
        ? cue.text
        : weaponMatch.available && !weaponMatch.passed
          ? "Поверни меч ближе к линии эталона"
          : null;
  useCoachVoice(spokenText, voiceEnabled && live.live);

  if (error) return <Unavailable message={error} />;
  const elapsed = runtime.startedAt == null ? 0 : (runtime.finishedAt ?? now) - runtime.startedAt;
  const total = activeDrill?.checkpoints.length ?? 0;
  const selected = single ?? runtime.checkpointIndex;
  const poseLabel = single !== null ? "Отдельная поза" : "Разбор по фазам";

  return (
    <main className={`stack drill-shell ${flash ? "pulse" : ""} ${mirrorPreview && cameraView === "front" ? "mirror-stills" : ""}`}>
      {!drill && <p className="muted">Открываю упражнение…</p>}
      {drill && lesson && (
        <>
          <section className="drill-heading manuscript-panel">
            <div>
              <ReturnLink group={drill.category} />
              <span className="rubric">{categoryTitle(drill.category)}</span>
              <h1 className={drill.category === "meisterhau" ? "latin-drill-title" : undefined}>{drill.name}</h1>
              <p>{drillDescription(drill)}</p>
            </div>
            {continuous ? <span className="rubric">Одна попытка</span> : <div className="checkpoint-counter">
              <strong>{runtime.state === "completed" ? total : runtime.checkpointIndex + 1}</strong>
              <span>из {total}</span>
            </div>}
          </section>

          <section className="practice-switch" aria-label="Как тренироваться">
            {motionPatternFor(drill.id) && <div className="training-controls">
              {strike && <Link className="lesson-link" to={`/drills/${id}?view=${cameraView}&facing=${facing}`}>К уроку по фазам</Link>}
              {!strike && <button type="button" aria-pressed={!continuous && single === null} className={!continuous && single === null ? "active" : "ghost"} onClick={() => chooseMode("poses")}>Разбор по фазам</button>}
              <button type="button" aria-pressed={continuous} className={continuous ? "active" : "ghost"} onClick={() => chooseMode("motion")}>{strike ? "Удар целиком" : "Движение целиком"}</button>
              <Link className="lesson-link" to={`/follow?drill=${id}&view=${cameraView}&facing=${facing}`}>Серия с эталоном</Link>
            </div>}
            {continuous ? <p>Выполни {strike ? "один удар" : "одно движение"} без пауз. Камера оценивает всю попытку. Отдельные позы здесь не засчитываются.</p>
              : checkpoint && <p aria-live="polite"><strong>{poseLabel} · {checkpoint.title}</strong> {runtime.state === "completed" ? "✓ Готово" : <>Удерживай {holdText(checkpoint)}. {trackingMode === "upper_body" ? "В кадре должны быть голова, обе руки и таз." : "Встань в полный рост, чтобы были видны руки и стопы."}</>}
                {canIsolate && single === null && <button className="practice-inline" onClick={() => chooseMode("poses",selected)}>Только {checkpoint.title}</button>}
                {!strike && single !== null && <button className="practice-inline" onClick={() => chooseMode("poses")}>Ко всем фазам</button>}</p>}
          </section>

          <CheckpointStoryboard
            drill={lesson}
            index={selected}
            continuous={continuous}
            single={single !== null}
            onPractice={canIsolate ? i=>chooseMode("poses",i) : undefined}
            onPreview={open=>{preview.current=open;}}
            completed={runtime.state === "completed"}
            facing={facing}
            cameraView={cameraView}
          />

          <div className="training-controls">
            <div className="control-group">
              <span className="control-label">Ракурс анализа</span>
              <button type="button" className={cameraView === "side" ? "ghost active" : "ghost"} onClick={() => changeCameraView("side")}>Сбоку</button>
              <button type="button" className={cameraView === "front" ? "ghost active" : "ghost"} onClick={() => changeCameraView("front")}>Спереди</button>
            </div>
            {cameraView === "side" ? (
              <div className="control-group">
                <span className="control-label">Направление</span>
                <button type="button" className={facing === "left" ? "ghost active" : "ghost"} onClick={() => {setFacing("left");restart();}}>Лицом ←</button>
                <button type="button" className={facing === "right" ? "ghost active" : "ghost"} onClick={() => {setFacing("right");restart();}}>Лицом →</button>
              </div>
            ) : (
              <span className="view-reliability">Фронтальный режим · глубина оценивается мягче</span>
            )}
            <label className="toggle-control">
              <input type="checkbox" checked={mirrorPreview} onChange={(event) => {setMirrorPreview(event.target.checked);if(cameraView === "side") restart();}} />
              <span>Зеркало</span>
            </label>
            <label className="toggle-control">
              <input type="checkbox" checked={voiceEnabled} onChange={(event) => setVoiceEnabled(event.target.checked)} />
              <span>Голосовые подсказки</span>
            </label>
            <label className="toggle-control">
              <input type="checkbox" checked={targetGhostEnabled} onChange={(event) => setTargetGhostEnabled(event.target.checked)} />
              <span>Эталон поверх меня</span>
            </label>
            <span className={anatomyReady ? "anatomy-chip ready" : "anatomy-chip"}>
              {anatomyReady
                ? "Твои пропорции ✓"
                : bodyProfile
                  ? "Уточняю пропорции…"
                  : `Калибровка тела ${Math.round(anatomyCoverage * 100)}%`}
            </span>
            <button type="button" className="ghost anatomy-reset" onClick={recalibrateBody}>Перекалибровать</button>
            {drill.weaponTracking === "optional" && cameraView === "side" && (
              <label className="toggle-control">
                <input
                  type="checkbox"
                  checked={weaponMarkersEnabled}
                  onChange={(event) => setWeaponMarkersEnabled(event.target.checked)}
                />
                <span>Видеть меч по меткам</span>
              </label>
            )}
          </div>

          {drill.unvalidated && (
            <p className="callout compact">Тренер пока не проверил контрольные позы и допустимые отклонения. Используй подсказки как ориентир.</p>
          )}

          {weaponMarkersEnabled && drill.weaponTracking === "optional" && cameraView === "side" && (
            <div className="weapon-help manuscript-panel">
              <strong>Маркерный режим меча</strong>
              <span><i className="marker cyan" /> голубая/циановая лента у гарды</span>
              <span><i className="marker magenta" /> ярко-розовая лента ближе к острию</span>
              <span className={weaponMarkers?.detected ? "weapon-ok" : "weapon-adjust"}>
                {weaponMarkers?.detected ? "✓ обе метки найдены — линия клинка отслеживается" : "Метки пока не найдены"}
              </span>
            </div>
          )}

          <section className="drill-stage">
            <div ref={cameraPaneRef} className={`camera-pane ${cameraExpanded ? "camera-expanded" : ""}`}>
              <LivePoseCanvas videoRef={live.videoRef} canvasRef={live.canvasRef} mirrored={mirrorPreview} />
              <button
                type="button"
                className="camera-expand-button"
                onClick={() => setCameraExpanded((value) => !value)}
                aria-label={cameraExpanded ? "Свернуть камеру" : "Развернуть камеру на весь экран"}
              >
                {cameraExpanded ? "✕ Свернуть" : "⛶ На весь экран"}
              </button>
              {live.live && (
                <button
                  type="button"
                  className="camera-switch-button"
                  onClick={() => void switchPhysicalCamera()}
                  disabled={live.phase === "requesting" || live.phase === "loading"}
                  aria-label={(live.cameraFacingMode ?? live.requestedCamera) === "user" ? "Переключить на основную камеру" : "Переключить на селфи-камеру"}
                >
                  {live.cameraFacingMode === "user" || (!live.cameraFacingMode && live.requestedCamera === "user")
                    ? "↺ Основная"
                    : "↺ Селфи"}
                </button>
              )}
              {!live.live && (
                <div className="camera-start">
                  <button type="button" onClick={() => void live.start()} disabled={live.phase !== "idle"}>
                    {live.phase === "requesting" ? "Разреши доступ к камере…" : live.error ? "Повторить запуск" : "Включить камеру"}
                  </button>
                  {live.error && <p role="alert" className="camera-start-error">{live.error}</p>}
                  {live.error && <a className="camera-direct-link" href={window.location.href} target="_blank" rel="noopener noreferrer">Открыть сайт напрямую ↗</a>}
                </div>
              )}
              {live.live && live.phase === "loading" && <span className="camera-loading">Камера работает · загружаю распознавание позы…</span>}
              {checkpoint && (
                <div className="mobile-target-peek" aria-label="Эталон текущей позиции">
                  <TargetPose checkpoint={checkpoint} facing={facing} cameraView={cameraView} cue={cue} calibrating={runtime.state === "calibrating"} />
                </div>
              )}
              <div className="ghost-legend">
                <span><i className="ghost-swatch live" /> ты</span>
                <span><i className="ghost-swatch target" /> эталон</span>
              </div>
              <LiveFeedback
                match={runtime.match}
                frameIssue={frameIssue}
                hold={hold}
                correction={cue?.text}
                phasePassed={passed}
                waitingForChange={runtime.waitingForChange}
                poseTitle={checkpoint?.title}
                enough={runtime.state !== "calibrating" && runtime.match != null}
                framingMessage={runtime.state === "calibrating" ? calibrationMessage : "Удерживай позу · собираю кадры"}
                calibrating={runtime.state === "calibrating"}
                weapon={weaponMatch}
                completed={runtime.state === "completed"}
                motion={continuous ? runtime.motion : undefined}
                onRetry={retry}
              />
              <div className="camera-status">
                <span>
                  {cameraView === "front" ? "Спереди" : "Сбоку"} · {trackingMode === "upper_body" ? "верх тела" : "всё тело"}
                  {live.live ? ` · ${(live.cameraFacingMode ?? live.requestedCamera) === "user" ? "селфи" : "основная камера"}` : ""}
                </span>
                <span className={runtime.state === "completed" || (framingReady && anatomyReady && !frameIssue) ? "status-ok" : "status-warn"}>
                  {runtime.state === "completed" ? "УПРАЖНЕНИЕ · ГОТОВО" : frameIssue ?? calibrationMessage}
                </span>
              </div>
            </div>
            {checkpoint && (
              <div className="desktop-target-card">
                <TargetPose checkpoint={checkpoint} facing={facing} cameraView={cameraView} cue={cue} calibrating={runtime.state === "calibrating"} />
              </div>
            )}
          </section>

          <section className="drill-foot manuscript-panel">
            <div>
              <span className="rubric">{continuous ? "Попытка" : "Текущая точка"}</span>
              <strong>{continuous ? runtime.motion?.message ?? "Прими исходную позицию" : checkpoint?.title ?? "—"}</strong>
              {!continuous && checkpoint?.cue && <span className="target-cue">{checkpoint.cue}</span>}
            </div>
            <div className="metric">
              <span>{continuous ? "распознавание" : "условий проходит"}</span>
              <strong>{continuous ? runtime.motion?.outcome === "recognized" ? "✓" : "—" : `${Math.round((runtime.match?.passScore ?? 0) * 100)}%`}</strong>
            </div>
            <div className="metric">
              <span>время</span>
              <strong>{formatElapsed(elapsed)}</strong>
            </div>
          </section>

          {runtime.state === "completed" && <DrillResultPage elapsedMs={elapsed} onRetry={retry} continuous={continuous} feedback={runtime.motion?.feedback} />}
          {runtime.state === "failed" && <div className="result-banner"><h2>{runtime.motion?.outcome === "tracking_lost" ? "Не удалось отследить движение" : "Попытка не распознана"}</h2><p>{runtime.motion?.message}</p><p>Новая попытка через 3 секунды</p><button type="button" onClick={retry}>Повторить сейчас</button></div>}

        </>
      )}
    </main>
  );
}

function categoryTitle(category: Drill["category"]) {
  if (category === "meisterhau") return "Meisterhau";
  if (category === "guards") return "Стойки и позиции";
  return "Footwork";
}

function chime() {
  if (typeof AudioContext === "undefined") return;
  const audio = new AudioContext();
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.frequency.value = 720;
  oscillator.connect(gain);
  gain.connect(audio.destination);
  gain.gain.setValueAtTime(0.05, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.16);
  oscillator.start();
  oscillator.stop(audio.currentTime + 0.16);
  window.setTimeout(() => void audio.close(), 300);
}
