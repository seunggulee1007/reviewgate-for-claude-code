/**
 * §57.14: a terminal chat's Request changes — the engine stages it (`session.terminal.requestQueued`) and it reaches
 * Claude at the open turn's Stop or with the next prompt; nothing is typed into the terminal for the user. When it gets
 * there, in the user's words: the row under the strip, its tooltip, the toast after a press and a staged note's "전달 대기".
 * The Mac's Core `TerminalRequestDelivery` (AppState+TerminalChat.swift), with its words.
 */
import { create } from "zustand";
import type { ReviewState, TerminalRequestQueued, TerminalSessionState } from "@reviewgate/engine";
import { t, usesMacKeys } from "./i18n";
import { sessionsOf } from "./sessions";

export type TerminalRequestDelivery =
  /** `via: "stop"` while the turn runs: at its Stop. */
  | "atTurnEnd"
  /** `via: "stop"` while Claude Code waits at a permission dialog or a question in the terminal: after the user answers. */
  | "afterAnswer"
  /** `via: "stop"` but the turn looks stopped (a tool call's interrupt, Review now offered): with the next prompt. */
  | "stalled"
  /** `via: "next_prompt"`: with the next prompt the user sends in the terminal. */
  | "nextPrompt";

/** What [붙여넣기] pastes into the TUI (English: Claude Code reads it as the user's prompt). */
export const REQUEST_CHANGES_PROMPT = "Please make the changes requested in the review notes.";

/** `reviewNowShown`: the strip offers Review now (an Esc with no hook after it, a minute with nothing from Claude Code). */
export function deliveryOf(queued: Pick<TerminalRequestQueued, "via">, info: Pick<TerminalSessionState, "waiting" | "interruptSuspected">, reviewNowShown: boolean): TerminalRequestDelivery {
  if (queued.via === "next_prompt") return "nextPrompt";
  if (info.waiting) return "afterAnswer";
  if (info.interruptSuspected || reviewNowShown) return "stalled";
  return "atTurnEnd";
}

/** The queued row and the toast after a press. */
export function deliveryText(d: TerminalRequestDelivery): string {
  switch (d) {
    case "atTurnEnd":
      return t("Changes requested — they reach Claude when its current turn ends");
    case "afterAnswer":
      return t("Changes requested — Claude Code waits for your answer in the terminal; they reach Claude when the turn ends after it");
    case "stalled":
      return t("Changes requested — Claude Code seems stopped: send any message in the terminal and they go with it");
    case "nextPrompt":
      return t("Changes requested — they go with your next message: type anything in the terminal");
  }
}

export function deliveryHelp(d: TerminalRequestDelivery): string {
  switch (d) {
    case "atTurnEnd":
      return t("Claude gets your notes the moment it stops. If it has stopped and nothing happened, send any message in the terminal — they go with it. Nothing is typed into the terminal for you.");
    case "afterAnswer":
      return t("Answer Claude Code's permission dialog or question in the terminal (or on the card here); when the turn ends, Claude gets your notes.");
    case "stalled":
      return t("Claude Code ended no turn (Esc stops it without one), so the notes wait for your next message — send one, or press Review now and then send one.");
    case "nextPrompt":
      return usesMacKeys()
        ? t("The notes go with the next prompt you send in the terminal — your own words, or Paste a Prompt and press Return there.")
        : t("The notes go with the next prompt you send in the terminal — your own words, or Paste a Prompt and press Enter there.");
  }
}

/** [붙여넣기] is offered: the request waits for a prompt. */
export function offersPaste(d: TerminalRequestDelivery): boolean {
  return d === "nextPrompt" || d === "stalled";
}

/** [붙여넣기]'s tooltip. */
export function pastePromptHelp(): string {
  return usesMacKeys()
    ? t("Puts “{0}” into Claude Code's prompt — press Return there to send it, or type your own prompt", REQUEST_CHANGES_PROMPT)
    : t("Puts “{0}” into Claude Code's prompt — press Enter there to send it, or type your own prompt", REQUEST_CHANGES_PROMPT);
}

/** The live chat is a terminal chat and it is the one on screen (`viewing`: another chat is shown read-only). */
function liveTerminal(s: ReviewState, viewing: boolean): boolean {
  if (viewing) return false;
  const chats = sessionsOf(s);
  return chats.list.some((m) => m.id === chats.currentId && m.kind === "terminal");
}

/** When the live terminal chat's staged Request changes reaches Claude (null: none staged). */
export function terminalRequestDelivery(s: ReviewState, viewing: boolean, reviewNowShown: boolean): TerminalRequestDelivery | null {
  const info = s.session.terminal;
  const queued = info?.requestQueued;
  if (!liveTerminal(s, viewing) || !info || !queued) return null;
  return deliveryOf(queued, info, reviewNowShown);
}

/** Note `id` is in the live terminal chat's staged Request changes (all unsent notes when it names none). */
export function isStagedNote(s: ReviewState, viewing: boolean, id: string): boolean {
  const queued = s.session.terminal?.requestQueued;
  if (!liveTerminal(s, viewing) || !queued) return false;
  if (!queued.noteIds) return (s.reviewNotes ?? []).some((n) => n.id === id && !n.sent);
  return queued.noteIds.includes(id);
}

/**
 * A turn of the live terminal chat runs and notes wait — Request changes is staged for that turn's Stop (`via: "stop"`);
 * the gate's own `canRequestChanges` is false while a turn runs.
 */
export function terminalTurnTakesRequest(s: ReviewState, viewing: boolean): boolean {
  if (!liveTerminal(s, viewing) || s.gate.phase !== "running" || s.session.terminal?.running !== true) return false;
  return (s.reviewNotes ?? []).some((n) => !n.sent) && s.gate.collectError == null;
}

/** Request changes with the notes can go now: the gate takes it, or the live terminal chat's running turn does. */
export function canRequestChangesNow(s: ReviewState, viewing: boolean): boolean {
  return s.gate.canRequestChanges || terminalTurnTakesRequest(s, viewing);
}

/** Whether the live terminal chat's strip offers Review now — its terminal publishes it each second; a staged note reads it. */
export const useReviewNowShown = create<{ shown: boolean }>(() => ({ shown: false }));
