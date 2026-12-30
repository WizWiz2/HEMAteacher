import {describe,expect,it} from "vitest";
import {motionPatternFor} from "./continuousMotion";
import {startLesson,stepLesson} from "./lesson";
import type {Drill,DrillRuntime} from "./types";
import {maskInconsistentGrip,reviewStrikeTracking} from "./strikeTracking";
import {decide,prepareSequence,resampleTimed,sequencePath,type RecognitionModel,type TimedFeatures} from "./motionRecognition";

const sample=(timeMs:number,x:number,y:number,drop=0):TimedFeatures=>({timeMs,features:{
  right_wrist_x:x,right_wrist_y:y-drop,left_wrist_x:x+.14,left_wrist_y:y,
  action_hand_x:x,action_hand_y:y-drop,right_elbow_x:x-.2,right_elbow_y:y-.3-drop/2,
  left_elbow_x:x-.2,left_elbow_y:y-.3,hand_center_x:x+.07,hand_center_y:y-drop/2,
  hand_distance:Math.hypot(.14,drop),nose_y:1.1,
  left_shoulder_x:.15,right_shoulder_x:-.15,left_shoulder_y:.8,right_shoulder_y:.8,
  left_ankle_x:-.2,right_ankle_x:.2,left_ankle_y:-1,right_ankle_y:-1,root_x:0,
}});
const clean=Array.from({length:16},(_,i)=>sample(i*60,-.6+i*.07,.9+i*.025));
const damaged=clean.map((s,i)=>sample(s.timeMs,-.6+i*.07,.9+i*.025,[6,7,9].includes(i)?1.1:0));

describe("two-hand strike tracking",()=>{
  it("masks unilateral transient divergence without modifying observations or pretending the grip was seen",()=>{
    const result=maskInconsistentGrip(damaged);
    expect(result.affected).toBe(3);
    expect(result.samples[6].features?.right_wrist_y).toBeUndefined();
    expect(result.samples[6].features?.right_elbow_y).toBeUndefined();
    expect(result.samples[6].features?.hand_center_y).toBeUndefined();
    expect(result.samples[6].features?.action_hand_y).toBe(damaged[6].features?.left_wrist_y);
    expect(result.samples[0]).toBe(damaged[0]);
    expect(damaged[6].features?.right_wrist_y).toBeDefined();
  });
  it("does not speed-limit coherent two-handed movements",()=>{
    const fast=Array.from({length:6},(_,i)=>sample(i*60,i*.8,1+i*.3));
    expect(maskInconsistentGrip(fast).affected).toBe(0);
  });
  it("reviews the entire time window at 60fps, including the middle of a burst",()=>{
    const highRate=Array.from({length:36},(_,i)=>sample(i*1000/60,-.5+i*.012,1,i>=8&&i<=22?1.1:0));
    const result=maskInconsistentGrip(highRate);
    expect(result.affected).toBe(15);
    expect(result.samples[15].features?.right_wrist_y).toBeUndefined();
  });
  it.each(["zornhau","scheitelhau","krumphau","zwerchhau","schielhau"])(
    "%s does not name another drill when the rival match depends on corrupted tracking",id=>{
    const rival=id==="zwerchhau"?"zornhau":"zwerchhau";
    const model:RecognitionModel={version:2,channels:[],weights:Array(17).fill(1),scales:Array(17).fill(.3),
      pathScales:Array(17).fill(.3),points:32,band:6,acceptDistance:4,margin:1.05,typicalMs:{[id]:1000,[rival]:1000},templates:[]};
    model.templates=[
      {drill:id,body:"synthetic",level:"master",durationMs:900,seq:prepareSequence(clean,model.pathScales,32)!},
      {drill:rival,body:"synthetic",level:"master",durationMs:900,seq:prepareSequence(damaged,model.pathScales,32)!},
    ];
    const result=reviewStrikeTracking(id,damaged,model);
    expect(result.original.kind).toBe("other");
    expect(result.consistent).toBe(false);
    expect(result.affected).toBe(3);
    expect(reviewStrikeTracking(rival,clean,model).consistent).toBe(true);
    expect(reviewStrikeTracking(id,clean,model).original.kind).toBe("accepted");
    // The actual lesson starts with a synthetic, already captured moving
    // attempt. Settle at the held endpoint; no failed technique attempt
    // may be recorded solely because of the corrupted rival match.
    const held=(frames:TimedFeatures[])=>[...frames,...Array.from({length:8},(_,i)=>({...frames.at(-1)!,timeMs:960+i*60}))];
    const observed=held(damaged),truth=held(clean);
    model.templates[0].seq=prepareSequence(truth,model.pathScales,32)!;
    model.templates[1].seq=prepareSequence(observed,model.pathScales,32)!;
    const pattern=motionPatternFor(id,"front")!;
    const samples=observed.map(s=>({...s,vector:pattern.features.map(k=>s.features![k])}));
    const drill:Drill={id,name:id,description:"",cameraView:"side",recognition:model,
      checkpoints:Array.from({length:4},(_,i)=>({id:String(i),title:"synthetic",holdMs:300}))};
    const runtime:DrillRuntime={state:"running",startedAt:0,checkpointIndex:2,validSince:null,match:null,
      motion:{phase:"moving",message:"",samples:samples.slice(0,-1),baseline:samples[0].vector,last:samples.at(-2),
        settledSince:960}};
    const final=samples.at(-1)!;
    const lesson=stepLesson({...startLesson(drill),stage:"cut",runtime,last:samples.at(-2)!.timeMs},drill,{
      timeMs:final.timeMs,features:final.features!,smoothed:final.features!,enough:true,view:"front",
    });
    expect(lesson.attempts).toHaveLength(0);
    expect(lesson.stage).toBe("guard");
  });
});

