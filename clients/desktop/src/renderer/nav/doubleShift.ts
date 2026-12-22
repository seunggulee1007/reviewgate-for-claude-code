/**
 * §65.9 on Windows — IntelliJ's Double Shift: Shift pressed and released twice within `DOUBLE_SHIFT_MS`, nothing else
 * pressed in between (typing a capital is Shift + a letter — never a tap) and each press shorter than that. A key while an
 * IME composes (Korean jamo with Shift: ㅃ ㅉ ㄸ ㄲ ㅆ) or a mouse button starts over. The window's listener leaves a
 * terminal's keys alone (NavViews.tsx); this is the counting only.
 */
export const DOUBLE_SHIFT_MS = 400;

export type ShiftKeyEvent = { key: string; repeat?: boolean; isComposing?: boolean; keyCode?: number };

export class DoubleShift {
  private downAt: number | null = null;
  private lastTap = Number.NEGATIVE_INFINITY;

  /** A key went down; nothing is decided on a press. */
  keydown(e: ShiftKeyEvent, now: number): void {
    if (e.key === "Shift" && !e.isComposing && e.keyCode !== 229) {
      if (!e.repeat) this.downAt = now;
      return;
    }
    this.reset();
  }

  /** A key came up; true when it completes a double Shift. */
  keyup(e: ShiftKeyEvent, now: number): boolean {
    if (e.key !== "Shift") return false;
    const tap = this.downAt !== null && now - this.downAt <= DOUBLE_SHIFT_MS && !e.isComposing;
    this.downAt = null;
    if (!tap) {
      this.lastTap = Number.NEGATIVE_INFINITY;
      return false;
    }
    if (now - this.lastTap <= DOUBLE_SHIFT_MS) {
      this.lastTap = Number.NEGATIVE_INFINITY;
      return true;
    }
    this.lastTap = now;
    return false;
  }

  /** Another key, a click, the window losing focus: start over. */
  reset(): void {
    this.downAt = null;
    this.lastTap = Number.NEGATIVE_INFINITY;
  }
}
