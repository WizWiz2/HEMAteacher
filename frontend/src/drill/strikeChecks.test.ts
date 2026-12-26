import { describe, expect, it } from "vitest";
import { checkHint, checkStrike, reversePass } from "./strikeChecks";

function cut(overrides: Record<string, number> = {}, fps = 30) {
  return Array.from({length: Math.floor(fps * 1.6)}, (_, i) => {
    const t = i / fps;
    const r = Math.min(1, Math.max(0, (t - .3) / .4));
    const x = -.45 + .55 * r, y = 1 + .45 * r;
    return {timeMs: t * 1000, features: {
      left_shoulder_x: .4, right_shoulder_x: -.4, left_shoulder_y: 1, right_shoulder_y: 1,
      nose_y: 1.35, nose_x: 0, left_ankle_x: .5-r, right_ankle_x: r-.5,
      left_ankle_y: -1.2+.4*r, right_ankle_y: -.8-.4*r, left_wrist_x: x+.1, right_wrist_x: x-.1,
      hand_center_x: x, hand_center_y: y, action_hand_x: x-.1, action_hand_y: y,
      ...(r === 1 ? overrides : {}),
    }};
  });
}

describe("camera observations", () => {
  it.each([10, 15, 30, 60])("uses the held finish before recovery at %i fps", fps => {
    const samples = cut({}, fps);
    const back = samples.slice(0, Math.ceil(fps * .75)).reverse().map((s,i) => ({...s, timeMs: 1600+i*1000/fps}));
    const rows = checkStrike("zwerchhau", "front", samples.concat(back));
    expect(rows.map(r => r.status)).toEqual(["pass", "pass", "pass", "pass"]);
  });
  it("reports a low finish despite one high outlier, and a step without a lead change", () => {
    const samples = cut({hand_center_y: .81, action_hand_y: .81, right_ankle_y: -.8, left_ankle_y: -1.2});
    samples[28].features.hand_center_y = 2;
    const rows = checkStrike("zwerchhau", "front", samples);
    expect(rows.filter(r => r.status === "adjust").map(r => r.label)).toEqual(["Высота рук", "Смена ног"]);
    expect(checkHint(rows)).toContain("головы");
  });
  it("checks the centre, direction and extension only in observable views", () => {
    const bad = (id: string, view: "front" | "side", x: number) =>
      checkStrike(id, view, cut({hand_center_x: x, action_hand_x: x-.1})).filter(r=>r.status === "adjust").map(r=>r.label);
    expect(bad("scheitelhau", "front", .48)).toEqual(["Центр"]);
    expect(bad("schielhau", "side", .24)).toEqual(["Вынос рук"]);
    expect(bad("zornhau", "front", -.65)).toEqual(["Снижение рук", "Перенос рук"]);
  });
  it("does not infer two-hand checks from a single wrist or overlapping wrists", () => {
    for (const x of [NaN, 0, .02, -.15, .15]) {
      const rows = checkStrike("krumphau", "front", cut({left_wrist_x: 0, right_wrist_x: x}));
      expect(rows.find(r => r.label === "Скрещение кистей")?.status).toBe(
        !(Math.abs(x) > .065) ? "unknown" : x > 0 ? "pass" : "adjust");
    }
    const rows = checkStrike("schielhau", "front", cut({hand_center_y: NaN, right_ankle_y: -.8}));
    expect(rows.map(r => r.status)).toEqual(["pass", "unknown", "pass", "unknown"]);
  });
  it("withholds the assessment after a gap or without a finish", () => {
    const samples = cut();
    for (const list of [samples.slice(0, 12), samples.filter(s=>s.timeMs<400 || s.timeMs>900), []]) {
      expect(checkStrike("scheitelhau", "side", list).map(c=>c.status)).toEqual(["unknown"]);
    }
    expect(checkStrike("advance", "front", samples)).toEqual([]);
  });
});

describe("side-view passing step",()=>{
  function reversed() {
    return cut({hand_center_x:.82,action_hand_x:.8}).map(({timeMs,features:f})=>({
      timeMs,features:{...f,left_ankle_x:f.right_ankle_x,right_ankle_x:f.left_ankle_x,
        root_x:2+f.right_ankle_x,torso_px:100},
    }));
  }

  it.each(["zornhau","schielhau","scheitelhau","krumphau","zwerchhau"])(
    "%s distinguishes a visible crossing from verified lead",id=>{
      const rows=checkStrike(id,"side",reversed());
      expect(rows.slice(-2)).toMatchObject([
        {label:"Смена ног",status:"pass"},{label:"Ведущая нога",status:"unknown"}
      ]);
      expect(checkStrike(id,"front",reversed()).some(c=>c.label==="Ведущая нога")).toBe(false);
    });

  it("rejects jumps, foot shuffles, scale changes, gaps and missing data",()=>{
    const body=reversed();
    const jump=body.map(s=>{
      const x=s.timeMs<500?.5:-.5;
      return {...s,features:{...s.features,left_ankle_x:-x,right_ankle_x:x}};
    });
    expect(checkStrike("zwerchhau","side",jump).at(-1)?.status).toBe("unknown");
    for(const samples of [jump,body.filter(s=>s.timeMs<350||s.timeMs>650),
      body.map(s=>({...s,features:{...s.features,root_x:2}})),
      body.map(s=>({...s,features:{...s.features,torso_px:200/s.features.root_x}})),
      body.map((s,i)=>i===15?{...s,features:{...s.features,left_ankle_x:NaN}}:s)])
      expect(reversePass(samples)).toBe(false);
  });
});
