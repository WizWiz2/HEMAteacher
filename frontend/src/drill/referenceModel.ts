import { strikes } from "../catalog";
import { poseAt, referenceKey, type ReferenceSet } from "../follow/reference";
import { LiveSampleProcessor } from "../live/sampleProcessor";
import { recognitionModel, type MotionView } from "./continuousMotion";
import { prepareSequence, type RecognitionModel, type TimedFeatures } from "./motionRecognition";

const cache = new WeakMap<ReferenceSet,Partial<Record<MotionView,RecognitionModel>>>();

// Match a demonstrated cut against all the other demonstrated cuts AND
// recorded examples. Retain the model's margin and completion checks.
export function referenceModel(refs: ReferenceSet, view:MotionView) {
  const byView=cache.get(refs)??{};
  if (byView[view]) return byView[view];
  const base=recognitionModel(view);
  const model:RecognitionModel={...base,templates:base.templates.slice(),finishLean:{},cutEnds:{},view};
  for (const drill of strikes) {
    const clip=refs.clips[referenceKey(view,drill)];
    const [from,to]=clip.moveMs;
    const processor=new LiveSampleProcessor();
    const samples:TimedFeatures[]=[];
    for(let frame=0;frame*1000/clip.fps<=to+250;frame++){
      const timeMs=frame*1000/clip.fps;
      const p=poseAt(refs,clip,timeMs);
      // Put torso-unit screen coordinates in a virtual square viewport.
      // Use the camera processor to preserve its torso scale history.
      const landmarks=Object.fromEntries(refs.joints.map(name=>{
        const [x,y]=p[name];
        return [name,{x:.5+x*.16,y:.55+y*.16,z:0,visibility:1}];
      }));
      const f=processor.process({width:1000,height:1000,timestampMs:timeMs,landmarks},"right","full_body",view);
      if(timeMs>=from-200 && f.features) samples.push({timeMs,features:f.features});
    }
    const finish=samples.at(-1)?.features;
    if(!finish) continue;
    model.finishLean![drill]=finish.torso_angle;
    model.cutEnds![drill]=[finish.action_hand_x,finish.action_hand_y,finish.left_ankle_x,finish.right_ankle_x];
    const seq=prepareSequence(samples,model.pathScales,model.points);
    if(seq) model.templates.push({drill,body:"reference",level:"master",durationMs:to-from,seq});
  }
  byView[view]=model;
  cache.set(refs,byView);
  return model;
}
