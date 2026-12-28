/**
 * The find bars' matching (the diff's and the chat's): a query with "Aa" (match case), "W" (whole word) and ".*"
 * (regular expression), all off = a case-insensitive substring search. The switches last as long as the window.
 */
import { create } from "zustand";

export type FindOptions = { caseSensitive: boolean; wholeWord: boolean; regex: boolean };
export const PLAIN_FIND: FindOptions = { caseSensitive: false, wholeWord: false, regex: false };

/** The window's switches, one set for its diffs and one for its chat (not saved). */
export const useFindOptions = create<{ diff: FindOptions; chat: FindOptions; set: (bar: "diff" | "chat", options: FindOptions) => void }>()((set) => ({
  diff: PLAIN_FIND,
  chat: PLAIN_FIND,
  set: (bar, options) => set(bar === "diff" ? { diff: options } : { chat: options }),
}));

export type FindRange = { start: number; end: number };
export type FindPattern = {
  /** Why the regular expression is not valid (then nothing matches). */
  error: string | null;
  /** Every non-empty, non-overlapping occurrence in `text`. */
  ranges: (text: string) => FindRange[];
};

/** A word boundary that knows Hangul and other letters (`\b` of a JavaScript RegExp is ASCII only). */
const W = "[\\p{L}\\p{M}\\p{N}\\p{Pc}]";
const BOUNDARY = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;

const escape = (s: string): string => s.replace(/[\^$\\.*+?()[\]{}|/]/g, "\\$&");

function compile(query: string, options: FindOptions): RegExp {
  const flags = options.caseSensitive ? "gm" : "gim";
  const source = options.regex ? query : escape(query);
  const wrap = (boundary: string) => (options.wholeWord ? `${boundary}(?:${source})${boundary}` : source);
  try {
    new RegExp(source, `${flags}u`); // the query alone first: wrapped, "a)(b" would pass as a valid pattern
    return new RegExp(wrap(BOUNDARY), `${flags}u`);
  } catch {
    // `u` refuses some loose escapes (`\-`, a lone `{`): without it, and with the ASCII word boundary.
    new RegExp(source, flags);
    return new RegExp(wrap("\\b"), flags);
  }
}

/** A query of blanks only finds nothing. */
export function findPattern(query: string, options: FindOptions = PLAIN_FIND): FindPattern {
  let expression: RegExp | null = null;
  let error: string | null = null;
  if (query.trim().length > 0) {
    try {
      expression = compile(query, options);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
  }
  return {
    error,
    ranges: (text) => {
      const out: FindRange[] = [];
      if (!expression) return out;
      for (const m of text.matchAll(expression)) if (m[0].length > 0) out.push({ start: m.index, end: m.index + m[0].length });
      return out;
    },
  };
}
