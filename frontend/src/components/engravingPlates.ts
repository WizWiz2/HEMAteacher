export type Part = keyof typeof CROPS;
export const CROPS = {
  front: [156, 27, 430, 648], side: [756, 36, 342, 648],
  head: [720, 89, 275, 425], upperArm: [225, 713, 313, 327],
  forearm: [815, 724, 226, 505], hand: [735, 710, 240, 183],
  thigh: [41, 1008, 300, 457], calf: [441, 1021, 152, 435],
  shoe: [669, 1237, 335, 166],
} as const;

export function plateSource(part: Part) {
  return ["front", "side", "upperArm", "forearm"].includes(part) ? "engraving-torso-sleeves" : "engraving-anatomy";
}
