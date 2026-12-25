import { Link } from "react-router-dom";
import { sectionLink } from "../catalog";

export function ReturnLink({group}: {group?: string}) {
  return <Link className="return-link" to={sectionLink(group)}>← К упражнениям</Link>;
}

export function Unavailable({message, to = "/"}: {message: string; to?: string}) {
  return <main className="stack manuscript-panel unavailable">
    <h1>Страница недоступна</h1>
    <p role="alert">{message}</p>
    <Link to={to}>{to === "/" ? "← На главную" : "← К разбору видео"}</Link>
  </main>;
}
