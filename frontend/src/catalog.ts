import type { Drill } from "./drill/types";

export const strikes = ["zornhau", "zwerchhau", "schielhau", "scheitelhau", "krumphau"];
export const steps = ["advance", "retreat", "passing-step-forward", "passing-step-backward"];
const order = [...steps, "guards-basic", ...strikes];

export const follow =
  { path: "/follow", name: "Повторяй за эталоном", rubric: "Nachmachen", count: `${strikes.length + steps.length} движений`,
    text: "Выбери удар или шаг, задай темп и повторяй за мастером. Камера посчитает повторы и подскажет, что поправить в ударе." };
export const meyer =
  { path: "/meyer", name: "Крест Мейера", rubric: "Vier Blössen", count: "4 режима",
    text: "Бей в подсвеченные секторы. Разучи серию из четырёх ударов, повтори её по памяти или потренируй реакцию." };
export const modes = [follow, meyer];

const sections = [
  { id: "footwork", name: "Шаги", rubric: "Schritte" },
  { id: "guards", name: "Позиции", rubric: "Leger" },
  { id: "meisterhau", name: "Мастер-удары", rubric: "Meisterhäue" },
] as const;

// Keep lesson names and destinations in sync with the exported exercise data.
export function groupDrills(drills: Drill[]) {
  return sections.map(section => ({
    ...section,
    items: drills.filter(d => d.category === section.id)
      .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
      .map(d => ({ ...d, path: "/drills/" + d.id })),
  })).filter(s => s.items.length);
}

export type Catalog = ReturnType<typeof groupDrills>;
export const sectionLink = (group = "exercises") => "/?section=" + group;

const descriptions: Record<string, string> = {
  "guards-basic": "Прими по очереди четыре позиции и задержись в каждой, чтобы камера успела проверить стойку.",
  zornhau: "Диагональный удар сверху с проходным шагом.",
  zwerchhau: "Поперечный удар с кистями на уровне головы.",
  krumphau: "Удар по дуге со скрещением кистей.",
  schielhau: "Удар с разворотом клинка и выносом рук вперёд.",
  scheitelhau: "Вертикальный удар сверху по средней линии.",
};
export const drillDescription = (d: Drill) => descriptions[d.id] ?? d.description;
