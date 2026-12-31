/**
 * §47 on Windows — the Find in project panel's state: the query and its three switches, the last search's reply grouped
 * by file, the match opened last (F3 / Shift+F3 step from it). Typing searches 300 ms after the last key (two characters
 * or more), Enter at once; a search whose key (query + switches) was searched already is not sent again, and a reply to
 * an older search is dropped. A pattern JavaScript cannot read is refused here, before the engine is asked; the engine's
 * own `invalid_regex` refusal reads the same way. Rules: projectFindModel.ts; the Mac's: Core `CodeBrowserStore`.
 */
import { create } from "zustand";
import type { ProjectSearchEvent } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { useStore } from "../store";
import { stepReference } from "./navModel";
import { currentLocation, useNav } from "./navStore";
import { regexLane, type RegexWorker } from "../findRegex";
import FindWorker from "../findWorker?worker&inline";
import { AUTO_SEARCH_DELAY_MS, findKey, findPattern, firstColumn, groupMatches, lineColumn, regexJob, regexProblem, regexProblemText, typingSearches, type FindGroup, type FindOptions } from "./projectFindModel";

/** The worker that finds a regex match's column when it opens (one at a time; a newer one replaces it). */
let openLane: ReturnType<typeof regexLane> | null = null;

/** The last answered search: its reply, what it was for (the rows are marked with its own query and switches), its files. */
export type FindResult = { key: string; query: string; options: FindOptions; reply: ProjectSearchEvent; groups: FindGroup[] };

type FindState = FindOptions & {
  query: string;
  result: FindResult | null;
  searching: boolean;
  /** Why there are no results: the engine's refusal in the user's words, or a pattern that is not one. */
  error: string | null;
  /** The match selected / opened last (its index in the reply; -1: none). */
  current: number;
  /** Bumped to bring the field forward focused (Ctrl+Shift+F, the File menu, the sidebar's button). */
  focusSeq: number;

  setQuery(query: string): void;
  setOption(name: keyof FindOptions, on: boolean): void;
  /** Enter in the field: a search now — or, the same search answered already, the next (`dir` 1) / previous match. */
  enter(dir: 1 | -1): void;
  /** Runs the query now (a blank one clears the results). */
  search(): void;
  /** F3 / Shift+F3: the next / previous match, opened. False: there are none. */
  step(dir: 1 | -1): boolean;
  /** ↑ / ↓ in the list: the match selected, not opened. */
  select(index: number): void;
  /** A click / Enter: the match opened where §62 opens a result (a changed file in its diff, else the file view). */
  open(index: number): void;
  /** The field's ×: no query, no results. */
  clear(): void;
  present(): void;
  /** Another project: its results go (the query and switches stay). */
  reset(): void;
};

let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
/** The key of the latest search, running or answered (typing the same again sends nothing). */
let searchedKey: string | null = null;

