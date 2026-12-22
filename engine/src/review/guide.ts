import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import type { DiffHunk, FileDiff } from "../diff/parse.js";
import { CommandRefused } from "../errors.js";
import type { ChangedFile } from "../git/checkpoint.js";
import { toRepoRelative } from "../platform/paths.js";
import {
  GUIDE_LANGUAGES,
  GUIDE_LEVELS,
  type GuideBlock,
  type GuideEvent,
  type GuideFile,
  type GuideFileHead,
  type GuideKnownDetail,
  type GuideLanguageId,
  type GuideLevel,
  type GuideRisk,
  type GuideRun,
  type GuideRunStatus,
  type GuideState,
  type GuideSyntax,
  type GuideTrigger,
  type UiLanguage,
} from "../protocol.js";
import type { SessionLog } from "../session/events.js";
import type { SideQueryResult } from "../side/sideQuery.js";
import type { DetachedHandle, DetachedRun } from "../side/threads.js";
import { fileRiskFields } from "./fileRisk.js";
import type { ReviewGate } from "./gate.js";

/**
 * §79 the guide (코드 해설): after a collection a read-only fork of the main chat reads the round's change and writes, per
 * file, what the change does and how carefully to read it, and per hunk (or group of hunks) what it does, its concrete
 * risks and — in a language the user does not know — its constructs explained for a reader who has never written it. This
 * module holds the prompt (a numbered patch), the reader of the fork's JSON lines and their checks.
 */

/** §79.1: a run's prompt holds at most this many numbered patch lines; the files that do not fit go to a following run. */
export const GUIDE_PATCH_LINES = 3000;
/** §79.1: an automatic chain (a run and its continuations) is at most this many runs; the rest stay `missing`. */
export const GUIDE_AUTO_RUNS = 3;
/** §79.3: the prompt lists at most this many review files (the run's, then the most important); the rest are counted. */
export const GUIDE_LIST_MAX = 200;
/** §79.2: the fork answers from the patch and the conversation — a few turns to read a file when it must. */
export const GUIDE_MAX_TURNS = 12;
/** §79.2: speed over depth. */
export const GUIDE_EFFORT = "low" as const;
/** §79.5: a longer line of the answer is skipped (bytes). */
export const GUIDE_LINE_MAX = 64 * 1024;
/** §79.5: blocks per file. */
export const GUIDE_MAX_BLOCKS = 40;
/** §79.5: risks per block. */
export const GUIDE_MAX_RISKS = 3;
/** §79.5: syntax notes per block (a reader new to the language needs its everyday constructs too). */
export const GUIDE_MAX_SYNTAX = 5;
/** §79.5: overview lines. */
export const GUIDE_OVERVIEW_LINES = 3;
/** §79.5: text limits in characters ("…" ends a cut text). */
export const GUIDE_TEXT = { summary: 200, does: 240, risk: 200, term: 40, syntax: 360, overview: 160 } as const;
/** §79.3: a patch line's text longer than this is cut in the prompt (a minified line must not fill it). */
export const GUIDE_PROMPT_LINE_CHARS = 400;

/** §79.2 `GuideRun.error` (English; the clients show their own words). */
export const GUIDE_INTERRUPTED = "interrupted";
export const GUIDE_CLOSED = "interrupted (ReviewGate was closed)";
export const GUIDE_SUPERSEDED = "superseded";
export const GUIDE_NO_GUIDE = "no_guide";
/** §79.2: every file line of the run described a patch that had changed meanwhile (A or B moved) — none was written. */
export const GUIDE_STALE = "stale";

/** §79.2: the fork's system-prompt append (replaces the side question's). */
export const GUIDE_SYSTEM =
  "You are writing a reading guide of the coding session's latest change for the user, in a separate read-only session. " +
  "Do not modify files, run mutating commands or start agents — those calls are refused. Answer with JSON lines only.";

// ---------------------------------------------------------------- §79.6 languages, settings

const EXT_LANGUAGE = new Map<string, GuideLanguageId>(GUIDE_LANGUAGES.flatMap((l) => l.exts.map((e) => [e, l.id] as const)));
const LANGUAGE_IDS = new Set<string>(GUIDE_LANGUAGES.map((l) => l.id));

/** §79.6: the language of `path` by its extension (case-insensitive); undefined when the table has none. */
export function guideLanguageOf(path: string): GuideLanguageId | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  return EXT_LANGUAGE.get(name.slice(dot + 1).toLowerCase());
}

export function guideLanguageName(id: GuideLanguageId): string {
  return GUIDE_LANGUAGES.find((l) => l.id === id)?.name ?? id;
}

/** The four settings of §79 as a run reads them (live: each run reads them anew). */
export type GuideSettings = { auto: boolean; known: GuideLanguageId[]; detail: GuideKnownDetail; ui: UiLanguage };

/** `settings.guide*` / `uiLanguage` with their defaults: auto on, no known language, `risks`, `en`; unknown values ignored. */
export function guideSettings(s: { guideAuto?: unknown; guideKnownLanguages?: unknown; guideKnownDetail?: unknown; uiLanguage?: unknown }): GuideSettings {
  const known = Array.isArray(s.guideKnownLanguages) ? [...new Set(s.guideKnownLanguages.filter((x): x is GuideLanguageId => typeof x === "string" && LANGUAGE_IDS.has(x)))] : [];
  return {
    auto: s.guideAuto !== false,
    known,
    detail: s.guideKnownDetail === "off" ? "off" : "risks",
    ui: typeof s.uiLanguage === "string" && /^ko/i.test(s.uiLanguage.trim()) ? "ko" : "en",
  };
}

// ---------------------------------------------------------------- §79.1 which files

/**
 * §79.1: a review file the guide is written for — pending or changes requested, a text file with content on both sides
 * as captured (not binary, deleted, generated, mechanical, a rename without a content change, a stub), a B blob to be
 * fresh against, and not in a known language while `detail` is `off`. `whitespaceOnly` alone does not keep a file out
 * (`git -w` also ignores a Python dedent and a space inside a string): §81.2's `mechanical` says when it is whitespace.
 */
export function guideEligible(f: ChangedFile, s: Pick<GuideSettings, "known" | "detail">): boolean {
  if (f.state !== "pending" && f.state !== "changesRequested") return false;
  if (f.isBinary || f.status === "D" || f.generated !== undefined || f.mechanical !== undefined || f.uncaptured === true) return false;
  if (f.status === "R" && f.similarity === 100) return false;
  if (typeof f.blob !== "string" || f.blob === "") return false;
  const lang = guideLanguageOf(f.path);
  return !(lang !== undefined && s.detail === "off" && s.known.includes(lang));
}

/** §79.1: a guide is fresh while it describes the file's current B content (its blob) — never sent otherwise. */
export function guideIsFresh(g: Pick<GuideFileHead, "blob">, f: Pick<ChangedFile, "blob"> | undefined): boolean {
  return f !== undefined && typeof f.blob === "string" && f.blob === g.blob;
}

