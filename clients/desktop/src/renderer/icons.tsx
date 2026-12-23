/**
 * MARK: polish p-foundation — P1-chrome-34: the chrome's icons as one small inline SVG set instead of Unicode characters
 * (↻ ✕ ☁ ⑂ ▼ ＋ － 📁 ⚠️), whose size, weight and baseline changed with every font (Segoe UI Symbol, colour emoji on
 * Windows) — the Mac draws SF Symbols. 16 px, the text colour, 1.5 px strokes; hidden from screen readers, so the
 * button keeps its own `aria-label` / `title`.
 *
 *   <button aria-label={t("Refresh")} title={t("Refresh")}><Icon name="refresh" /></button>
 */
import type { ReactElement } from "react";
import "./components/common/common.css";

export type IconName = "refresh" | "close" | "cloud" | "branch" | "chevronDown" | "folder" | "plus" | "minus" | "warning" | "copy" | "check" | "terminal" | "bell" | "search" | "play" | "stop" | "lines" | "trash" | "download" | "book" | "file" | "folderOpen" | "collapseAll" | "folderTree";

const PATHS: Record<IconName, ReactElement> = {
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.46-3.54" />
      <path d="M13 3v2.5h-2.5" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  download: (
    <>
      <path d="M8 2.5v7.5M5 7l3 3 3-3" />
      <path d="M3 12.5h10" />
    </>
  ),
  cloud: <path d="M4.75 12.5h6.5a2.75 2.75 0 0 0 .3-5.48 4 4 0 0 0-7.7.98A2.25 2.25 0 0 0 4.75 12.5z" />,
  branch: (
    <>
      <circle cx="5" cy="3.75" r="1.5" />
      <circle cx="5" cy="12.25" r="1.5" />
      <circle cx="11" cy="5.25" r="1.5" />
      <path d="M5 5.25v5.5M11 6.75c0 2.5-6 1.75-6 4" />
    </>
  ),
  chevronDown: <path d="M4.5 6.25 8 9.75l3.5-3.5" />,
  folder: <path d="M2.25 4.5c0-.69.56-1.25 1.25-1.25h2.9l1.4 1.5h4.7c.69 0 1.25.56 1.25 1.25v5.5c0 .69-.56 1.25-1.25 1.25h-9c-.69 0-1.25-.56-1.25-1.25z" />,
  // §84 the folder tree: a page with a folded corner, an open folder, folders folding up, the tree column's toggle
  file: (
    <>
      <path d="M4.25 2.25h4.5l3 3v8.5h-7.5z" />
      <path d="M8.75 2.25v3h3" />
    </>
  ),
  folderOpen: <path d="M2.25 12.25V4.5c0-.69.56-1.25 1.25-1.25h2.9l1.4 1.5h3.95c.69 0 1.25.56 1.25 1.25v1.25M2.25 12.25l1.7-4.6c.18-.5.66-.82 1.18-.82h8.62l-1.86 5.42z" />,
  collapseAll: (
    <>
      <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="1.5" />
      <path d="M5.5 8h5" />
    </>
  ),
  folderTree: (
    <>
      <rect x="2" y="2.75" width="12" height="10.5" rx="1.5" />
      <path d="M6 2.75v10.5" />
    </>
  ),
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  minus: <path d="M3.5 8h9" />,
  warning: (
    <>
      <path d="M8 2.5 14 13H2z" />
      <path d="M8 6.5v3M8 11.25v.01" />
    </>
  ),
  copy: (
    <>
      <rect x="5.25" y="5.25" width="8" height="8" rx="1.25" />
      <path d="M10.75 5.25V3.5c0-.69-.56-1.25-1.25-1.25h-5.5c-.69 0-1.25.56-1.25 1.25v5.5c0 .69.56 1.25 1.25 1.25h1.75" />
    </>
  ),
  check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
  // §57.17: a terminal chat, the shell panel
  terminal: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M4.75 6.5 6.75 8.25 4.75 10M8.25 10.25h3" />
    </>
  ),
  // §57.10: a background terminal chat waits for the user
  bell: (
    <>
      <path d="M4 11.5V7.5a4 4 0 0 1 8 0v4l1 1H3z" />
      <path d="M6.75 13.75a1.4 1.4 0 0 0 2.5 0" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10l3.5 3.5" />
    </>
  ),
  // MARK: c-panel — §57.18: the bottom panel's Run and Output
  play: <path d="M5 3.5v9l7-4.5z" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1" />,
  lines: <path d="M3 4.5h10M3 8h10M3 11.5h6" />,
  trash: (
    <>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5" />
      <path d="M4.5 4.5l.6 8.5h5.8l.6-8.5" />
    </>
  ),
  // §81.4: an open book — the hunk's "문법" (explain the syntax) button
  book: (
    <>
      <path d="M8 4.5C6.6 3.5 4.7 3 2.5 3v9c2.2 0 4.1.5 5.5 1.5 1.4-1 3.3-1.5 5.5-1.5V3c-2.2 0-4.1.5-5.5 1.5z" />
      <path d="M8 4.5v9" />
    </>
  ),
};

/** One icon: `size` px square, drawn in the current text colour. */
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`rg-icon ${className ?? ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
