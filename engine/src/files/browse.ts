// MARK: code-browser — docs/PROTOCOL.md §47: reading and searching any file of the open project, read-only (the user's
// "코드 탐색"). Quick Open reuses `list_files` (§23); these two read what it lists.
import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { CommandRefused } from "../errors.js";
import { getGitPath, shadowArgs } from "../git/exec.js";
import { repoRelativeInside } from "../platform/paths.js";
import type { ProjectSearchMatch } from "../protocol.js";
import { unquoted } from "./pcreQuote.js";

/** `project_file` sends at most this many lines (the rest: `truncated`). */
export const PROJECT_FILE_MAX_LINES = 20_000;
/** …and reads at most this many bytes of the file. */
export const PROJECT_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** `project_search` default and cap of `limit`. */
export const PROJECT_SEARCH_DEFAULT_LIMIT = 500;
export const PROJECT_SEARCH_MAX_LIMIT = 2_000;
/** A search that has not finished by then is stopped; what it found so far is the answer (`timedOut`). */
export const PROJECT_SEARCH_TIMEOUT_MS = 20_000;
/** Characters of a matching line a result carries (a window around the first match on a longer one). */
export const PROJECT_SEARCH_LINE_MAX = 400;

export type ProjectFile = { path: string; lines: string[]; isBinary: boolean; truncated: boolean; size: number };

/** The bytes `project_file` reads: at most `PROJECT_FILE_MAX_BYTES` of the file, `size` its whole size. */
export type ProjectBytes = { path: string; bytes: Buffer; size: number };

/**
 * The worktree file at repo-relative `rel`. Only a regular file inside the repository is read (no `..`, no symlink out of
 * it, nothing under `.git`, no FIFO or device — the descriptor is checked, as `safeReadText` does).
 */
export function readProjectBytes(root: string, rel: unknown): ProjectBytes {
  const path = typeof rel === "string" ? repoRelativeInside(root, rel) : null;
  if (path === null) throw new CommandRefused(`invalid_path:${String(rel).slice(0, 200)}`, { code: "invalid_path" });
  let fd: number;
  try {
    fd = openSync(`${root}/${path}`, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new CommandRefused(`file_not_found:${path}`, { code: "file_not_found" });
    throw new CommandRefused(`file_unreadable:${code ?? String(e)}`, { code: "file_unreadable" });
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new CommandRefused(`not_a_file:${path}`, { code: "not_a_file" });
    const want = Math.min(st.size, PROJECT_FILE_MAX_BYTES);
    const buf = Buffer.alloc(want);
    let read = 0;
    while (read < want) {
      const n = readSync(fd, buf, read, want - read, read);
      if (n <= 0) break;
      read += n;
    }
    return { path, bytes: buf.subarray(0, read), size: st.size };
  } catch (e) {
    if (e instanceof CommandRefused) throw e;
    throw new CommandRefused(`file_unreadable:${(e as NodeJS.ErrnoException).code ?? String(e)}`, { code: "file_unreadable" });
  } finally {
    closeSync(fd);
  }
}

/** `project_file`: `readProjectBytes` split into lines (`\r?\n`, the last empty one dropped), at most `PROJECT_FILE_MAX_LINES`. */
export function readProjectFile(root: string, rel: unknown): ProjectFile {
  return projectFileLines(readProjectBytes(root, rel));
}

export function projectFileLines({ path, bytes, size }: ProjectBytes): ProjectFile {
  if (bytes.subarray(0, 8192).includes(0)) return { path, lines: [], isBinary: true, truncated: false, size };
  let cut = size > bytes.length;
  // A cut in the middle of a line (or a UTF-8 sequence) drops that partial line — unless it is the only one (a minified
  // bundle): then what was read shows, not an empty file.
  const lastNewline = bytes.lastIndexOf(0x0a);
  const text = bytes.toString("utf8", 0, cut && lastNewline >= 0 ? lastNewline + 1 : bytes.length);
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length > PROJECT_FILE_MAX_LINES) {
    lines.length = PROJECT_FILE_MAX_LINES;
    cut = true;
  }
  return { path, lines, isBinary: false, truncated: cut, size };
}

