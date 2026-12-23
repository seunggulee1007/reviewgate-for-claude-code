/** §58.1 continue-states: the Changes list's primary follows the review — the Mac's ContinueStatesTests. */
import { beforeAll, describe, expect, it } from "vitest";
import type { ChangedFileState, ReviewState, TerminalSessionState } from "@reviewgate/engine";
import type { ContinueChat } from "./acceptAllContinue";
import { runTerminalAcceptContinue, terminalContinueBlocker } from "./terminalAcceptContinue";

// The module reads the store (the send's reasons), which needs a window to load.
let mod: typeof import("./acceptAllContinue");
beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {},
  };
  mod = await import("./acceptAllContinue");
});

const term = (over: Partial<TerminalSessionState> = {}): TerminalSessionState => ({
  running: true,
  hooksSeen: true,
  promptId: null,
  waiting: null,
  interruptSuspected: false,
  ...over,
});
const f = (path: string, s: ChangedFileState["state"]) => ({ path, state: s }) as ChangedFileState;

function state(over: {
  phase?: string; canSend?: boolean; blocked?: string | null; files?: ChangedFileState[]; untold?: { accepted: number; rejected: number } | null;
  summary?: string | null; notes?: { sent?: unknown }[]; canRequest?: boolean; terminal?: TerminalSessionState; reviewFirst?: { mode: string; waiting: number } | null;
  question?: string | null;
} = {}): ReviewState {
  const files = over.files ?? [];
  return {
    gate: {
      phase: over.phase ?? "reviewing",
      canSend: over.canSend ?? true,
      canRequestChanges: over.canRequest ?? true,
      blockedReason: over.blocked ?? null,
      pendingCount: files.filter((x) => x.state === "pending").length,
      changesRequestedCount: files.filter((x) => x.state === "changesRequested").length,
      untoldDecisions: over.untold ?? null,
      lastReviewSummary: over.summary ?? (over.untold ? "[Review gate] …" : null),
      reviewFirst: over.reviewFirst ?? null,
    },
    changedFiles: files,
    reviewNotes: over.notes ?? [],
    session: { terminal: over.terminal ?? term(), lastReplyQuestion: over.question ?? null },
  } as unknown as ReviewState;
}

const chat: ContinueChat = { viewing: false, terminal: null };
const terminal: ContinueChat = { viewing: false, terminal: { ptyId: "p1", shown: true, running: true, bracketed: true } };

