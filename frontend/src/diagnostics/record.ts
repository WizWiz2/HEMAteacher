import type { Inspection } from "./bridge";
import type { LiveSample } from "../live/useLivePose";

export const LIMIT_MS=120_000;
const VIDEO_LIMIT=40*1024*1024;
const FRAME_LIMIT=4800;
export type Result={video:Blob; frames:Frame[]; durationMs:number; reason:string; mime:string; originMs:number};
export interface Frame {
  t:number; receivedMs:number; gapMs:number; info:Inspection;
  sample:LiveSample;
}

export function cameraRecorder(stream:MediaStream, done:(result:Result)=>void) {
  const track=stream.getVideoTracks().find(t=>t.readyState==="live");
  if (!track || typeof MediaRecorder==="undefined") throw new Error("Нет записи видео");
  const mimeType=["video/webm;codecs=vp8","video/webm","video/mp4"].find(m=>MediaRecorder.isTypeSupported(m));
  // Share only the existing video track. Never acquire a microphone or stop the lesson's track.
  const recorder=new MediaRecorder(new MediaStream([track]),{mimeType,videoBitsPerSecond:1_600_000});
  const chunks:Blob[]=[],frames:Frame[]=[];
  let bytes=0,reason="",end=0;
  const originMs=performance.now();
  function stop(message="Остановлено вручную") {
    if (end) return;
    end=performance.now();
    reason=message;
    if(recorder.state!=="inactive") recorder.stop();
  }
  const hidden=()=>{if(document.hidden)stop("Вкладка скрыта");};
  const ended=()=>stop("Камера отключена");
  recorder.ondataavailable=e=>{
    if(e.data.size) {chunks.push(e.data);bytes+=e.data.size;}
    if(bytes>=VIDEO_LIMIT) stop("Достигнут лимит видео");
  };
  recorder.onerror=()=>stop("Ошибка записи · данные могут быть неполными");
  recorder.onstop=()=>{
    clearTimeout(timer);
    track.removeEventListener("ended",ended);
    document.removeEventListener("visibilitychange",hidden);
    const mime=recorder.mimeType||chunks[0]?.type||mimeType||"video/webm";
    done({video:new Blob(chunks,{type:mime}),frames,reason:reason||"Запись прервана",
      durationMs:Math.round((end||performance.now())-originMs),originMs,mime});
  };
  recorder.start(1000);
  const timer=window.setTimeout(()=>stop("Две минуты записи"),LIMIT_MS);
  document.addEventListener("visibilitychange",hidden);
  track.addEventListener("ended",ended);
  return {stop,originMs,frames,
    frame(sample:LiveSample,info:Inspection) {
      if(end || sample.timeMs<Math.floor(originMs))return;
      const t=Math.max(0,Math.round(sample.timeMs-originMs));
      const prev=frames.at(-1);
      frames.push({t,gapMs:prev?t-prev.t:t,receivedMs:Math.round(performance.now()-originMs),info,sample});
      if(frames.length>=FRAME_LIMIT) stop("Достигнут лимит кадров");
    }};
}
