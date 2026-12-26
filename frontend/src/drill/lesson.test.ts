import {describe,it,expect} from "vitest";
import {loadDrills,loadFollowRecording,loadMotionFixture} from "../../test-fixtures/loadFixture.mjs";
import {liveFeatures} from "../live/features";
import {withReferenceWeapons,poseAt,type ReferenceSet} from "../follow/reference";
import { LiveSampleProcessor } from "../live/sampleProcessor";
import { frameIssue, guide } from "../live/lessonGuide";
import clips from "../follow/referenceClips.json";
import {filmTime} from "../components/LessonFilm";
import {decide,prepareSequence} from "./motionRecognition";
import {clipFeatures,rawFrames} from "./motionTraining";
import {adaptDrillForCameraView} from "./cameraView";
import {beats,withReferencePhases} from "./referencePhases";
import {sideHighCut,suggestedView} from "./strikeChecks";
import {changeProjection,assistance,forLesson,repeatCuts,resetCapture,revisit,recommend,skipPhase,startLesson,stepLesson} from "./lesson";

const refs=withReferenceWeapons(clips as unknown as ReferenceSet);
const strikes=loadDrills().filter(d=>d.category==="meisterhau");
function session(id="zornhau",view:"side"|"front"="side") {
  const drill=forLesson(withReferencePhases(adaptDrillForCameraView(strikes.find(d=>d.id===id)!,view)!,refs,view));
  const poses=drill.checkpoints.map(cp=>liveFeatures(cp.targetPose!.landmarks));
  let s=startLesson(drill),time=0;
  function tick(index:number,ms=50,issue?:string) {
    for (let i=0;i<ms;i+=50) s=stepLesson(s,drill,{timeMs:time+=50,features:poses[index],smoothed:poses[index],enough:true,view,issue});
    return s;
  }
  function cut() {
    const fx=loadMotionFixture();
    const clip=fx.clips.find(c=>c.id==="main/zornhau/tall_slim_male_master")!;
    const sequence=clipFeatures(clip,fx.names);
    for (const sample of sequence) {
      const features=sample.features;
      s=stepLesson(s,drill,{timeMs:time+sample.timeMs,features:features??null,smoothed:features??null,enough:!!features,view});
      if(s.stage==="feedback")break;
    }
    time=s.last??time;
    return s;
  }
  return {drill,tick,cut,get s(){return s;},set s(v){s=v;}};
}

