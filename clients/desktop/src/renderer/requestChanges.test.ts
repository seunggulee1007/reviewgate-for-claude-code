import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "./i18n";
import { canRequestFromKey, requestChangesButton } from "./requestChanges";

// Flow sweep 3.1: Request changes from the typed text alone — diff notes are optional (`gate.canRequestChangesWithText`).

const gate = (canRequestChanges: boolean, canRequestChangesWithText?: boolean) => ({ canRequestChanges, canRequestChangesWithText });

describe("requestChangesButton (flow sweep 3.1)", () => {
  beforeAll(() => initI18n("en", "win32"));
  afterAll(() => initI18n("en", "darwin"));

  it("typed text alone turns it on when the engine takes a text-only request; the label has no (0)", () => {
    const b = requestChangesButton(gate(false, true), { notes: 0, text: "use a constant", reason: null });
    expect(b.enabled).toBe(true);
    expect(b.label).toBe("Request changes");
    expect(b.title).toContain("what you typed");
  });

  it("no text and no note: off, and the tooltip says what to do", () => {
    const b = requestChangesButton(gate(false, true), { notes: 0, text: "   ", reason: null });
    expect(b.enabled).toBe(false);
    expect(b.title).toBe("Type what Claude should change, or add a note in the diff");
  });

  it("notes: as before — the engine's canRequestChanges, the count in the label", () => {
    expect(requestChangesButton(gate(true, true), { notes: 2, text: "", reason: null })).toMatchObject({ enabled: true, label: "Request changes (2)" });
    expect(requestChangesButton(gate(false, false), { notes: 2, text: "x", reason: "Claude is working…" })).toMatchObject({ enabled: false, title: "Claude is working…" });
  });

  it("an engine before the sweep (no canRequestChangesWithText): text alone stays off, with a reason", () => {
    const b = requestChangesButton(gate(false), { notes: 0, text: "fix it", reason: null });
    expect(b.enabled).toBe(false);
    expect(b.title.length).toBeGreaterThan(0);
  });

  it("Ctrl+Shift+C requests exactly when the button is on", () => {
    expect(canRequestFromKey(gate(false, true), { notes: 0, text: "fix it" })).toBe(true);
    expect(canRequestFromKey(gate(false, true), { notes: 0, text: "" })).toBe(false);
    expect(canRequestFromKey(gate(true, false), { notes: 1, text: "" })).toBe(true);
  });
});
