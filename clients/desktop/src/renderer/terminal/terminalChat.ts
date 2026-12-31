/**
 * §57.5 / §57.17 (plan §4.2): the live terminal chat's PTY as the renderer sees it. Main owns the PTY (it asks the engine
 * for `terminal_spec`, spawns `claude`, reports start and exit, ends it when the chat stops being the live one — or keeps
 * it running in the background, §57.10); this side opens it when a terminal chat becomes the live chat, shows why it
 * could not start, restarts it, and raises the TUI's waits (a permission prompt, a question) as attention — once per
 * wait, the background terminals' too.
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { BackgroundTerminalState, ReviewState, SessionKind, TerminalPermission, TerminalWaiting } from "@reviewgate/engine";
import type { NotifyAnswers, NotifyKind, NotifyTarget, PtyOpenResult } from "../../shared/ipc";
import { t } from "../i18n";
import { sessionsOf } from "../sessions";
import { lastComponent, useStore } from "../store";
import { measureCellWidth } from "../terminalLayout";
import { terminalStartRefusal } from "../terminalStrip";
import { adoptTerminal, chatTerminalOf, disposeTerminal, estimateSize, focusTerminal, hasTerminal, markRestarted, subscribeTerminals, terminalConfig, terminalStatus } from "./termHost";
import { TERMINAL_FONT_FAMILY } from "./termHostOptions";
import { reviewPanelCollapsed } from "../friction";
import { pastedText, pasteRefusal } from "../terminalPaste";
import { showToast } from "../toast";
import { insertIntoComposer } from "../composerBridge";
import { acceptsPaste, pasteIntoTerminal, sendToTerminal } from "./termHost";
import { useViewedChat, viewingOf } from "../viewedChat";

/** One terminal chat's PTY: its id once open, a start on its way, or why it could not start. */
export type ChatPty = { ptyId: string | null; opening: boolean; failed: string | null; startedAt: number };

export const useTerminalChats = create<{ bySession: Record<string, ChatPty> }>(() => ({ bySession: {} }));

const EMPTY: ChatPty = { ptyId: null, opening: false, failed: null, startedAt: 0 };

export function chatPtyOf(sessionId: string | null | undefined): ChatPty {
  return (sessionId && useTerminalChats.getState().bySession[sessionId]) || EMPTY;
}

function setChat(sessionId: string, patch: Partial<ChatPty>): void {
  useTerminalChats.setState((s) => ({ bySession: { ...s.bySession, [sessionId]: { ...(s.bySession[sessionId] ?? EMPTY), ...patch } } }));
}

// ---------------------------------------------------------------- pure

/** What chat `id` runs ("chat" for an unknown id). */
export function chatKindOf(state: ReviewState, id: string | null | undefined): SessionKind {
  if (!id) return "chat";
  return sessionsOf(state).list.find((m) => m.id === id)?.kind ?? "chat";
}

/** The live chat when it is a terminal chat. */
export function liveTerminalChatId(state: ReviewState): string | null {
  const id = sessionsOf(state).currentId;
  return id && chatKindOf(state, id) === "terminal" ? id : null;
}

/** The chat on screen (the live one, or one shown read-only) is a terminal chat: the window lays out terminal-first. */
export function shownChatIsTerminal(state: ReviewState, viewingId: string | null | undefined): boolean {
  return chatKindOf(state, viewingId ?? sessionsOf(state).currentId) === "terminal";
}

/** Claude Code waits in the live terminal chat's TUI. */
export function terminalWaitingOf(state: ReviewState): TerminalWaiting | null {
  return liveTerminalChatId(state) ? (state.session.terminal?.waiting ?? null) : null;
}

/** §57.10: chat `id`'s Claude Code runs on in the background (the engine keeps its hooks): its entry, else null. */
export function backgroundTerminalOf(state: ReviewState, id: string | null | undefined): BackgroundTerminalState | null {
  if (!id || id === sessionsOf(state).currentId) return null;
  return sessionsOf(state).backgroundTerminals?.find((b) => b.chatId === id && b.running) ?? null;
}