export type ProjectSearchOptions = { query: unknown; caseSensitive?: unknown; wholeWord?: unknown; regex?: unknown; limit?: unknown; timeoutMs?: number };
export type ProjectSearchResult = { query: string; regex: boolean; matches: ProjectSearchMatch[]; truncated: boolean; timedOut: boolean };

/**
 * A pathspec no file matches, whatever the user's `GIT_*_PATHSPECS` say: `glob` magic (an explicit one wins over
 * GIT_NOGLOB_PATHSPECS, which made a plain `*` literal) with `**` (GIT_GLOB_PATHSPECS kept a plain `*` within a folder).
 */
export const NO_FILES_PATHSPEC = ":(exclude,glob)**";

/** A word character for whole-word search: a letter, mark, digit or connector (`_`) of any script — the clients' rule too. */
export const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}\\p{Pc}]";
/**
 * The locale `git grep -P` runs in. git compiles PCRE2 with UTF and UCP (characters, not bytes; Unicode `\w`, `\b` and
 * case folding) only when `is_utf8_locale()`: the codeset after the dot of LC_ALL / LC_CTYPE / LANG — on Windows the
 * variables themselves (Git for Windows' own default is `C.UTF-8`). `LC_ALL=C` would make `.` one byte.
 */
const UTF8_LOCALE = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

/**
 * `project_search`: `git grep` over the worktree's tracked and untracked-but-not-ignored text files (`--untracked -I`,
 * what `list_files` lists), the query as a fixed string (`-F`) — or with `regex` a Perl-compatible regular expression
 * (`-P`; `-E` when this git has no PCRE) — ignoring case unless `caseSensitive`. `wholeWord` goes through `-P` too (a
 * fixed string escaped): the match may not touch a `WORD_CHAR` on either side (git's own `-w` knows only ASCII words and
 * misses "ab" for `a|ab`); without PCRE it is `-w`. A regex JavaScript or git cannot compile is refused
 * `invalid_regex:<reason>`. Read as it streams: the first `limit` matches, then git is stopped (`truncated`); after
 * `PROJECT_SEARCH_TIMEOUT_MS` likewise (`timedOut`).
 */
export async function searchProject(root: string, opts: ProjectSearchOptions): Promise<ProjectSearchResult> {
  const query = typeof opts.query === "string" ? opts.query : "";
  if (!query.trim()) throw new CommandRefused("empty_query", { code: "empty_query" });
  // A newline would make git search for each line as a pattern of its own; a control character never matches code anyway.
  if (query.length > 500 || /[\0-\x08\x0a-\x1f]/.test(query)) throw new CommandRefused("invalid_query", { code: "invalid_query" });
  const caseSensitive = opts.caseSensitive === true;
  const regex = opts.regex === true;
  if (regex) {
    try {
      new RegExp(unquoted(query), caseSensitive ? "" : "i"); // `\Q…\E` is PCRE's; git has the final say
    } catch (e) {
      // "Invalid regular expression: /(/i: Unterminated group" → "Unterminated group"
      const reason = (e instanceof Error ? e.message : String(e)).replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, "");
      throw new CommandRefused(`invalid_regex:${reason.slice(0, 200)}`, { code: "invalid_regex" });
    }
  }
  const limit = typeof opts.limit === "number" && Number.isFinite(opts.limit) && opts.limit >= 1
    ? Math.min(PROJECT_SEARCH_MAX_LIMIT, Math.floor(opts.limit)) : PROJECT_SEARCH_DEFAULT_LIMIT;
  // The user's git config must not change the output or refuse the search: `submodule.recurse` makes `--untracked` fatal,
  // `grep.column` / `grep.fullName` / `grep.fallbackToNoIndex` change what a line holds.
  const head = ["-C", root, ...shadowArgs(root), "-c", "core.quotepath=off", "-c", "submodule.recurse=false", "-c", "grep.column=false", "-c", "grep.fullName=false",
    "-c", "grep.fallbackToNoIndex=false", "grep", "-n", "-z", "-I", "--no-color", "--untracked"];
  const wholeWord = opts.wholeWord === true;
  const grep = (syntax: "-F" | "-P" | "-E", pattern: string, word = false) =>
    runGrep(root, [...head, syntax, ...(caseSensitive ? [] : ["-i"]), ...(word ? ["-w"] : []), "-e", pattern, "--"],
      { query, caseSensitive, wholeWord, regex, syntax, limit, timeoutMs: opts.timeoutMs });
  if (!regex && !wholeWord) return grep("-F", query);
  const source = regex ? query : escapeRegex(query);
  try {
    const closed = wholeWord ? closeQuote(source) : source;
    // Safety net for an added `\E`: closeQuote follows classes only roughly (PCRE skips a leading `\E` / `\Q\E` before a
    // literal `]`), and a class it misread would take the wrapper in and match nearly every line — the bare query is
    // compiled by PCRE first (git compiles before it reads a file; the pathspec excludes them all) and refused as git refuses it.
    if (closed !== source) {
      await runGrep(root, [...head, "-P", "-e", source, "--", NO_FILES_PATHSPEC], { query, caseSensitive, wholeWord, regex, syntax: "-P", limit, timeoutMs: opts.timeoutMs });
    }
    return await grep("-P", wholeWord ? `(?<!${WORD_CHAR})(?:${closed})(?!${WORD_CHAR})` : source);
  } catch (e) {
    // A git built without PCRE refuses `-P`: once more as an extended regex (no `\d`, lookarounds — they then do not
    // match) or the fixed string, whole words as git's `-w`.
    if (e instanceof CommandRefused && e.code === "no_pcre") return grep(regex ? "-E" : "-F", regex ? unquoted(query) : query, wholeWord); // ERE has no `\Q`
    throw e;
  }
}

