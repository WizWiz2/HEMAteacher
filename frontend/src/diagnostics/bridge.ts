import type { LiveSample } from "../live/useLivePose";

// No recorder, camera listener or sample history on ordinary routes.
export interface Inspection {
  mode?: string;
  drill?: string;
  stage?: string;
  next?: string;
  expected?: string;
  why?: string;
  issue?: string;
  [key:string]: unknown;
}
interface Observer {
  recording:()=>boolean;
  camera: (stream:MediaStream|null)=>void;
  frame: (sample:LiveSample, info:Inspection)=>void;
}
let observer:Observer|undefined;
let current:MediaStream|null=null;

export function observe(o:Observer) {
  observer=o;
  o.camera(current);
  return ()=>{ if (observer===o) observer=undefined; };
}
export function cameraReady(stream:MediaStream) {
  current=stream;
  observer?.camera(stream);
}
export function cameraClosed(stream:MediaStream|null) {
  if (!stream || stream!==current) return;
  current=null;
  observer?.camera(null);
}
export function deliver(stream:MediaStream|null, sample:LiveSample, consume:(s:LiveSample)=>void, facing?:string, smoothingMs?:number) {
  if (!observer?.recording() || !stream || current!==stream) return consume(sample);
  const info:Inspection={rawFacing:facing,smoothingMs};
  consume({...sample,inspection:info});
  observer?.frame(sample,info);
}
