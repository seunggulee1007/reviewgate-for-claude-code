// §57.14: when a terminal chat's staged Request changes reaches Claude — the Mac's TerminalRequestDeliveryTests, in the
// desktop's words (Enter instead of Return off the Mac).
import { describe, expect, it } from "vitest";
import type { ReviewState, TerminalRequestQueued, TerminalSessionState } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import {
  canRequestChangesNow,
  deliveryHelp,
  deliveryOf,
  deliveryText,
  isStagedNote,
  offersPaste,
  pastePromptHelp,
  REQUEST_CHANGES_PROMPT,
  terminalRequestDelivery,
  terminalTurnTakesRequest,
} from "./terminalRequestDelivery";

const info = (over: Partial<TerminalSessionState> = {}): TerminalSessionState => ({ running: true, hooksSeen: true, promptId: "p1", waiting: null, interruptSuspected: false, ...over });
const queued = (over: Partial<TerminalRequestQueued> = {}): TerminalRequestQueued => ({ via: "stop", noteIds: null, extra: null, at: "2026-01-01T00:00:00Z", ...over });

function state(o: { kind?: "terminal" | "chat"; terminal?: TerminalSessionState | null; phase?: string; canRequest?: boolean; notes?: { id: string; sent?: unknown }[]; collectError?: string | null } = {}): ReviewState {
  return {
    gate: { phase: o.phase ?? "reviewing", canRequestChanges: o.canRequest ?? false, collectError: o.collectError ?? null },
    reviewNotes: (o.notes ?? []).map((n) => ({ path: "a", line: 1, side: "new", excerpt: "", body: "x", ...n })),
    session: { terminal: o.terminal === undefined ? info() : o.terminal },
    sessions: { currentId: "c1", list: [{ id: "c1", title: "t", kind: o.kind ?? "terminal" }] },
  } as unknown as ReviewState;
}

describe("TerminalRequestDelivery (§57.14)", () => {
  it("of: next prompt, after the answer, stalled, at the turn's end", () => {
    expect(deliveryOf(queued({ via: "next_prompt" }), info({ waiting: { kind: "question", message: "", since: "x" } }), true)).toBe("nextPrompt");
    expect(deliveryOf(queued(), info({ waiting: { kind: "permission", message: "Bash", since: "x" }, interruptSuspected: true }), true)).toBe("afterAnswer");
    expect(deliveryOf(queued(), info({ interruptSuspected: true }), false)).toBe("stalled");
    expect(deliveryOf(queued(), info(), true)).toBe("stalled");
    expect(deliveryOf(queued(), info(), false)).toBe("atTurnEnd");
    expect(offersPaste("nextPrompt") && offersPaste("stalled")).toBe(true);
    expect(offersPaste("atTurnEnd") || offersPaste("afterAnswer")).toBe(false);
  });

  it("the words: English keys the Mac's ko strings translate; Enter off the Mac, Return on it", () => {
    initI18n("ko", "win32");
    expect(deliveryText("atTurnEnd")).toBe("변경 요청을 담았어요 — Claude의 지금 턴이 끝나면 전달돼요");
    expect(deliveryText("afterAnswer")).toBe("변경 요청을 담았어요 — Claude Code가 터미널에서 답을 기다려요. 답한 뒤 턴이 끝나면 전달돼요");
    expect(deliveryText("stalled")).toBe("변경 요청을 담았어요 — Claude Code가 멈춘 것 같아요. 터미널에 아무 메시지나 보내면 함께 전달돼요");
    expect(deliveryText("nextPrompt")).toBe("변경 요청을 담았어요 — 다음 메시지와 함께 전달돼요. 터미널에 아무거나 입력하세요");
    const ko = (["atTurnEnd", "afterAnswer", "stalled", "nextPrompt"] as const).map(deliveryHelp);
    expect(deliveryHelp("nextPrompt")).toBe("터미널에서 보내는 다음 프롬프트와 함께 메모가 전달돼요 — 직접 입력하거나, 붙여넣기 후 터미널에서 Enter를 누르세요.");
    expect(pastePromptHelp()).toBe(`Claude Code 입력창에 “${REQUEST_CHANGES_PROMPT}”를 붙여넣어요 — 거기서 Enter를 눌러 보내거나 직접 프롬프트를 입력하세요`);
    initI18n("en", "win32");
    // Every tooltip has its Korean words (none falls back to the English key).
    (["atTurnEnd", "afterAnswer", "stalled", "nextPrompt"] as const).forEach((d, i) => expect(ko[i]).not.toBe(deliveryHelp(d)));
    initI18n("en", "darwin");
    expect(deliveryHelp("nextPrompt")).toMatch(/press Return there\.$/);
    expect(pastePromptHelp()).toMatch(/press Return there/);
    initI18n("en", "win32");
    expect(deliveryHelp("nextPrompt")).toMatch(/press Enter there\.$/);
  });

  it("the live terminal chat's staged request, its notes, and when a running turn takes one", () => {
    const notes = [{ id: "n1" }, { id: "n2" }, { id: "n3", sent: { turn: 1 } }];
    const staged = state({ terminal: info({ requestQueued: queued({ via: "next_prompt" }) }), notes });
    expect(terminalRequestDelivery(staged, false, false)).toBe("nextPrompt");
    expect(terminalRequestDelivery(staged, true, false)).toBeNull(); // another chat shown read-only
    expect(terminalRequestDelivery(state({ notes }), false, false)).toBeNull(); // nothing staged
    expect(terminalRequestDelivery(state({ kind: "chat", terminal: info({ requestQueued: queued() }) }), false, false)).toBeNull();
    // All unsent notes when it names none; the named ones otherwise.
    expect(["n1", "n2", "n3"].map((id) => isStagedNote(staged, false, id))).toEqual([true, true, false]);
    const named = state({ terminal: info({ requestQueued: queued({ noteIds: ["n2"] }) }), notes });
    expect(["n1", "n2"].map((id) => isStagedNote(named, false, id))).toEqual([false, true]);
    expect(isStagedNote(named, true, "n2")).toBe(false);
    // A running turn of the live terminal chat takes the notes at its Stop.
    const working = state({ phase: "running", notes });
    expect(terminalTurnTakesRequest(working, false)).toBe(true);
    expect(canRequestChangesNow(working, false)).toBe(true);
    expect(terminalTurnTakesRequest(working, true)).toBe(false);
    expect(terminalTurnTakesRequest(state({ phase: "running", notes, terminal: info({ running: false }) }), false)).toBe(false);
    expect(terminalTurnTakesRequest(state({ phase: "running", notes: [{ id: "n3", sent: { turn: 1 } }] }), false)).toBe(false);
    expect(terminalTurnTakesRequest(state({ phase: "running", notes, collectError: "boom" }), false)).toBe(false);
    expect(terminalTurnTakesRequest(state({ kind: "chat", phase: "running", notes }), false)).toBe(false);
    expect(canRequestChangesNow(state({ canRequest: true }), false)).toBe(true);
  });
});
