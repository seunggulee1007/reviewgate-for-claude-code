/**
 * The chat column in a short window (the bottom panel open, a pending-review banner, a few cards): its tabs, HUD, cards
 * and composer keep their whole height — only the transcript yields. What they take together is the floor of the panes
 * row (`--chat-fixed-height` on `.main`, set by ChatPane); below it the bottom panel gives way, down to its 80 px.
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