describe("the review's Continue (§58.1)", () => {
  it("the decision table", () => {
    const p = (pending: number, unsentNotes: number, decided: boolean, untold: boolean) => mod.continuePrimaryOf({ pending, unsentNotes, decided, untold });
    expect(p(3, 0, false, false)).toEqual({ kind: "acceptAll", pending: 3 });
    expect(p(2, 0, true, false)).toEqual({ kind: "acceptRest", pending: 2 });
    expect(p(2, 0, false, true)).toEqual({ kind: "acceptRest", pending: 2 });
    expect(p(0, 0, true, true)).toEqual({ kind: "continue" });
    expect(p(0, 0, false, true)).toEqual({ kind: "continue" });
    expect(p(2, 1, true, true)).toEqual({ kind: "requestChanges", notes: 1 });
    expect(p(0, 2, false, false)).toEqual({ kind: "requestChanges", notes: 2 });
    expect(p(0, 0, true, false)).toBeNull();
    expect(p(0, 0, false, false)).toBeNull();
  });

  it("a chat follows the review, with titles", () => {
    const primary = (s: ReviewState) => mod.continuePrimary(s);
    expect(primary(state({ files: [f("a", "pending"), f("b", "pending")] }))).toEqual({ kind: "acceptAll", pending: 2 });
    expect(mod.continuePrimaryTitle({ kind: "acceptAll", pending: 2 })).toBe("Accept All & Continue");
    expect(primary(state({ files: [f("a", "accepted"), f("b", "pending")], untold: { accepted: 1, rejected: 0 } }))).toEqual({ kind: "acceptRest", pending: 1 });
    expect(mod.continuePrimaryTitle({ kind: "acceptRest", pending: 1 })).toBe("Accept 1 More & Continue");
    // A rejected file left the list; the summary still says something was decided.
    expect(primary(state({ files: [f("b", "pending")], untold: { accepted: 0, rejected: 1 } }))).toEqual({ kind: "acceptRest", pending: 1 });
    const all = state({ files: [f("a", "accepted")], untold: { accepted: 1, rejected: 1 } });
    expect(primary(all)).toEqual({ kind: "continue" });
    expect(mod.continuePrimaryTitle({ kind: "continue" })).toBe("Continue");
    expect(mod.continuePrimaryBlocker(all, chat)).toBeNull();
    // Sweep2 a.8: says it is optional and that the decisions go with the next message anyway.
    expect(mod.continuePrimaryHelp(all, chat, false)).toMatch(/^Optional: .*accepted 1, rejected 1.*next message/);
    // Told already: nothing.
    expect(primary(state({ files: [f("a", "accepted")] }))).toBeNull();
    // An older engine: its summary text.
    expect(primary(state({ summary: "[Review gate] Rejected (reverted on disk, do not redo unless asked): b." }))).toEqual({ kind: "continue" });
    // Notes to send.
    const noted = state({ files: [f("a", "pending")], notes: [{}, {}, { sent: { at: "x", turn: 1 } }] });
    expect(primary(noted)).toEqual({ kind: "requestChanges", notes: 2 });
    expect(mod.continuePrimaryTitle({ kind: "requestChanges", notes: 2 })).toBe("Request changes (2)");
    expect(mod.continuePrimaryBlocker(noted, chat)).toBeNull();
  });

  it("off with the reason", () => {
    const working = state({ phase: "running", canSend: false, blocked: "running", untold: { accepted: 1, rejected: 0 } });
    expect(mod.continuePrimaryBlocker(working, chat)).toMatch(/working/);
    expect(mod.continuePrimaryBlocker(state({ untold: { accepted: 1, rejected: 0 } }), { viewing: true, terminal: null })).toMatch(/running chat/);
    expect(mod.continuePrimaryBlocker(state({ files: [f("a", "pending")], notes: [{}], canRequest: false, canSend: false, blocked: "running" }), chat)).toMatch(/working/);
    expect(mod.continuePrimaryBlocker(state({ files: [f("a", "pending"), f("c", "changesRequested")], untold: { accepted: 1, rejected: 0 } }), chat)).toMatch(/change request/);
  });

  it("a terminal chat continues only at its prompt", () => {
    const told = { accepted: 1, rejected: 1 };
    expect(mod.continuePrimaryBlocker(state({ untold: told }), terminal)).toBeNull();
    expect(mod.continuePrimaryHelp(state({ untold: told }), terminal, false)).toMatch(/^Optional: types “Continue\.” into Claude Code with Enter, with your decisions \(accepted 1, rejected 1\)/);
    expect(mod.continuePrimaryBlocker(state({ untold: told, terminal: term({ promptId: "p1" }) }), terminal)).toMatch(/still working/);
    expect(mod.continuePrimaryBlocker(state({ untold: told, terminal: term({ waiting: { kind: "permission", message: "Bash", since: "x" } }) }), terminal)).toMatch(/waits for you/);
    expect(mod.continuePrimaryBlocker(state({ untold: told }), { viewing: false, terminal: { ptyId: "", shown: true, running: false, bracketed: false } })).toMatch(/not running/);
    // §57.14: notes to send in a terminal chat — on between turns (staged for the next prompt) and while its turn runs
    // (staged for that turn's Stop; the gate's own canRequestChanges is false then); a chat's running turn takes none.
    expect(mod.continuePrimaryBlocker(state({ files: [f("a", "pending")], notes: [{}] }), terminal)).toBeNull();
    const live = { sessions: { currentId: "c1", list: [{ id: "c1", title: "t", kind: "terminal" }] } };
    const working = { ...state({ phase: "running", canRequest: false, canSend: false, blocked: "running", files: [f("a", "pending")], notes: [{}] }), ...live } as ReviewState;
    expect(mod.continuePrimaryBlocker(working, terminal)).toBeNull();
    expect(mod.continuePrimaryBlocker(working, chat)).toMatch(/working/);
    // Its Claude Code not running: nothing can take the notes.
    expect(mod.continuePrimaryBlocker({ ...working, session: { ...working.session, terminal: term({ running: false }) } }, terminal)).toMatch(/working/);
    // The idle rule needs no pending file.
    expect(terminalContinueBlocker(state({ untold: told }), { shown: true, running: true, bracketed: true })).toBeNull();
  });

  it("⋯ Continue, Leave the Rest Pending", () => {
    expect(mod.continueLeavingRestBlocker(state({ untold: { accepted: 1, rejected: 0 } }), chat)).toMatch(/No file waits/);
    const some = state({ files: [f("a", "accepted"), f("b", "pending")], untold: { accepted: 1, rejected: 0 } });
    expect(mod.continueLeavingRestBlocker(some, chat)).toBeNull();
    expect(mod.continueLeavingRestHelp(some, chat)).toMatch(/without deciding the 1 pending/);
    expect(mod.continueLeavingRestBlocker(state({ files: [f("b", "pending")], reviewFirst: { mode: "prompts", waiting: 1 } }), chat)).toMatch(/holds new messages/);
    expect(mod.continueLeavingRestBlocker(state({ files: [f("b", "pending")], reviewFirst: { mode: "edits", waiting: 1 } }), chat)).toBeNull();
    expect(mod.continueLeavingRestBlocker(state({ files: [f("b", "pending")], phase: "running", canSend: false, blocked: "running" }), chat)).toMatch(/working/);
    expect(mod.continueLeavingRestBlocker(state({ files: [f("b", "pending")], terminal: term({ promptId: "p1" }) }), terminal)).toMatch(/still working/);
    expect(mod.continueLeavingRestBlocker(state({ files: [f("b", "pending")] }), terminal)).toBeNull();
  });

  it("a terminal Continue with nothing to accept only pastes and presses Enter", async () => {
    const order: string[] = [];
    const why = await runTerminalAcceptContinue({
      paste: (text) => (order.push(`paste:${text}`), true),
      enter: () => order.push("enter"),
      refusal: () => "refused",
      wait: async () => undefined,
    });
    expect(why).toBeNull();
    expect(order).toEqual(["paste:Continue.", "enter"]);
  });
});