it("reports a complete ambiguous side stroke as ambiguous, not partial or another drill",()=>{
  const id="zwerchhau",rival="scheitelhau",third="schielhau";
  const observed=[...clean,...Array.from({length:8},(_,i)=>({...clean.at(-1)!,timeMs:960+i*60}))];
  const model:RecognitionModel={version:2,view:"side",channels:[],weights:Array(17).fill(1),scales:Array(17).fill(.3),
    pathScales:Array(17).fill(.3),points:32,band:6,acceptDistance:4,margin:1.05,typicalMs:{[id]:1000,[rival]:1000,[third]:1000},
    cutEnds:{[id]:[.45,1.3,-.2,.2]},templates:[]};
  const frames=resampleTimed(observed,1000/30),seq=prepareSequence(frames,model.pathScales,32)!;
  const typical=sequencePath(seq,model.pathScales);model.typicalPath={[id]:typical,[rival]:typical,[third]:typical};
  const template=(drill:string,offset:number)=>({drill,body:"synthetic",level:"master",durationMs:900,
    seq:seq.map(row=>row.map((v,j)=>j===0?v+offset:v))});
  model.templates=[template(id,.5),template(rival,.1),template(third,.1)];
  expect(decide(id,frames,model)).toEqual({kind:"other",drill:rival});
  expect(decide(rival,frames,model)).toMatchObject({kind:"unknown",complete:true});
  const pattern=motionPatternFor(id,"side")!,samples=observed.map(s=>({...s,vector:pattern.features.map(k=>s.features![k])}));
  const drill:Drill={id,name:id,description:"",cameraView:"side",recognition:model,
    checkpoints:Array.from({length:4},(_,i)=>({id:String(i),title:"synthetic",holdMs:300}))};
  const runtime:DrillRuntime={state:"running",startedAt:0,checkpointIndex:2,validSince:null,match:null,
    motion:{phase:"moving",message:"",samples:samples.slice(0,-1),baseline:samples[0].vector,last:samples.at(-2),settledSince:960}};
  const final=samples.at(-1)!;
  const inspection:Record<string,unknown>={};
  const lesson=stepLesson({...startLesson(drill),stage:"cut",runtime,last:samples.at(-2)!.timeMs},drill,{
    timeMs:final.timeMs,features:final.features!,smoothed:final.features!,enough:true,view:"side",inspection,
  });
  expect(lesson.attempts).toHaveLength(0);
  expect(lesson.stage).toBe("retry");
  expect(lesson.retryNote).toContain("образц");
  expect(inspection.rivalDecision).toMatchObject({kind:"unknown",complete:true});
});