function stopTimer(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

const optionsOf = (s: FindOptions): FindOptions => ({ caseSensitive: s.caseSensitive, wholeWord: s.wholeWord, regex: s.regex });

/** The engine's refusal in the user's words — `invalid_regex` as the field's own check says it. */
function refusalText(e: unknown): string {
  const r = refusalOf(e);
  if (r.code !== "invalid_regex") return refusalMessage(r);
  return regexProblemText(r.detail || (r.error === r.code ? "" : r.error));
}

export const useProjectFind = create<FindState>((set, get) => {
  /** Drops what was shown and anything on its way. */
  const drop = (error: string | null) => {
    stopTimer();
    seq++;
    searchedKey = null;
    set({ result: null, searching: false, error, current: -1 });
  };

  /** The pattern is not one: said under the field, nothing sent. */
  const badPattern = (): boolean => {
    const s = get();
    const problem = s.regex ? regexProblem(s.query) : null;
    if (problem === null) return false;
    drop(regexProblemText(problem));
    return true;
  };

  /** After a key or a switch: searches a moment later when typing searches (the same key again: nothing). */
  const schedule = () => {
    stopTimer();
    const s = get();
    const mode = typingSearches(s.query);
    if (mode === "clear") return get().search();
    if (badPattern()) return;
    if (s.error && searchedKey === null) set({ error: null });
    if (mode === "wait" || findKey(s.query, optionsOf(s)) === searchedKey) return;
    timer = setTimeout(() => {
      timer = null;
      get().search();
    }, AUTO_SEARCH_DELAY_MS);
  };

  return {
    query: "",
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    result: null,
    searching: false,
    error: null,
    current: -1,
    focusSeq: 0,

    setQuery(query) {
      if (query === get().query) return;
      set({ query });
      schedule();
    },

    setOption(name, on) {
      if (get()[name] === on) return;
      set({ [name]: on } as Pick<FindOptions, typeof name>);
      schedule();
    },

    enter(dir) {
      const s = get();
      const answered = s.result !== null && !s.searching && s.result.key === findKey(s.query, optionsOf(s));
      if (answered && s.result!.reply.matches.length > 0) {
        stopTimer();
        get().step(dir);
        return;
      }
      get().search();
    },

    search() {
      stopTimer();
      const s = get();
      if (s.query.trim() === "") return drop(null);
      if (badPattern()) return;
      const options = optionsOf(s);
      const query = s.query;
      const key = findKey(query, options);
      const mine = ++seq;
      searchedKey = key;
      set({ searching: true, error: null });
      // `regex` only while the switch is on: an engine before it ignores the field.
      engineRequest({ type: "project_search", query, caseSensitive: options.caseSensitive, wholeWord: options.wholeWord, ...(options.regex ? { regex: true } : {}) })
        .then((reply) => {
          if (mine !== seq) return;
          set({ searching: false, error: null, current: -1, result: { key, query, options, reply, groups: groupMatches(reply.matches) } });
        })
        .catch((e: unknown) => {
          if (mine !== seq) return;
          searchedKey = null;
          set({ searching: false, result: null, current: -1, error: refusalText(e) });
        });
    },

    step(dir) {
      const r = get().result;
      const next = r ? stepReference(get().current, r.reply.matches.length, dir) : null;
      if (next === null) return false;
      get().open(next);
      return true;
    },

    select(index) {
      const r = get().result;
      if (r && index >= 0 && index < r.reply.matches.length && index !== get().current) set({ current: index });
    },

    open(index) {
      const r = get().result;
      const match = r?.reply.matches[index];
      if (!r || !match) return;
      set({ current: index });
      const pattern = findPattern(r.query, r.options);
      const go = (column: number) => useNav.getState().openTarget({ path: match.path, line: match.line, column }, currentLocation());
      if (!r.options.regex || !pattern) {
        go(lineColumn(match, firstColumn(match.text, pattern)));
        return;
      }
      // A regular expression's first match is found in the worker (regexJob); too slow, or no worker: column 1.
      openLane ??= regexLane(() => new FindWorker() as unknown as RegexWorker);
      const still = () => get().result === r && get().current === index;
      openLane.run({ ...regexJob(pattern), texts: [match.text] }).then(
        (answer) => {
          if (answer !== undefined && still()) go(lineColumn(match, (answer?.[0]?.[0]?.start ?? 0) + 1));
        },
        () => {
          if (still()) go(1);
        },
      );
    },

    clear() {
      set({ query: "" });
      drop(null);
    },

    present() {
      set({ focusSeq: get().focusSeq + 1 });
    },

    reset() {
      drop(null);
    },
  };
});

// A project switch drops the results: the paths are another repository's.
let lastRoot: string | null | undefined;
useStore.subscribe((s) => {
  const root = s.state.project?.root ?? null;
  if (lastRoot !== undefined && root !== lastRoot) useProjectFind.getState().reset();
  lastRoot = root;
});