/** §79.1: importance order — `riskScore` (§40.2) high first, then the list order. */
export function guideImportance<T extends ChangedFile>(files: readonly T[]): T[] {
  return files
    .map((f, i) => ({ f, i, score: fileRiskFields(f).riskScore }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.f);
}

// ---------------------------------------------------------------- §79.3 the numbered patch

export type GuideSpan = { start: number; end: number };

const CALLABLE = new Set(["function", "method", "constructor"]);

/** §79.3: a hunk's line — `@@ -a,b +c,d @@`, then the §81.1 label (else git's function context) and the §81.2 class. */
export function guideHunkTitle(h: DiffHunk): string {
  const close = h.header.indexOf(" @@", 3);
  const range = close >= 0 ? h.header.slice(0, close + 3) : h.header;
  const context = close >= 0 ? h.header.slice(close + 3).trim() : "";
  const l = h.label;
  const label = l
    ? `${l.container ? `${l.container} › ` : ""}${l.name}${CALLABLE.has(l.kind) ? "()" : ""}${l.change === "added" ? " (new)" : l.change === "removed" ? " (removed)" : ""}${l.more ? ` (+${l.more} more)` : ""}`
    : context;
  const mechanical = h.mechanical === "import" ? "[imports only]" : h.mechanical === "whitespace" ? "[whitespace only]" : "";
  return [range, label, mechanical].filter((s) => s !== "").join(" ");
}

/**
 * §79.3: the hunks as numbered lines — a context (` `) or added (`+`) line with its new-side number, a deleted (`-`) one
 * with its old-side number. `latest` (a round of more than one turn): per hunk, whether the latest turn changed it — its
 * line says `[latest turn]` or `[earlier turn]`.
 */
export function guideNumberedLines(diff: FileDiff, latest?: readonly boolean[]): string[] {
  const out: string[] = [];
  const text = (t: string) => {
    const s = t.replace(/\r$/, "");
    return s.length > GUIDE_PROMPT_LINE_CHARS ? `${s.slice(0, GUIDE_PROMPT_LINE_CHARS)} …` : s;
  };
  for (const [i, h] of diff.hunks.entries()) {
    out.push(latest ? `${guideHunkTitle(h)} ${latest[i] ? "[latest turn]" : "[earlier turn]"}` : guideHunkTitle(h));
    for (const l of h.lines) {
      if (l.kind === "context") out.push(` ${l.newNo}| ${text(l.text)}`);
      else if (l.kind === "add") out.push(`+${l.newNo}| ${text(l.text)}`);
      else if (l.kind === "del") out.push(`-${l.oldNo}| ${text(l.text)}`);
    }
  }
  return out;
}

/**
 * The new-side places a hunk changes: each added line's number, and each run of deleted lines at the number of the line
 * after it (one past the last new-side line when none follows) — the same place in any diff whose new side is the same B.
 */
function hunkPlaces(h: DiffHunk): number[] {
  const out: number[] = [];
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(h.header);
  let next = m ? Number(m[1]) + (m[2] === "0" ? 1 : 0) : 0;
  let deleting = false;
  for (const l of h.lines) {
    if (l.kind === "del") deleting = true;
    if (l.newNo === null || (l.kind !== "context" && l.kind !== "add")) continue;
    if (deleting) out.push(l.newNo);
    deleting = false;
    if (l.kind === "add") out.push(l.newNo);
    next = l.newNo + 1;
  }
  if (deleting) out.push(next);
  return out;
}

/** §79.3: which hunks of the round's diff (A → B) hold a change of the latest turn — a place its own diff (its start → B) changes too. */
export function guideLatestHunks(round: FileDiff, turn: FileDiff): boolean[] {
  const latest = new Set(turn.hunks.flatMap(hunkPlaces));
  return round.hunks.map((h) => hunkPlaces(h).some((p) => latest.has(p)));
}

/** §79.5: each hunk's new-side span (`@@ -a,b +c,d @@` → `c … c+d−1`; none for `+c,0`), in order. */
export function guideHunkSpans(diff: FileDiff): GuideSpan[] {
  const out: GuideSpan[] = [];
  for (const h of diff.hunks) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(h.header);
    if (!m) continue;
    const c = Number(m[1]);
    const d = m[2] === undefined ? 1 : Number(m[2]);
    if (d > 0) out.push({ start: c, end: c + d - 1 });
  }
  return out;
}

export type GuidePlanned<T> = { file: T; lines: string[]; spans: GuideSpan[]; truncated: boolean };

/**
 * §79.1: the files of one run — `files` in the order given (importance order), each read (`read`: its numbered lines and
 * hunk spans; null — skipped) as long as they fit in `cap` lines; a first file alone over the cap is cut there
 * (`truncated`); the rest wait (`rest`, in order, not read).
 */
export async function guidePlan<T>(
  files: readonly T[],
  read: (file: T) => Promise<{ lines: string[]; spans: GuideSpan[] } | null>,
  cap = GUIDE_PATCH_LINES,
): Promise<{ take: GuidePlanned<T>[]; rest: T[] }> {
  const take: GuidePlanned<T>[] = [];
  let used = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const r = await read(file);
    if (r === null) continue;
    if (used + r.lines.length <= cap) {
      take.push({ file, lines: r.lines, spans: r.spans, truncated: false });
      used += r.lines.length;
      continue;
    }
    if (take.length === 0) {
      take.push({ file, lines: r.lines.slice(0, cap), spans: r.spans, truncated: true });
      return { take, rest: files.slice(i + 1) };
    }
    return { take, rest: files.slice(i) };
  }
  return { take, rest: [] };
}

// ---------------------------------------------------------------- §79.3 the prompt

const STATUS_WORD: Record<string, string> = { A: "added", M: "modified", D: "deleted", R: "renamed", X: "changed" };

/**
 * `modified, Java, +12 −3, badges: sql` — what the file list and a patch section say of a file; `turns` (a round of more
 * than one turn): which turn changed it.
 */
function fileFacts(f: ChangedFile, opts: { review: boolean; turns: boolean }): string {
  const lang = guideLanguageOf(f.path);
  const status = f.status === "R" && f.oldPath && f.oldPath !== f.path ? `renamed from ${f.oldPath}` : STATUS_WORD[f.status] ?? f.status;
  const badges = fileRiskFields(f).risks;
  const facts = [status, ...(lang ? [guideLanguageName(lang)] : []), f.isBinary ? "binary" : `+${f.added} −${f.deleted}`];
  if (badges.length > 0) facts.push(`badges: ${badges.join(", ")}`);
  if (opts.turns) facts.push(f.changedThisTurn ? "changed in the latest turn" : "changed in an earlier turn only");
  if (opts.review) {
    if (f.generated) facts.push("generated");
    else if (f.mechanical === "import") facts.push("imports only");
    else if (f.mechanical === "whitespace") facts.push("whitespace only");
    if (f.state === "accepted") facts.push("accepted");
  }
  return facts.join(", ");
}

/** A known-language analogy for the prompt, in the guide's language. */
function analogy(ui: UiLanguage, name: string): string {
  return ui === "ko" ? `"${name}에서는 …와 비슷해요"` : `"like … in ${name}"`;
}

/**
 * §79.3: the review files the prompt lists, in list order — the run's files, then the most important others (79.1's
 * order) up to `GUIDE_LIST_MAX` — and how many are left out.
 */
export function guideListed(files: readonly ChangedFile[], run: ReadonlySet<string>): { listed: ChangedFile[]; more: number } {
  if (files.length <= GUIDE_LIST_MAX) return { listed: [...files], more: 0 };
  const keep = new Set<string>();
  for (const f of files) if (run.has(f.path) && keep.size < GUIDE_LIST_MAX) keep.add(f.path);
  for (const f of guideImportance(files)) {
    if (keep.size >= GUIDE_LIST_MAX) break;
    keep.add(f.path);
  }
  const listed = files.filter((f) => keep.has(f.path));
  return { listed, more: files.length - listed.length };
}

