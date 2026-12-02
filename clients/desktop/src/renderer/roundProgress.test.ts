import { describe, expect, it } from "vitest";
import { roundProgress } from "./reviewRound";

// Sweep2 a.4: after one accept and one reject of three files the line says "2 of 3 decided", never "0 decided".
describe("roundProgress", () => {
  it("counts the whole round from the engine (a rejected file left the list but was decided)", () => {
    expect(roundProgress({ roundFiles: 3, roundDecided: 2 }, [{ state: "accepted" }, { state: "pending" }])).toEqual({ files: 3, decided: 2 });
  });

  it("falls back to the list for an older engine", () => {
    expect(roundProgress({}, [{ state: "accepted" }, { state: "pending" }, { state: "changesRequested" }])).toEqual({ files: 3, decided: 2 });
    expect(roundProgress(undefined, [])).toEqual({ files: 0, decided: 0 });
  });
});
