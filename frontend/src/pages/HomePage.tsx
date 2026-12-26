import { Link } from "react-router-dom";
import { drillDescription, meyer, modes, sectionLink, type Catalog } from "../catalog";

const forms = new Intl.PluralRules("ru");
function phases(count: number) {
  const form = forms.select(count);
  return count + " " + (form === "one" ? "фаза" : form === "few" ? "фазы" : "фаз");
}

function ModeMark({ square }: { square: boolean }) {
  return <svg className="mode-mark" viewBox="0 0 84 84" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
    {square ? <>
      <path d="M8 8H76V76H8ZM12 12H72V72H12ZM42 12V72M12 42H72M12 12L72 72M12 72L72 12"/>
      <path fill="var(--paper)" d="M42 26L58 42L42 58L26 42Z"/>
      <path fill="var(--rubric)" d="M42 33L45 39L51 42L45 45L42 51L39 45L33 42L39 39Z"/>
    </> : <>
      <circle cx="42" cy="42" r="34" strokeDasharray="1 3"/>
      <circle cx="42" cy="42" r="30"/>
      {[-42,42].map(angle=><g key={angle} transform={`rotate(${angle} 42 42)`} strokeLinejoin="round">
        <path fill="var(--paper)" d="M42 0L45 12V56H39V12Z"/><path d="M42 9V54" strokeWidth=".9"/>
        <path d="M29 58Q42 54 55 58M42 57V73" strokeWidth="3.5" strokeLinecap="round"/>
        <circle cx="42" cy="76" r="4" fill="var(--rubric)"/>
      </g>)}
    </>}
  </svg>;
}

export function HomePage({groups, error}: {groups: Catalog; error: string | null}) {
  return (
    <main className="stack home-manuscript">
      <section className="index-intro manuscript-panel">
        <div>
          <span className="rubric">Ars Longi Gladii</span>
          <h1>Длинный меч</h1>
          <p>Повторяй за мастером, тренируй серии или разбирай отдельные движения перед камерой.</p>
          <Link className="start-rune" to={sectionLink()}>К отдельным упражнениям ↓</Link>
        </div>
        <img src={`${import.meta.env.BASE_URL}theme/longsword-fencers.webp`} alt="" width="520" height="167" />
      </section>
      <section className="index-modes" aria-label="Режимы тренировки">
        {modes.map(m => <Link className="card manuscript-card index-mode" key={m.path} to={m.path}>
          <ModeMark square={m.path === meyer.path}/>
          <div>
            <span className="rubric">{m.rubric} · {m.count}</span>
            <h2>{m.name} <span aria-hidden="true">→</span></h2>
            <p>{m.text}</p>
          </div>
        </Link>)}
      </section>
      <section id="exercises" tabIndex={-1} className="index-catalog">
        <h2>Отдельные упражнения</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {!groups.length && !error && <p role="status">Загружаю упражнения…</p>}
        {groups.map(group => <section className="index-section" key={group.id} id={group.id} tabIndex={-1}>
          <div><span className="rubric">{group.rubric}</span><h3>{group.name}</h3>{group.id === "meisterhau" && <p>Разучи фазы, затем проверь один удар целиком.</p>}</div>
          <div className="index-lessons">
            {group.items.map(d => <Link className="index-lesson" key={d.id} to={d.path}>
              <div><h4>{d.name}</h4><span>{phases(d.checkpoints.length)}</span></div>
              <p>{d.category === "guards" ? d.checkpoints.map(cp => cp.title).join(" · ") : drillDescription(d)}</p>
            </Link>)}
          </div>
        </section>)}
      </section>
    </main>
  );
}
