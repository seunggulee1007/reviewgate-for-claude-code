/**
 * MARK: accept-continue-ui — §58.1: "Accept All & Continue", the Changes list's primary button (and the composer's pending
 * banner, and Ctrl+Shift+Enter in an empty message box): every pending file accepted, then Claude told to go on with nothing
 * typed — a chat through §58's one `send {text: "Continue.", acceptPending: true}`, a terminal chat through its own accept,
 * paste and Enter (only while Claude Code is idle at its prompt). The summary dialog first when a file still needs a look.
 * The Mac's AcceptAllContinue.swift.
 */
import type { ReviewState } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "./engineRequest";
import { canAcceptAndSend } from "./friction";
import { t } from "./i18n";
import { acceptAllNow, needsAcceptAllDialog } from "./acceptAllAction";
import { acceptBlockedReason } from "./reviewRound";
import { sessionsOf } from "./sessions";
import { cannotSendReason, useStore } from "./store";
import { chatKindOf, chatPtyOf } from "./terminal/terminalChat";
import { acceptsPaste, focusTerminal, pasteIntoTerminal, sendToTerminal, terminalStatus } from "./terminal/termHost";
import { reviewFirstHolds } from "./reviewFirst";
import { CONTINUE_MESSAGE, runTerminalAcceptContinue, terminalAcceptContinueBlocker, terminalContinueBlocker, type ContinueTarget } from "./terminalAcceptContinue";
import { showToast } from "./toast";
import { useViewedChat, viewingOf } from "./viewedChat";

/** The chat the button continues: another chat shown read-only, or the live one — a terminal chat with its PTY. */
export type ContinueChat = { viewing: boolean; terminal: (ContinueTarget & { ptyId: string }) | null };

/**
 * Why the button is off (null: on): nothing pending, another chat shown read-only, a terminal chat's own rule (§58: Claude
 * Code idle at its prompt), else the message box's (a file sent back for changes, Claude working, a card waiting).
 */
export function acceptAllContinueBlocker(s: ReviewState, chat: ContinueChat): string | null {
  if (s.gate.pendingCount === 0) return t("No file waits for review");
  if (chat.viewing) return t("This review belongs to the running chat — show it to continue Claude there");
  if (chat.terminal) return terminalAcceptContinueBlocker(s, chat.terminal);
  if (s.gate.changesRequestedCount > 0) return t("Send your change request ({0} file(s)) to continue", s.gate.changesRequestedCount);
  if (!canAcceptAndSend(s)) return cannotSendReason(s) ?? t("Claude can't take a message right now");
  return null;
}

/** The tooltip while it is on: a terminal chat's words name the paste and Enter; the summary first when one is due. */
export function acceptAllContinueHelp(s: ReviewState, chat: ContinueChat, dialog: boolean): string {
  const n = s.gate.pendingCount;
  if (chat.terminal) return t("Accepts the {0} pending file(s), then types “Continue.” into Claude Code with Enter", n);
  return dialog
    ? t("Shows a summary of the {0} pending file(s) first, then accepts them and tells Claude to continue (⌘⇧↩)", n)
    : t("Accepts the {0} pending file(s), then tells Claude to continue (⌘⇧↩)", n);
}

/** The live chat as the button sees it now. */
export function liveContinueChat(): ContinueChat {
  const state = useStore.getState().state;
  const live = sessionsOf(state).currentId;
  const viewing = viewingOf(useViewedChat.getState().chat, state) !== null;
  if (viewing || chatKindOf(state, live) !== "terminal") return { viewing, terminal: null };
  const ptyId = chatPtyOf(live).ptyId ?? "";
  const running = terminalStatus(ptyId).running && state.session.terminal?.running === true;
  return { viewing, terminal: { ptyId, shown: true, running, bracketed: acceptsPaste(ptyId) } };
}

/** The click: the summary dialog first when a pending file still needs a look, else at once. */
export function runAcceptAllContinue(): void {
  const s = useStore.getState();
  const why = acceptAllContinueBlocker(s.state, liveContinueChat());
  if (why !== null) return;
  if (needsAcceptAllDialog()) s.openDialog({ kind: "acceptAll", continues: true });
  else void acceptAllContinueNow();
}

