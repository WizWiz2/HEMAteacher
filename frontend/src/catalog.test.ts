import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { loadDrills } from "../test-fixtures/loadFixture.mjs";
import { groupDrills, modes, sectionLink, steps, strikes } from "./catalog";
import { NavigationMenu } from "./components/NavigationMenu";
import { HomePage } from "./pages/HomePage";

const drills = loadDrills(), groups = groupDrills(drills);
const render = (path: string, child: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(MemoryRouter, {initialEntries:[path]}, child));
const home = render("/", createElement(HomePage, {groups, error:null}));
const links = (html: string) => [...html.matchAll(/<a [^>]*href="(\/[^"]+)"/g)].map(m=>m[1]).sort();

describe("training catalogue", () => {
  it("offers every training mode and lesson exactly once on both surfaces", () => {
    const menu = render("/", createElement(NavigationMenu, {groups}));
    const expected = [...modes.map(m => m.path), ...drills.map(d=>"/drills/"+d.id)].sort();
    expect(links(home).filter(url => url !== sectionLink())).toEqual(expected);
    expect(links(menu)).toEqual(expected);
    expect(groups.find(g => g.id === "footwork")!.items.map(d=>d.id)).toEqual(steps);
    expect(groups.find(g => g.id === "meisterhau")!.items.map(d=>d.id)).toEqual(strikes);
  });
  it("marks only the current page and has a section to return to for every drill", () => {
    for (const d of drills) {
      const menu = render("/drills/"+d.id, createElement(NavigationMenu, {groups}));
      expect(menu.match(/aria-current="page"/g)).toHaveLength(1);
      expect(menu.match(/<a [^>]*aria-current="page"[^>]*>/)?.[0]).toContain('href="/drills/'+d.id+'"');
      expect(home).toContain('id="'+d.category+'"');
    }
  });
});