/**
 * `source` with the `\E` its last `\Q` lacks: unterminated, PCRE quotes to the pattern's end, so the whole-word wrapper's
 * closing part would be quoted too (`\Qa.c` → missing closing parenthesis). Quoted, only `\E` is an escape. Not for a
 * `\Q` opened inside a character class (PCRE quotes there too): the class would take the wrapper's closing part up to
 * `WORD_CHAR`'s `]` and match nearly every line — left open, git refuses it as without whole words. In a class `]` right
 * after `[` / `[^` is a character, and `[:alpha:]` does not close it (a `[:` with a `]` before its `:]` is no POSIX class).
 */
function closeQuote(source: string): string {
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      if (source[i + 1] !== "Q") {
        i++;
        continue;
      }
      const end = source.indexOf("\\E", i + 2);
      if (end < 0) return inClass ? source : `${source}\\E`;
      i = end + 1;
    } else if (inClass) {
      if (c === "]") inClass = false;
      else if (c === "[" && source[i + 1] === ":") {
        const close = source.indexOf(":]", i + 2);
        if (close >= 0 && !source.slice(i + 2, close).includes("]")) i = close + 1;
      }
    } else if (c === "[") {
      inClass = true;
      if (source[i + 1] === "^") i++;
      if (source[i + 1] === "]") i++;
    }
  }
  return source;
}

