import { useEffect, useRef } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { modes, type Catalog } from "../catalog";

export function NavigationMenu({ groups }: { groups: Catalog }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const location = useLocation();
  useEffect(() => {
    const el = menu.current!;
    el.open = false;
    function outside(event: Event) {
      if (el.open && !el.contains(event.target as Node)) el.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && el.open) {
        el.open = false;
        el.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [location]);

  return (
    <details className="nav-menu" ref={menu}>
      <summary aria-label="Меню тренировок">Меню</summary>
      <nav aria-label="Тренировки" onClick={e => {
        if ((e.target as Element).closest("a")) menu.current!.open = false;
      }}>
        <div className="nav-primary">
          <NavLink end to="/">Главная</NavLink>
          {modes.map(m => <NavLink key={m.path} to={m.path}>{m.name}</NavLink>)}
        </div>
        <div className="nav-groups">
          {groups.map(group => <div key={group.id}>
            <h2>{group.name}</h2>
            {group.items.map(d => <NavLink key={d.id} to={d.path}>{d.name}</NavLink>)}
          </div>)}
        </div>
      </nav>
    </details>
  );
}