/** §79.3: the fork's prompt (the engine's own English words; tests pin its parts). */
export function guidePrompt(input: {
  settings: Pick<GuideSettings, "known" | "ui">;
  /** Every review file, in list order (for `order`; at most `GUIDE_LIST_MAX` are listed). */
  files: readonly ChangedFile[];
  /** The fresh guides of the round by path (their summary goes with the file list). */
  guides: ReadonlyMap<string, Pick<GuideFileHead, "summary">>;
  /** The run's files in prompt order, each with its numbered lines. */
  run: readonly GuidePlanned<ChangedFile>[];
  /** The round has more than one turn: the files and hunks say which turn changed them. */
  turns?: boolean;
  /** A continuation (79.1): the chain's first run wrote the overview and the order — file lines only. */
  continued?: boolean;
}): string {
  const { settings, files, guides, run } = input;
  const turns = input.turns === true;
  const continued = input.continued === true;
  const parts: string[] = [];
  parts.push(
    [
      "[ReviewGate reading guide — read-only]",
      "You are a fork of this conversation, in a separate read-only session. The user reviews the change Claude made in this " +
        "review round file by file, in ReviewGate. Write them a reading guide of it: for each file, one or two sentences on " +
        "what its change does and how carefully to read it; for each hunk (or logical group of hunks), what it does, its " +
        "concrete risks and — in a language the user does not know — the constructs of that language a newcomer would not " +
        "read correctly.",
      "- Explain each change in terms of what the user asked and why Claude made it, when this conversation says so — the " +
        "request and the reasons of the turn that made that change, never another turn's: " +
        (turns
          ? "this round has more than one turn, so the file list and each hunk line say which turn changed it ([latest turn] / " +
            "[earlier turn]). When you cannot tell which turn made a change, say what it does without a reason."
          : "this round has one turn."),
      "- risks: concrete and tied to a line — a likely bug, data loss, a security hole, a breaking change. Never generic advice " +
        '("add tests" is not a risk). Write none when there is none.',
      '- syntax: explains the language itself — what a construct means and how it behaves in this line (below). Never ' +
        'review advice ("write it this way" belongs nowhere), and never the block\'s risks again: a concern goes in risks, ' +
        "once, and the syntax note does not repeat it.",
      "- level: routine — nothing notable; check — read carefully; risk — likely a bug, data loss, a security hole or a " +
        "breaking change.",
      "- Answer from the patches and this conversation; read a file only when a block cannot be understood otherwise. Change nothing.",
    ].join("\n"),
  );
  parts.push(
    settings.ui === "ko"
      ? "Language: write every text in Korean, in the polite 해요체 — short, plain text (no markdown), identifiers (names in the code, files, commands) as written."
      : "Language: write every text in plain English — short, plain text (no markdown), identifiers (names in the code, files, commands) as written.",
  );
  const known = settings.known.map(guideLanguageName);
  parts.push(
    known.length > 0
      ? `Known languages: the user reads ${known.length === 1 ? known[0] : `${known.slice(0, -1).join(", ")} and ${known[known.length - 1]}`} fluently. ` +
          `For a file in ${known.length === 1 ? "it" : "one of them"} write only summary, level and risks — no does, no syntax.`
      : "Known languages: the user has not named languages they read fluently — write does and syntax for every file.",
  );
  // A file not in a known language (every file when none is known) is read by someone who has never written its language.
  const newcomer = run.some((p) => {
    const lang = guideLanguageOf(p.file.path);
    return lang === undefined || !settings.known.includes(lang);
  });
  if (newcomer)
    parts.push(
      [
        `A language the user does not know: for ${known.length > 0 ? "a file not in a known language" : "every file"}, assume the reader is a ` +
          "capable programmer who has never written this file's language — explain kindly, like a patient senior colleague, " +
          "without talking down.",
        "- does: 1–2 short sentences in plain words on what the block does — what goes in, what comes out or changes — not " +
          "just a label of the edit.",
        "- syntax: a note for every construct a newcomer to this language would not read correctly — not only rare idioms but " +
          "everyday ones too (in Python, say: decorators, comprehensions, with, slicing, *args / **kwargs, truthiness, self, " +
          "f-strings; the same kind of thing in other languages). Each note: what it means in plain words, then how it " +
          "behaves in this line" +
          (known.length > 0
            ? `, then the closest equivalent in ${known.length === 1 ? known[0] : `one of ${known.slice(0, -1).join(", ")} or ${known[known.length - 1]}`} (for example ${analogy(settings.ui, known[0]!)}).`
            : ".") +
          " Explain a term once per file — in the first block where it appears; later blocks of the file do not repeat it." +
          (known.length > 0
            ? ` A construct that reads and behaves just like its counterpart in ${known.length === 1 ? "that language" : "those languages"} gets no note (None for null, append for add, a docstring for a doc comment) — a note earns its place when the construct looks unfamiliar or behaves differently from what that reader would guess.`
            : " Skip a construct any programmer reads correctly at sight (None for null, append for add, a docstring for a doc comment) — a note earns its place when the construct looks unfamiliar or behaves differently from what a programmer would guess.") +
          " When a construct is itself the cause of a risk in the block (a mutable default argument, an off-by-one slice end), the risk explains the behavior; the syntax note says only what the construct is, in one short sentence, or is left out.",
      ].join("\n"),
    );
  const { listed, more } = guideListed(files, new Set(run.map((p) => p.file.path)));
  parts.push(
    [
      continued ? "Files in this review round:" : `Files in this review round (${more > 0 ? "the most important" : "every one"}, for the order):`,
      ...listed.map((f) => {
        const g = guides.get(f.path);
        return `- ${f.path} (${fileFacts(f, { review: true, turns })})${g ? ` — guide: ${g.summary}` : ""}`;
      }),
      ...(more > 0 ? [`- … and ${more} more files, not listed`] : []),
    ].join("\n"),
  );
  parts.push(
    "Patches to write the guide for (a context or added line carries its new-side line number, a deleted line its old-side " +
      "number; blocks anchor to new-side numbers only — a block that only deletes anchors to the new-side line just below " +
      "the deletion, or the line just above it when the deletion ends the file):\n\n" +
      run
        .map((p) =>
          [`### ${p.file.path} (${fileFacts(p.file, { review: false, turns })})`, ...(p.lines.length > 0 ? p.lines : ["(no line changed)"]), ...(p.truncated ? ["(cut here: the rest of this file's patch is not shown)"] : [])].join("\n"),
        )
        .join("\n\n"),
  );
  const fileLine =
    '{"type":"file","path":"…","level":"check","summary":"…","blocks":[{"start":38,"end":46,"level":"risk","does":"…","risks":[{"line":44,"text":"…"}],"syntax":[{"line":40,"term":"…","text":"…"}]}]}';
  parts.push(
    [
      ...(continued
        ? [
            "Output: nothing but JSON lines — one JSON object per line; no prose, no markdown, no code fences. One file line per " +
              "file of the patches above, in their order, each written as soon as it is ready — an earlier run of this guide " +
              "wrote the overview and the order: write neither.",
            fileLine,
          ]
        : [
            "Output: nothing but JSON lines — one JSON object per line; no prose, no markdown, no code fences. First the overview " +
              "line, then the order line, then one file line per file of the patches above, in their order, each written as soon " +
              "as it is ready:",
            '{"type":"overview","lines":["…","…"]}',
            '{"type":"order","paths":["…"]}',
            fileLine,
            "- overview: 2–3 short lines about this turn's change as a whole.",
            "- order: every file of the review round listed above, in the suggested reading order — the entry point / " +
              "request-facing code first, then the core logic, the wiring, tests, configuration and docs; mechanical-only files " +
              "last; security-sensitive, schema / migration and settings changes early.",
          ]),
      "- file: path as listed; level; summary — 1–2 short sentences on what this file's change does, in terms of the user's " +
        "request when it can; blocks — one per hunk or logical group of hunks, start and end new-side line numbers inside " +
        "the hunks, not overlapping; does — 1–2 short sentences on what the block does (what goes in, what comes out or " +
        `changes); risks — 0–${GUIDE_MAX_RISKS} {line, text}, line a new-side line inside the block (left out for the block ` +
        `as a whole); syntax — 0–${GUIDE_MAX_SYNTAX} {line, term, text}, line the new-side line inside the block where the term ` +
        "is used (the note is shown right above it), only in a language the user does not know, a term once per file.",
    ].join("\n"),
  );
  return parts.join("\n\n");
}

// ---------------------------------------------------------------- §79.5 reading the answer

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A parsed value as the objects it holds: an object, or the objects of an array. */
function objectsOf(v: unknown): Obj[] {
  if (Array.isArray(v)) return v.filter(isObj);
  return isObj(v) ? [v] : [];
}

/** The top-level `{…}` / `[…]` values of `text` in order (strings and escapes inside them respected). */
function topLevelJson(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      if (depth > 0) inString = true;
    } else if (c === "{" || c === "[") {
      if (depth === 0) start = i;
      depth += 1;
    } else if ((c === "}" || c === "]") && depth > 0) {
      depth -= 1;
      if (depth === 0) out.push(text.slice(start, i + 1));
    }
  }
  return out;
}

