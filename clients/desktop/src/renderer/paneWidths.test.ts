import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { chatWidthBounds, draggedWidth, flowWidth, sidebarWidthBounds } from "./paneWidths";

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

describe("the chat divider's range (the panes row as laid out)", () => {
  it("at 1000 × 637 (984 px page, the file list at 300): 280 … 386 — not the old 360 … 360 that locked the divider", () => {
    // row 683 = 984 − 300 − the file list's divider; the chat divider takes 1 px; the diff pane's floor is 30vw = 295.2
    expect(chatWidthBounds({ row: 683, others: 1, diffFloor: 295.2, chatFloor: 280 })).toEqual({ min: 280, max: 386 });
  });

  it("at 1400 × 900: down to 280 too (the floor no longer grows to 360 with the window), up to the diff pane's 415.2", () => {
    expect(chatWidthBounds({ row: 1083, others: 1, diffFloor: 415.2, chatFloor: 280 })).toEqual({ min: 280, max: 666 });
  });

  it("counts what else the row holds (the side panel) and never caps below the floor", () => {
    expect(chatWidthBounds({ row: 1083, others: 1 + 320, diffFloor: 415.2, chatFloor: 280 })).toEqual({ min: 280, max: 346 });
    expect(chatWidthBounds({ row: 500, others: 1, diffFloor: 295.2, chatFloor: 280 })).toEqual({ min: 280, max: 280 });
  });

  it("measures a box with its margins, and nothing for one out of the flow", () => {
    expect(flowWidth({ width: 5, marginLeft: -2, marginRight: -2, position: "static", display: "block" })).toBe(1);
    expect(flowWidth({ width: 900, marginLeft: 0, marginRight: 0, position: "absolute", display: "flex" })).toBe(0);
    expect(flowWidth({ width: 0, marginLeft: 0, marginRight: 0, position: "static", display: "none" })).toBe(0);
  });

  it("the file list stops where the panes keep their floors — at 1000 × 637 not 460 (that cut the chat 53 px at the window's edge)", () => {
    // row 683 with the list at 300; the row's floor: diff 295.2 + divider 1 + chat 280
    expect(sidebarWidthBounds({ start: 300, row: 683, rowFloor: 576.2 })).toEqual({ min: 240, max: 406 });
    // 1400 × 900: room enough for its own 460
    expect(sidebarWidthBounds({ start: 300, row: 1083, rowFloor: 696.2 })).toEqual({ min: 240, max: 460 });
  });

  it("a row already under its floor caps the file list at the width shown (narrowing only, no jump)", () => {
    expect(sidebarWidthBounds({ start: 460, row: 523, rowFloor: 576.2 })).toEqual({ min: 240, max: 460 });
    expect(sidebarWidthBounds({ start: 380, row: 523, rowFloor: 576.2 })).toEqual({ min: 240, max: 380 });
  });

  it("is styles.css's floor: .pane.chat's min-width is 280 px on every window size", () => {
    const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.pane\.chat \{ flex: 1; min-width: 280px; \}/);
  });
});
