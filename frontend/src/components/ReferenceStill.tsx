import { memo, useEffect, useRef, useState } from "react";
import { drawMaster, loadAtlas } from "../follow/engravedMotion";
import { placePose, type ReferencePose } from "../follow/reference";
import type { CameraView, Facing } from "../live/normalize";

let atlas: ReturnType<typeof loadAtlas> | undefined;
export function stillBounds(frames: ReferencePose[]) {
  const points = frames.flatMap(frame => Object.values(frame));
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return {
    x0: Math.min(...xs)-.32, x1: Math.max(...xs)+.32,
    y0: Math.min(Math.min(...ys)-.14,...frames.map(f=>f.head[1]-.39)),
    y1: Math.max(...ys)+.14,
  };
}

export const ReferenceStill = memo(function ReferenceStill({frame, view, facing, title, focus, bounds}: {
  bounds?: ReturnType<typeof stillBounds>;
  frame: ReferencePose; view: CameraView; facing: Facing; title: string; focus?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let active = true;
    let observer: ResizeObserver | undefined;
    (atlas ??= loadAtlas()).then(images => {
      if (!active) return;
      const draw = () => {
        const {clientWidth:w,clientHeight:h} = el;
        const ctx = el.getContext("2d");
        if (!ctx || !w || !h) return;
        const dpr = Math.min(3,window.devicePixelRatio || 1);
        el.width = Math.round(w*dpr);
        el.height = Math.round(h*dpr);
        ctx.setTransform(dpr,0,0,dpr,0,0);
        const {x0,x1,y0,y1} = bounds ?? stillBounds([frame]);
        const scale = Math.min(w/(x1-x0),h/(y1-y0));
        const flip = view === "side" && facing === "left";
        const points = placePose(frame,[w/2-(flip?-1:1)*(x0+x1)*scale/2,h/2-(y0+y1)*scale/2],scale,flip);
        drawMaster(ctx,images,points,view,flip);
        if (focus) {
          const joint = focus.startsWith("hand") ? "wrist" : focus.includes("elbow") ? "elbow" :
            focus === "foot_distance" ? "ankle" : focus === "pelvis_height" ? "hip" : "shoulder";
          for (const side of ["left","right"]) {
            if (/^(left|right)_/.test(focus) && !focus.startsWith(side)) continue;
            ctx.beginPath();
            ctx.arc(...points[side+"_"+joint],scale*.15,0,Math.PI*2);
            ctx.strokeStyle="#a1231a"; ctx.lineWidth=2; ctx.stroke();
          }
        }
      };
      draw();
      observer = new ResizeObserver(draw);
      observer.observe(el);
    }).catch(() => { if (active) { atlas = undefined; setFailed(true); } });
    return () => { active=false; observer?.disconnect(); };
  },[frame,view,facing,focus,bounds]);
  return failed ? <span>Не удалось загрузить гравюру</span> :
    <canvas ref={canvas} className="reference-still" role="img"
      aria-label={title + (view === "front" ? " · спереди" : " · сбоку")} />;
});