describe("§58.1 Claude asked something: the primary answers, ⋯ keeps Continue", () => {
  const q = "A 묶음으로 묶어서 진행해도 될까요?";

  it("the continuing kinds carry the question and read Reply; the change request stays", () => {
    const p = (pending: number, unsentNotes: number, decided: boolean, untold: boolean) => mod.continuePrimaryOf({ pending, unsentNotes, decided, untold, question: q });
    expect(p(3, 0, false, false)).toEqual({ kind: "acceptAll", pending: 3, question: q });
    expect(p(2, 0, true, false)).toEqual({ kind: "acceptRest", pending: 2, question: q });
    expect(p(0, 0, true, true)).toEqual({ kind: "continue", question: q });
    expect(p(0, 2, false, false)).toEqual({ kind: "requestChanges", notes: 2 });
    expect(p(0, 0, true, false)).toBeNull();
    expect(mod.continuePrimaryTitle({ kind: "acceptAll", pending: 3, question: q })).toBe("Accept All & Reply");
    expect(mod.continuePrimaryTitle({ kind: "acceptRest", pending: 2, question: q })).toBe("Accept 2 More & Reply");
    expect(mod.continuePrimaryTitle({ kind: "continue", question: q })).toBe("Reply to Claude");
    expect(mod.questionOf({ kind: "requestChanges", notes: 1 })).toBeUndefined();
  });

  it("from the state: on while Claude could not take a message, quotes the question, and ⋯ offers Continue Anyway", () => {
    const asked = state({ files: [f("a", "pending"), f("b", "pending")], question: q });
    expect(mod.continuePrimary(asked)).toEqual({ kind: "acceptAll", pending: 2, question: q });
    expect(mod.continuePrimary(asked, null)).toEqual({ kind: "acceptAll", pending: 2 });
    expect(mod.continuePrimaryBlocker(asked, chat)).toBeNull();
    expect(mod.continuePrimaryHelp(asked, chat, false)).toBe(`Claude asked: “${q}” Accepts the 2 pending file(s), then type your answer`);
    expect(mod.continuePrimaryHelp(asked, terminal, false)).toMatch(/then type your answer in the terminal$/);
    expect(mod.continuePrimaryBlocker(asked, { viewing: true, terminal: null })).toMatch(/running chat/);
    // Accepting locked (a collection in flight): the reason.
    expect(mod.continuePrimaryBlocker(state({ files: [f("a", "pending")], question: q, phase: "collecting" }), chat)).not.toBeNull();
    // A terminal not at its prompt does not hold the answer back: nothing is typed.
    expect(mod.continuePrimaryBlocker(state({ untold: { accepted: 1, rejected: 0 }, question: q, terminal: term({ promptId: "p1" }) }), terminal)).toBeNull();
    const told = state({ untold: { accepted: 1, rejected: 0 }, question: q });
    expect(mod.continuePrimaryHelp(told, chat, false)).toBe(`Claude asked: “${q}” Type your answer`);
    const anyway = mod.continueAnywayItem(asked, chat, false)!;
    expect(anyway.primary).toEqual({ kind: "acceptAll", pending: 2 });
    expect(anyway.blocked).toBeNull();
    expect(anyway.help).toMatch(/tells Claude to continue/);
    expect(mod.continueAnywayItem(state({ files: [f("a", "pending")] }), chat, false)).toBeNull();
    // Continue, Leave the Rest Pending would send "Continue." too: off while the question waits.
    expect(mod.continueLeavingRestBlocker(asked, chat)).toMatch(/asked a question/);
    expect(mod.continueLeavingRestBlocker(asked, terminal)).toMatch(/asked a question/);
  });
});

describe("§58.1 Continue's caption and the accepted group's count", () => {
  it("says what Continue tells Claude, and never counts fewer accepted files than the group lists", async () => {
    const { continueCaption } = await import("./acceptAllContinue");
    const { acceptedGroupCount } = await import("./sinceAccepted");
    expect(continueCaption({ untoldDecisions: undefined } as never)).toBeNull();
    expect(continueCaption({ untoldDecisions: { accepted: 0, rejected: 0 } } as never)).toBeNull();
    expect(continueCaption({ untoldDecisions: { accepted: 1, rejected: 2 } } as never)).toMatch(/1.*2/);
    expect(acceptedGroupCount({ reviewSummary: { acceptedUncommitted: 0 } } as never, 2)).toBe(2);
  });
});
