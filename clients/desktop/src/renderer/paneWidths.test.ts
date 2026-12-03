import { describe, expect, it } from "vitest";
import { draggedWidth } from "./paneWidths";

describe("a divider's drag (from the press)", () => {
  it("moves the pane by the pointer's travel: a left pane grows rightwards, a right pane leftwards", () => {
    expect(draggedWidth(300, 40, 1, { min: 240, max: 460 })).toBe(340);
    expect(draggedWidth(400, 40, -1, { min: 280, max: 700 })).toBe(360);
    expect(draggedWidth(400, -40.4, -1, { min: 280, max: 700 })).toBe(440);
  });

  it("stops at the floor and the cap, and follows the pointer again as soon as it is back between them", () => {
    const b = { min: 280, max: 600 };
    expect(draggedWidth(400, 500, -1, b)).toBe(280); // far past the floor
    expect(draggedWidth(400, -500, -1, b)).toBe(600); // far past the cap
    // back from past the cap to 60 px left of the press: 60 px wider than at the press — nothing of the overshoot is kept
    expect(draggedWidth(400, -60, -1, b)).toBe(460);
  });

  it("starts from the width shown, so a remembered width the window squeezed has no dead zone", () => {
    // remembered 684, shown 520: 30 px to the right narrows the chat at once
    expect(draggedWidth(520, 30, -1, { min: 280, max: 684 })).toBe(490);
  });

  it("keeps the floor when the cap is below it (a window too narrow for both panes)", () => {
    expect(draggedWidth(300, -100, -1, { min: 280, max: 250 })).toBe(280);
    expect(draggedWidth(300, 100, -1, { min: 280, max: 250 })).toBe(280);
  });
});