describe("guided master cuts",()=>{
  for(const view of ["front","side"] as const) for(const {id} of strikes) it(id+" "+view+" advances one stage at a time",()=>{
    const run=session(id,view),clip=refs.clips[view+":"+id];
    run.drill.checkpoints.forEach((cp,i)=>{
      const time=filmTime(1650,4000,clip.moveMs,id,i);
      expect(time).toBeCloseTo(clip.moveMs[0]+beats[id][i]*(clip.moveMs[1]-clip.moveMs[0]));
      expect(run.tick(i,550).stage,cp.title).toBe("brief");
      expect(run.s.marks[i]).toBe("passed");
      run.tick(i,2100);
      expect(run.s.index).toBe((i+1)%run.drill.checkpoints.length);
    });
    expect(run.s.stage).toBe("guard");
    expect(run.s.attempts).toHaveLength(0);
    run.tick(run.drill.checkpoints.length-1,5200);
    expect(run.s.stage).toBe("guard");
    expect(guide(run.s,run.drill,view).speech).toContain("правому плечу");
  });

  it("pauses prompts and clears partial holds when the camera loses a wrist",()=>{
    const r=session();
    r.tick(0,250);
    const elapsed=r.s.elapsed;
    r.tick(0,25000,"Кисть вне кадра");
    expect(r.s.elapsed).toBe(elapsed);
    expect(r.tick(0,200).stage).toBe("phase");
    expect(r.tick(0,300).stage).toBe("brief");
    r.tick(0,25000,"Стопы вне кадра");
    expect(r.s.stage).toBe("phase");
    expect(r.s.index).toBe(1);
    expect(r.s.marks[0]).toBe("passed");
    r.tick(0,2600);
    for(const [ms,level] of [[1200,1],[3100,2],[5200,3],[10100,4]]) {
      r.tick(0,ms);
      expect(assistance(r.s.elapsed)).toBe(level);
      expect(r.s.index).toBe(1);
      expect(r.s.runtime.waitingForChange).toBe(true);
    }
    r.s=revisit(r.s,1);
    expect(r.tick(1,350).stage).toBe("brief");
    expect(r.s.tries[1]).toBe(2);
  });

  it("processes three separate recorded attempts, releases each result and reviews a missed phase",()=>{
    const r=session();
    for(const _cp of r.drill.checkpoints) r.s=skipPhase(r.s);
    expect(r.s.stage).toBe("guard");
    for(let n=1;n<=3;n++){
      expect(r.cut().stage).toBe("feedback");
      expect(r.s.attempts).toHaveLength(n);
      expect(r.s.attempts[n-1].ok).toBe(true);
      r.tick(3,4600);
      expect(r.s.stage).toBe(n===3?"summary":"guard");
    }
    expect(recommend(r.s)).toBe(0);
    r.s=revisit(r.s,0,true);
    expect(r.tick(0,2600).stage).toBe("summary");
    expect(r.s.attempts).toHaveLength(3);
    expect(recommend(r.s)).toBe(1);
  });

  it("retries a timeout in the same slot and allows a fresh series without losing phases",()=>{
    const r=session();
    r.drill.checkpoints.forEach((_,i)=>r.tick(i,2600));
    r.tick(0,1000);
    expect(r.s.runtime.motion?.phase).toBe("armed");
    // The attempt clock can run out even when frames keep arriving.
    r.s={...r.s,runtime:{...r.s.runtime,state:"running",startedAt:r.s.last!-10001,
      motion:{...r.s.runtime.motion!,phase:"moving"}}};
    expect(r.tick(0).stage).toBe("retry");
    expect(guide(r.s,r.drill,"side").title).toContain("без оценки");
    expect(r.s.attempts).toHaveLength(0);
    expect(r.s.retries).toBe(1);
    expect(r.s.retryReasons).toEqual({[r.s.retryNote!]:1});
    r.tick(3,3400);
    expect(r.s.stage).toBe("guard");
    expect(r.cut().attempts[0].ok).toBe(true);
    r.s=repeatCuts(r.s);
    expect(r.s.attempts).toHaveLength(0);
    expect(r.s.marks).toEqual(Array(4).fill("passed"));
    expect(r.s.retries).toBe(0);
    expect(r.s.retryReasons).toEqual({});
    expect(r.s.stage).toBe("guard");
  });

  it("suggests a camera change only for a sustained step in the other projection",()=>{
    const step=(x:number,y:number)=>Array.from({length:12},(_,i)=>({
      timeMs:i*80,features:{left_ankle_x:0,left_ankle_y:-1.5,
        right_ankle_x:x*(i<6?-1:1),right_ankle_y:-1.5+y*(i<6?1:-1)}
    }));
    const forward=step(.24,.2), across=step(.8,.05);
    expect(suggestedView(forward,"side")).toBe("front");
    expect(suggestedView(across,"front")).toBe("side");
    expect(suggestedView(across,"side")).toBeUndefined();
    expect(suggestedView(forward,"front")).toBeUndefined();
    expect(suggestedView(step(.2,0),"side")).toBeUndefined();
    expect(suggestedView(forward.slice(0,4).concat(forward.slice(-4)),"side")).toBeUndefined();
    forward.slice(-3).forEach(f=>{f.features.right_ankle_y=NaN;});
    expect(suggestedView(forward,"side")).toBeUndefined();
  });

  it("keeps marks and graded attempts when switching view, never old wrist history",()=>{
    const r=session("zwerchhau");
    r.tick(0,600);
    r.s=changeProjection(r.s);
    r.tick(0,2000);
    expect(r.s.index).toBe(1);
    expect(r.s.runtime.checkpointIndex).toBe(1);
    expect(r.s.runtime.previousWrists).toBeUndefined();
    r.s=repeatCuts(r.s);
    r.tick(0,1100);
    expect(r.s.stage).toBe("cut");
    const interrupted=changeProjection(r.s);
    expect(interrupted.stage).toBe("guard");
    expect(interrupted.runtime.motion).toBeUndefined();
    const retry={...r.s,stage:"retry" as const,viewHint:"front" as const,retries:1,
      attempts:[{ok:true,note:"OK",checks:[]}],retryNote:"Проверь ракурс"};
    expect(guide(retry,r.drill,"side").speech).toContain("спереди");
    const back=changeProjection(retry);
    expect(back.stage).toBe("guard");
    expect(back.viewHint).toBeUndefined();
    expect(back.attempts).toEqual(retry.attempts);
    expect(back.marks[0]).toBe("passed");
    expect(back.retries).toBe(1);
  });

  it("starts a series without grading phases and holds the demo at the end of the cut",()=>{
    const r=session();
    r.s=repeatCuts(r.s);
    expect(r.s.stage).toBe("guard");
    expect(recommend(r.s)).toBeNull();
    expect(r.s.marks.every(m=>m===undefined)).toBe(true);
    const move=refs.clips["side:zornhau"].moveMs;
    expect(filmTime(6000,4000,move,"zornhau",undefined,false,true)).toBe(move[1]);
  });

  it("stays armed during a foot shuffle, gentle sway and a single wrist spike",()=>{
    const r=session();
    r.s=repeatCuts(r.s);
    r.tick(0,1200);
    const base=liveFeatures(r.drill.checkpoints[0].targetPose!.landmarks);
    for(let i=0;i<250;i++){
      const features={...base,left_ankle_x:base.left_ankle_x!+.12*Math.sin(i/5),
        action_hand_x:base.action_hand_x!+(i===120?.3:.08*Math.sin(i/10))};
      r.s=stepLesson(r.s,r.drill,{timeMs:r.s.last!+50,features,smoothed:features,enough:true,view:"side"});
      expect(r.s.runtime.motion?.phase).toBe("armed");
    }
  });

  it("keeps the same attempt after an unclassifiable wrist excursion",()=>{
    const r=session();
    r.s=repeatCuts(r.s);
    r.tick(0,1200);
    const features=liveFeatures(r.drill.checkpoints[0].targetPose!.landmarks);
    features.action_hand_x=features.action_hand_x!+.22;
    for(let i=0;i<50 && r.s.stage==="cut";i++) {
      r.s=stepLesson(r.s,r.drill,{timeMs:r.s.last!+50,features,smoothed:features,enough:true,view:"side"});
    }
    expect(r.s.stage).toBe("retry");
    expect(r.s.attempts).toHaveLength(0);
  });

  it("recognizes compact frontal Zornhau recordings during the finish, before the return",()=>{
    for (const suffix of ["","-2","-3"]) {
      const r=session("zornhau","front");
      r.s=repeatCuts(r.s);
      const hits:number[]=[];
      for(const f of loadFollowRecording("follow-live-zornhau-short-slim-front"+suffix)) {
        const features=f.features as Record<string,number>|null;
        const before=r.s.attempts.length;
        r.s=stepLesson(r.s,r.drill,{timeMs:f.timeMs,features,smoothed:features,
          enough:!!features,view:"front",issue:features?undefined:"Нет кадра"});
        if(r.s.attempts.length>before && r.s.attempts.at(-1)?.ok) hits.push(f.timeMs);
      }
      expect(hits.some(t=>t>=12900 && t<=14600 || t>=20700 && t<=22800),suffix).toBe(true);
      expect(hits.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps a short camera dropout separate from an interrupted attempt",()=>{
    const r=session();
    r.drill.checkpoints.forEach(()=>{r.s=skipPhase(r.s);});
    r.tick(0,950);
    expect(r.s.runtime.motion?.phase).toBe("armed");
    expect(r.tick(0,100,"Кисть").stage).toBe("cut");
    expect(r.tick(0,100).runtime.motion?.phase).toBe("armed");
    r.s=resetCapture(r.s);
    expect(r.s.stage).toBe("guard");
    expect(r.s.attempts).toEqual([]);
  });

  it("does not spend an attempt on interrupted tracking or count an idle guard",()=>{
    const r=session();
    r.drill.checkpoints.forEach(()=>{r.s=skipPhase(r.s);});
    r.tick(0,23000);
    expect(r.s.stage).toBe("cut");
    expect(r.s.attempts).toHaveLength(0);
    expect(r.tick(0,500,"Стопы вне кадра").stage).toBe("guard");
    expect(resetCapture(r.s).attempts).toHaveLength(0);
  });
});

// Exercise the same camera processing, framing, guard gate, classifier and
// result path that a learner goes through. Do not replay the model templates.
describe("demonstration through the camera pipeline",()=>{
  for(const view of ["front","side"] as const) for(const {id} of strikes) {
    it(view+" "+id+" distinguishes a whole cut from a partial cut and other strikes",()=>{
      const clip=refs.clips[view+":"+id];
      function replay(selected:string, fraction:number, period=33, hold=Infinity, preroll=false) {
        const processor=new LiveSampleProcessor();
        const r=session(selected,view);
        r.drill.checkpoints.forEach(()=>{r.s=skipPhase(r.s);});
        const [from,to]=clip.moveMs;
        for(let timeMs=0;timeMs<4800;timeMs+=period) {
          const t=timeMs-1800, duration=to-from;
          const pos=Math.max(0,Math.min(duration*fraction,t,duration+hold-(t-duration)*.95));
          const pose=poseAt(refs,clip,preroll?Math.min(to,Math.max(0,timeMs-750)):from+pos);
          const landmarks=Object.fromEntries(refs.joints.map(k=>[k,{x:.42+.18*pose[k][0],y:.58+.18*pose[k][1],z:0,visibility:1}]));
          const frame=processor.process({width:1000,height:1000,timestampMs:timeMs,landmarks},"right","full_body",view,100,true);
          const issue=frameIssue(frame,r.s.stage==="cut");
          r.s=stepLesson(r.s,r.drill,{timeMs,features:frame.features,smoothed:frame.smoothed,enough:frame.enough,view,issue});
          if (r.s.stage==="feedback") break;
        }
        return r.s.attempts[0];
      }
      for(const period of [33,100]) for(const hold of [Infinity,120,0]) {
        expect.soft(replay(id,1,period,hold)?.ok,period+" ms/frame, hold "+hold).toBe(true);
      }
      expect(replay(id,1,33,Infinity,true)?.ok).toBe(true);
      expect(replay(id,.5)?.ok).not.toBe(true);
      expect(replay(id,.5,33,0)?.ok).not.toBe(true);
      for(const other of strikes.filter(d=>d.id!==id)) {
        expect(replay(other.id,1)?.ok,other.id).not.toBe(true);
        expect(replay(other.id,1,33,0)?.ok,other.id+" quick return").not.toBe(true);
      }
    },15000);
  }
});

describe("side-view Zwerchhau",()=>{
  it("requires a completed step to hold control without moving the wrists again",()=>{
    const r=session("zwerchhau");
    r.tick(0,2600);
    r.tick(1,2600);
    r.tick(2,2600);
    expect(r.tick(2,900).stage).toBe("phase");
    const f=liveFeatures(r.drill.checkpoints[2].targetPose!.landmarks);
    Object.assign(f,{left_ankle_x:-.45,right_ankle_x:.45});
    for(let n=0;n<12;n++) r.s=stepLesson(r.s,r.drill,{timeMs:(r.s.last??50000)+50,features:f,smoothed:f,enough:true,view:"side"});
    expect(r.s.marks[3]).toBe("passed");
    expect(r.s.attempts).toHaveLength(0);
  });

  it("does not arm on an extension during the stability check",()=>{
    const r=session("zwerchhau");
    r.s=repeatCuts(r.s);
    r.tick(0,450);
    expect(r.s.runtime.motion?.phase).toBe("position");
    expect(r.tick(3,1000).stage).toBe("guard");
  });

  it("returns a gap during movement as an ungraded retry",()=>{
    const r=session("zwerchhau");
    r.s=repeatCuts(r.s);
    r.tick(0,1100);
    r.s={...r.s,runtime:{...r.s.runtime,motion:{...r.s.runtime.motion!,phase:"moving"}}};
    r.tick(0,500,"Камера потеряла корпус");
    expect(r.s.stage).toBe("retry");
    expect(r.s.retries).toBe(1);
    expect(r.s.attempts).toHaveLength(0);
    expect(r.tick(3,3300).stage).toBe("guard");
  });

  it("resolves a high finish only with visible reach, forward passage and a distinct lift",()=>{
    const model=session("zwerchhau").drill.recognition!;
    const body=Array.from({length:16},(_,i)=>{
      const u=Math.min(1,Math.max(0,(i-3)/8)), x=.3+.5*u,y=1+.5*u;
      return {timeMs:i*100,features:{action_hand_y:y,action_hand_x:x,root_x:u,torso_px:100,
        nose_y:1.3,left_shoulder_x:.1,right_shoulder_x:-.1,left_ankle_x:.4-.8*u,right_ankle_x:-.4+.8*u,
        hand_center_y:u===1?y:NaN,hand_center_x:u===1?x:NaN}};
    });
    expect(sideHighCut(body,model)).toBe(true);
    for(const override of [{root_x:0},{hand_center_y:NaN},{hand_center_x:.4},{right_ankle_x:-.4}])
      expect(sideHighCut(body.map(s=>({...s,features:{...s.features,...override}})),model)).toBe(false);
    const overhead=body.map((s,i)=>i>=7 && i<10?{...s,features:{...s.features,action_hand_y:1.85}}:s);
    expect(sideHighCut(overhead,model)).toBe(false);
    expect(sideHighCut(body.filter((_,i)=>i<6||i>8),model)).toBe(false);
  });
});

describe("profile recognition with occlusions",()=>{
  it("recovers a crossing with reversed ankle labels without validating the lead",()=>{
    const {names,clips}=loadMotionFixture();
    const clip=clips.find(c=>c.id==="main/zornhau/tall_slim_male_beginner")!;
    const r=session("zornhau"), processor=new LiveSampleProcessor();
    r.s=repeatCuts(r.s);
    for(const raw of rawFrames(clip,names)) {
      const l=raw.landmarks;
      [l.left_ankle,l.right_ankle]=[l.right_ankle,l.left_ankle];
      const f=processor.process(raw,"right","full_body","side",100,true);
      r.s=stepLesson(r.s,r.drill,{timeMs:f.timeMs,features:f.features,smoothed:f.smoothed,
        enough:f.enough,view:"side",issue:frameIssue(f,r.s.stage==="cut")});
      if(r.s.stage==="feedback" || r.s.stage==="retry") break;
    }
    expect(r.s.attempts).toHaveLength(1);
    expect(r.s.attempts[0].ok).toBe(true);
    expect(r.s.attempts[0].note).toContain("Шаг виден");
    expect(guide(r.s,r.drill,"side").title).toContain("с оговоркой");
    expect(r.s.attempts[0].checks.at(-1)).toMatchObject({label:"Ведущая нога",status:"unknown"});
  });

  it("withholds a call when distances are close and the finish hides the grip",()=>{
    const m=session("zornhau").drill.recognition!;
    const frames=Array.from({length:30},(_,i)=>({timeMs:i*40,features:{
      action_hand_x:i/30,action_hand_y:1,left_ankle_x:.5-i/30,right_ankle_x:i/30-.5
    }}));
    const seq=prepareSequence(frames,m.pathScales,m.points)!;
    const template=(drill:string,channel:number,offset:number)=>({
      drill,body:"synthetic",durationMs:1200,level:"master",
      seq:seq.map(row=>row.map((v,i)=>i===channel?v+offset:v))
    });
    const model={...m,typicalPath:undefined,templates:[
      template("zornhau",1,.1),template("schielhau",1,.108)
    ]};
    expect(decide("zornhau",frames,model)).toMatchObject({kind:"unknown",hiddenGrip:true});
    expect(decide("schielhau",frames,model).kind).toBe("unknown");
    const high={...model,templates:[template("zwerchhau",1,.1),template("scheitelhau",1,.102)]};
    expect(decide("zwerchhau",frames,high)).toMatchObject({kind:"unknown",hiddenGrip:true,highPair:true});
    const visible=frames.map(s=>({...s,features:{...s.features,hand_center_y:s.features.action_hand_y}}));
    expect(decide("zornhau",visible,model).kind).toBe("accepted");
  });
});
