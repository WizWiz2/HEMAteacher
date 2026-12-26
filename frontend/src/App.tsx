import { Link, Route, Routes, useLocation } from "react-router-dom";
import { NavigationMenu } from "./components/NavigationMenu";
import { lazy, Suspense, useEffect, useState } from "react";
import { listDrills } from "./api";
import { groupDrills, follow, meyer, modes, type Catalog } from "./catalog";
import { Unavailable } from "./components/ReturnLink";
import { HomePage } from "./pages/HomePage";

// Training and tool pages load on demand: the home page does not pull MediaPipe, the recognition models or the
// reference clips.
const CheckpointCapturePage = lazy(() => import("./pages/CheckpointCapturePage").then(m => ({ default: m.CheckpointCapturePage })));
const DrillPage = lazy(() => import("./pages/DrillPage").then(m => ({ default: m.DrillPage })));
const LibraryPage = lazy(() => import("./pages/LibraryPage").then(m => ({ default: m.LibraryPage })));
const MovementPage = lazy(() => import("./pages/MovementPage").then(m => ({ default: m.MovementPage })));
const MeyerSquarePage = lazy(() => import("./pages/MeyerSquarePage").then(m => ({ default: m.MeyerSquarePage })));
const FollowAlongPage = lazy(() => import("./pages/FollowAlongPage").then(m => ({ default: m.FollowAlongPage })));
const RecordPage = lazy(() => import("./pages/RecordPage").then(m => ({ default: m.RecordPage })));
const SessionPage = lazy(() => import("./pages/SessionPage").then(m => ({ default: m.SessionPage })));


const VideoRegressionPage = import.meta.env.DEV
  ? lazy(() => import("./pages/VideoRegressionPage").then(module => ({ default: module.VideoRegressionPage })))
  : null;

const Diagnostics=typeof window!=="undefined" && new URLSearchParams(window.location.search).get("diagnostics")==="1"
  ?lazy(()=>import("./diagnostics/Diagnostics")):null;

export function App() {
  const location = useLocation();
  const [groups, setGroups] = useState<Catalog>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listDrills().then(items => setGroups(groupDrills(items))).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    const title = modes.find(m => m.path === location.pathname)?.name ??
      groups.flatMap(g => g.items).find(d => d.path === location.pathname)?.name;
    document.title = title ? title + " · HEMA Trainer" : "HEMA Trainer";
    const id = new URLSearchParams(location.search).get("section");
    if (location.pathname === "/" && id && (id === "exercises" || groups.some(g => g.id === id))) {
      const section = document.getElementById(id);
      section?.focus({preventScroll: true});
      section?.scrollIntoView({block: "start"});
    } else {
      window.scrollTo(0, 0);
    }
  }, [location, groups]);
  return (
    <div className="app">
      {Diagnostics && <Suspense fallback={null}><Diagnostics/></Suspense>}
      <header className="top manuscript-top">
        <Link className="brand" to="/">
          <span className="brand-mark">H</span>
          <span>HEMA Trainer</span>
        </Link>
        {location.pathname !== "/" && <img className="masthead-engraving" src={`${import.meta.env.BASE_URL}theme/longsword-fencers.webp`} alt="" aria-hidden="true" width="300" height="100" />}
        <NavigationMenu groups={groups} />
      </header>
      <Suspense fallback={<p className="route-loading">Загрузка…</p>}>
      <Routes key={location.pathname}>
        <Route path="/" element={<HomePage groups={groups} error={error} />} />
        <Route path={meyer.path} element={<MeyerSquarePage />} />
        <Route path={follow.path} element={<FollowAlongPage />} />
        <Route path="/drills/:id" element={<DrillPage />} />
        {VideoRegressionPage && <Route path="/dev/video-regression" element={<Suspense fallback={<p>Загрузка тестового инструмента…</p>}><VideoRegressionPage /></Suspense>} />}
        <Route path="/dev/checkpoint-capture" element={<CheckpointCapturePage />} />
        <Route path="/analysis" element={<LibraryPage />} />
        <Route path="/movements/:id" element={<MovementPage />} />
        <Route path="/record/:id" element={<RecordPage />} />
        <Route path="/sessions/:id" element={<SessionPage />} />
        <Route path="*" element={<Unavailable message="По этому адресу нет упражнения. Выбери его в меню или на главной." />} />
      </Routes>
      </Suspense>
    </div>
  );
}
