import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAIN_FIND } from "./findPattern";
import { regexLane, type RegexJob, type RegexWorker } from "./findRegex";

const job = (query: string, ...texts: string[]): RegexJob => ({ query, options: { ...PLAIN_FIND, regex: true }, texts });

/** Workers that answer only when the test says so — one that never does stands for a backtracking pattern. */
function fakes() {
  const spawned: (RegexWorker & { jobs: RegexJob[]; ended: boolean })[] = [];
  const spawn = () => {
    const w = {
      jobs: [] as RegexJob[],
      ended: false,
      onmessage: null as RegexWorker["onmessage"],
      onerror: null as RegexWorker["onerror"],
      postMessage: (j: RegexJob) => void w.jobs.push(j),
      terminate: () => void (w.ended = true),
    };
    spawned.push(w);
    return w;
  };
  return { spawned, spawn };
}
const hit = [[{ start: 0, end: 1 }]];

describe("regexLane (the find bars' .* search in a worker)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("ends the worker of a pattern that takes too long, and does not try it again", async () => {
    const { spawned, spawn } = fakes();
    const lane = regexLane(spawn, 1000);
    const slow = lane.run(job("(\\w+\\s?)*$", "aaaa!"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await slow).toBeNull();
    expect(spawned[0]!.ended).toBe(true);
    expect(await lane.run(job("(\\w+\\s?)*$", "aaaa!", "more"))).toBeNull();
    expect(spawned).toHaveLength(1);
    const other = lane.run(job("a", "a"));
    spawned[1]!.onmessage!({ data: hit });
    expect(await other).toEqual(hit);
  });

  it("tries a slow pattern again once another one was asked for, or after dispose", async () => {
    const { spawned, spawn } = fakes();
    const lane = regexLane(spawn, 1000);
    const slow = job("(\\w+\\s?)*$", "aaaa!");
    const first = lane.run(slow);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await first).toBeNull();
    const other = lane.run(job("a", "a"));
    spawned[1]!.onmessage!({ data: hit });
    expect(await other).toEqual(hit);
    const again = lane.run(slow);
    expect(spawned[1]!.jobs).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await again).toBeNull();
    lane.dispose();
    void lane.run(slow);
    expect(spawned).toHaveLength(3);
    lane.dispose();
  });

  it("a worker that cannot be started answers as too slow and leaves nothing queued", async () => {
    const { spawned, spawn } = fakes();
    let broken = true;
    const lane = regexLane(() => {
      if (broken) throw new Error("no worker");
      return spawn();
    });
    expect(await lane.run(job("a", "1"))).toBeNull();
    expect(await lane.run(job("a", "2"))).toBeNull();
    broken = false;
    const next = lane.run(job("a", "3"));
    spawned[0]!.onmessage!({ data: hit });
    expect(await next).toEqual(hit);
  });

  it("a new pattern ends the search still running", async () => {
    const { spawned, spawn } = fakes();
    const lane = regexLane(spawn);
    const first = lane.run(job("a.", "ab"));
    const second = lane.run(job("a.c", "abc"));
    expect(await first).toBeUndefined();
    expect(spawned[0]!.ended).toBe(true);
    spawned[1]!.onmessage!({ data: hit });
    expect(await second).toEqual(hit);
  });

  it("more rows for the same pattern wait for the running search, the newest only", async () => {
    const { spawned, spawn } = fakes();
    const lane = regexLane(spawn);
    const first = lane.run(job("a", "1"));
    const second = lane.run(job("a", "2"));
    const third = lane.run(job("a", "3"));
    expect(await second).toBeUndefined();
    spawned[0]!.onmessage!({ data: hit });
    expect(await first).toEqual(hit);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.jobs.map((j) => j.texts[0])).toEqual(["1", "3"]);
    spawned[0]!.onmessage!({ data: hit });
    expect(await third).toEqual(hit);
    lane.dispose();
    expect(spawned[0]!.ended).toBe(true);
  });
});