/**
 * The waits that raise attention now, by their once-per-wait key (`term:<chat>:<since>`): the live terminal chat's, and
 * §57.10 each background terminal's — the same key in both, so a chat switched back to with its wait raises nothing new.
 */
export function terminalWaits(state: ReviewState): Map<string, { chatId: string; waiting: TerminalWaiting }> {
  const out = new Map<string, { chatId: string; waiting: TerminalWaiting }>();
  const live = liveTerminalChatId(state);
  const waiting = terminalWaitingOf(state);
  if (live && waiting) out.set(`term:${live}:${waiting.since}`, { chatId: live, waiting });
  for (const b of sessionsOf(state).backgroundTerminals ?? []) {
    if (b.running && b.waiting && b.chatId !== live) out.set(`term:${b.chatId}:${b.waiting.since}`, { chatId: b.chatId, waiting: b.waiting });
  }
  return out;
}

/** How long a wait's key is remembered after it left the state, and how many are kept at most. */
export const WAIT_KEY_KEEP_MS = 60_000;
export const WAIT_KEYS_MAX = 64;

/**
 * The once-per-wait rule: of the `standing` keys, the ones not notified yet. A key stays remembered `keepMs` after it
 * left the state — a snapshot between a chat switch (live ⇄ background) can drop a wait for a moment, which must not raise
 * it again — and at most `max` are kept (the least recently seen go first). `seen` (key → last seen) is updated.
 */
export function newWaitKeys(seen: Map<string, number>, standing: Iterable<string>, now: number, keepMs = WAIT_KEY_KEEP_MS, max = WAIT_KEYS_MAX): string[] {
  const fresh: string[] = [];
  for (const key of standing) {
    if (!seen.has(key)) fresh.push(key);
    seen.delete(key); // re-inserted: the map's order is the order last seen
    seen.set(key, now);
  }
  for (const [key, at] of seen) if (now - at > keepMs) seen.delete(key);
  for (const key of seen.keys()) {
    if (seen.size <= max) break;
    seen.delete(key);
  }
  return fresh;
}

/** The attention a wait raises (the Mac's `AttentionEvent.terminalWaiting`): its kind, headline and the key that makes it once per wait. */
export function terminalWaitingAttention(waiting: TerminalWaiting, chatId: string): { kind: "permission" | "question"; headline: string; body: string; key: string } {
  const headline = waiting.kind === "permission" ? t("Permission needed in the terminal") : t("Claude asked a question in the terminal");
  const message = waiting.message.trim();
  const clipped = message.length > 160 ? `${message.slice(0, 159)}…` : message;
  return { kind: waiting.kind, headline, body: clipped ? `${headline} — ${clipped}` : headline, key: `term:${chatId}:${waiting.since}` };
}

/** The longest summary a notification shows whole (the Mac's `TerminalPermissionNotification.shownSummaryMax`). */
const SHOWN_SUMMARY_MAX = 160;

