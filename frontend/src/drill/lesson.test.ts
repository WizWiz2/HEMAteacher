import {describe,it,expect} from "vitest";
import {loadDrills,loadMotionFixture} from "../../test-fixtures/loadFixture.mjs";
import {liveFeatures} from "../live/features";
import {withReferenceWeapons,poseAt,type ReferenceSet} from "../follow/reference";
import { LiveSampleProcessor } from "../live/sampleProcessor";
import { frameIssue, guide } from "../live/lessonGuide";
import clips from "../follow/referenceClips.json";
import {filmTime} from "../components/LessonFilm";
import {clipFeatures} from "./motionTraining";
import {adaptDrillForCameraView} from "./cameraView";
import {beats,withReferencePhases} from "./referencePhases";
import {assistance,forLesson,resetCapture,revisit,recommend,skipPhase,startLesson,stepLesson} from "./lesson";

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
    expect(r.s.stage).toBe("brief");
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
      function replay(selected:string, fraction:number) {
        const processor=new LiveSampleProcessor();
        const r=session(selected,view);
        r.drill.checkpoints.forEach(()=>{r.s=skipPhase(r.s);});
        const [from,to]=clip.moveMs;
        for(let timeMs=0;timeMs<3400;timeMs+=33) {
          const pose=poseAt(refs,clip,Math.min(from+(to-from)*fraction,Math.max(0,timeMs-750)));
          const landmarks=Object.fromEntries(refs.joints.map(k=>[k,{x:.42+.18*pose[k][0],y:.58+.18*pose[k][1],z:0,visibility:1}]));
          const frame=processor.process({width:1000,height:1000,timestampMs:timeMs,landmarks},"right","full_body",view,100,true);
          const issue=frameIssue(frame,r.s.stage==="cut");
          r.s=stepLesson(r.s,r.drill,{timeMs,features:frame.features,smoothed:frame.smoothed,enough:frame.enough,view,issue});
          if (r.s.stage==="feedback") break;
        }
        return r.s.attempts[0];
      }
      expect(replay(id,1)?.ok).toBe(true);
      expect(replay(id,.5)?.ok).not.toBe(true);
      for(const other of strikes.filter(d=>d.id!==id)) {
        expect(replay(other.id,1)?.ok,other.id).not.toBe(true);
      }
    },15000);
  }
});
