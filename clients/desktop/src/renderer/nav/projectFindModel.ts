/**
 * §47 on Windows — the Find in project panel's rules, kept apart from React and the store: what a search is for (its key),
 * when typing searches, the pattern the rows are marked with (the three switches, as the engine reads them), the matches
 * grouped by file and the summary line. The Mac's are Core `CodeBrowserText` / `CodeBrowserStore.searchKey`.
 */
import type { ProjectSearchEvent, ProjectSearchMatch } from "@reviewgate/engine";
import { t } from "../i18n";
import { splitPath, type PreviewPart } from "./navModel";

/** Match case · Words · Regular expression. */
export type FindOptions = { caseSensitive: boolean; wholeWord: boolean; regex: boolean };

/** Typing searches once the query is this long (Enter searches any), this long after the last key — the Mac's. */
export const AUTO_SEARCH_MIN_LENGTH = 2;
export const AUTO_SEARCH_DELAY_MS = 300;

/** What a search is for: the query and the three switches (a reply for another key is not this search's). */
export function findKey(query: string, o: FindOptions): string {
  return `${o.caseSensitive ? "C" : "c"}${o.wholeWord ? "W" : "w"}${o.regex ? "R" : "r"}${query}`;
}

/** Whether typing `query` searches by itself (blank: the results clear; one character: only Enter searches). */
export function typingSearches(query: string): "clear" | "search" | "wait" {
  const q = query.trim();
  if (q === "") return "clear";
  return q.length >= AUTO_SEARCH_MIN_LENGTH ? "search" : "wait";
}

/** Why `query` is no regular expression (JavaScript's reason, without its "Invalid regular expression: /…/:" lead); null: it is. */
export function regexProblem(query: string): string | null {
  try {
    new RegExp(query);
    return null;
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    const cut = text.lastIndexOf("/: ");
    return cut >= 0 ? text.slice(cut + 3) : text;
  }
}

/** The line under the field for a pattern that is not one — the reason as JavaScript or the engine gave it. */
export function regexProblemText(reason: string): string {
  const r = reason.trim();
  return r ? t("Invalid regex: {0}", r) : t("Invalid regex");
}

/** A word character as the engine's whole-word search has it (§47 `WORD_CHAR`): a letter, mark, digit or connector of any script. */
const WORD = "[\\p{L}\\p{M}\\p{N}\\p{Pc}]";

const escapeLiteral = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The engine's PCRE quotes `\Q…\E` (no `\E`: to the end) and skips a stray `\E`; a JavaScript RegExp reads "Q" and "E".
 * Outside a character class the quoted text becomes its escaped literal; a class is left as written.
 */
function unquoted(source: string): string {
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\\") {
      const next = source[i + 1];
      if (next === "Q") {
        const end = source.indexOf("\\E", i + 2);
        const stop = end < 0 ? source.length : end;
        out += inClass ? source.slice(i, stop + 2) : escapeLiteral(source.slice(i + 2, stop));
        i = stop + 1;
      } else {
        if (inClass || next !== "E") out += source.slice(i, i + 2);
        i++;
      }
      continue;
    }
    out += c;
    if (inClass) {
      // `[:alpha:]` does not close the class.
      const posix = /^\[:\^?[a-z]+:\]/.exec(source.slice(i))?.[0];
      if (posix) {
        out += posix.slice(1);
        i += posix.length - 1;
      } else if (c === "]") inClass = false;
    } else if (c === "[") {
      inClass = true;
      // `]` right after `[` / `[^` is a character of the class.
      const first = /^\^?\]/.exec(source.slice(i + 1))?.[0] ?? "";
      out += first;
      i += first.length;
    }
  }
  return out;
}

/**
 * The pattern the rows are marked with: the query (escaped unless `regex`, whose `\Q…\E` is read as PCRE does); for whole words the engine's rule — no word
 * character on either side, `(?<!W)(?:…)(?!W)` with `u` (`\b` is ASCII only: a Hangul word never matched). A regex `u`
 * refuses (a loose escape like `\-`) falls back to ASCII words without it. null: none.
 */
