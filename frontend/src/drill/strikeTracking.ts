import {decide,resampleTimed,type Decision,type RecognitionModel,type TimedFeatures} from "./motionRecognition";

type Hand="left"|"right";
type Point=[number,number];
const wrist=(f:TimedFeatures["features"],side:Hand):Point=>
  [f?.[side+"_wrist_x"]??NaN,f?.[side+"_wrist_y"]??NaN];
const distance=(a:Point,b:Point)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
// In torso lengths: the existing onset jump bound is applied only
// to unilateral disagreement with a corroborating second wrist, not to
// strike speed. Compare nearby observations, not successive frame numbers.
const MAX_PAIR_MS=180, JUMP=.6, GRIP_WIDENING=.55, OTHER_MAX=.3;

/** A second interpretation of a recorded trajectory with contradicted
 * wrist observations withheld. Never fabricate a missing wrist or promote
 * an uncertain observation into a two-handed technique measurement. */
export function maskInconsistentGrip<T extends TimedFeatures>(samples:T[]) {
  let affected=0,ambiguous=false,from=0;
  const masked=samples.map((s,i)=>{
    const l=wrist(s.features,"left"),r=wrist(s.features,"right"),gap=distance(l,r);
    if(!Number.isFinite(gap))return s;
    const suspects=new Set<Hand>();
    while(from<i&&s.timeMs-samples[from].timeMs>MAX_PAIR_MS)from++;
    for(let j=from;j<samples.length&&samples[j].timeMs-s.timeMs<=MAX_PAIR_MS;j++){
      if(j===i)continue;
      const q=samples[j],ql=wrist(q.features,"left"),qr=wrist(q.features,"right");
      const widening=gap-distance(ql,qr),dl=distance(l,ql),dr=distance(r,qr);
      // Coherent fast movement (both wrists travelling together), a mere
      // wide grip and missing observations are not temporal contradictions.
      if(widening>=GRIP_WIDENING&&Math.max(dl,dr)>JUMP&&
        Math.min(dl,dr)<OTHER_MAX&&Math.max(dl,dr)>2*Math.min(dl,dr))
        suspects.add(dl>dr?"left":"right");
    }
    if(!suspects.size)return s;
    affected++;
    if(suspects.size!==1){ambiguous=true;return s;}
    const side=[...suspects][0],f={...s.features};
    for(const axis of ["x","y"]){
      delete f[side+"_wrist_"+axis];delete f[side+"_elbow_"+axis];delete f["hand_center_"+axis];
    }
    delete f.hand_distance;delete f[side+"_elbow_angle"];
    if(side==="right"){
      // Same *observed* hand fallback as liveFeatures, without synthesized
      // coordinates. Neither interpretation can alone award a result.
      f.action_hand_x=f.left_wrist_x;f.action_hand_y=f.left_wrist_y;
    }
    return {...s,features:f};
  });
  return {samples:affected?masked:samples,affected,ambiguous};
}

function agrees(a:Decision,b:Decision){
  return a.kind===b.kind&&(a.kind!=="other"||b.kind==="other"&&b.drill===a.drill);
}

/** Robustness check, not a more permissive classifier. An unstable verdict
 * is acquisition uncertainty, not technique error. */
export function reviewStrikeTracking<T extends TimedFeatures>(id:string,outbound:T[],model:RecognitionModel,
  turn=false,completeAt?:number,inspection?:import("../diagnostics/bridge").Inspection,resample=true) {
  const segment=(s:T[])=>{
    const frames=resample?resampleTimed(s,1000/30):s,end=s.at(-1)!;
    return turn?[...frames,end,end]:frames;
  };
  const classify=(s:TimedFeatures[],detail?:import("../diagnostics/bridge").Inspection)=>
    decide(id,s,model,completeAt===undefined?s:s.filter(x=>x.timeMs<=completeAt),detail);
  const original=classify(segment(outbound),inspection);
  const review=maskInconsistentGrip(outbound);
  const masked=review.affected?classify(segment(review.samples)):original;
  const consistent=!review.ambiguous&&agrees(original,masked);
  if(inspection&&review.affected)inspection.trackingIntegrity={
    affected:review.affected,ambiguous:review.ambiguous,original,masked,consistent,
  };
  return {original,masked,consistent,affected:review.affected,samples:review.samples};
}
