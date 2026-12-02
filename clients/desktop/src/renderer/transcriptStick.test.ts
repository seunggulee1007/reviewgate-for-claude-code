import { describe, expect, it } from "vitest";
import type { ChatItem } from "./store";
import { lastUserRowId, shouldRestick } from "./transcriptStick";

const rows: ChatItem[] = [
  { kind: "user", id: 1, text: "first" },
  { kind: "assistant", id: 2, text: "ok", streaming: false },
  { kind: "user", id: 3, text: "steer", steered: true },
  { kind: "turnEnd", id: 4, summary: "" },
];

const base = { prevUserId: 3, userId: 3, wasRunning: false, running: false, releasedByFocus: false };

describe("transcript re-stick (sweep 2 a.1)", () => {
  it("finds the last row the user sent", () => {
    expect(lastUserRowId(rows)).toBe(3);
    expect(lastUserRowId([])).toBe(0);
    expect(lastUserRowId(rows.slice(1, 2))).toBe(0);
  });
  it("follows again when the user sends a message, wherever the view was", () => {
    expect(shouldRestick({ ...base, userId: 5 })).toBe(true);
    expect(shouldRestick({ ...base, prevUserId: 0, userId: 1 })).toBe(true);
    expect(shouldRestick(base)).toBe(false);
  });
  it("follows a new turn only when diff → cause took the view away from the bottom", () => {
    expect(shouldRestick({ ...base, running: true, releasedByFocus: true })).toBe(true);
    expect(shouldRestick({ ...base, running: true })).toBe(false);
    expect(shouldRestick({ ...base, wasRunning: true, running: true, releasedByFocus: true })).toBe(false);
  });
});