function runGrep(
  root: string,
  args: string[],
  o: { query: string; caseSensitive: boolean; wholeWord: boolean; regex: boolean; syntax: "-F" | "-P" | "-E"; limit: number; timeoutMs?: number },
): Promise<ProjectSearchResult> {
  const { query, caseSensitive, wholeWord, regex, syntax, limit } = o;
  // `-P` in a UTF-8 locale (see UTF8_LOCALE); messages stay git's English (LC_ALL also sets LC_MESSAGES; LANGUAGE would
  // override it). The others keep `LC_ALL=C`: a fixed string folds ASCII letters only, as before.
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: syntax === "-P" ? UTF8_LOCALE : "C" };
  delete env.LANGUAGE;
  return new Promise<ProjectSearchResult>((resolve, reject) => {
    const matches: ProjectSearchMatch[] = [];
    let truncated = false;
    let timedOut = false;
    let stopped = false;
    let pending: Buffer = Buffer.alloc(0);
    let stderr = "";
    const child = spawn(getGitPath(), args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const stop = () => {
      if (stopped) return;
      stopped = true;
      child.kill("SIGTERM");
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, o.timeoutMs ?? PROJECT_SEARCH_TIMEOUT_MS);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      // `-n -z`: `<path>\0<line>\0<text>\n` per match (the path verbatim — it may hold a newline, the text cannot).
      let pos = 0;
      for (;;) {
        const pathEnd = pending.indexOf(0, pos);
        if (pathEnd < 0) break;
        const lineEnd = pending.indexOf(0, pathEnd + 1);
        if (lineEnd < 0) break;
        const textEnd = pending.indexOf(0x0a, lineEnd + 1);
        if (textEnd < 0) break;
        if (matches.length >= limit) {
          truncated = true;
          stop();
          break;
        }
        const cut = cutLine(pending.toString("utf8", lineEnd + 1, textEnd).replace(/\r$/, ""), query, caseSensitive, regex, wholeWord);
        matches.push({
          path: pending.toString("utf8", pos, pathEnd),
          line: Number.parseInt(pending.toString("latin1", pathEnd + 1, lineEnd), 10) || 0,
          text: cut.text,
          ...(cut.start > 0 ? { windowStart: cut.start } : {}),
        });
        pos = textEnd + 1;
      }
      pending = pending.subarray(pos);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new CommandRefused(`search_failed:${e.message.slice(0, 200)}`, { code: "search_failed" }));
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      // 1: nothing matched; a status we caused by stopping it does not count.
      if (!stopped && status !== 0 && status !== 1) {
        const first = stderr.split(/\r?\n/).find((l) => l.trim())?.trim() ?? `exit ${status}`;
        const line = first.slice(0, 200);
        if (syntax === "-P" && /USE_LIBPCRE|Perl-compatible/.test(stderr)) {
          reject(new CommandRefused("no_pcre", { code: "no_pcre" }));
          return;
        }
        // git's own complaint about the pattern: "fatal: -e option, '(': missing closing parenthesis" — read on the whole
        // line (a long pattern would push the reason past a cut), the reason then cut.
        const bad = syntax !== "-F" ? /^fatal: (?:-e option|command line), '.*': (.+)$/s.exec(first) : null;
        if (bad) {
          reject(new CommandRefused(`invalid_regex:${bad[1].slice(0, 200)}`, { code: "invalid_regex" }));
          return;
        }
        reject(new CommandRefused(`search_failed:${line}`, { code: "search_failed" }));
        return;
      }
      resolve({ query, regex, matches, truncated, timedOut });
    });
  });
}

const escapeRegex = (s: string): string => s.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");

/**
 * `text` when short enough, else `PROJECT_SEARCH_LINE_MAX` characters around the first match (`query` as a regular
 * expression with `regex`; with `wholeWord` the first one no `WORD_CHAR` touches — ASCII `\w` for a regex `u` refuses;
 * the line's start when it does not match here), "…" where it was cut.
 */
export function lineWindow(text: string, query: string, caseSensitive: boolean, regex = false, wholeWord = false): string {
  return cutLine(text, query, caseSensitive, regex, wholeWord).text;
}

/** `lineWindow` and where its window starts in `text` (0: not cut at the start). */
function cutLine(text: string, query: string, caseSensitive: boolean, regex: boolean, wholeWord: boolean): { text: string; start: number } {
  if (text.length <= PROJECT_SEARCH_LINE_MAX) return { text, start: 0 };
  let at = 0;
  if (regex || wholeWord) {
    const source = regex ? unquoted(query) : escapeRegex(query);
    const flags = caseSensitive ? "" : "i";
    const tries: [string, string][] = wholeWord
      ? [[`(?<!${WORD_CHAR})(?:${source})(?!${WORD_CHAR})`, `${flags}u`], [`(?<!\\w)(?:${source})(?!\\w)`, flags]]
      : [[source, flags]];
    for (const [pattern, f] of tries) {
      try {
        at = text.search(new RegExp(pattern, f));
        break;
      } catch {
        // `u` refuses a loose escape (`\-`): the next try.
      }
    }
  } else {
    at = caseSensitive ? text.indexOf(query) : text.toLowerCase().indexOf(query.toLowerCase());
  }
  const start = Math.max(0, Math.min(at - 80, text.length - PROJECT_SEARCH_LINE_MAX));
  const end = start + PROJECT_SEARCH_LINE_MAX;
  return { text: (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : ""), start };
}
