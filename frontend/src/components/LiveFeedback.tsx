import { liveCues, primaryCue } from "../drill/feedback";
import type { CheckpointMatch, WeaponMatch } from "../drill/types";

export function LiveFeedback({
  match,
  enough,
  framingMessage,
  calibrating,
  weapon,
  completed = false,
  motion,
  onRetry,
  hold, waitingForChange, poseTitle, frameIssue, phasePassed, correction,
}: {
  match: CheckpointMatch | null;
  enough: boolean;
  framingMessage?: string;
  calibrating?: boolean;
  weapon?: WeaponMatch | null;
  completed?: boolean;
  motion?: import("../drill/continuousMotion").MotionAttempt;
  onRetry?: () => void;
  hold?: number; waitingForChange?: boolean; poseTitle?: string; frameIssue?: string; phasePassed?: string;
  correction?: string;
}) {
  if (completed) {
    return (
      <div className="coach-overlay complete">
        <span className="coach-primary">{motion ? "ДВИЖЕНИЕ РАСПОЗНАНО ✓" : "ГОТОВО ✓"}</span>
        <span className="coach-score">{motion?.feedback?.[0] ?? (poseTitle ? poseTitle + " · зачтено" : "Упражнение завершено")}</span>
      </div>
    );
  }
  if (frameIssue && motion?.phase !== "failed") return <div className="coach-overlay wait">{frameIssue}</div>;
  if (phasePassed) return <div className="coach-overlay good" role="status"><span className="coach-primary">{phasePassed} ✓</span><span>Дальше · {poseTitle}</span></div>;
  if (motion && !calibrating) return <div className={`coach-overlay ${motion.phase === "armed" ? "good" : motion.phase === "failed" ? "adjust" : "wait"}`}>
    <span className="coach-primary">{motion.message}</span>
    {motion.phase === "failed" && <>
      <span className="coach-score">Новая попытка через 3 секунды</span>
      {onRetry && <button type="button" onClick={onRetry}>Повторить сейчас</button>}
    </>}
  </div>;
  if (waitingForChange) return <div className="coach-overlay wait">ПЕРЕЙДИ К ПОЗЕ · {poseTitle}</div>;
  if (hold != null) return <div className="coach-overlay good">
    <span className="coach-primary">ДЕРЖИ · {poseTitle}</span>
    <progress aria-label="Удержание позы" max={1} value={hold} />
  </div>;
  const hasMeasurement = match != null && Object.values(match.features).some((feature) => Number.isFinite(feature.value));
  if (calibrating || !enough || !match || !hasMeasurement) {
    return <div className="coach-overlay wait"><span>{framingMessage ?? "ВСТАНЬ В КАДР"}</span></div>;
  }
  const cue = primaryCue(match);
  const details = liveCues(match, 3);
  const allGood = details.length > 0 && details.every((item) => item.ok);

  return (
    <div className={`coach-overlay ${allGood ? "good" : "adjust"}`}>
      <span className="coach-primary">{allGood ? "ДЕРЖИ ПОЗУ" : correction ?? cue?.text ?? "ПОПРАВЬ ПОЗУ"}</span>
      <span className="coach-score">{Math.round(match.passScore * 100)}% условий</span>
      {weapon?.available && (
        <span className={weapon.passed ? "weapon-ok" : "weapon-adjust"}>
          Меч: {weapon.passed ? "линия похожа" : `поверни примерно на ${Math.round(Math.abs(weapon.deltaDeg ?? 0))}°`}
        </span>
      )}
    </div>
  );
}