/** §79.5: the whole answer read once more — fences removed, a JSON array, an object, or objects one after another. */
export function guideWholeAnswer(text: string): Obj[] {
  const body = text
    .split(/\r?\n/)
    .filter((l) => !/^\s*(```|~~~)/.test(l))
    .join("\n")
    .trim();
  if (!body) return [];
  try {
    return objectsOf(JSON.parse(body));
  } catch {
    // objects one after another (pretty-printed)
  }
  const out: Obj[] = [];
  for (const chunk of topLevelJson(body)) {
    try {
      out.push(...objectsOf(JSON.parse(chunk)));
    } catch {
      // not JSON
    }
  }
  return out;
}

/** The answer kept for the last reading (`guideWholeAnswer`); a longer one is not read again. */
const ANSWER_MAX = 4 * 1024 * 1024;

/**
 * §79.5 lenient reading: the answer as it streams — each completed line, trimmed: one that does not start with `{` or `[`
 * is skipped (prose, fences), `[` is an array of objects, a line over `GUIDE_LINE_MAX` bytes is skipped; `take` checks
 * each object and says whether it was valid. `end()` reads the last line, then — when no line was valid — the whole
 * answer once more.
 */
export class GuideReader {
  private buffer = "";
  private answer = "";
  /** The current line grew past the limit: skipped up to its end. */
  private skipping = false;
  /** Objects `take` accepted. */
  valid = 0;

  constructor(private readonly take: (o: Obj) => boolean) {}

  push(text: string): void {
    if (this.answer.length < ANSWER_MAX) this.answer += text;
    this.buffer += text;
    for (let i = this.buffer.indexOf("\n"); i >= 0; i = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, i);
      this.buffer = this.buffer.slice(i + 1);
      if (this.skipping) this.skipping = false;
      else this.line(line);
    }
    if (Buffer.byteLength(this.buffer, "utf8") > GUIDE_LINE_MAX) {
      this.buffer = "";
      this.skipping = true;
    }
  }

  /** The answer ended (`fallback`: the result's text when nothing streamed). */
  end(fallback = ""): void {
    const rest = this.buffer;
    this.buffer = "";
    if (!this.skipping && rest.trim()) this.line(rest);
    this.skipping = false;
    if (this.valid > 0) return;
    const whole = this.answer.trim() ? this.answer : fallback;
    if (whole.length <= ANSWER_MAX) for (const o of guideWholeAnswer(whole)) this.accept(o);
  }

  private line(raw: string): void {
    const line = raw.trim();
    if (!line.startsWith("{") && !line.startsWith("[")) return;
    if (Buffer.byteLength(line, "utf8") > GUIDE_LINE_MAX) return;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      return;
    }
    for (const o of objectsOf(v)) this.accept(o);
  }

  private accept(o: Obj): void {
    if (this.take(o)) this.valid += 1;
  }
}

// ---------------------------------------------------------------- §79.5 checking

/** §79.5: trimmed, every run of whitespace one space, cut at `max` characters with "…"; not a string: "". */
export function guideText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const s = v.replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}

/** A positive integer (a digit string too); null otherwise. */
function positive(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v.trim()) : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const LEVEL_RANK: Record<GuideLevel, number> = { routine: 0, check: 1, risk: 2 };

function levelOf(v: unknown): GuideLevel | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return (GUIDE_LEVELS as readonly string[]).includes(s) ? (s as GuideLevel) : null;
}

/** The highest level of `blocks`; `routine` without any. */
export function guideMaxLevel(blocks: readonly Pick<GuideBlock, "level">[]): GuideLevel {
  return blocks.reduce<GuideLevel>((top, b) => (LEVEL_RANK[b.level] > LEVEL_RANK[top] ? b.level : top), "routine");
}

/** §79.5: a path the fork wrote as the review names it — `\` → `/`, a leading `./` dropped, an absolute path inside `root` relative. */
export function guidePath(raw: string, root: string | null): string {
  const p = raw.trim();
  if (root !== null && (isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p))) return toRepoRelative(p, root) ?? p.replace(/\\/g, "/");
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

/** What a run's file line is checked against. */
export type GuideRunFile = { blob: string; spans: readonly GuideSpan[]; language?: GuideLanguageId; known: boolean };

/** What every line of a run is checked against (§79.5). */
export type GuideCheck = {
  guideId: string;
  /** The run's files by path. */
  files: ReadonlyMap<string, GuideRunFile>;
  /** Every review file (an `order` keeps these). */
  listed: ReadonlySet<string>;
  /** A path as the review names it (`guidePath`). */
  rel: (path: string) => string;
};

export type GuideLine = { kind: "overview"; lines: string[] } | { kind: "order"; paths: string[] } | { kind: "file"; file: GuideFile };

/** §79.5: one object of the answer, checked; null when it is dropped (unknown, malformed, empty, not the run's file). */
export function guideCheckObject(o: Obj, ctx: GuideCheck): GuideLine | null {
  const type = typeof o.type === "string" ? o.type.trim().toLowerCase() : o.type === undefined ? inferType(o) : "";
  if (type === "overview") return checkOverview(o);
  if (type === "order") return checkOrder(o, ctx);
  if (type === "file") return checkFile(o, ctx);
  return null;
}

function inferType(o: Obj): string {
  if ("path" in o) return "file";
  if ("paths" in o) return "order";
  if ("lines" in o || "text" in o) return "overview";
  return "";
}

function checkOverview(o: Obj): GuideLine | null {
  const raw: unknown[] = Array.isArray(o.lines) ? o.lines : typeof o.lines === "string" ? o.lines.split(/\r?\n/) : typeof o.text === "string" ? o.text.split(/\r?\n/) : [];
  const lines = raw.map((l) => guideText(l, GUIDE_TEXT.overview)).filter((l) => l !== "").slice(0, GUIDE_OVERVIEW_LINES);
  return lines.length > 0 ? { kind: "overview", lines } : null;
}

function checkOrder(o: Obj, ctx: GuideCheck): GuideLine | null {
  if (!Array.isArray(o.paths)) return null;
  const paths: string[] = [];
  for (const p of o.paths) {
    if (typeof p !== "string" || !p.trim()) continue;
    const r = ctx.rel(p);
    if (ctx.listed.has(r) && !paths.includes(r)) paths.push(r);
  }
  return paths.length > 0 ? { kind: "order", paths } : null;
}

/** Up to `max` of `raw`'s objects that `check` keeps. */
function notes<T>(raw: unknown, max: number, check: (o: Obj) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const v of raw) {
    if (out.length >= max) break;
    const n = isObj(v) ? check(v) : null;
    if (n !== null) out.push(n);
  }
  return out;
}

/** Up to `max` of `a` then `b`. */
const joinNotes = <T>(a: readonly T[] | undefined, b: readonly T[] | undefined, max: number): T[] => [...(a ?? []), ...(b ?? [])].slice(0, max);

/** `notes` (risks or syntax notes) with the line of each one outside [`start`, `end`] removed (the note stays, about its block). */
const notesWithin = <T extends { line?: number }>(notes: readonly T[], start: number, end: number): T[] =>
  notes.map((n) => {
    if (n.line === undefined || (n.line >= start && n.line <= end)) return n;
    const { line: _, ...rest } = n;
    return rest as T;
  });

/**
 * §79.5 blocks: positive lines inside the file's hunks (cut to them), sorted, never overlapping, ≤ 40, each saying
 * something. One that starts inside the blocks kept so far starts after them; one that lies wholly inside them gives its
 * risks and syntax notes to the block it starts in (a deletion anchored to the line an earlier block ends on, say: its
 * risk is not lost).
 */
function checkBlocks(raw: unknown, spans: readonly GuideSpan[]): GuideBlock[] {
  if (!Array.isArray(raw)) return [];
  const found: GuideBlock[] = [];
  for (const v of raw) {
    if (!isObj(v)) continue;
    let start = positive(v.start);
    if (start === null) continue;
    let end = v.end === undefined || v.end === null ? start : positive(v.end);
    if (end === null) continue;
    if (end < start) [start, end] = [end, start];
    const lo = start;
    const hi = end;
    const over = spans.filter((s) => s.start <= hi && s.end >= lo);
    if (over.length === 0) continue;
    start = Math.max(start, over[0]!.start);
    end = Math.min(end, over[over.length - 1]!.end);
    const from = start;
    const to = end;
    const does = guideText(v.does, GUIDE_TEXT.does);
    const risks = notes<GuideRisk>(v.risks, GUIDE_MAX_RISKS, (r) => {
      const text = guideText(r.text, GUIDE_TEXT.risk);
      if (!text) return null;
      const line = positive(r.line);
      return line !== null && line >= from && line <= to ? { line, text } : { text };
    });
    const syntax = notes<GuideSyntax>(v.syntax, GUIDE_MAX_SYNTAX, (s) => {
      const term = guideText(s.term, GUIDE_TEXT.term);
      const text = guideText(s.text, GUIDE_TEXT.syntax);
      if (!term || !text) return null;
      const line = positive(s.line);
      return line !== null && line >= from && line <= to ? { line, term, text } : { term, text };
    });
    if (!does && risks.length === 0 && syntax.length === 0) continue;
    const level = levelOf(v.level) ?? (risks.length > 0 ? "risk" : "routine");
    found.push({ start, end, level, ...(does ? { does } : {}), ...(risks.length > 0 ? { risks } : {}), ...(syntax.length > 0 ? { syntax } : {}) });
  }
  found.sort((a, b) => a.start - b.start || a.end - b.end);
  // From the kept block `b` starts in to the last one, the kept blocks cover every hunk line: each one kept after it
  // started at or before `b.start` (the sort), so it was moved to start right after the one before it (or at the next
  // hunk's first line).
  const out: GuideBlock[] = [];
  for (const b of found) {
    const last = out[out.length - 1];
    if (last && b.start <= last.end && b.end <= last.end) {
      let at = out.length - 1;
      while (at > 0 && out[at]!.start > b.start) at--;
      const into = out[at]!;
      const had = into.risks?.length ?? 0;
      const risks = joinNotes(into.risks, b.risks && notesWithin(b.risks, into.start, into.end), GUIDE_MAX_RISKS);
      const syntax = joinNotes(into.syntax, b.syntax && notesWithin(b.syntax, into.start, into.end), GUIDE_MAX_SYNTAX);
      if (risks.length > 0) into.risks = risks;
      if (syntax.length > 0) into.syntax = syntax;
      if (risks.length > had && LEVEL_RANK[b.level] > LEVEL_RANK[into.level]) into.level = b.level;
      continue;
    }
    if (out.length >= GUIDE_MAX_BLOCKS) continue;
    if (last && b.start <= last.end) {
      // Right after it, or at the next hunk's first line when that falls between hunks (b.end is in a hunk past it).
      const next = last.end + 1;
      b.start = Math.max(next, spans.find((s) => s.end >= next)?.start ?? next);
      if (b.risks) b.risks = notesWithin(b.risks, b.start, b.end);
      if (b.syntax) b.syntax = notesWithin(b.syntax, b.start, b.end);
    }
    out.push(b);
  }
  return out;
}

function checkFile(o: Obj, ctx: GuideCheck): GuideLine | null {
  const path = typeof o.path === "string" && o.path.trim() ? ctx.rel(o.path) : "";
  const f = ctx.files.get(path);
  if (!f) return null;
  let blocks = checkBlocks(o.blocks, f.spans);
  const summary = guideText(o.summary, GUIDE_TEXT.summary) || (blocks[0]?.does ?? "");
  if (!summary) return null;
  // §79.5 known languages: summary, level and risks only.
  if (f.known) blocks = blocks.flatMap((b) => (b.risks && b.risks.length > 0 ? [{ start: b.start, end: b.end, level: b.level, risks: b.risks }] : []));
  const file: GuideFile = {
    path,
    blob: f.blob,
    ...(f.language ? { language: f.language } : {}),
    ...(f.known ? { known: true as const } : {}),
    level: levelOf(o.level) ?? guideMaxLevel(blocks),
    summary,
    blockCount: blocks.length,
    riskCount: blocks.reduce((n, b) => n + (b.risks?.length ?? 0), 0),
    syntaxCount: blocks.reduce((n, b) => n + (b.syntax?.length ?? 0), 0),
    guideId: ctx.guideId,
    blocks,
  };
  return { kind: "file", file };
}

/** A file's guide without its blocks (`state.gate.guide.files[]`). */
export function guideHead(g: GuideFile): GuideFileHead {
  const { blocks: _blocks, ...head } = g;
  return { ...head };
}

// ---------------------------------------------------------------- §79.1 / §79.2 the round's guide (`gate.guide`)

/** What the gate keeps of the round's guide: the fresh files with their blocks (the state sends their heads). */
export type GuideStore = {
  run: GuideRun | null;
  queued: string[];
  overview: string[];
  order: string[];
  /** By path; dropped once the file's blob changes or it leaves the list (`pruneGuide`). */
  files: Map<string, GuideFile>;
  /** §79.2: a run is about to start (state only, never persisted). */
  starting?: boolean;
};

/** §79.2: the review file's `guide` — the fresh files with their blocks, `overview`, `order` and the last run (no queue). */
export type PersistedGuide = { run: GuideRun | null; overview: string[]; order: string[]; files: GuideFile[] };

export function emptyGuideStore(): GuideStore {
  return { run: null, queued: [], overview: [], order: [], files: new Map() };
}

export function cloneGuideRun(r: GuideRun): GuideRun {
  return { ...r, paths: [...r.paths], ...(r.truncated ? { truncated: [...r.truncated] } : {}) };
}

/** The fresh guide of `path` (a copy), if any. */
export function freshGuide(store: GuideStore, files: readonly ChangedFile[], path: string): GuideFile | undefined {
  const g = store.files.get(path);
  return g && guideIsFresh(g, files.find((f) => f.path === path)) ? structuredClone(g) : undefined;
}

/** §79.1: drops the guides whose file left `files` or whose blob is no longer the file's; true when one went. */
export function pruneGuide(store: GuideStore, files: readonly ChangedFile[]): boolean {
  const byPath = new Map(files.map((f) => [f.path, f]));
  let dropped = false;
  for (const [path, g] of store.files) {
    if (guideIsFresh(g, byPath.get(path))) continue;
    store.files.delete(path);
    dropped = true;
  }
  return dropped;
}

/** §79: `state.gate.guide` — heads only, fresh only, in `changedFiles` order; `order` / `queued` keep listed paths. */
export function guideStateOf(store: GuideStore, files: readonly ChangedFile[], missing: readonly string[]): GuideState {
  const listed = new Set(files.map((f) => f.path));
  return {
    run: store.run ? cloneGuideRun(store.run) : null,
    queued: store.queued.filter((p) => listed.has(p)),
    missing: [...missing],
    overview: [...store.overview],
    order: store.order.filter((p) => listed.has(p)),
    files: files.flatMap((f) => {
      const g = store.files.get(f.path);
      return g && guideIsFresh(g, f) ? [guideHead(g)] : [];
    }),
    ...(store.starting ? { starting: true as const } : {}),
  };
}

/** The review file's `guide` (absent when there is nothing to keep). */
export function persistedGuide(store: GuideStore, files: readonly ChangedFile[]): { guide?: PersistedGuide } {
  const kept = files.flatMap((f) => {
    const g = store.files.get(f.path);
    return g && guideIsFresh(g, f) ? [structuredClone(g)] : [];
  });
  if (store.run === null && kept.length === 0 && store.overview.length === 0 && store.order.length === 0) return {};
  return { guide: { run: store.run ? cloneGuideRun(store.run) : null, overview: [...store.overview], order: [...store.order], files: kept } };
}

const RUN_STATUSES: readonly GuideRunStatus[] = ["running", "done", "failed", "cancelled"];
const isString = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function restoreRun(v: unknown): GuideRun | null {
  if (!isObj(v)) return null;
  if (!isString(v.guideId) || !v.guideId || !RUN_STATUSES.includes(v.status as GuideRunStatus) || (v.trigger !== "auto" && v.trigger !== "user")) return null;
  if (!Array.isArray(v.paths) || !isString(v.endTree) || !isString(v.startedAt)) return null;
  const run: GuideRun = {
    guideId: v.guideId,
    status: v.status as GuideRunStatus,
    trigger: v.trigger,
    paths: v.paths.filter(isString),
    endTree: v.endTree,
    startedAt: v.startedAt,
    ...(isString(v.endedAt) ? { endedAt: v.endedAt } : {}),
    ...(isString(v.error) ? { error: v.error } : {}),
    ...(typeof v.costUSD === "number" && Number.isFinite(v.costUSD) ? { costUSD: v.costUSD } : {}),
    ...(Array.isArray(v.truncated) ? { truncated: v.truncated.filter(isString) } : {}),
  };
  if (run.status === "running") {
    run.status = "failed";
    run.error = GUIDE_CLOSED;
    run.endedAt ??= new Date().toISOString();
  }
  return run;
}

function restoreBlock(v: unknown): GuideBlock | null {
  if (!isObj(v) || !isCount(v.start) || !isCount(v.end) || v.end < v.start) return null;
  const level = levelOf(v.level);
  if (level === null) return null;
  const risks = Array.isArray(v.risks)
    ? v.risks.filter((r): r is GuideRisk => isObj(r) && isString(r.text) && (r.line === undefined || isCount(r.line))).map((r) => ({ ...(r.line !== undefined ? { line: r.line } : {}), text: r.text }))
    : [];
  const syntax = Array.isArray(v.syntax)
    ? v.syntax
        .filter((x): x is GuideSyntax => isObj(x) && isString(x.term) && isString(x.text) && (x.line === undefined || isCount(x.line)))
        .map((x) => ({ ...(x.line !== undefined ? { line: x.line } : {}), term: x.term, text: x.text }))
    : [];
  return { start: v.start, end: v.end, level, ...(isString(v.does) ? { does: v.does } : {}), ...(risks.length > 0 ? { risks } : {}), ...(syntax.length > 0 ? { syntax } : {}) };
}

function restoreFile(v: unknown): GuideFile | null {
  if (!isObj(v) || !isString(v.path) || !v.path || !isString(v.blob) || !v.blob || !isString(v.summary) || !isString(v.guideId)) return null;
  const level = levelOf(v.level);
  if (level === null || !Array.isArray(v.blocks)) return null;
  const blocks = v.blocks.map(restoreBlock).filter((b): b is GuideBlock => b !== null);
  const language = isString(v.language) && LANGUAGE_IDS.has(v.language) ? (v.language as GuideLanguageId) : undefined;
  return {
    path: v.path,
    blob: v.blob,
    ...(language ? { language } : {}),
    ...(v.known === true ? { known: true as const } : {}),
    level,
    summary: v.summary,
    blockCount: blocks.length,
    riskCount: blocks.reduce((n, b) => n + (b.risks?.length ?? 0), 0),
    syntaxCount: blocks.reduce((n, b) => n + (b.syntax?.length ?? 0), 0),
    guideId: v.guideId,
    blocks,
  };
}

/** §79.2: the review file's `guide`, read leniently (malformed entries dropped); a run still running has failed. */
export function restoreGuide(raw: unknown): GuideStore {
  const store = emptyGuideStore();
  if (!isObj(raw)) return store;
  store.run = restoreRun(raw.run);
  store.overview = Array.isArray(raw.overview) ? raw.overview.filter(isString).slice(0, GUIDE_OVERVIEW_LINES) : [];
  store.order = Array.isArray(raw.order) ? [...new Set(raw.order.filter(isString))] : [];
  for (const v of Array.isArray(raw.files) ? raw.files : []) {
    const f = restoreFile(v);
    if (f) store.files.set(f.path, f);
  }
  return store;
}

// ---------------------------------------------------------------- §79.2 the runner

/** What the runner needs from the engine. */
export type GuideHost = {
  gate: ReviewGate;
  /** The §79 settings as they are now (each run reads them anew). */
  settings(): GuideSettings;
  /** `SideThreads.startDetached` (throws `cli_not_found` / `cli_not_executable` / `no_project`; never `side_limit`: `beside`). */
  startFork(run: DetachedRun): Promise<DetachedHandle>;
  /** The main chat's model (not its prompt cache: the fork's system text and tools differ); null: the side questions' default. */
  model(): string | null;
  /** The repository root (an absolute path in the answer is made relative to it). */
  root(): string | null;
  emit(ev: GuideEvent): void;
  /** `gate.guide` changed: `final` — a run started or ended (saved now); else a file, the overview or the order (saved throttled). */
  changed(final: boolean): void;
  log: SessionLog;
  now(): number;
};

/** The running run: its fork, why the engine stopped it, its reader, lines read before the run was stored. */
type Live = {
  guideId: string;
  /** The B it describes. */
  endTree: string;
  /** The A its patches start from (§79.1: a guide describes the round's change, A → B). */
  startTree: string;
  handle: DetachedHandle | null;
  stop: "cancelled" | "superseded" | "dropped" | null;
  reader: GuideReader;
  early: GuideLine[] | null;
  /** §79.2 log: the files it wrote, the file lines dropped as stale, whether an overview / order came. */
  written: Set<string>;
  stale: number;
  overview: boolean;
  order: boolean;
  ended: Promise<void>;
  end: () => void;
};

function firstLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? s).trim().slice(0, 300);
}

/** §79 log: why none of the review's files is eligible, in counts (never paths) — the pending ones, then each reason. */
function ineligibleCounts(files: readonly ChangedFile[], s: Pick<GuideSettings, "known" | "detail">): string {
  const c = { pending: 0, mechanical: 0, generated: 0, uncaptured: 0, "binary/deleted/renamed": 0, "no blob": 0, "known-off": 0 };
  for (const f of files) {
    if (f.state !== "pending" && f.state !== "changesRequested") continue;
    c.pending += 1;
    if (f.mechanical !== undefined) c.mechanical += 1;
    else if (f.generated !== undefined) c.generated += 1;
    else if (f.uncaptured === true) c.uncaptured += 1;
    else if (f.isBinary || f.status === "D" || (f.status === "R" && f.similarity === 100)) c["binary/deleted/renamed"] += 1;
    else if (typeof f.blob !== "string" || f.blob === "") c["no blob"] += 1;
    else if (!guideEligible(f, s)) c["known-off"] += 1;
  }
  return Object.entries(c).map(([k, n]) => `${k} ${n}`).join(", ");
}

function newGuideId(): string {
  return `gd-${randomBytes(4).toString("hex")}`;
}

/** Starts, continues, supersedes and cancels guide runs (one at a time) and keeps `gate.guide` (§79). */
export class GuideRunner {
  private live: Live | null = null;
  /** §79.1: the runs of the current chain so far (its first run and its continuations). */
  private chainRuns = 0;
  /** §79.1: the current chain writes its queued files even when fresh (`guide_start {rewrite}` / `{paths}`). */
  private chainAgain = false;
  /** §79.2: bumped by `stop()` — a start that began before it starts no fork. */
  private epoch = 0;

  constructor(private readonly host: GuideHost) {}

  get running(): boolean {
    return this.live !== null;
  }

  private iso(): string {
    return new Date(this.host.now()).toISOString();
  }

  /** `files` that are eligible and have no fresh guide (in the order given). */
  private needing(files: readonly ChangedFile[]): ChangedFile[] {
    const g = this.host.gate;
    const s = this.host.settings();
    return files.filter((f) => {
      const have = g.guide.files.get(f.path);
      return guideEligible(f, s) && !(have && guideIsFresh(have, f));
    });
  }

  /** §79.1: the eligible files without a fresh guide, in list order. */
  private missingFiles(): ChangedFile[] {
    const g = this.host.gate;
    return g.reviewEndTree === null || g.turnStartTree === null ? [] : this.needing(g.changedFiles);
  }

  /** The queued files still needing one (still eligible, in a chain that writes them again), in the queue's order. */
  private queuedFiles(): ChangedFile[] {
    const g = this.host.gate;
    const queued = g.guide.queued.flatMap((p) => g.changedFiles.filter((f) => f.path === p));
    if (!this.chainAgain) return this.needing(queued);
    const s = this.host.settings();
    return queued.filter((f) => guideEligible(f, s));
  }

  /** `state.gate.guide.missing`. */
  missing(): string[] {
    return this.missingFiles().map((f) => f.path);
  }

  /** `guide_start {paths?, rewrite?}`: resolves with the run `running` once its fork runs (the reply). */
  async start(paths: unknown, rewrite: unknown): Promise<GuideEvent> {
    if (paths !== undefined && (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === "string"))) throw new CommandRefused("invalid_guide");
    if (rewrite !== undefined && typeof rewrite !== "boolean") throw new CommandRefused("invalid_guide");
    const g = this.host.gate;
    if (!g.checkpoint) throw new CommandRefused("no_project");
    if (g.reviewEndTree === null || g.turnStartTree === null || g.changedFiles.length === 0) throw new CommandRefused("no_review");
    if (this.live) throw new CommandRefused("guide_running");
    const s = this.host.settings();
    let files: ChangedFile[];
    if (Array.isArray(paths)) {
      files = [];
      for (const p of new Set(paths as string[])) {
        const f = g.changedFiles.find((x) => x.path === p);
        if (!f) throw new CommandRefused(`not_a_changed_file:${p}`, { code: "not_a_changed_file" });
        if (!guideEligible(f, s)) throw new CommandRefused(`guide_not_eligible:${p}`, { code: "guide_not_eligible" });
        files.push(f);
      }
    } else files = rewrite === true ? g.changedFiles.filter((f) => guideEligible(f, s)) : this.missingFiles();
    if (files.length === 0) throw new CommandRefused("guide_nothing");
    const run = await this.launch("user", guideImportance(files), false, Array.isArray(paths) || rewrite === true);
    return { type: "guide", run: cloneGuideRun(run) };
  }

  /** `guide_cancel {guideId}`: the run ends `cancelled`, its queue emptied. */
  async cancel(guideId: unknown): Promise<void> {
    const run = this.host.gate.guide.run;
    if (typeof guideId !== "string" || !run || run.guideId !== guideId) throw new CommandRefused(`unknown_guide:${String(guideId)}`, { code: "unknown_guide" });
    const live = this.live;
    if (run.status !== "running" || !live || live.guideId !== guideId) throw new CommandRefused("not_running");
    live.stop ??= "cancelled";
    await live.handle?.cancel();
    await live.ended;
  }

  /**
   * §79.1: a collection is done; `before` is the B the review had before it (null for a new round). B did not move (a
   * turn that changed nothing): nothing to do. Else a run on the old B stops (`superseded`) and, with `guideAuto`, a run
   * starts for the eligible files without a fresh guide.
   */
  async afterCollection(before: string | null): Promise<void> {
    const g = this.host.gate;
    const end = g.reviewEndTree;
    // §79 log: a collection that left review files and starts no run says why (counts only).
    const none = (why: string): void => {
      if (g.changedFiles.length > 0) this.host.log("info", `guide: no run after the collection — ${why}`);
    };
    if (end === null) return;
    if (end === before) return none("B unchanged");
    // §79.2 `starting`: decided now, in the collection's own tick — the snapshot that brings `missing` says a run comes,
    // so the clients never show "해설 없는 파일 N개" (or a header's "해설 없음 · 쓰기") before "해설 쓰는 중…".
    const auto = this.host.settings().auto && this.missingFiles().length > 0;
    if (auto) this.setStarting(true);
    const live = this.live;
    if (live && live.endTree !== end) {
      live.stop ??= "superseded";
      await live.handle?.cancel().catch(() => undefined);
      await live.ended;
    }
    const noStart = (why: string): void => {
      if (auto) this.setStarting(false);
      none(why);
    };
    if (this.live) return noStart("run live");
    if (g.reviewEndTree !== end) return noStart("B moved again");
    const s = this.host.settings();
    if (!s.auto) return noStart("auto off");
    const files = this.missingFiles();
    if (files.length > 0) return this.startQuietly("auto", guideImportance(files));
    const eligible = g.changedFiles.filter((f) => guideEligible(f, s)).length;
    noStart(eligible > 0 ? `all ${eligible} eligible have a fresh guide` : `0 eligible (${ineligibleCounts(g.changedFiles, s)})`);
  }

  /** §79.2 `gate.guide.starting`: on when a start is decided, off once its run is stored `running` or it failed. */
  private setStarting(on: boolean): void {
    const store = this.host.gate.guide;
    if ((store.starting === true) === on) return;
    if (on) store.starting = true;
    else delete store.starting;
    this.host.changed(false);
  }

  /** §79.2: a review came back from its file — what it holds, in counts; no run starts before the next collection. */
  restored(): void {
    const g = this.host.gate;
    if (g.changedFiles.length === 0) return;
    const fresh = g.changedFiles.filter((f) => {
      const have = g.guide.files.get(f.path);
      return have !== undefined && guideIsFresh(have, f);
    }).length;
    this.host.log("info", `guide restored: fresh ${fresh}, missing ${this.missing().length} — no auto run`);
  }

  /** On every review change (the engine's persist): the fork of a run no longer stored (its round ended) stops. */
  sync(): void {
    const live = this.live;
    if (!live || !live.handle || live.stop || this.host.gate.guide.run?.guideId === live.guideId) return;
    live.stop = "dropped";
    void live.handle.cancel().catch(() => undefined);
  }

  /**
   * §79.2: the engine is about to stop every side query (a project closes or opens, the chat changes) — called before
   * `SideThreads.stopAll()`: a start in progress starts no fork, so none outlives them. The running fork stops with the
   * side queries.
   */
  stop(): void {
    this.epoch++;
  }

  /** An engine-made start (automatic, a continuation): a refusal is logged and recorded as a failed run. */
  private async startQuietly(trigger: GuideTrigger, files: readonly ChangedFile[], continued = false): Promise<void> {
    try {
      const run = await this.launch(trigger, files, continued);
      this.host.emit({ type: "guide", run: cloneGuideRun(run) });
    } catch (e) {
      // §79.2: launch's own catch clears `starting`, but its first checks (no_project, no_review) throw before it.
      if (!this.live) this.setStarting(false);
      const code = e instanceof CommandRefused ? e.code : "";
      const why = e instanceof Error ? e.message : String(e);
      this.host.log("warn", `guide: ${trigger} start refused: ${why}`);
      if (code !== "no_review" && code !== "no_project" && code !== "guide_running") this.recordFailed(trigger, files, firstLine(why));
    }
  }

  /** A start that never ran, recorded as the latest run (`failed`): the clients offer "다시" on its files. */
  private recordFailed(trigger: GuideTrigger, files: readonly ChangedFile[], error: string): void {
    const g = this.host.gate;
    const end = g.reviewEndTree;
    if (end === null) return;
    const at = this.iso();
    const run: GuideRun = { guideId: newGuideId(), status: "failed", trigger, paths: files.map((f) => f.path), endTree: end, startedAt: at, endedAt: at, error };
    g.guide.run = run;
    g.guide.queued = [];
    this.host.changed(true);
    this.host.emit({ type: "guide", run: cloneGuideRun(run) });
  }

  /**
   * Plans a run of `files` (taken in this order) and starts its fork; resolves with the run stored `running` (its lines
   * come as the fork writes them). `continued`: the next run of a chain (its prompt asks for file lines only). Throws what
   * `startFork` throws, `no_review` when the review went or B moved meanwhile, `guide_nothing` when no file could be read.
   */
  private async launch(trigger: GuideTrigger, files: readonly ChangedFile[], continued = false, again = false): Promise<GuideRun> {
    const g = this.host.gate;
    const end = g.reviewEndTree;
    if (!g.checkpoint) throw new CommandRefused("no_project");
    if (end === null || g.turnStartTree === null) throw new CommandRefused("no_review");
    const guideId = newGuideId();
    const epoch = this.epoch;
    let markEnded: () => void = () => {};
    const ended = new Promise<void>((r) => (markEnded = r));
    const live: Live = { guideId, endTree: end, startTree: g.turnStartTree, handle: null, stop: null, reader: new GuideReader(() => false), early: [], written: new Set(), stale: 0, overview: false, order: false, ended, end: () => markEnded() };
    this.live = live; // one at a time, from here
    this.setStarting(true); // §79.2: in this tick — before the patches are read and the fork starts
    try {
      // §79.3: a round of more than one turn says which turn changed each file and hunk.
      const turns = g.turnBaseTree !== null && g.turnBaseTree !== g.turnStartTree;
      const latestOf = async (f: ChangedFile, diff: FileDiff): Promise<boolean[] | undefined> => {
        if (!turns) return undefined;
        if (!f.changedThisTurn) return diff.hunks.map(() => false);
        try {
          const own = await g.diffRange(f.path, "turn");
          return own.truncated ? undefined : guideLatestHunks(diff, own.diff); // part of it unseen: no marks
        } catch {
          return undefined;
        }
      };
      const plan = await guidePlan(files, async (f) => {
        if (typeof f.blob !== "string") return null;
        try {
          const { diff } = await g.diffFor(f.path);
          return { lines: guideNumberedLines(diff, await latestOf(f, diff)), spans: guideHunkSpans(diff) };
        } catch {
          return null; // it left the list meanwhile
        }
      });
      if (this.epoch !== epoch) throw new CommandRefused(GUIDE_INTERRUPTED); // stopped while the patches were read
      if (plan.take.length === 0) throw new CommandRefused("guide_nothing");
      if (g.reviewEndTree !== end) throw new CommandRefused("no_review"); // B moved while the patches were read
      const s = this.host.settings();
      const check: GuideCheck = {
        guideId,
        files: new Map(
          plan.take.map((p) => {
            const language = guideLanguageOf(p.file.path);
            return [p.file.path, { blob: p.file.blob!, spans: p.spans, ...(language ? { language } : {}), known: language !== undefined && s.known.includes(language) }];
          }),
        ),
        listed: new Set(g.changedFiles.map((f) => f.path)),
        rel: (p) => guidePath(p, this.host.root()),
      };
      live.reader = new GuideReader((o) => {
        const line = guideCheckObject(o, check);
        if (line === null) return false;
        this.apply(live, line);
        return true;
      });
      const guides = new Map(
        g.changedFiles.flatMap((f) => {
          const have = g.guide.files.get(f.path);
          return have && guideIsFresh(have, f) ? [[f.path, have] as const] : [];
        }),
      );
      const model = this.host.model();
      live.handle = await this.host.startFork({
        key: `guide:${guideId}`,
        beside: true, // §79.2: the user's side questions keep their three slots
        prompt: guidePrompt({ settings: s, files: g.changedFiles, guides, run: plan.take, turns, continued }),
        // No web and no MCP server (startDetached's default), no session file: the patch is untrusted text; nothing changes.
        options: { persistSession: false, allowWeb: false, maxTurns: GUIDE_MAX_TURNS, system: GUIDE_SYSTEM, effort: GUIDE_EFFORT, ...(model ? { model } : {}) },
        onEvent: (ev) => {
          if (ev.type === "text_delta") live.reader.push(ev.text);
        },
      });
      if (this.epoch !== epoch) {
        // Stopped while it started: the side queries' stop may have missed it.
        void live.handle.cancel().catch(() => undefined);
        throw new CommandRefused(GUIDE_INTERRUPTED);
      }
      const truncated = plan.take.filter((p) => p.truncated).map((p) => p.file.path);
      const run: GuideRun = { guideId, status: "running", trigger, paths: plan.take.map((p) => p.file.path), endTree: end, startedAt: this.iso(), ...(truncated.length > 0 ? { truncated } : {}) };
      g.guide.run = run;
      g.guide.queued = plan.rest.map((f) => f.path);
      delete g.guide.starting; // saved and sent with the run below
      this.chainRuns = continued ? this.chainRuns + 1 : 1;
      if (!continued) this.chainAgain = again;
      const chain = trigger === "auto" ? `${this.chainRuns}/${GUIDE_AUTO_RUNS}` : `${this.chainRuns}`;
      this.host.log("info", `guide ${guideId} started: ${trigger}, ${run.paths.length} file(s) (+queued ${plan.rest.length}), truncated ${truncated.length}, chain ${chain}`);
      this.host.changed(true);
      // Lines the fork wrote before the run was stored follow the reply.
      setImmediate(() => this.flushEarly(live));
      const handle = live.handle;
      void handle.done.then((result) => this.finish(live, result));
      if (live.stop) void handle.cancel().catch(() => undefined);
      return cloneGuideRun(run);
    } catch (e) {
      if (this.live === live) this.live = null;
      this.setStarting(false);
      live.end();
      throw e;
    }
  }

  /** Lines read before the run was stored, applied now (in order). */
  private flushEarly(live: Live): void {
    const early = live.early;
    live.early = null;
    for (const line of early ?? []) this.apply(live, line);
  }

  /** §79.5: an accepted line — the overview / order replace the earlier one; a file is stored and sent while fresh. */
  private apply(live: Live, line: GuideLine): void {
    if (live.early) {
      live.early.push(line);
      return;
    }
    const g = this.host.gate;
    const store = g.guide;
    if (!store.run || store.run.guideId !== live.guideId) return; // the round ended meanwhile
    if (line.kind === "overview") {
      store.overview = line.lines;
      live.overview = true;
    } else if (line.kind === "order") {
      store.order = line.paths;
      live.order = true;
    } else {
      // B moved meanwhile, or A did (a commit outside carried in, §79.1): the line describes another patch.
      if (g.turnStartTree !== live.startTree || !guideIsFresh(line.file, g.changedFiles.find((f) => f.path === line.file.path))) {
        live.stale += 1;
        return;
      }
      store.files.set(line.file.path, line.file);
      live.written.add(line.file.path);
      this.host.emit({ type: "guide", run: cloneGuideRun(store.run), file: structuredClone(line.file) });
    }
    this.host.changed(false);
  }

  private finish(live: Live, result: SideQueryResult): void {
    this.flushEarly(live);
    live.reader.end(result.text);
    if (this.live === live) this.live = null;
    const g = this.host.gate;
    const run = g.guide.run;
    const yes = (b: boolean): string => (b ? "yes" : "no");
    const counts = `written ${live.written.size}/${run?.guideId === live.guideId ? run.paths.length : "?"}, dropped ${live.stale} (stale), overview ${yes(live.overview)}, order ${yes(live.order)}`;
    if (!run || run.guideId !== live.guideId) {
      this.host.log("info", `guide ${live.guideId} dropped: its round ended (${counts})`);
      live.end(); // the round ended meanwhile
      return;
    }
    const ended: GuideRun = { ...cloneGuideRun(run), endedAt: this.iso(), ...(result.costUSD > 0 ? { costUSD: result.costUSD } : {}) };
    if (live.stop === "cancelled") ended.status = "cancelled";
    else {
      const error =
        live.stop === "superseded" ? GUIDE_SUPERSEDED
        : result.stopReason === "interrupted" ? GUIDE_INTERRUPTED
        : result.error ? firstLine(result.error)
        : live.reader.valid === 0 ? GUIDE_NO_GUIDE
        : live.written.size === 0 && live.stale > 0 ? GUIDE_STALE // every file line came too late: "다시" writes them anew
        : null;
      ended.status = error === null ? "done" : "failed";
      if (error !== null) ended.error = error;
    }
    const cost = result.costUSD > 0 ? `, $${result.costUSD.toFixed(4)}` : "";
    this.host.log(ended.status === "failed" ? "warn" : "info", `guide ${live.guideId} ${ended.status}${ended.error ? `: ${ended.error}` : ""} — ${counts}${cost}`);
    g.guide.run = ended;
    // A stale run's queue still describes the patch as it is now: the chain goes on (its runs count as before).
    const goOn = ended.status === "done" || ended.error === GUIDE_STALE;
    if (!goOn) g.guide.queued = [];
    this.host.changed(true);
    this.host.emit({ type: "guide", run: cloneGuideRun(ended) });
    live.end();
    if (goOn && g.guide.queued.length > 0) void this.continueQueue(ended.trigger);
  }

  /**
   * §79.1: the next run (same trigger) for the queued files still without a fresh guide. An automatic chain stops after
   * `GUIDE_AUTO_RUNS` runs, or when `guideAuto` went off meanwhile: the queue empties and its files stay `missing`
   * ("해설 쓰기").
   */
  private async continueQueue(trigger: GuideTrigger): Promise<void> {
    if (this.live) return;
    const stop = trigger === "auto" && (!this.host.settings().auto || this.chainRuns >= GUIDE_AUTO_RUNS);
    const files = stop ? [] : this.queuedFiles();
    if (files.length === 0) {
      this.host.gate.guide.queued = [];
      this.host.changed(true);
      return;
    }
    await this.startQuietly(trigger, files, true);
  }
}
