/**
 * The chat column in a short window (the bottom panel open, a pending-review banner, a few cards): its tabs, HUD, cards
 * and composer keep their whole height — only the transcript yields. What they take together is the floor of the panes
 * row (`--chat-fixed-height` on `.main`, set by ChatPane); below it the bottom panels give way: the shell panel down to its
 * 80 px, the agent panel down to its header (both open: the shell panel down to its tabs).
 */

/** One child of the chat column as laid out: its border box's height, its vertical margins, and whether it is the transcript. */
export type ChatColumnPart = { height: number; marginTop: number; marginBottom: number; transcript: boolean };

/**
 * The height everything but the transcript takes (a flex column's margins never collapse), whole pixels DOWN: rounded up,
 * the transcript would keep the fraction — a scroller under a pixel tall still paints a one-pixel sliver of its text.
 */
export function chatFixedHeight(parts: readonly ChatColumnPart[]): number {
  let sum = 0;
  for (const p of parts) if (!p.transcript) sum += Math.max(0, p.height) + Math.max(0, p.marginTop) + Math.max(0, p.marginBottom);
  return Math.floor(sum);
}

/**
 * The agent panel's remembered height after its edge moved `delta` px up from where the drag began. It starts from the
 * height on screen (`shown`), which a short window or a waiting card may hold under the remembered one (`saved`): then
 * moving the edge up, or down from under its floor, changes nothing — the panel is back at `saved` once there is room.
 */
export function draggedPanelHeight(p: { shown: number; saved: number; delta: number; windowHeight: number; min: number }): number {
  const next = p.shown + p.delta;
  if (p.shown < p.saved && (p.delta >= 0 ? next <= p.saved : p.shown <= p.min)) return p.saved;
  return Math.round(Math.min(Math.max(p.min, p.windowHeight * 0.75), Math.max(p.min, next)));
}
