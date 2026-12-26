import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { validKey } from "./access";
import { observe } from "./bridge";
import { cameraRecorder, LIMIT_MS, type Result } from "./record";
import { bundle } from "./archive";
import "./diagnostics.css";

type Capture=ReturnType<typeof cameraRecorder>;
type Status="idle"|"armed"|"recording"|"closing"|"packing"|"saved"|"failed";
export default function Diagnostics() {
  const [allowed,allow]=useState(false);
  const [invalid,setInvalid]=useState(false);
  const [host,setHost]=useState(document.fullscreenElement??document.body);
  useEffect(()=>{
    const move=()=>setHost(document.fullscreenElement??document.body);
    document.addEventListener("fullscreenchange",move);
    return ()=>document.removeEventListener("fullscreenchange",move);
  },[]);
  async function unlock(file?:File) {
    if(!file)return;
    const ok=await validKey(file).catch(()=>false);
    setInvalid(!ok);
    if(ok) allow(true);
  }
  // Keep recorder state above the portal when switching fullscreen modes.
  const panel=allowed?<Control host={host} lock={()=>allow(false)}/>:
    createPortal(<aside className="diag">
      <label>Открыть диагностику · файл-ключ
        <input type="file" accept=".txt,text/plain" onChange={e=>{
          void unlock(e.target.files?.[0]); e.target.value="";
        }}/>
      </label>
      {invalid && <span role="alert">Ключ не подошёл.</span>}
    </aside>,host);
  return panel;
}

function Control({host,lock}:{host:Element;lock:()=>void}) {
  const [status,setStatus]=useState<Status>("idle");
  const [ready,setReady]=useState(false);
  const [message,setMessage]=useState("");
  const [url,setUrl]=useState("");
  const [clock,setClock]=useState("");
  const current=useRef<Capture|null>(null);
  const camera=useRef<MediaStream|null>(null);
  const armed=useRef(false);
  const result=useRef<Result|null>(null);
  const mounted=useRef(true);
  const filename=useRef("");
  const busy=status==="recording" || status==="closing" || status==="packing";

  async function pack(r:Result) {
    result.current=r;
    setStatus("packing");
    try {
      const blob=await bundle(r);
      if(!mounted.current)return;
      filename.current="hema-"+new Date().toISOString().replace(/[:.]/g,"-")+".zip";
      setUrl(URL.createObjectURL(blob));
      setMessage(r.reason+" · "+r.frames.length+" кадров анализа"+(!r.video.size?" · видео пустое":""));
      result.current=null;
      setStatus("saved");
    } catch {
      setMessage("Не удалось собрать ZIP. Повтори сохранение.");
      setStatus("failed");
    }
  }
  function start(stream:MediaStream) {
    if(current.current)return;
    armed.current=false;
    try {
      current.current=cameraRecorder(stream,r=>{
        current.current=null;
        if(mounted.current) void pack(r);
      });
      setClock("0 с");
      setStatus("recording");
    } catch {
      setMessage("Запись недоступна. Проверь камеру и поддержку записи видео в браузере.");
      setStatus("idle");
    }
  }
  function stop(reason?:string) {
    if(!current.current)return;
    setStatus("closing");
    current.current.stop(reason);
  }
  useEffect(()=>{
    mounted.current=true;
    const detach=observe({
      recording:()=>!!current.current,
      camera(stream) {
        if(stream!==camera.current) stop("Камера закрыта или переключена");
        camera.current=stream;
        setReady(!!stream);
        if(stream && armed.current && !document.hidden)start(stream);
      },
      frame(sample,info) {current.current?.frame(sample,info);},
    });
    const hide=()=>{
      if(document.hidden && armed.current){armed.current=false;setStatus("idle");}
    };
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      mounted.current=false;
      armed.current=false;
      current.current?.stop();
      document.removeEventListener("visibilitychange",hide);
      detach();
    };
  },[]);
  useEffect(()=>{
    if(status!=="recording")return;
    const timer=window.setInterval(()=>{
      const rec=current.current;
      if(rec)setClock(Math.floor((performance.now()-rec.originMs)/1000)+" с · "+rec.frames.length+" кадров");
    },250);
    return ()=>clearInterval(timer);
  },[status]);
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  useEffect(()=>{
    if(status==="idle"||status==="armed")return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[status]);
  return createPortal(<aside className={"diag diag-"+status} aria-label="Диагностика камеры">
    {status==="idle" && <>
      <strong>Диагностика · до {LIMIT_MS/1000} с</strong>
      <small>Видео без звука и данные поз остаются в этой вкладке. Сохрани ZIP до обновления страницы.</small>
      <button onClick={()=>{
        setMessage("");
        if(camera.current) start(camera.current);
        else {armed.current=true;setStatus("armed");}
      }}>{ready?"Начать запись":"Записать при включении камеры"}</button>
    </>}
    {status==="armed" && <><strong>Запись начнётся с камерой</strong>
      <button onClick={()=>{armed.current=false;setStatus("idle");}}>Отменить</button></>}
    {status==="recording" && <><strong>● Запись · {clock}</strong>
      <button onClick={()=>stop()}>Стоп</button></>}
    {status==="closing" && <strong>Останавливаю запись…</strong>}
    {status==="packing" && <strong>Собираю ZIP…</strong>}
    {message && <small role="status">{message}</small>}
    {url && <a href={url} download={filename.current}>Скачать ZIP</a>}
    {status==="failed" && <button onClick={()=>void pack(result.current!)}>Повторить сохранение</button>}
    {!busy && status!=="armed" && (status==="idle"?
      <button onClick={lock}>Закрыть доступ</button>:
      <button onClick={()=>{
        if(!window.confirm("Удалить запись из вкладки? Скачанный ZIP останется на устройстве."))return;
        result.current=null;setUrl("");setMessage("");setStatus("idle");
      }}>Удалить из вкладки</button>)}
  </aside>,host);
}
