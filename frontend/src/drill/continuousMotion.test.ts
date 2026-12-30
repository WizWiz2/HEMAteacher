import {describe,it,expect} from 'vitest';
import {createDrillRuntime,stepDrill} from './drillEngine';
import {motionPatternFor} from './continuousMotion';
import type {Drill} from './types';
import {loadMotionFixture,loadDrills} from '../../test-fixtures/loadFixture.mjs';
import {mutate,streamClip} from './motionEvaluation';
import {clipFeatures} from './motionTraining';
const drill:Drill={id:'zornhau',name:'Zornhau',description:'',cameraView:'side',checkpoints:Array.from({length:4},(_,i)=>({id:`${i}`,title:'test',holdMs:5000}))};
const pattern=motionPatternFor(drill.id)!;
const feature=(v:number[])=>Object.fromEntries(pattern.features.map((name,i)=>[name,v[i]]));
const sample=(timeMs:number,vector:number[])=>({type:'sample' as const,timeMs,features:feature(vector),enoughSamples:true,cameraView:'side' as const});
const ready=()=>stepDrill(createDrillRuntime(),drill,{type:'quality',ok:true});
function armed(){let r=ready();for(let t=0;t<=300;t+=100)r=stepDrill(r,drill,sample(t,pattern.templates[0].frames[0]));return r;}
describe('continuous attempts',()=>{
 it('settles a completed strike despite alternating camera wrist jitter',()=>{
  let r=armed();
  for(let i=1;i<25;i++)r=stepDrill(r,drill,sample(400+i*30,pattern.templates[0].frames[i]));
  for(let i=0;i<20;i++){
   const vector=[...pattern.templates[0].frames[24]];
   vector[0]+=(i%2 ? 1 : -1)*.045;
   r=stepDrill(r,drill,sample(1200+i*33,vector));
  }
  expect(r.state).toBe('completed');
 });
 it('a frozen guard never consumes checkpoints',()=>{let r=ready();for(let t=0;t<60000;t+=100)r=stepDrill(r,drill,sample(t,pattern.templates[0].frames[0]));expect(r.state).toBe('ready');expect(r.checkpointIndex).toBe(0);expect(r.motion?.phase).toBe('armed');});
 it('finishes a whole trajectory without any checkpoint holds',()=>{let r=armed();for(let i=1;i<25;i++)r=stepDrill(r,drill,sample(400+i*30,pattern.templates[0].frames[i]));for(let i=0;i<8;i++)r=stepDrill(r,drill,sample(1200+i*33,pattern.templates[0].frames[24]));expect(r.state).toBe('completed');expect(r.finishedAt! - r.startedAt!).toBeLessThan(1500);});
 it('loss of tracking during a strike produces a retryable failure',()=>{let r=armed();r=stepDrill(r,drill,sample(400,pattern.templates[0].frames[14]));r=stepDrill(r,drill,{type:'sample',timeMs:900,features:null,enoughSamples:false});expect(r.state).toBe('failed');r=stepDrill(r,drill,{type:'retry'});expect(r.state).toBe('ready');expect(r.motion).toBeUndefined();});
 it('ignores repeated and backwards timestamps',()=>{let r=armed();r=stepDrill(r,drill,sample(500,pattern.templates[0].frames[8]));expect(stepDrill(r,drill,sample(500,pattern.templates[0].frames[24]))).toBe(r);expect(stepDrill(r,drill,sample(400,pattern.templates[0].frames[24]))).toBe(r);});
 it('arms with the front-camera patterns when the camera faces the user',()=>{const fp=motionPatternFor(drill.id,'front')!;let r=ready();for(let t=0;t<=400;t+=100)r=stepDrill(r,drill,{...sample(t,fp.templates[0].frames[0]),cameraView:'front'});expect(r.motion?.message).not.toContain('боком');expect(r.motion?.phase).toBe('armed');});
 it('recognizes a recorded strike and names the drill it resembles instead',()=>{
  const fx=loadMotionFixture(),drills=loadDrills(),clip=fx.clips.find(c=>c.id==='main/zornhau/tall_slim_male_master')!;
  const own=streamClip(clip,fx.names,drills.find(d=>d.id==='zornhau')!);
  expect(own.completed).toBe(true);expect(own.similarity!).toBeGreaterThan(60);
  const other=streamClip(clip,fx.names,drills.find(d=>d.id==='krumphau')!);
  expect(other.completed).toBe(false);expect(other.lookedLike).toBe('zornhau');
  expect(other.message).toBe('Похоже на Zornhau, а не Krumphau. Повтори выбранное движение');
 });
 it('recognizes a slow beginner with lower similarity and a слишком медленно note instead of rejecting',()=>{
  const fx=loadMotionFixture(),drill=loadDrills().find(d=>d.id==='scheitelhau')!;
  const master=streamClip(fx.clips.find(c=>c.id==='main/scheitelhau/tall_slim_male_master')!,fx.names,drill);
  const beginner=streamClip(fx.clips.find(c=>c.id==='main/scheitelhau/tall_slim_male_beginner')!,fx.names,drill);
  expect(beginner.completed).toBe(true);expect(beginner.tempo!).toBeGreaterThan(1.6);
  expect(beginner.feedback?.[0]).toContain('слишком медленно');
  expect(beginner.similarity!).toBeLessThan(master.similarity!-20);
 });
 it('keeps recognition separate from an observed technique correction',()=>{
  const fx=loadMotionFixture(),clip=fx.clips.find(c=>c.id==='main/zornhau/tall_slim_male_master')!;
  let r=ready();
  for(const s of clipFeatures(clip,fx.names)){
   r=stepDrill(r,drill,{type:'sample',timeMs:s.timeMs,features:s.features?{...s.features,torso_angle:15}:null,enoughSamples:!!s.features,cameraView:'side'});
   if(r.state==='completed')break;
  }
  expect(r.state).toBe('completed');expect(r.motion?.feedback?.join(' ')).toContain('корпус');
 });
});