export function findPattern(query: string, o: FindOptions): RegExp | null {
  if (query === "") return null;
  const source = o.regex ? unquoted(query) : escapeLiteral(query);
  const flags = o.caseSensitive ? "g" : "gi";
  try {
    if (!o.wholeWord) return new RegExp(source, flags);
    new RegExp(source, flags); // the query alone first: wrapped, "a)(b" would pass as a valid pattern
    try {
      new RegExp(source, `${flags}u`);
      return new RegExp(`(?<!${WORD})(?:${source})(?!${WORD})`, `${flags}u`);
    } catch {
      return new RegExp(`(?<!\\w)(?:${source})(?!\\w)`, flags);
    }
  } catch {
    return null;
  }
}

/** The non-empty matches of `pattern` in `text` as [start, end) — at most `limit`, an empty match never loops. */
export function matchRanges(text: string, pattern: RegExp | null, limit = 50): [number, number][] {
  if (!pattern) return [];
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  const out: [number, number][] = [];
  for (let m = re.exec(text); m && out.length < limit; m = re.exec(text)) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** The line as a row shows it: without its indent. */
export const shownLine = (text: string): string => text.replace(/^[ \t]+/, "");

/** `shown` split at the `ranges` ([start, end), in order), the matches marked. */
export function markedParts(shown: string, ranges: readonly (readonly [number, number])[]): PreviewPart[] {
  const parts: PreviewPart[] = [];
  let from = 0;
  for (const [a, b] of ranges) {
    if (a > from) parts.push({ text: shown.slice(from, a), mark: false });
    parts.push({ text: shown.slice(a, b), mark: true });
    from = b;
  }
  if (from < shown.length || parts.length === 0) parts.push({ text: shown.slice(from), mark: false });
  return parts;
}

/** The line as a row shows it: without its indent, the matches marked. */
export function markedLine(text: string, pattern: RegExp | null): PreviewPart[] {
  const shown = shownLine(text);
  return markedParts(shown, matchRanges(shown, pattern));
}

/**
 * A regular expression may backtrack without end (`(\w+\s?)*$` on a long line) and a JavaScript RegExp cannot be stopped:
 * a regex result's marks and first column are found in the find bars' worker (findRegex.ts, ended after 1 s). The job for
 * `pattern`: its source (whole words already wrapped) as a find bar's regular expression with its case.
 */
export function regexJob(pattern: RegExp): { query: string; options: FindOptions } {
  return { query: pattern.source, options: { caseSensitive: !pattern.flags.includes("i"), wholeWord: false, regex: true } };
}

/** The 1-based column of the first match in the line (1 when none is found here, as the engine may read it otherwise). */
export function firstColumn(text: string, pattern: RegExp | null): number {
  const first = matchRanges(text, pattern, 1)[0];
  return first ? first[0] + 1 : 1;
}

/**
 * `column` (1-based, in the match's text) as a column of its line: a line over 400 characters comes back cut, its text
 * "…" then the line from `windowStart` (§47). 1 stays 1 (nothing found here).
 */
export function lineColumn(match: Pick<ProjectSearchMatch, "windowStart">, column: number): number {
  return match.windowStart && column > 1 ? match.windowStart + column - 1 : column;
}

/** One file of the results: its matches in git's order, each with its index among all the matches (F3 walks those). */
export type FindGroup = { path: string; name: string; folder: string; matches: { match: ProjectSearchMatch; index: number }[] };

/** The matches grouped by file, in the order git printed them. */
export function groupMatches(matches: readonly ProjectSearchMatch[]): FindGroup[] {
  const out: FindGroup[] = [];
  const byPath = new Map<string, FindGroup>();
  matches.forEach((match, index) => {
    let g = byPath.get(match.path);
    if (!g) {
      g = { path: match.path, ...splitPath(match.path), matches: [] };
      byPath.set(match.path, g);
      out.push(g);
    }
    g.matches.push({ match, index });
  });
  return out;
}

/** "12개 찾음 · 파일 3개", with what was left out ("앞의 500개만" / "20초 뒤 멈춤"); "결과 없음" for none. */
export function findSummary(reply: Pick<ProjectSearchEvent, "matches" | "truncated" | "timedOut">, files: number): string {
  if (reply.matches.length === 0) return t("No matches");
  const base = t("{0} matches in {1} files", reply.matches.length, files);
  if (reply.timedOut) return `${base} · ${t("stopped after 20 s")}`;
  if (reply.truncated) return `${base} · ${t("only the first {0}", reply.matches.length)}`;
  return base;
}
