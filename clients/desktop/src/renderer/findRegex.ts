/**
 * The find bars' regular expressions (".*") run in a worker: a JavaScript RegExp cannot be interrupted, and one `exec` of
 * a backtracking pattern (`(\w+\s?)*$`) on a single long line can take forever — a deadline between lines would not help,
 * so the whole worker is ended after `REGEX_LIMIT_MS`. The plain and whole-word searches are linear and stay in place.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { FindOptions, FindRange } from "./findPattern";
import FindWorker from "./findWorker?worker&inline";

export const REGEX_LIMIT_MS = 1000;
/** A regular expression is searched once the typing pauses. */
export const REGEX_DEBOUNCE_MS = 120;

export type RegexJob = { query: string; options: FindOptions; texts: string[] };
/** Each text's matches; null: too slow; undefined: a newer search (or `dispose`) replaced this one. */
export type RegexAnswer = FindRange[][] | null | undefined;
export type RegexWorker = {
  postMessage: (job: RegexJob) => void;
  terminate: () => void;
  onmessage: ((e: { data: FindRange[][] }) => void) | null;
  onerror: ((e: unknown) => void) | null;
};

/**
 * One find bar's searches, one at a time. A new pattern ends the search still running; more rows for the same pattern
 * wait for it (only the newest), so a streaming answer cannot starve the search. A pattern that was too slow is not tried
 * again until another one has been asked for, or the lane is disposed. A worker that cannot be started answers as too
 * slow, and is tried again by the next search.
 */
export function regexLane(spawn: () => RegexWorker, limit = REGEX_LIMIT_MS) {
  type Item = { key: string; job: RegexJob; resolve: (answer: RegexAnswer) => void };
  let worker: RegexWorker | null = null;
  let busy: Item | null = null;
  let waiting: Item | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slow: string | null = null;

  const kill = () => {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
  };
  const dispose = () => {
    kill();
    busy?.resolve(undefined);
    waiting?.resolve(undefined);
    busy = waiting = null;
    slow = null;
  };
  const finish = (answer: RegexAnswer) => {
    clearTimeout(timer);
    const done = busy!;
    busy = null;
    done.resolve(answer);
    const next = waiting;
    waiting = null;
    if (!next) return;
    if (next.key === slow) next.resolve(null);
    else start(next);
  };
  const start = (item: Item) => {
    busy = item;
    try {
      worker ??= spawn();
    } catch {
      finish(null);
      return;
    }
    worker.onmessage = (e) => finish(e.data);
    worker.onerror = () => {
      kill();
      finish(undefined);
    };
    timer = setTimeout(() => {
      kill();
      slow = item.key;
      finish(null);
    }, limit);
    worker.postMessage(item.job);
  };

  return {
    run(job: RegexJob): Promise<RegexAnswer> {
      const key = JSON.stringify([job.query, job.options]);
      if (key === slow) return Promise.resolve(null);
      slow = null;
      return new Promise((resolve) => {
        const item = { key, job, resolve };
        if (busy?.key === key) {
          waiting?.resolve(undefined);
          waiting = item;
          return;
        }
        if (busy) dispose();
        start(item);
      });
    },
    dispose,
  };
}

/**
 * `source`'s texts searched by the regular expression `query` (`source` null: nothing to search). `result` is for this
 * query (its `source` may be an older one while newer rows are searched); `slow`: the pattern gave up.
 */
export function useRegexSearch<S>(source: S | null, textsOf: (source: S) => string[], query: string, options: FindOptions) {
  const key = JSON.stringify([query, options]);
  const [asked, setAsked] = useState<{ key: string; query: string; options: FindOptions } | null>(null);
  const [answer, setAnswer] = useState<{ key: string; source: S; ranges: FindRange[][] | null } | null>(null);
  const lane = useRef<ReturnType<typeof regexLane> | null>(null);
  const on = source !== null;

  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setAsked({ key, query, options }), REGEX_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `key` names the query and the switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, key]);
  useEffect(() => {
    if (source === null || !asked) return;
    lane.current ??= regexLane(() => new FindWorker() as unknown as RegexWorker);
    void lane.current.run({ query: asked.query, options: asked.options, texts: textsOf(source) }).then((ranges) => {
      if (ranges !== undefined) setAnswer({ key: asked.key, source, ranges });
    });
  }, [source, asked, textsOf]);
  useEffect(() => {
    if (!on) lane.current?.dispose();
  }, [on]);
  useEffect(() => () => lane.current?.dispose(), []);

  const current = on && answer?.key === key ? answer : null;
  const result = useMemo(() => (current?.ranges ? { source: current.source, ranges: current.ranges } : null), [current]);
  return { result, slow: current !== null && current.ranges === null };
}
