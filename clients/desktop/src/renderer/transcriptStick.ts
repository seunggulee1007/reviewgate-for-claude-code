/**
 * When the transcript goes back to following the bottom (sweep 2 a.1 / b.1). A manual scroll up releases it until the
 * user comes back down — but the user's own new message always brings the view back, and so does a new turn when the
 * view only left the bottom because diff → cause scrolled it to a row (not because the user scrolled up to read).
 */
import type { ChatItem } from "./store";

/** The id of the last row the user sent (typed or "바로 보내기"), 0 when there is none. */
export function lastUserRowId(items: readonly ChatItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "user") return item.id;
  }
  return 0;
}

export type StickInput = {
  /** The last user row's id before and now (`lastUserRowId`). */
  prevUserId: number;
  userId: number;
  /** Whether a turn ran before and runs now. */
  wasRunning: boolean;
  running: boolean;
  /** The view left the bottom only because diff → cause scrolled it (the user was at the bottom before). */
  releasedByFocus: boolean;
};

/** True when the view should jump back to the bottom and follow again. */
export function shouldRestick(i: StickInput): boolean {
  if (i.userId !== 0 && i.userId !== i.prevUserId) return true;
  return i.releasedByFocus && !i.wasRunning && i.running;
}