/** Its first non-empty line, at most `max` characters (the Mac's `AttentionEvent.clip`). */
const clip = (s: string, max: number): string => {
  const line = s.split(/\r?\n|\r/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * The longest toast body that offers [한 번 허용] (Windows only; the Mac's own rule is `shownSummaryMax`). A ToastGeneric
 * body shows at most 4 lines of about 45 Latin characters at its ~360 px width — about 180 — but a command wraps at its
 * spaces, a long path or URL takes a line of its own, and a Korean or other wide character takes about two widths. 80
 * keeps the whole body inside the 4 lines even all wide (80 × 2 ≈ 160) or with a line lost to wrapping.
 */
export const TOAST_WHOLE_BODY_MAX = 80;

/**
 * §57.15: the attention a bridged permission dialog raises (the Mac's `AttentionEvent.terminalPermission`): "터미널에서 허용이
 * 필요해요" as the toast's title (with the project) and, as its body, the summary (the tool when there is none) and
 * ReviewGate's own reason, once per dialog. Its toast offers [한 번 허용] only when that body shows whole in it — the
 * summary one line, not clipped by the engine (`…`), and the whole body ≤ `TOAST_WHOLE_BODY_MAX` — else [거부] alone,
 * so nothing unseen is allowed from it.
 */
export function terminalPermissionAttention(permission: TerminalPermission, chatId: string): { kind: "permission"; headline: string; body: string; key: string; answers: NotifyAnswers } {
  const headline = t("Permission needed in the terminal");
  const summary = clip(permission.summary, SHOWN_SUMMARY_MAX);
  const what = summary || permission.toolName;
  const body = permission.reason ? `${what} — ${clip(permission.reason, 120)}` : what;
  const whole = !/[\r\n]/.test(permission.summary) && !permission.summary.endsWith("…") && body.length <= TOAST_WHOLE_BODY_MAX;
  return { kind: "permission", headline, body, key: `termperm:${chatId}:${permission.requestId}`, answers: whole ? "allowDeny" : "deny" };
}

type TerminalAttention = { kind: NotifyKind; body: string; target: NotifyTarget; answers?: NotifyAnswers; headline?: string };

/**
 * Everything terminal chats raise now, by key: each bridged dialog of the live chat (`termperm:<chat>:<requestId>`) and
 * the waits of `terminalWaits` — but while a dialog can be answered from the app its key stands for the live chat's
 * permission wait, so that one is not raised too (the Mac's `terminalSnapshotApplied`). `headline`: the toast's title
 * says it (a dialog's), so its body starts with what is asked.
 */
export function terminalAttentions(state: ReviewState): Map<string, TerminalAttention> {
  const out = new Map<string, TerminalAttention>();
  const live = liveTerminalChatId(state);
  const permissions = live ? (state.session.terminal?.permissions ?? []) : [];
  for (const p of permissions) {
    const a = terminalPermissionAttention(p, live!);
    out.set(a.key, { kind: a.kind, headline: a.headline, body: a.body, target: { chatId: live!, requestId: p.requestId }, answers: a.answers });
  }
  for (const [key, w] of terminalWaits(state)) {
    if (w.chatId === live && permissions.length > 0 && w.waiting.kind === "permission") continue;
    const a = terminalWaitingAttention(w.waiting, w.chatId);
    out.set(key, { kind: a.kind, body: a.body, target: { chatId: w.chatId } });
  }
  return out;
}

/** A toast's title: a dialog's headline with the project ("터미널에서 허용이 필요해요 — acme"), else "ReviewGate — acme". */
export function terminalAttentionTitle(headline: string | undefined, project: string | null): string {
  const lead = headline ?? "ReviewGate";
  return project ? `${lead} — ${project}` : lead;
}

// ---------------------------------------------------------------- PTY

function cellWidth(): number {
  return measureCellWidth(`${terminalConfig().fontSize}px ${TERMINAL_FONT_FAMILY}`);
}

function refusalText(r: Extract<PtyOpenResult, { ok: false }>): string {
  return terminalStartRefusal(r.code, r.error) ?? (r.error || r.code);
}

/** Opens the live terminal chat's PTY (main answers with the running one when it has it — a remount, a reload). */
export async function openChatPty(sessionId: string): Promise<void> {
  const pty = window.rg?.pty;
  const cur = chatPtyOf(sessionId);
  if (!pty || cur.opening) return;
  setChat(sessionId, { opening: true, failed: null });
  try {
    // After a reload main still runs it: take its screen back first (the replay), then the open is a no-op.
    const known = (await pty.list().catch(() => [])).find((p) => p.kind === "chat" && p.sessionId === sessionId && p.running);
    if (known && !hasTerminal(known.ptyId)) {
      const a = await pty.attach(known.ptyId).catch(() => null);
      if (a) adoptTerminal(known.ptyId, "chat", { sessionId, replay: a.replay, status: { running: a.running, exit: a.exit } });
    }
    const size = estimateSize(document.querySelector<HTMLElement>(".terminal-chat .terminal-body") ?? document.querySelector<HTMLElement>(".pane.chat"), cellWidth());
    const r = await pty.open({ kind: "chat", sessionId, ...size });
    if (!r.ok) {
      setChat(sessionId, { opening: false, failed: refusalText(r) });
      return;
    }
    const before = chatPtyOf(sessionId).ptyId;
    if (before && before !== r.ptyId) disposeTerminal(before);
    adoptTerminal(r.ptyId, "chat", { sessionId });
    setChat(sessionId, { ptyId: r.ptyId, opening: false, failed: null, startedAt: Date.now() });
  } catch (e) {
    setChat(sessionId, { opening: false, failed: terminalStartRefusal("spawn_failed", e instanceof Error ? e.message : String(e)) });
  }
}

/** Restart / Try Again: the PTY ends, the engine hears it, a fresh spec (a new hook token, `--resume`) starts it again. */
export async function restartChatPty(sessionId: string): Promise<void> {
  const pty = window.rg?.pty;
  const cur = chatPtyOf(sessionId);
  if (!pty || cur.opening) return;
  if (!cur.ptyId) return openChatPty(sessionId);
  setChat(sessionId, { opening: true, failed: null });
  try {
    const r = await pty.restart(cur.ptyId);
    if (!r.ok) {
      setChat(sessionId, { opening: false, failed: refusalText(r) });
      return;
    }
    if (r.ptyId !== cur.ptyId) {
      disposeTerminal(cur.ptyId);
      adoptTerminal(r.ptyId, "chat", { sessionId });
    } else {
      markRestarted(r.ptyId);
    }
    setChat(sessionId, { ptyId: r.ptyId, opening: false, failed: null, startedAt: Date.now() });
    focusTerminal(r.ptyId);
  } catch (e) {
    setChat(sessionId, { opening: false, failed: terminalStartRefusal("spawn_failed", e instanceof Error ? e.message : String(e)) });
  }
}

/** The live terminal chat's terminal takes the keyboard (a notification click, the chat shown again). */
export function focusLiveTerminal(): boolean {
  const id = liveTerminalChatId(useStore.getState().state);
  return id ? focusTerminal(chatPtyOf(id).ptyId ?? chatTerminalOf(id)) : false;
}

/** Whether the review panel / diff pane is collapsed on screen now (⌘⇧D toggles what the user sees). */
export function diffCollapsedNow(): boolean {
  const s = useStore.getState();
  const viewing = viewingOf(useViewedChat.getState().chat, s.state);
  return reviewPanelCollapsed(s.state, s.ui, s.selectedPath, shownChatIsTerminal(s.state, viewing?.id));
}

/**
 * §57.7 "Paste into the terminal" (an explicit click only): `text` goes into the live terminal chat's Claude Code as one
 * bracketed paste — never an Enter — and its terminal takes the keyboard. Returns why it could not (null: pasted).
 */
export function pasteIntoLiveTerminal(text: string): string | null {
  const s = useStore.getState();
  const live = liveTerminalChatId(s.state);
  const shown = live !== null && viewingOf(useViewedChat.getState().chat, s.state) === null;
  const ptyId = live ? (chatPtyOf(live).ptyId ?? chatTerminalOf(live)) : null;
  const why = pasteRefusal({ liveTerminalChat: shown, running: terminalStatus(ptyId).running, bracketed: acceptsPaste(ptyId) }, text);
  if (why !== null || !pasteIntoTerminal(ptyId, text)) return why ?? pasteRefusal({ liveTerminalChat: true, running: true, bracketed: false }, text);
  focusTerminal(ptyId);
  // From the PRs tab the terminal is not on screen yet: the keyboard goes to it once it is.
  setTimeout(() => focusTerminal(ptyId), 300);
  return null;
}

/** The paste with its toast — "Pasted … press Enter there", or why not. True when it was pasted. */
export function pasteWithToast(text: string): boolean {
  const why = pasteIntoLiveTerminal(text);
  showToast(why ?? pastedText());
  return why === null;
}

/**
 * A draft a flow hands to "the chat" (PR comments' Send to Claude, from this window or another): the composer of a chat,
 * or — the live chat being a terminal chat — a paste into its Claude Code (this click is the explicit one).
 */
export function draftToLiveChat(text: string): void {
  if (liveTerminalChatId(useStore.getState().state)) pasteWithToast(text);
  else insertIntoComposer(text);
}

/** Stop (Ctrl+.) in a terminal chat: Esc to its Claude Code, as pressing Esc in the TUI does. False: not a running terminal chat. */
export function stopLiveTerminal(): boolean {
  const ptyId = liveTerminalPty();
  if (!ptyId) return false;
  sendToTerminal(ptyId, "\x1b");
  return true;
}

/** The live terminal chat's PTY id when its Claude Code runs. */
export function liveTerminalPty(): string | null {
  const id = liveTerminalChatId(useStore.getState().state);
  const ptyId = id ? (chatPtyOf(id).ptyId ?? chatTerminalOf(id)) : null;
  return ptyId && terminalStatus(ptyId).running ? ptyId : null;
}

/**
 * What the app-wide sweep does with the chats' PTYs: `forget` the non-live chats whose terminal is gone — a refusal
 * (no PTY: it tries again once live), one main ended when its chat stopped being live or the project closed, one that
 * ended while not live (`ptyId`: dispose its terminal and let main forget it) — so the next time each is live a new PTY
 * starts; §57.10 one that still runs in the background (`runs`) stays, its terminal fed. `open`: the live terminal chat
 * that has no PTY, no start on its way and no refusal yet.
 */
export function sweepPlan(
  live: string | null,
  projectOpen: boolean,
  chats: Readonly<Record<string, ChatPty>>,
  runs: (ptyId: string) => boolean,
): { forget: { sessionId: string; ptyId: string | null }[]; open: string | null } {
  const forget: { sessionId: string; ptyId: string | null }[] = [];
  for (const [sessionId, c] of Object.entries(chats)) {
    if (sessionId === live || c.opening) continue;
    if (c.ptyId && runs(c.ptyId)) continue;
    forget.push({ sessionId, ptyId: c.ptyId });
  }
  const c = live ? chats[live] : undefined;
  const open = live && projectOpen && !c?.ptyId && !c?.opening && !c?.failed ? live : null;
  return { forget, open };
}

/**
 * App-wide (mounted once): opens the PTY when a terminal chat becomes the live chat, forgets the ones main ended when the
 * chat stopped being live (they reopen when it is live again) — a background one (§57.10) keeps its terminal, still
 * fed by main —, and posts a notification for each new wait in a TUI, live or in the background.
 */
export function useTerminalChatPty(): void {
  useEffect(() => {
    if (!window.rg?.pty) return;
    const notified = new Map<string, number>();
    let checking = false;
    const forget = (sessionId: string) =>
      useTerminalChats.setState((s) => {
        const next = { ...s.bySession };
        delete next[sessionId];
        return { bySession: next };
      });
    const check = () => {
      if (checking) return;
      checking = true;
      try {
        sweep();
      } finally {
        checking = false;
      }
    };
    const sweep = () => {
      const state = useStore.getState().state;
      const live = liveTerminalChatId(state);
      const plan = sweepPlan(live, state.project !== null && state.project !== undefined, useTerminalChats.getState().bySession, (ptyId) => hasTerminal(ptyId) && terminalStatus(ptyId).running);
      for (const { sessionId, ptyId } of plan.forget) {
        forget(sessionId);
        if (!ptyId) continue;
        disposeTerminal(ptyId);
        void window.rg.pty.kill(ptyId)?.catch(() => undefined); // main forgets an exited one too
      }
      if (plan.open) void openChatPty(plan.open);
      const attentions = terminalAttentions(state);
      for (const key of newWaitKeys(notified, attentions.keys(), Date.now())) {
        const a = attentions.get(key)!;
        const root = state.project?.root;
        const title = terminalAttentionTitle(a.headline, root ? lastComponent(root) : null);
        void window.rg.notify?.({ kind: a.kind, title, body: a.body, key, target: a.target, ...(a.answers ? { answers: a.answers } : {}) })?.catch(() => undefined);
      }
    };
    check();
    const offStore = useStore.subscribe((s, prev) => {
      if (s.state !== prev.state) check();
    });
    const offTerms = subscribeTerminals(check);
    return () => {
      offStore();
      offTerms();
    };
  }, []);
}
