// §65.9 on Windows — Double Shift: two clean Shift taps within 400 ms; typing, composing and clicks never count.
import { describe, expect, it } from "vitest";
import { DOUBLE_SHIFT_MS, DoubleShift } from "./doubleShift";

const SHIFT = { key: "Shift" };
/** Taps Shift at `at` (down, up 50 ms later); the keyup's answer. */
const tap = (d: DoubleShift, at: number, over: Partial<{ isComposing: boolean; keyCode: number }> = {}) => {
  d.keydown({ ...SHIFT, ...over }, at);
  return d.keyup({ ...SHIFT, ...over }, at + 50);
};

describe("DoubleShift (§65.9)", () => {
  it("two quick taps open it, once; a third starts a new pair", () => {
    const d = new DoubleShift();
    expect(tap(d, 0)).toBe(false);
    expect(tap(d, 200)).toBe(true);
    expect(tap(d, 400)).toBe(false);
    expect(tap(d, 600)).toBe(true);
  });

  it("taps too far apart, or a Shift held long, are not a double Shift", () => {
    const d = new DoubleShift();
    expect(tap(d, 0)).toBe(false);
    expect(tap(d, 50 + DOUBLE_SHIFT_MS + 10)).toBe(false);
    const held = new DoubleShift();
    expect(tap(held, 0)).toBe(false);
    held.keydown(SHIFT, 100);
    held.keydown({ ...SHIFT, repeat: true }, 300);
    expect(held.keyup(SHIFT, 100 + DOUBLE_SHIFT_MS + 1)).toBe(false);
  });

  it("typing between the taps (a capital: Shift + a letter) never counts", () => {
    const d = new DoubleShift();
    expect(tap(d, 0)).toBe(false);
    d.keydown(SHIFT, 100);
    d.keydown({ key: "A" }, 120);
    d.keyup({ key: "A" }, 140);
    expect(d.keyup(SHIFT, 150)).toBe(false);
    expect(tap(d, 200)).toBe(false);
  });

  it("an IME composing (Korean Shift jamo) or a click starts over", () => {
    const d = new DoubleShift();
    expect(tap(d, 0)).toBe(false);
    expect(tap(d, 100, { isComposing: true })).toBe(false);
    expect(tap(d, 200, { keyCode: 229 })).toBe(false);
    expect(tap(d, 300)).toBe(false);
    d.reset();
    expect(tap(d, 400)).toBe(false);
    expect(tap(d, 500)).toBe(true);
  });
});
