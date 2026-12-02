import { describe, expect, it } from "vitest";
import { EMPTY_QUEUE, queueAtTurnEnd } from "./sendQueue";

const item = { id: 1, text: "then switch to euros" };

// Sweep2 c.2: the queue paused by the user's Stop goes on once a later turn (the user's next message) ends normally.
describe("the queue at a turn's end", () => {
  it("pauses at the user's Stop, and goes on after the next turn that ends normally", () => {
    expect(queueAtTurnEnd({ ...EMPTY_QUEUE, items: [item] }, "interrupted")).toEqual({ stops: "interrupted", resumes: false });
    const afterStop = { ...EMPTY_QUEUE, items: [item], paused: "Stopped — the next message waits", afterStop: true };
    expect(queueAtTurnEnd(afterStop, "success")).toEqual({ stops: null, resumes: true });
    // Stopped again, or an error: it keeps waiting.
    expect(queueAtTurnEnd(afterStop, "interrupted")).toEqual({ stops: null, resumes: false });
    expect(queueAtTurnEnd(afterStop, "error_during_execution")).toEqual({ stops: null, resumes: false });
  });

  it("never resumes a pause that was not the Stop's (an error, a chat change) or an empty queue", () => {
    expect(queueAtTurnEnd({ ...EMPTY_QUEUE, items: [item], paused: "The chat changed" }, "success")).toEqual({ stops: null, resumes: false });
    expect(queueAtTurnEnd({ ...EMPTY_QUEUE, items: [], paused: "x", afterStop: true }, "success")).toEqual({ stops: null, resumes: false });
    expect(queueAtTurnEnd({ ...EMPTY_QUEUE, items: [item], skipInterruptPause: true }, "interrupted")).toEqual({ stops: null, resumes: false });
  });
});
