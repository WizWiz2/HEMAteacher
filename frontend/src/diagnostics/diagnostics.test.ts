import {describe,expect,it,vi} from "vitest";
import {strFromU8,unzipSync} from "fflate";
import {validKey} from "./access";
import {bundle,summarize} from "./archive";
import {cameraReady,cameraClosed,observe,deliver,type Inspection} from "./bridge";
import {cameraRecorder,type Result} from "./record";
import {loadDrills,loadMotionFixture} from "../../test-fixtures/loadFixture.mjs";
import {clipFeatures} from "../drill/motionTraining";
import {repeatCuts,startLesson,stepLesson} from "../drill/lesson";
import {withReferencePhases} from "../drill/referencePhases";
import {withReferenceWeapons,type ReferenceSet} from "../follow/reference";
import clips from "../follow/referenceClips.json";
import {stepDrill} from "../drill/drillEngine";
import type {LiveSample} from "../live/useLivePose";

describe("private camera diagnostics",()=>{
  it("fails closed on unrelated, malformed and oversized keys",async()=>{
    for(const content of ["", "1", "hema-v1-"+"0".repeat(64),"a".repeat(5000)])
      expect(await validKey(new Blob([content]))).toBe(false);
  });
  it("does not collect frames when locked, unarmed or on a different stream",()=>{
    const stream={} as MediaStream;
    cameraReady(stream);
    const frame=vi.fn(),camera=vi.fn();
    const sample={timeMs:120} as LiveSample;
    const consume=(s:LiveSample)=>{if(s.inspection)s.inspection.stage="guard";};
    let recording=false;
    const detach=observe({camera,frame,recording:()=>recording});
    deliver(stream,sample,consume);
    recording=true;
    deliver({} as MediaStream,sample,consume);
    expect(frame).not.toHaveBeenCalled();
    deliver(stream,sample,consume);
    expect(frame).toHaveBeenCalledWith(sample,{stage:"guard"});
    cameraClosed(stream);
    expect(camera).toHaveBeenLastCalledWith(null);
    detach();
    cameraReady(stream);
    deliver(stream,sample,consume);
    expect(frame).toHaveBeenCalledTimes(1);
    expect(sample.inspection).toBeUndefined();
    cameraClosed(stream);
  });
  it("captures the actual rejected feature, threshold and hold without changing the evaluation",()=>{
    const drill=loadDrills().find(d=>d.id==="zornhau")!;
    const inspection:Inspection={};
    const event={type:"sample" as const,features:{hand_center_y:-10},timeMs:1234,enoughSamples:true,mode:"poses" as const};
    const state=startLesson(drill).runtime;
    const observed=stepDrill(state,drill,{...event,inspection});
    expect(observed).toEqual(stepDrill(state,drill,event));
    expect(inspection.pose).toMatchObject({match:{passed:false},heldMs:0,holdMs:drill.checkpoints[0].holdMs});
    const row=summarize({t:0,receivedMs:1,gapMs:0,info:inspection,sample:{} as LiveSample});
    expect(row.details.join(" ")).toContain("нужно");
  });
  it("keeps the classifier evidence before the lesson resets its runtime",()=>{
    const drill=withReferencePhases(loadDrills().find(d=>d.id==="zornhau")!,
      withReferenceWeapons(clips as unknown as ReferenceSet),"side");
    const fixture=loadMotionFixture();
    const clip=fixture.clips.find(c=>c.id==="main/zornhau/tall_slim_male_master")!;
    let state=repeatCuts(startLesson(drill)),info:Inspection={};
    for(const {timeMs,features} of clipFeatures(clip,fixture.names)){
      info={};
      state=stepLesson(state,drill,{timeMs,features:features??null,smoothed:features??null,enough:!!features,view:"side",inspection:info});
      if(state.stage==="feedback")break;
    }
    expect(state.stage).toBe("feedback");
    expect(info.classifier).toMatchObject({best:"zornhau",selected:"zornhau"});
    expect(info.decision).toMatchObject({kind:"accepted"});
    expect(info.motion).toMatchObject({outcome:"recognized"});
    expect(state.runtime.motion).toBeUndefined();
  });
  it("uses video only, aligns timestamps, stops on background and packages the last chunk once",async()=>{
    const track=Object.assign(new EventTarget(),{readyState:"live",stop:vi.fn()});
    const doc=Object.assign(new EventTarget(),{hidden:false});
    let tracks:unknown[]=[];
    class Stream {constructor(t:unknown[]){tracks=t;}}
    class Recorder {
      static isTypeSupported(){return true;}
      state="inactive";mimeType="video/webm";
      ondataavailable!:(e:{data:Blob})=>void;
      onstop!:()=>void;
      start(){this.state="recording";}
      stop(){this.state="inactive";this.ondataavailable({data:new Blob(["last"])});this.onstop();}
    }
    vi.stubGlobal("window",globalThis);
    vi.stubGlobal("document",doc);
    vi.stubGlobal("MediaRecorder",Recorder);
    vi.stubGlobal("MediaStream",Stream);
    try {
      const results:Result[]=[];
      const capture=cameraRecorder({getVideoTracks:()=>[track]} as unknown as MediaStream,r=>results.push(r));
      const sample=(ms:number)=>({timeMs:capture.originMs+ms} as LiveSample);
      capture.frame(sample(-10),{});
      capture.frame(sample(10),{stage:"guard",why:"</script><script>unsafe"});
      capture.frame(sample(600),{stage:"cut"});
      doc.hidden=true;
      doc.dispatchEvent(new Event("visibilitychange"));
      capture.frame(sample(610),{});
      capture.stop();
      expect(tracks).toEqual([track]);
      expect(track.stop).not.toHaveBeenCalled();
      expect(results).toHaveLength(1);
      const files=unzipSync(new Uint8Array(await (await bundle(results[0])).arrayBuffer()));
      expect(strFromU8(files["camera.webm"])).toBe("last");
      const trace=JSON.parse(strFromU8(files["trace.json"]));
      expect(trace.frames.map((f:{t:number})=>f.t)).toEqual([10,600]);
      expect(trace.frames[1].gapMs).toBe(590);
      const html=strFromU8(files["review.html"]);
      expect(html).toContain("camera.webm");
      expect(html).not.toContain("<script>unsafe");
      expect(html).not.toContain("TIMELINE_JSON");
    } finally {vi.unstubAllGlobals();}
  });
});
