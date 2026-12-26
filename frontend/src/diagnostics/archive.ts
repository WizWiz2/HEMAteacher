import { zipSync, strToU8 } from "fflate";
import type { Frame, Result } from "./record";
import type { CheckpointMatch, FeatureConstraint } from "../drill/types";
import viewer from "./viewer.html?raw";

function number(n?:number) {return n!=null && Number.isFinite(n)?Math.round(n*1000)/1000:"—";}
export function summarize({t,gapMs,receivedMs,info}:Frame) {
  const {stage,phase,next,nextPhase,why,expected,issue,shown,drill}=info;
  const details:string[]=[];
  const pose=info.pose as {match:CheckpointMatch;threshold:number;heldMs:number;holdMs:number;constraints:Record<string,FeatureConstraint>} | undefined;
  if(pose) {
    details.push("Оценка "+number(pose.match.passScore)+" / порог "+number(pose.threshold),
      "Удержание "+pose.heldMs+" / "+pose.holdMs+" мс");
    for(const [k,check] of Object.entries(pose.match.features)) {
      if(check.passed)continue;
      const c=pose.constraints[k];
      const target="target" in c?number(c.target)+" ± "+number(c.tolerance):number(c.min)+" … "+number(c.max);
      details.push(k+"   "+number(check.value)+"   нужно "+target);
    }
  }
  const start=info.start as Record<string,number>|undefined;
  if(start) details.push("Стойка без движения "+start.stillMs+" / "+start.requiredMs+" мс");
  const onset=info.onset as Record<string,number>|undefined;
  if(onset) {
    details.push("Смещение "+number(onset.displacement)+" / мин. "+onset.min);
    if(onset.recentMin) details.push("За последние кадры "+number(onset.recent)+" / мин. "+onset.recentMin);
  }
  const segment=info.segment as Record<string,number>|undefined;
  if(segment) details.push("Амплитуда "+number(segment.excursion)+" / мин. "+number(segment.minExcursion),
    "Скорость "+number(segment.speed)+" / порог остановки "+segment.settleSpeed,
    "Остановка "+segment.settledMs+" / "+segment.requiredMs+" мс");
  const c=info.classifier as Record<string,number>|undefined;
  if(c) details.push("Ближайший образец · "+c.best,"Расстояние "+number(c.own)+" / макс. "+number(c.maxDistance),
    "Конкурент "+number(c.rival)+" / мин. "+number(c.requiredRival),
    "Длина пути "+number(c.pathRatio)+" / мин. "+number(c.requiredPathRatio));
  return {t,gapMs,delay:receivedMs-t,stage:[drill,stage,phase].filter(Boolean).join(" · "),
    expected,why:issue||why||shown||"—",details,shown,change:!!info.decision || !!next && next!==stage ||
      !!nextPhase && nextPhase!==phase || !!info.rep || !!info.vector};
}

export async function bundle(r:Result) {
  const videoName=r.mime.includes("mp4")?"camera.mp4":"camera.webm";
  const {frames,video,...meta}=r;
  const timeline=frames.map(summarize);
  const data={schema:"hema-camera-v1",videoName,...meta,
    clock:"t = pose input time relative to recorder.start() in ms. receivedMs includes detection and analysis. Video alignment is approximate.",
    frames};
  // Never interpolate camera data into executable markup.
  const html=viewer.replace("CAMERA_FILE",videoName).replace("TIMELINE_JSON",()=>
    JSON.stringify(timeline).replace(/</g,"\\u003c"));
  const archive=zipSync({
    [videoName]:[new Uint8Array(await video.arrayBuffer()),{level:0}],
    "trace.json":strToU8(JSON.stringify(data)),
    "review.html":strToU8(html),
  },{level:1});
  return new Blob([archive as Uint8Array<ArrayBuffer>],{type:"application/zip"});
}
