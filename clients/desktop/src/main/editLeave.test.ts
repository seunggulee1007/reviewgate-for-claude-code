// §83.7 — closing a window, quitting and an update's restart ask about unsaved text in the file editor.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACK_MS, EditLeaves, type EditingPage } from "./editLeave";

const page = (id: number, unsaved: string | null) => {
  const sent: unknown[][] = [];
  const p: EditingPage & { sent: unknown[][]; front: ReturnType<typeof vi.fn> } = { id, unsaved, sent, send: (...a) => void sent.push(a), front: vi.fn() };
  return p;
};
const askedId = (p: { sent: unknown[][] }) => p.sent.at(-1)![1];
const settled = async (p: Promise<boolean>) => {
  let v: boolean | "open" = "open";
  void p.then((x) => (v = x));
  await vi.advanceTimersByTimeAsync(0);
  return v;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("unsaved text when windows close (§83.7)", () => {
  it("asks no page without unsaved text", async () => {
    const a = page(1, null);
    expect(await new EditLeaves(async () => false).leave([a], true)).toBe(true);
    expect(a.sent).toEqual([]);
  });

  it("asks one window after the other, in front, and stops at the first Cancel", async () => {
    const leaves = new EditLeaves(async () => true);
    const [a, b, c] = [page(1, "a.ts"), page(2, "b.ts"), page(3, "c.ts")];
    const all = leaves.leave([a, b, c], true);
    expect(a.sent).toEqual([["rg:leaveEdit", askedId(a), true]]);
    expect(a.front).toHaveBeenCalled();
    expect(b.sent).toEqual([]);
    leaves.answered(1, askedId(a), true);
    await vi.advanceTimersByTimeAsync(0);
    leaves.answered(2, askedId(b), false);
    expect(await all).toBe(false);
    expect(c.sent).toEqual([]);
  });

  it("waits as long as the user needs once the page heard it; only that page can answer", async () => {
    const fallback = vi.fn(async () => true);
    const leaves = new EditLeaves(fallback);
    const a = page(1, "a.ts");
    const r = leaves.leave([a], true);
    leaves.heard(1, askedId(a));
    await vi.advanceTimersByTimeAsync(ACK_MS * 100);
    expect(fallback).not.toHaveBeenCalled();
    leaves.answered(2, askedId(a), true);
    expect(await settled(r)).toBe("open");
    leaves.answered(1, askedId(a), "yes"); // anything but true keeps the window
    expect(await settled(r)).toBe(false);
  });

  it("asks by itself when the page does not answer", async () => {
    const fallback = vi.fn(async () => false);
    const a = page(1, "a.ts");
    const r = new EditLeaves(fallback).leave([a], true);
    await vi.advanceTimersByTimeAsync(ACK_MS);
    expect(fallback).toHaveBeenCalledWith(a);
    expect(await settled(r)).toBe(false);
  });

  it("goes on when the page is gone", async () => {
    const leaves = new EditLeaves(async () => false);
    const a = page(1, "a.ts");
    const r = leaves.leave([a], true);
    leaves.heard(1, askedId(a));
    leaves.gone(1);
    expect(await settled(r)).toBe(true);
  });
});
