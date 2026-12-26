import { memo, useEffect, useMemo, useRef, useState } from "react";
import { beats } from "../drill/referencePhases";
import { drawMaster, loadAtlas } from "../follow/engravedMotion";
import { clipDurationMs, placePose, poseAt, referenceBounds, referenceKey, type ReferenceSet } from "../follow/reference";
import type { CameraView, Facing } from "../live/normalize";

interface Props {
  refs:ReferenceSet; id:string; view:CameraView; facing:Facing; mirrored?:boolean;
  strikeCue?:boolean; index?:number; slow?:boolean; paused?:boolean; replay?:number; title:string;
}

// A transition ends on the exact frame evaluated by the matcher. Dwell on
// the target, then restart from the previous phase, never play a reverse cut.
export function filmTime(t:number, duration:number, move:[number,number], id:string, index?:number, slow=false, strikeCue=false) {
  if (strikeCue) return Math.min(move[1],move[0]+t*(slow?.5:1));
  if (index===undefined) return (t*(slow?.5:1))%duration;
  if (index===0) return move[0];
  const [start,end]=move;
  const from=beats[id][index-1],to=beats[id][index];
  const travel=slow?2200:1150;
  const progress=Math.max(0,Math.min(1,(t%(travel+1600)-380)/travel));
  return start+(end-start)*(from+(to-from)*progress);
}

let images:ReturnType<typeof loadAtlas> | undefined;
export const LessonFilm = memo(function LessonFilm({refs,id,view,facing,mirrored,index,slow,paused,replay,title,strikeCue}:Props) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [error,setError]=useState(false);
  const clip=refs.clips[referenceKey(view,id)];
  const bounds=useMemo(()=>referenceBounds(refs,clip),[refs,clip]);
  const elapsed=useRef(0);
  useEffect(()=>{elapsed.current=0;},[clip,index,replay,slow,strikeCue]);
  useEffect(()=>{
    const el=canvas.current;
    if (!el) return;
    let raf=0,alive=true,observer:ResizeObserver|undefined;
    (images??=loadAtlas()).then(atlas=>{
      if (!alive) return;
      const ctx=el.getContext("2d");
      if(!ctx) return;
      const {x0,x1,y0,y1}=bounds;
      const flip=view==="side" && facing==="left";
      const duration=clipDurationMs(clip);
      let previous=performance.now();
      const draw=()=>{
        const w=el.clientWidth,h=el.clientHeight;
        if (!w || !h) return;
        const ratio=Math.min(2,window.devicePixelRatio || 1);
        if(el.width!==Math.round(w*ratio)||el.height!==Math.round(h*ratio)) {
          el.width=Math.round(w*ratio); el.height=Math.round(h*ratio);
        }
        ctx.setTransform(ratio,0,0,ratio,0,0);
        ctx.clearRect(0,0,w,h);
        const t=filmTime(elapsed.current,duration,clip.moveMs,id,index,slow,strikeCue);
        const scale=Math.min(w/(x1-x0+.42),h/(y1-y0+.26));
        const cx=w/2-(flip?-1:1)*(x0+x1)*scale/2,cy=h/2-(y0+y1)*scale/2;
        const points=placePose(poseAt(refs,clip,t),[cx,cy],scale,flip);
        drawMaster(ctx,atlas,points,view,flip);
        if(index===undefined && !strikeCue) {
          ctx.fillStyle="#9b2921";ctx.fillRect(0,h-3,w*t/duration,3);
        }
      };
      const tick=(now:number)=>{
        if (now-previous>=30) {
          elapsed.current+=Math.min(120,now-previous);
          previous=now;
          draw();
        }
        if(!strikeCue || elapsed.current*(slow?.5:1)<clip.moveMs[1]-clip.moveMs[0]) raf=requestAnimationFrame(tick);
      };
      draw();
      observer=new ResizeObserver(draw);observer.observe(el);
      if(!paused && index!==0) raf=requestAnimationFrame(tick);
    }).catch(()=>{if(alive){images=undefined;setError(true);}});
    return ()=>{alive=false;cancelAnimationFrame(raf);observer?.disconnect();};
  },[bounds,clip,refs,id,index,view,facing,slow,paused,replay,strikeCue]);
  return error ? <p role="alert">Не удалось загрузить эталон. Обнови страницу.</p> :
    <canvas className="lesson-film" role="img" ref={canvas} aria-label={title}
      style={{transform:view==="front" && mirrored ? "scaleX(-1)" : undefined}}/>;
});
