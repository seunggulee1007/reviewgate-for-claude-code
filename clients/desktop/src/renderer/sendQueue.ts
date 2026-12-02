/**
 * Client-side message queue (pure, unit-tested). Messages typed while Claude works wait as chips above the
 * composer and go out one at a time, in order, once a plain Send would be allowed (`gate.canSend` — the same
 * gate as a manual send, never `acceptPending`). The queue pauses itself on an error about the message's own send, its
 * session, a login or the API (§50.1 — the API and the usage limit resume it by themselves), on a turn the user stopped
 * and when the chat changes; the user resumes it. "Stop & send" puts the message first and interrupts the turn.
 */
import type { ReviewFirstState, SendAttachment } from "@reviewgate/engine";
import { reviewFirstHolds } from "./reviewFirst"; // §64

/** `mentions` / `attachments` (§23 / §24) go out with the text exactly as they were when it was queued. */
export type QueuedExtras = { mentions?: string[]; attachments?: SendAttachment[]; /** MARK: wave5 w5-model — §43.4: this message's own model. */ model?: string };
export type QueuedMessage = { id: number; text: string } & QueuedExtras;

export type QueueState = {
  items: QueuedMessage[];
  /** Why the queue stopped sending (shown on the queue bar); null = active. */
  paused: string | null;
  /** A queued `send` is waiting for its reply. */
  inflight: boolean;
  /** The last queued message was accepted; wait for its turn to start / end before the next one. */
  awaitingTurn: boolean;
  /** The next interrupted turn was "Stop & send" — it must not pause the queue. */
  skipInterruptPause: boolean;
  /** §50.1: when the paused queue goes on by itself (epoch ms; the API after a pause, the usage limit after its reset); absent / null: it waits for the user. */
  resumeAt?: number | null;
  /** §50.1: API failures in a row that paused the queue (the second waits longer); a turn the queue went on after resets it. */
  retries?: number;
  /** The pause is the user's Stop: the bar says the next message waits and offers [보내기]. */
  afterStop?: boolean;
};

export const EMPTY_QUEUE: QueueState = { items: [], paused: null, inflight: false, awaitingTurn: false, skipInterruptPause: false, resumeAt: null, retries: 0, afterStop: false };

/** The message to send now, or null. §64 `prompts`: a plain message waits while files wait for the review. */
export function nextToSend(q: QueueState, gate: { canSend: boolean; reviewFirst?: ReviewFirstState | null }): QueuedMessage | null {
  if (q.items.length === 0 || q.paused !== null || q.inflight || q.awaitingTurn || !gate.canSend) return null;
  if (reviewFirstHolds(gate, q.items[0]!.text)) return null;
  return q.items[0]!;
}

let seq = 1;
export function enqueue(items: QueuedMessage[], text: string, front = false, extras: QueuedExtras = {}): QueuedMessage[] {
  const t = text.trim();
  if (t.length === 0) return items;
  const m: QueuedMessage = { id: seq++, text: t, ...sendExtras(extras) };
  return front ? [m, ...items] : [...items, m];
}

export function removeQueued(items: QueuedMessage[], id: number): QueuedMessage[] {
  return items.filter((m) => m.id !== id);
}

/** Empty text removes the message. */
export function editQueued(items: QueuedMessage[], id: number, text: string): QueuedMessage[] {
  const t = text.trim();
  return t.length === 0 ? removeQueued(items, id) : items.map((m) => (m.id === id ? { ...m, text: t } : m));
}

/** Moves one message earlier (-1) or later (1); out-of-range moves are no-ops. */
export function moveQueued(items: QueuedMessage[], id: number, dir: -1 | 1): QueuedMessage[] {
  const i = items.findIndex((m) => m.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return items;
  const next = [...items];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/**
 * MARK: composer — what a queued message's "Send now" does, as the terminal lets a queued message go at once: into the
 * running turn when it can take it (`canSteer`, §50; not with images — the CLI takes images only with a message of its
 * own), else stop the turn and send it right after (§28), else it goes first and the queue goes on now (a pause, a hold).
 */
export type QueuedSendNow = "steer" | "stopAndSend" | "first";

export function queuedSendNow(m: QueuedMessage, o: { canSteer: boolean; running: boolean }): QueuedSendNow {
  if (o.canSteer && (m.attachments?.length ?? 0) === 0) return "steer";
  return o.running ? "stopAndSend" : "first";
}

/**
 * A turn that ended this way pauses the queue (null = keep going). `interrupted` is skipped once after "Stop & send". §38.2:
 * the tool-call limit (`error_max_turns`) does not stop it — the limit counts per message, and the row offers [이어서 계속].
 */
export function pauseReasonForTurnEnd(stopReason: string, skipInterruptPause: boolean): "interrupted" | "error" | null {
  if (stopReason === "interrupted") return skipInterruptPause ? null : "interrupted";
  if (stopReason === "error_max_turns") return null;
  if (stopReason.startsWith("error") || stopReason === "session closed") return "error";
  return null;
}

/**
 * What a turn's end does to the queue: `stops` — it pauses now (why); `resumes` — sweep2 c.2: the pause the user's Stop
 * left ends, because a later turn (the user's own next message) ended normally, so the queued message goes now instead of
 * waiting without a word.
 */
export function queueAtTurnEnd(q: Pick<QueueState, "items" | "paused" | "afterStop" | "skipInterruptPause">, stopReason: string): { stops: "interrupted" | "error" | null; resumes: boolean } {
  const why = pauseReasonForTurnEnd(stopReason, q.skipInterruptPause);
  const stops = q.paused === null && q.items.length > 0 ? why : null;
  return { stops, resumes: stops === null && why === null && q.paused !== null && q.afterStop === true && q.items.length > 0 };
}

/** Only the non-empty extras, ready to spread into a `send` command. */
export function sendExtras(e: QueuedExtras): QueuedExtras {
  return {
    ...(e.mentions && e.mentions.length > 0 ? { mentions: e.mentions } : {}),
    ...(e.attachments && e.attachments.length > 0 ? { attachments: e.attachments } : {}),
    ...(typeof e.model === "string" && e.model.length > 0 ? { model: e.model } : {}), // MARK: wave5 w5-model (§43.4)
  };
}
