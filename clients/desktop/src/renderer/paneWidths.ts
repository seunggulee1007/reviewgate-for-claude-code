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

/** What a box takes of its flex row: its border box and its margins (the divider: 5 px less 2 × 2 px); 0 out of the flow. */
export function flowWidth(box: { width: number; marginLeft: number; marginRight: number; position: string; display: string }): number {
  if (box.display === "none" || box.position === "absolute" || box.position === "fixed") return 0;
  return Math.max(0, box.width + box.marginLeft + box.marginRight);
}
