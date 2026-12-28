/** Ported from `~/source/storytavern/web/src/icons.tsx`, trimmed to the
 *  icons this app uses. Line icons drawn at the text colour (24-unit viewBox,
 *  stroked). `FILLED` icons are solid shapes instead (the `···` dots). */
export const ICONS = {
  menu: "M4 7h16 M4 12h16 M4 17h16",
  plus: "M12 5v14 M5 12h14",
  minus: "M5 12h14",
  moon: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z",
  palette: "M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.9 0-1.4-1-1.6-1-2.7 0-.9.8-1.4 1.7-1.4H17a4 4 0 0 0 4-4c0-4.5-4-8-9-8Z M7.5 11.5h.01 M10 7.5h.01 M14.5 7.5h.01",
  sun: "M12 4V2 M12 22v-2 M4 12H2 M22 12h-2 M5.6 5.6 4.2 4.2 M19.8 19.8l-1.4-1.4 M18.4 5.6l1.4-1.4 M4.2 19.8l1.4-1.4 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  /* `pen` changes text that exists. `squarePen` writes new text. */
  pen: "M4 20h4L20 8a2.8 2.8 0 0 0-4-4L4 16v4Z",
  squarePen: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6 M18.4 3.6a2 2 0 0 1 2.9 2.9L12 15.8l-3.8 1 1-3.8Z",
  x: "M6 6l12 12 M18 6L6 18",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1Z",
  chevronDown: "M6 9l6 6 6-6",
  trash: "M4 7h16 M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2 M6 7l1 13h10l1-13 M10 11v6 M14 11v6",
  chevronLeft: "M15 6l-6 6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z M21 21l-5-5",
  arrowRight: "M5 12h14 M13 6l6 6-6 6",
  rotate: "M3 12a9 9 0 1 0 2.6-6.4L3 8 M3 3v5h5",
  signpost: "M12 3v3 M12 14v7 M5 6h12l3 4-3 4H5Z",
  message: "M20 15a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2Z",
  flag: "M5 21V4 M5 5h11l-2 4 2 4H5",
  summary: "M4 6h16 M4 12h10 M4 18h7",
  paste: "M9 4h6a1 1 0 0 1 1 1v2H8V5a1 1 0 0 1 1-1Z M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2 M9 13h6 M9 17h4",
  image: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z M8.5 9a.5.5 0 1 0 0 1 .5.5 0 1 0 0-1Z M4 16l5-5 4 4 3-3 4 4",
  import: "M12 4v12 M6 10l6 6 6-6 M4 20h16",
  arrowUp: "M12 19V5 M6 11l6-6 6 6",
  arrowDown: "M12 5v14 M6 13l6 6 6-6",
  /* A Fact is a diamond on every screen. A new one has a plus sign in it. */
  fact: "M12 3l9 9-9 9-9-9Z",
  factNew: "M12 3l9 9-9 9-9-9Z M9 12h6 M12 9v6",
  map: "M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5 9 4Z M9 4v13 M15 6.5v13",
  chapter: "M12 6.5C10 5 7 4.5 3 4.5v13c4 0 7 .5 9 2 2-1.5 5-2 9-2v-13c-4 0-7 .5-9 2Z M12 6.5v13",
  /* The story lines. The map has its own icon. */
  branch: "M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9",
  /* Three solid circles, r 1.6, each drawn as two arcs (`FILLED`). */
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2",
  dots: "M3.4 12a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0 M10.4 12a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0 M17.4 12a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0"
} as const;

const FILLED: ReadonlySet<string> = new Set([ICONS.dots]);

/** The `icon` class carries the stroke contract (`svg.icon` in
 *  `styles/base.css`); contexts only set the size. */
export function Icon({ path }: { path: string }) {
  return (
    <svg className={FILLED.has(path) ? "icon icon-filled" : "icon"} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}
