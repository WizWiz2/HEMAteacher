import { useEffect, useRef } from "react";
import { assistance, corrections, instruction, type Lesson, CUT_COUNT } from "../drill/lesson";
import type { Drill } from "../drill/types";
import type { CameraView } from "./normalize";
import type { LiveSample } from "./useLivePose";

export function frameIssue(sample:LiveSample,cut:boolean) {
  const framing=cut ? sample.motionFraming??sample.framing : sample.framing;
  if(!framing.ready) return framing.message;
  // A collapsed torso sometimes still reports high landmark visibility.
  // Do not feed a false below-hip hand and inverted head to the classifier.
  const f=sample.features;
  if (sample.cameraView==="side" && f && ((f.left_shoulder_y??NaN)+(f.right_shoulder_y??NaN))/2 < .35)
    return "Камера потеряла корпус. Вернись в стойку.";
  const seen=(k:string)=>{
    const p=sample.raw.landmarks[k];
    return p && p.visibility>=.42 && p.x>=0 && p.y>=0 && p.x<=1 && p.y<=1;
  };
  const left=seen("left_wrist"),right=seen("right_wrist");
  if(!left&&!right) return "Покажи обе кисти в кадре";
  if(!cut && (!left||!right)) return "Не вижу "+(left?"правую":"левую")+" кисть. Покажи обе руки.";
  if(!(cut ? sample.motionUsable??sample.usable : sample.usable)) return "Отойди так, чтобы камера видела всё тело.";
  return undefined;
}

export function guide(s:Lesson,drill:Drill,view:CameraView) {
  const cp=drill.checkpoints[s.index], next=drill.checkpoints[s.index+1];
  const motion=s.runtime.motion;
  const result=s.attempts.at(-1);
  if(s.stage==="brief") return {
    title:"✓ "+cp.title+" · зачтено",
    line:s.review?"Возвращаемся к итогам":next?"Дальше · "+next.title:"Теперь три слитных удара. Вернись в Vom Tag.",
    speech:s.review?"Зачтено":next?"Зачтено. Дальше.":"Фазы пройдены.", good:true,
  };
  if(s.stage==="retry") return {
    title:s.viewHint?"Проверь ракурс · без оценки":"Удар не распознан · без оценки",
    line:s.retryNote??"Камера не смогла выделить удар. Задержись в конце на полсекунды.",
    speech:s.viewHint==="front"?"Шаг к камере? Выбери спереди.":s.viewHint==="side"?"Шаг поперёк кадра? Выбери сбоку.":s.retryNote?.split(/[.!?]/)[0]??"Повтори удар.",good:false,
  };
  if(s.stage==="feedback" && result?.ok && result.checks.some(c=>c.label==="Ведущая нога" && c.status==="unknown")) return {
    title:"Удар "+s.attempts.length+" · зачтён с оговоркой",
    line:result.note,good:true,speech:"Зачтено. Проверь, что правая нога вышла вперёд.",
  };
  if(s.stage==="feedback" && result) return {
    title:"Удар "+s.attempts.length+" · "+(result.ok?"зачтён":"похож на другой удар"),
    line:result.note,good:result.ok,
    speech:(result.ok?"Зачтено. ":"")+result.note.split(/[.!?]/)[0],
  };
  const level=assistance(s.elapsed);
  if(s.stage==="cut") {
    const armed=motion?.phase==="armed";
    const moving=motion?.phase==="moving";
    const hold=moving && (s.last??0)-(s.runtime.startedAt??0)>=800;
    return {title:armed?"Удар!":hold?"Зафиксируй конец удара":moving?"Заверши удар":"Замри в стойке",
      line:"Задержись в конце на полсекунды. Дождись результата перед возвратом.",
      speech:armed?"Удар!":hold?"Замри.":"",good:armed};
  }
  const guard=s.stage==="guard";
  const title=guard ? "Вернись в Vom Tag" : cp.title;
  const prompt=guard?"Прими исходную стойку и дождись команды «Удар».":instruction(drill.id,s.index);
  const correction=corrections(s,view).find(c=>!c.ok);
  const hint=guard && s.runtime.waitingForChange
    ? "Верни обе кисти к правому плечу и задержись."
    : s.runtime.waitingForChange?"Повтори переход от предыдущей позы. "+prompt:correction?.text??prompt;
  const holding=s.runtime.validSince!=null;
  const action=guard?"Держи стойку до команды":s.index>0 && next?"Мгновение удержи позу":"Удерживай позу";
  const help=guard?hint:level===4?"Повтори фазу или пропусти её.":level===3 && s.index>0?"Посмотри медленно. "+hint:hint;
  return {title,line:holding?action:level>=1?hint:prompt,good:holding,
    speech:holding?"":level>=2?help:guard?"Удар "+(s.attempts.length+1)+" из "+CUT_COUNT+". Вернись в вом таг. Жди команды.":prompt};
}

// Speak on stage changes, not every time a noisy landmark changes the
// highest-ranked correction. Give framing changes a short debounce.
export function useLessonVoice(key:string,text:string,enabled:boolean,issue:boolean,signal:boolean) {
  const latest=useRef(text);
  latest.current=text;
  useEffect(()=>{
    if (!enabled) return;
    const speech=window.speechSynthesis;
    let audio:AudioContext|undefined;
    if (signal && typeof AudioContext!=="undefined") {
      try {
        audio=new AudioContext();
        const gain=audio.createGain(), note=audio.createOscillator();
        gain.gain.setValueAtTime(.045,audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(.001,audio.currentTime+.17);
        note.connect(gain);gain.connect(audio.destination);
        note.frequency.value=720;note.start();note.stop(audio.currentTime+.18);
      } catch { /* The visual acknowledgement stays available. */ }
    }
    const timer=window.setTimeout(()=>{
      if (!speech || !latest.current || typeof SpeechSynthesisUtterance==="undefined") return;
      const voice=new SpeechSynthesisUtterance(latest.current.replace(/Vom Tag/gi,"вом таг").replace(/·/g,". ").toLowerCase());
      voice.lang="ru-RU";voice.rate=1.04;
      speech.cancel();speech.speak(voice);
    },issue?600:signal?160:0);
    return ()=>{window.clearTimeout(timer);void audio?.close();};
  },[key,enabled,issue,signal]);
  useEffect(()=>()=>window.speechSynthesis?.cancel(),[enabled]);
}
