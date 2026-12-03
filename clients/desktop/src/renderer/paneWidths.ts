/**
 * The pane dividers' width math (App.tsx `PaneDivider`, the terminal split's divider): a drag follows the pointer from the
 * width the pane SHOWS at the press — never from a remembered width the window has squeezed (a dead zone before anything
 * moves) — and from the press, not frame by frame (past a floor and back, the divider would no longer be under the pointer).
 */

/** The widths a divider may give its pane: `min` wins over a `max` below it. */
export type WidthBounds = { min: number; max: number };

/**
 * The pane's width once the pointer has travelled `travel` px since the press (`clientX` now less at the press) from a pane
 * `start` px wide: `sign` 1 for a pane left of its divider (the file list), −1 for one right of it (the chat column).
 */
export function draggedWidth(start: number, travel: number, sign: 1 | -1, bounds: WidthBounds): number {
  const max = Math.max(bounds.min, bounds.max);
  return Math.round(Math.min(max, Math.max(bounds.min, start + sign * travel)));
}

/**
 * The chat column's range in the panes row: down to its own floor (`.pane.chat`'s CSS min-width — styles.css), up to what
 * leaves the diff pane its floor beside everything else the row holds (`others`: the divider, the side panel).
 */
export function chatWidthBounds(p: { row: number; others: number; diffFloor: number; chatFloor: number }): WidthBounds {
  return { min: p.chatFloor, max: Math.max(p.chatFloor, Math.floor(p.row - p.others - p.diffFloor)) };
}

/** The file list's own range (styles.css `.sidebar` max-width). */
export const SIDEBAR_MIN_WIDTH = 240;
export const SIDEBAR_MAX_WIDTH = 460;

/**
 * The file list divider's range from a list `start` px wide at the press: 240 … 460, and never wider than leaves the panes
 * row (`row` px wide) its floor (`rowFloor`: the panes' min-widths and the rest of the row) — past it the chat column was
 * cut at the window's edge. A row already under its floor (the window made narrower since) caps it at the width shown: the
 * drag narrows it, it never jumps.
 */
export function sidebarWidthBounds(p: { start: number; row: number; rowFloor: number }): WidthBounds {
  const room = Math.max(0, Math.floor(p.row - p.rowFloor));
  return { min: SIDEBAR_MIN_WIDTH, max: Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.floor(p.start) + room)) };
}

/** What a box takes of its flex row: its border box and its margins (the divider: 5 px less 2 × 2 px); 0 out of the flow. */
export function flowWidth(box: { width: number; marginLeft: number; marginRight: number; position: string; display: string }): number {
  if (box.display === "none" || box.position === "absolute" || box.position === "fixed") return 0;
  return Math.max(0, box.width + box.marginLeft + box.marginRight);
}