it("does not accept a reverse playback of frontal strikes as a cut", () => {
  const fx = loadMotionFixture(), drills = loadDrills();
  const clips = fx.clips.filter(c => c.variant.startsWith("front:") && c.move && c.drill.endsWith("hau"));
  expect(clips.length).toBeGreaterThan(0);
  let accepted = 0;
  for (const clip of clips) {
    const drill = drills.find(d => d.id === clip.drill)!;
    if (streamClip(clip, fx.names, drill).completed) accepted++;
    expect(streamClip(mutate(clip, "reversed"), fx.names, drill).completed, clip.id).toBe(false);
  }
  expect(accepted).toBeGreaterThanOrEqual(28);
}, 60000);

it("separates a frontal cut from a frozen wind-up on recorded landmarks", () => {
  const fx = loadMotionFixture(), drills = loadDrills();
  const clips = fx.clips.filter(c => c.variant === "real:front" && c.move && c.drill.endsWith("hau"));
  expect(clips.some(c => c.drill === "krumphau")).toBe(true);
  const zwerch = clips.find(c => c.drill === "zwerchhau")!;
  expect(streamClip(zwerch, fx.names, drills.find(d => d.id === zwerch.drill)!).completed).toBe(true);
  for (const c of clips) {
    const drill = drills.find(d => d.id === c.drill)!;
    for (const mutation of ["truncated", "reversed", "gap", "frozen"] as const) {
      expect(streamClip(mutate(c, mutation), fx.names, drill).completed, c.id + mutation).toBe(false);
    }
  }
});

it("arms a quiet side guard despite an isolated ankle landmark jump, without treating walking as rest",()=>{
  for(const id of ["zornhau","scheitelhau","krumphau","zwerchhau","schielhau"]) {
    const p=motionPatternFor(id,"side")!;
    const guard=p.templates[0].frames[0];
    const d={...drill,id};
    const run=(make:(i:number)=>number[])=>{
      let r=stepDrill(createDrillRuntime(),d,{type:"quality",ok:true});
      for(let i=0;i<=5;i++) {
        const v=make(i);
        r=stepDrill(r,d,{type:"sample",timeMs:i*60,features:Object.fromEntries(p.features.map((k,j)=>[k,v[j]])),
          enoughSamples:true,cameraView:"side",mode:"motion"});
      }
      return r;
    };
    const jumped=run(i=>guard.map((v,j)=>j===2&&i===2?v+.18:v));
    expect(jumped.motion?.phase,id).toBe("armed");
    const walking=run(i=>guard.map((v,j)=>j>=2?v+i*.12:v));
    expect(walking.motion?.phase,id).toBe("position");
    const startingTheCut=run(i=>guard.map((v,j)=>j<2?v+i*.12:v));
    expect(startingTheCut.motion?.phase,id).toBe("position");
  }
});
