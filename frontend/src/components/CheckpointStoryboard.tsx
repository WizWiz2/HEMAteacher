import { useEffect, useMemo, useRef, useState } from "react";
import { stillBounds } from "./ReferenceStill";
import { TargetPose } from "./TargetPose";
import type { Checkpoint, Drill } from "../drill/types";
import { targetPoseFor } from "../drill/posePresets";
import type { CameraView, Facing } from "../live/normalize";

export function CheckpointStoryboard({ drill, index, completed, facing, cameraView, onPractice, single, continuous, onPreview }:{
  onPractice?: (index:number)=>void; single?: boolean; continuous?: boolean; onPreview?: (open:boolean)=>void;
  drill: Drill; index: number; completed: boolean; facing: Facing; cameraView: CameraView;
}) {
  const bounds = useMemo(() => {
    const frames = drill.checkpoints.flatMap(cp => cp.targetPose?.frame ? [cp.targetPose.frame] : []);
    return frames.length ? stillBounds(frames) : undefined;
  }, [drill]);
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = strip.current;
    const item = nav?.querySelector('[aria-current="step"]');
    if (!nav || !item || nav.scrollWidth <= nav.clientWidth) return;
    const bounds = item.getBoundingClientRect(), parent = nav.getBoundingClientRect();
    nav.scrollBy({left: bounds.left - parent.left + (bounds.width - parent.width)/2, behavior:"smooth"});
  }, [index, continuous]);
  const [open, changeOpen] = useState<number | null>(null);
  function setOpen(next:number | null) { onPreview?.(next !== null); changeOpen(next); }
  useEffect(() => {
    if (open === null) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(null); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open]);

  const checkpoint = (item: Checkpoint) => ({ ...item, targetPose: item.targetPose ?? targetPoseFor(item.targetPoseId) ?? undefined });
  const current = open === null ? null : drill.checkpoints[open];
  return <>
    <nav ref={strip} className="checkpoint-storyboard" aria-label="Порядок поз в упражнении">
      {drill.checkpoints.map((item, step) => <button key={item.id} type="button"
        className={`story-frame ${!continuous && step === index && !completed ? "active" : !continuous && (single ? step === index && completed : step < index || completed) ? "done" : ""}`}
        aria-current={!continuous && step === index && !completed ? "step" : undefined} aria-label={`Открыть шаг ${step + 1}: ${item.title}`} aria-haspopup="dialog" onClick={() => setOpen(step)}>
        <TargetPose thumbnail bounds={bounds} checkpoint={checkpoint(item)} facing={facing} cameraView={cameraView} calibrating={false} />
        <span className="story-caption"><b>{!continuous && (single ? step === index && completed : step < index || completed) ? "✓" : step + 1}</b> {item.title}</span>
      </button>)}
    </nav>
    {current && <div className="story-lightbox" role="dialog" aria-modal="true" aria-label={`Шаг ${open! + 1}: ${current.title}`}
      onMouseDown={event => { if (event.target === event.currentTarget) setOpen(null); }}>
      <section className="story-detail manuscript-panel">
        <header><div><span className="rubric">Шаг {open! + 1} из {drill.checkpoints.length}</span><h2>{current.title}</h2></div>
          <button type="button" autoFocus aria-label="Закрыть разбор" onClick={() => setOpen(null)}>Закрыть</button></header>
        <TargetPose checkpoint={checkpoint(current)} facing={facing} cameraView={cameraView} calibrating={false} />
        <p>{current.cue ?? (open === 0 ? "Исходная позиция." : open === drill.checkpoints.length - 1 ? "Конечная позиция." : `Промежуточная позиция: ${current.title}.`)}</p>
        {onPractice && <button type="button" className="practice-one" onClick={() => {onPractice(open!);setOpen(null);}}>Проверить только эту позу</button>}
        <footer><button type="button" disabled={open === 0} onClick={() => setOpen(open! - 1)}>Предыдущая поза</button>
          <button type="button" disabled={open === drill.checkpoints.length - 1} onClick={() => setOpen(open! + 1)}>Следующая поза</button></footer>
      </section>
    </div>}
  </>;
}