/** Accepts every pending file and lets Claude continue (the dialog's confirm too); a refusal by then is a toast. */
export async function acceptAllContinueNow(): Promise<void> {
  const s = useStore.getState();
  const chat = liveContinueChat();
  const why = acceptAllContinueBlocker(s.state, chat);
  if (why !== null) {
    showToast(why);
    return;
  }
  const count = s.state.gate.pendingCount;
  if (chat.terminal) {
    await continueInTerminal(chat.terminal.ptyId, count);
    return;
  }
  s.send(CONTINUE_MESSAGE, { acceptPending: true });
  showToast(t("Accepted {0} files — Claude continues", count));
}

/** §58 in a terminal chat: `accept_all` awaited, then `Continue.` pasted and Enter — the terminal keeps the keyboard. */
export async function continueInTerminal(ptyId: string, count: number): Promise<void> {
  const why = await runTerminalAcceptContinue({
    accept: async () => {
      await engineRequest({ type: "accept_all" });
    },
    paste: (text) => pasteIntoTerminal(ptyId, text),
    enter: () => sendToTerminal(ptyId, "\r"),
    refusal: (e) => refusalOf(e).error,
  });
  focusTerminal(ptyId);
  showToast(why ?? t("Accepted {0} files — Claude continues", count));
}

// MARK: continue-states — §58.1: the primary follows the review (the Mac's ContinueStates.swift). "Accept All & Continue"
// while nothing is decided, "Accept N More & Continue" once some files are, "Continue" when nothing is pending and Claude has
// not been told the decisions, the change request while notes wait; none when there is nothing to tell. The pending
// banner and Ctrl+Shift+Enter in an empty message box run the same one.

// §58.1: `question` — Claude's last reply ended by asking it (`session.lastReplyQuestion`): the primary answers instead —
// accepts as it would, sends nothing and puts the keyboard in the message box ("Accept All & Reply", "Reply").
export type ContinuePrimary =
  | { kind: "acceptAll"; pending: number; question?: string }
  | { kind: "acceptRest"; pending: number; question?: string }
  | { kind: "continue"; question?: string }
  | { kind: "requestChanges"; notes: number };

/** The question the primary answers (undefined: it continues, or it is the change request). */
export function questionOf(p: ContinuePrimary | null): string | undefined {
  return p && p.kind !== "requestChanges" ? p.question : undefined;
}

/**
 * §58.1: what "Continue" tells Claude (null: nothing to say). Sweep2 a.8: and that it is optional — the decisions go with the
 * next message anyway (the review summary), so nothing is lost without it.
 */
export function continueCaption(gate: Pick<ReviewState["gate"], "untoldDecisions">): string | null {
  const u = gate.untoldDecisions;
  if (!u || u.accepted + u.rejected <= 0) return null;
  return t("Optional: Continue tells Claude {0} accepted · {1} rejected — your next message does too", u.accepted, u.rejected);
}

/** The decision table: `decided` — a file of this review was accepted or rejected; `untold` — the next message tells Claude. */
export function continuePrimaryOf(o: { pending: number; unsentNotes: number; decided: boolean; untold: boolean; question?: string | null }): ContinuePrimary | null {
  if (o.unsentNotes > 0) return { kind: "requestChanges", notes: o.unsentNotes };
  const asked = o.question ? { question: o.question } : {};
  if (o.pending > 0) return o.decided || o.untold ? { kind: "acceptRest", pending: o.pending, ...asked } : { kind: "acceptAll", pending: o.pending, ...asked };
  return o.untold ? { kind: "continue", ...asked } : null;
}

/** Decisions the next message tells Claude: the engine's count, or (an older engine) its summary text. */
export function hasUntoldDecisions(gate: Pick<ReviewState["gate"], "lastReviewSummary" | "untoldDecisions">): boolean {
  if (gate.untoldDecisions) return gate.untoldDecisions.accepted + gate.untoldDecisions.rejected > 0;
  return gate.lastReviewSummary != null;
}

/** `question` null: the primary as it would be without Claude's question (⋯ › "Continue Anyway"). */
export function continuePrimary(s: ReviewState, question: string | null = s.session.lastReplyQuestion ?? null): ContinuePrimary | null {
  return continuePrimaryOf({
    pending: s.gate.pendingCount,
    unsentNotes: (s.reviewNotes ?? []).filter((n) => !n.sent).length,
    decided: (s.changedFiles ?? []).some((f) => f.state === "accepted"),
    untold: hasUntoldDecisions(s.gate),
    question,
  });
}

export function continuePrimaryTitle(p: ContinuePrimary): string {
  switch (p.kind) {
    case "acceptAll":
      return p.question ? t("Accept All & Reply") : t("Accept All & Continue");
    case "acceptRest":
      return p.question ? t("Accept {0} More & Reply", p.pending) : t("Accept {0} More & Continue", p.pending);
    case "continue":
      return p.question ? t("Reply to Claude") : t("Continue");
    case "requestChanges":
      return t("Request changes ({0})", p.notes);
  }
}

/** "Continue" with nothing pending: a chat's send rule, a terminal chat's idle-at-its-prompt rule. */
function continueOnlyBlocker(s: ReviewState, chat: ContinueChat): string | null {
  if (chat.viewing) return t("This review belongs to the running chat — show it to continue Claude there");
  if (chat.terminal) return terminalContinueBlocker(s, chat.terminal);
  if (!s.gate.canSend) return cannotSendReason(s) ?? t("Claude can't take a message right now");
  return null;
}

/** Why the primary is off (null: on). */
export function continuePrimaryBlocker(s: ReviewState, chat: ContinueChat, p: ContinuePrimary | null = continuePrimary(s)): string | null {
  if (!p) return null;
  if (questionOf(p) !== undefined) return replyBlocker(s, chat, p);
  if (p.kind === "acceptAll" || p.kind === "acceptRest") return acceptAllContinueBlocker(s, chat);
  if (p.kind === "continue") return continueOnlyBlocker(s, chat);
  if (chat.viewing) return t("This review belongs to the running chat — show it to continue Claude there");
  // §57.14 / §57.17: a Windows terminal chat cannot stage a request (the engine refuses it `terminal_chat`) — off, saying
  // what to do instead, never a click that only ends in a refusal.
  if (chat.terminal) return t("Request changes in a terminal chat works on the Mac only for now — tell Claude Code in the terminal what to change");
  return s.gate.canRequestChanges ? null : (cannotSendReason(s) ?? t("Claude can't take a message right now"));
}

/** The primary's tooltip while it is on. */
export function continuePrimaryHelp(s: ReviewState, chat: ContinueChat, dialog: boolean, p: ContinuePrimary | null = continuePrimary(s)): string {
  const question = questionOf(p);
  if (question !== undefined) return replyHelp(s, chat, question, p?.kind === "continue" ? 0 : s.gate.pendingCount);
  if (p?.kind === "continue") {
    const told = s.gate.untoldDecisions ?? { accepted: 0, rejected: 0 };
    // Sweep2 a.8: optional — only to let Claude go on now; the decisions reach it with the next message anyway.
    return chat.terminal
      ? t("Optional: types “Continue.” into Claude Code with Enter, with your decisions (accepted {0}, rejected {1}) — without it they go with your next prompt", told.accepted, told.rejected)
      : t("Optional: Claude goes on now and hears your decisions (accepted {0}, rejected {1}) — without it they go with your next message (⌘⇧↩)", told.accepted, told.rejected);
  }
  if (p?.kind === "requestChanges") return t("Send your notes to Claude as requested changes on this turn's diff (⌘⇧C)");
  return acceptAllContinueHelp(s, chat, dialog);
}

/** "⋯ › Continue, Leave the Rest Pending": files pending, Claude able to take a message, §64 `prompts` not holding it. */
export function continueLeavingRestBlocker(s: ReviewState, chat: ContinueChat): string | null {
  if (s.gate.pendingCount === 0) return t("No file waits for review");
  if (chat.viewing) return t("This review belongs to the running chat — show it to continue Claude there");
  // §58.1: Claude asked something — "Continue." goes only through ⋯ › "Continue Anyway".
  if (s.session.lastReplyQuestion) return t("Claude asked a question — answer it, or use Continue Anyway");
  if (reviewFirstHolds(s.gate, CONTINUE_MESSAGE)) return t("Settings › Review holds new messages until every file is accepted or rejected");
  if (chat.terminal) return terminalContinueBlocker(s, chat.terminal);
  if (!s.gate.canSend) return cannotSendReason(s) ?? t("Claude can't take a message right now");
  return null;
}

export function continueLeavingRestHelp(s: ReviewState, chat: ContinueChat): string {
  const n = s.gate.pendingCount;
  return chat.terminal
    ? t("Types “Continue.” into Claude Code with Enter without deciding the {0} pending file(s) — they stay in the review", n)
    : t("Tells Claude to continue without deciding the {0} pending file(s) — they stay in the review; what you decided goes with it", n);
}

/** The click (header, pending banner, Ctrl+Shift+Enter in an empty message box); `p`: ⋯ › "Continue Anyway" passes its own. */
export function runContinuePrimary(p: ContinuePrimary | null = continuePrimary(useStore.getState().state)): void {
  const s = useStore.getState();
  if (!p || continuePrimaryBlocker(s.state, liveContinueChat(), p) !== null) return;
  if (questionOf(p) !== undefined) runReply(p.kind !== "continue");
  else if (p.kind === "acceptAll" || p.kind === "acceptRest") runAcceptAllContinue();
  else if (p.kind === "continue") void continueWithoutAccepting();
  else s.requestChanges(null);
}

/** "Continue" and "Continue, Leave the Rest Pending": `Continue.` with nothing accepted; the review summary goes with it. */
export async function continueWithoutAccepting(): Promise<void> {
  const s = useStore.getState();
  const chat = liveContinueChat();
  const pending = s.state.gate.pendingCount;
  const why = pending === 0 ? continuePrimaryBlocker(s.state, chat, continuePrimary(s.state, null)) : continueLeavingRestBlocker(s.state, chat);
  if (why !== null) {
    showToast(why);
    return;
  }
  const done = pending === 0 ? t("Told Claude to continue") : t("Told Claude to continue — {0} file(s) still wait for review", pending);
  if (chat.terminal) {
    const ptyId = chat.terminal.ptyId;
    const stopped = await runTerminalAcceptContinue({
      paste: (text) => pasteIntoTerminal(ptyId, text),
      enter: () => sendToTerminal(ptyId, "\r"),
      refusal: (e) => refusalOf(e).error,
    });
    focusTerminal(ptyId);
    showToast(stopped ?? done);
    return;
  }
  s.send(CONTINUE_MESSAGE);
  showToast(done);
}

// §58.1: Claude's last reply asked the user something — "Continue." would read as "yes". The primary answers instead: the
// pending files accepted as the accept would (the summary dialog first under the same rule, the undo toast), nothing sent,
// the keyboard in the message box (a terminal chat: in the terminal, nothing typed). ⋯ keeps "Continue Anyway".

/** Why "Accept All & Reply" / "Reply" is off (null: on): another chat shown read-only; accepting locked. */
function replyBlocker(s: ReviewState, chat: ContinueChat, p: ContinuePrimary): string | null {
  if (chat.viewing) return t("This review belongs to the running chat — show it to continue Claude there");
  return p.kind === "continue" ? null : acceptBlockedReason(s);
}

/** The tooltip quotes the question. */
function replyHelp(s: ReviewState, chat: ContinueChat, question: string, pending: number): string {
  if (pending === 0) return chat.terminal ? t("Claude asked: “{0}” Type your answer in the terminal", question) : t("Claude asked: “{0}” Type your answer", question);
  return chat.terminal
    ? t("Claude asked: “{0}” Accepts the {1} pending file(s), then type your answer in the terminal", question, pending)
    : t("Claude asked: “{0}” Accepts the {1} pending file(s), then type your answer", question, pending);
}

/** The click: the summary dialog first when a pending file still needs a look; else accept at once (`accepting`) and answer. */
function runReply(accepting: boolean): void {
  const s = useStore.getState();
  if (!accepting) focusAnswer();
  else if (needsAcceptAllDialog()) s.openDialog({ kind: "acceptAll", replies: true });
  else acceptAllReplyNow();
}

/** Accepts every pending file (with the undo toast — nothing went to Claude) and puts the keyboard where the answer goes. */
export function acceptAllReplyNow(): void {
  acceptAllNow();
  focusAnswer();
}

function focusAnswer(): void {
  const chat = liveContinueChat();
  // After the summary dialog closed (it gives the focus back to what had it).
  requestAnimationFrame(() => {
    if (chat.terminal) focusTerminal(chat.terminal.ptyId);
    else document.querySelector<HTMLTextAreaElement>(".composer-input")?.focus();
  });
}

/** ⋯ › "Continue Anyway (Sends “Continue.”)": the continuing primary, only while the primary answers a question. */
export function continueAnywayItem(s: ReviewState, chat: ContinueChat, dialog: boolean): { blocked: string | null; help: string; primary: ContinuePrimary } | null {
  if (questionOf(continuePrimary(s)) === undefined) return null;
  const primary = continuePrimary(s, null);
  if (!primary) return null;
  return { blocked: continuePrimaryBlocker(s, chat, primary), help: continuePrimaryHelp(s, chat, dialog, primary), primary };
}
