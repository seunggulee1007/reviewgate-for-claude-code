/**
 * MARK: guide — docs/PROTOCOL.md §79.7 / §80.2: the rules the guide's screens share, pure and unit-tested (guide.test.ts,
 * the same vectors as Core): a file's status (writing / failed), the known-language rule applied at once, the detail
 * cache's freshness, where a block's row goes among the shown lines, the gutter's risk marks, the level marks, the
 * reasons "해설 쓰기" is off, and where an inline answer card sits (§80.2).
 */
import type { DiffLine, GateState, GuideBlock, GuideFile, GuideFileHead, GuideLevel, GuideRisk, GuideState, GuideSyntax, SideThread } from "@reviewgate/engine";
import { t } from "./i18n";
import { GUIDE_LANGUAGES, guideKnownDetailOf, guideKnownLanguagesOf } from "../shared/guideSettings";

// ---------------------------------------------------------------- the settings, at once

/** What the settings say now (§79.7 "Known languages, at once"): the known ids and what such a file gets. */
export type GuidePrefs = { known: readonly string[]; detail: "risks" | "off" };
export const NO_GUIDE_PREFS: GuidePrefs = { known: [], detail: "risks" };

export function guidePrefsOf(settings: { guideKnownLanguages?: unknown; guideKnownDetail?: unknown } | null | undefined): GuidePrefs {
  if (!settings) return NO_GUIDE_PREFS;
  return { known: guideKnownLanguagesOf(settings.guideKnownLanguages), detail: guideKnownDetailOf(settings.guideKnownDetail) };
}

/** The file is in a language the user reads fluently (by the settings now; a file without a language never is). */
export function isKnownFile(head: Pick<GuideFileHead, "language">, prefs: GuidePrefs): boolean {
  return head.language !== undefined && prefs.known.includes(head.language);
}

export type GuideLanguageRow = (typeof GUIDE_LANGUAGES)[number];

/** §79.6: `path`'s language by its extension (case-insensitive), as the engine's `guideLanguageOf`; null: none. */
export function guideLanguageOfPath(path: string): GuideLanguageRow | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  return GUIDE_LANGUAGES.find((l) => (l.exts as readonly string[]).includes(ext)) ?? null;
}

/**
 * §79.7: the language of `path` when the user knows it — its guide's, else its extension's (a known language's file with
 * "해설 안 함" has no guide to say it): the menus say so and offer "이 언어도 해설해 주세요". (Core `GuideStore.knownLanguage(of:)`.)
 */
export function knownGuideLanguage(path: string, head: Pick<GuideFileHead, "language"> | null | undefined, prefs: GuidePrefs): GuideLanguageRow | null {
  const id = head?.language ?? guideLanguageOfPath(path)?.id;
  if (!id || !prefs.known.includes(id)) return null;
  return GUIDE_LANGUAGES.find((l) => l.id === id) ?? null;
}

/** The head as shown: null with "해설 안 함" for a known file (no mark, no summary, no rows). */
export function shownHead(head: GuideFileHead | null | undefined, prefs: GuidePrefs): GuideFileHead | null {
  if (!head) return null;
  return isKnownFile(head, prefs) && prefs.detail === "off" ? null : head;
}

/** The blocks as shown: a known file's keep their level and risks only (no `does`, no syntax; a block without risks goes). */
export function shownBlocks(file: GuideFile | null | undefined, prefs: GuidePrefs): GuideBlock[] {
  if (!file || !shownHead(file, prefs)) return [];
  if (!isKnownFile(file, prefs)) return file.blocks;
  const out: GuideBlock[] = [];
  for (const b of file.blocks) {
    if (!b.risks || b.risks.length === 0) continue;
    out.push({ start: b.start, end: b.end, level: b.level, risks: b.risks });
  }
  return out;
}

// ---------------------------------------------------------------- state

/** `gate.guide` (absent: an engine before §79 — the guide is hidden and "해설 쓰기" says to update). */
export function guideOf(gate: Pick<GateState, "guide">): GuideState | null {
  const g = gate.guide;
  return g && typeof g === "object" ? g : null;
}

/** The fresh guide's head of `path` (null: none). */
export function guideHead(guide: GuideState | null | undefined, path: string): GuideFileHead | null {
  return guide?.files.find((f) => f.path === path) ?? null;
}

export type GuideFileStatus = "writing" | "failed" | null;

/**
 * §79.7, the same rule on both clients. *writing*: the run is running, the file is in its `paths` or `queued`, and it has
 * no guide from this run. *failed*: not writing, the file is in `missing` and in the latest run's `paths`, and that run
 * described this B (`endTree` is `gate.reviewEndTree`: a run superseded by a newer B does not count) or ended `stale` (an
 * older B by its own account: its files are still to write, so "다시" offers them) — never without a B. Otherwise none.
 */
export function guideFileStatus(path: string, guide: GuideState | null | undefined, reviewEndTree: string | null | undefined): GuideFileStatus {
  const run = guide?.run;
  if (!guide || !run) return null;
  if (run.status === "running" && (run.paths.includes(path) || guide.queued.includes(path)) && guideHead(guide, path)?.guideId !== run.guideId) return "writing";
  if (!reviewEndTree) return null; // no review (no B): a failed run counts for none, stale or not — Core's rule too
  if (guide.missing.includes(path) && run.paths.includes(path) && (run.endTree === reviewEndTree || run.error === "stale")) return "failed";
  return null;
}

const NO_PATHS: readonly string[] = [];

/**
 * §79.2 / §79.7: a run runs or one is on its way — the engine decided a start (`gate.guide.starting`) or this window's
 * `guide_start` is in flight (`starting`, guideStore's). Nothing says "no guide" meanwhile, nothing starts another.
 * (Core `GuideStore.isBusy`.)
 */
export function guideBusy(guide: GuideState | null | undefined, starting = false): boolean {
  return starting || guide?.run?.status === "running" || guide?.starting === true;
}

/**
 * §79.7: the files without a guide while no run is live nor on its way — "해설 없는 파일 N개 · 모두 쓰기" above the lists. A
 * review restored after a restart or files that came outside a turn get no automatic guide (§79.1), so they are said.
 * (Core `GuideStore.unwritten`.)
 */
export function unwrittenGuideFiles(guide: GuideState | null | undefined, starting = false): readonly string[] {
  return guide && !guideBusy(guide, starting) ? guide.missing : NO_PATHS;
}

/** §79.7: `path` has no guide and nothing says why (no run live, the latest did not fail on it): "해설 없음 · 쓰기". */
export function isUnwrittenGuide(path: string, guide: GuideState | null | undefined, reviewEndTree: string | null | undefined, starting = false): boolean {
  return unwrittenGuideFiles(guide, starting).includes(path) && guideFileStatus(path, guide, reviewEndTree) === null;
}

/** A failed run's `error` (English on the wire) in the user's words; the CLI's own line as it is. (Core `GuideText.runError`.) */
export function guideRunError(error: string | undefined): string | null {
  if (!error) return null;
  switch (error) {
    case "interrupted":
      return t("It was stopped");
    case "interrupted (ReviewGate was closed)":
      return t("ReviewGate was closed while it was writing");
    case "superseded":
      return t("A newer change came in while it was writing");
    case "no_guide":
      return t("The answer held no guide");
    case "stale":
      return t("The files changed while it was writing");
    case "side_limit":
      return t("Three side questions are already running — wait for one to finish.");
    default:
      return error;
  }
}

/** §79.7 detail cache: the last `GuideFile` of `path` while `gate.guide.files` lists it with the same blob and run. */
export function freshGuideFile(cache: Readonly<Record<string, GuideFile>>, guide: GuideState | null | undefined, path: string): GuideFile | null {
  const file = cache[path];
  const head = guideHead(guide, path);
  return file && head && head.blob === file.blob && head.guideId === file.guideId ? file : null;
}

/** "해설 쓰기" (`guide_start {}`) is off with this reason, else null. `starting`: this window's start is in flight. */
export function writeGuideBlocker(gate: Pick<GateState, "guide" | "reviewEndTree">, files: number, starting = false): string | null {
  const guide = guideOf(gate);
  if (!guide) return t("Update ReviewGate to write a guide");
  if (!gate.reviewEndTree || files === 0) return t("There are no files to review");
  if (guideBusy(guide, starting)) return t("The guide is being written");
  if (guide.missing.length === 0) return t("Every file has a guide");
  return null;
}

/** "해설 다시 쓰기" of one file (`guide_start {paths}`): off while a run runs or one is on its way (no second click's toast). */
export function rewriteGuideBlocker(gate: Pick<GateState, "guide">, starting = false): string | null {
  const guide = guideOf(gate);
  if (!guide) return t("Update ReviewGate to write a guide");
  return guideBusy(guide, starting) ? t("The guide is being written") : null;
}

// ---------------------------------------------------------------- marks

/** The level mark: routine a faint dot, check ●, risk ▲. */
export function levelMark(level: GuideLevel): string {
  return level === "risk" ? "▲" : level === "check" ? "●" : "·";
}

/** The mark's colour class (the clients' risk colours). */
export function levelTone(level: GuideLevel): string {
  return level === "risk" ? "red" : level === "check" ? "orange" : "faint";
}

/** The level in words (the mark's accessible name). */
export function levelWord(level: GuideLevel): string {
  return level === "risk" ? t("Risk") : level === "check" ? t("Check") : t("Nothing notable");
}

/** One line of a block's row: what it does; a known file's block, its first risk instead. */
export function blockLine(block: GuideBlock): string {
  return block.does ?? block.risks?.[0]?.text ?? "";
}

// ---------------------------------------------------------------- placement

/** A line of the diff as placement reads it. */
export type PlacedLine = Pick<DiffLine, "id" | "kind" | "newNo">;

/** §79.7: one row the guide draws above a line — a block's own row, or the notes of a block moved right above their line. */
export type GuideRow = {
  /** The block the row belongs to: its level, `does` and chips (counting all its notes), and whether it is open. */
  block: GuideBlock;
  /** Absent: the block's own row; a line: the row of the block's notes on that line, drawn right above it. */
  line?: number;
  /** The notes this row shows when its block is open (the block's own row: those that did not move). */
  risks: GuideRisk[];
  syntax: GuideSyntax[];
};

/**
 * §79.7 block rows: each block's row goes above the first shown added or context line whose new number is in
 * [`start`, `end`], moved up above the removed lines directly before that line in the same hunk; a block with nothing
 * shown in its range has no row. A risk or syntax note naming another shown line of its block gets a row of its own right
 * above that line (the same move above the removed lines before it), one per line; the rest — no line, the block row's
 * own line, a line not shown — stay in the block's row. `shown`: the lines on screen in order, each hunk from its header (a
 * fold ends a hunk's shown lines). Returns the rows above each line id. (Core `GuidePlacement.rows`, the same vectors.)
 */
export function placeGuideRows(shown: readonly PlacedLine[], blocks: readonly GuideBlock[]): Map<number, GuideRow[]> {
  const out = new Map<number, GuideRow[]>();
  if (blocks.length === 0 || shown.length === 0) return out;
  const sorted = [...blocks].sort((a, b) => a.start - b.start);
  // The id a row above the shown line at `i` goes above: moved up over the removed lines right before it.
  const anchor = (i: number) => {
    let at = i;
    while (at > 0 && shown[at - 1]!.kind === "del") at--;
    return shown[at]!.id;
  };
  const push = (id: number, row: GuideRow) => out.set(id, [...(out.get(id) ?? []), row]);
  const indexOf = new Map<number, number>();
  const firsts: { block: GuideBlock; at: number }[] = [];
  const placed = new Set<GuideBlock>();
  for (let i = 0; i < shown.length; i++) {
    const line = shown[i]!;
    if ((line.kind !== "add" && line.kind !== "context") || line.newNo === null) continue;
    if (!indexOf.has(line.newNo)) indexOf.set(line.newNo, i);
    const block = blockAt(sorted, line.newNo);
    if (!block || placed.has(block)) continue;
    placed.add(block);
    firsts.push({ block, at: i });
  }
  for (const { block, at } of firsts) {
    const first = shown[at]!.newNo;
    // The index of a note's line when the note moves: inside the block, not the block row's line, and shown.
    const moved = (line: number | undefined) => (line !== undefined && line !== first && line >= block.start && line <= block.end ? indexOf.get(line) : undefined);
    const own: GuideRow = { block, risks: [], syntax: [] };
    const byLine = new Map<number, GuideRow>();
    const lineRow = (line: number) => byLine.get(line) ?? byLine.set(line, { block, line, risks: [], syntax: [] }).get(line)!;
    for (const r of block.risks ?? []) (moved(r.line) === undefined ? own : lineRow(r.line!)).risks.push(r);
    for (const s of block.syntax ?? []) (moved(s.line) === undefined ? own : lineRow(s.line!)).syntax.push(s);
    push(anchor(at), own);
    for (const line of [...byLine.keys()].sort((a, b) => a - b)) push(anchor(indexOf.get(line)!), byLine.get(line)!);
  }
  return out;
}

/** The block whose range holds `line` (blocks sorted by start, never overlapping). */
function blockAt(sorted: readonly GuideBlock[], line: number): GuideBlock | null {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = sorted[mid]!;
    if (line < b.start) hi = mid - 1;
    else if (line > b.end) lo = mid + 1;
    else return b;
  }
  return null;
}

/** §79.7: a risk with a `line` marks that new-side line's gutter (▲) — the risk texts of a line, one per line. */
export function riskLines(blocks: readonly GuideBlock[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const b of blocks) {
    for (const r of b.risks ?? []) {
      if (typeof r.line !== "number" || !r.text) continue;
      const cur = out.get(r.line);
      out.set(r.line, cur ? `${cur}\n${r.text}` : r.text);
    }
  }
  return out;
}

// ---------------------------------------------------------------- §81.3 the overview's file names

/** A piece of an overview line: plain text, or a file name that names one review file (`path`, a link). */
export type OverviewPart = { text: string; path?: string };

/**
 * §81.3: the file names in an overview line that name exactly one review file — its path with a folder in it (first,
 * whatever else ends with it), a tail of it from a folder on ("order/OrderService.java"), or its file name when no other
 * review file has that name (a root file's path is its name: two `README.md`, none); each a link to its first change. A name is a whole run of ASCII path characters (letters, digits, _ - . / @) with
 * a "." or a "/" in it, a leading "./" dropped: the words around it — a Korean particle ("OrderService.java에서"), a
 * ":42" — and a sentence's closing "." are not part of it; one that starts with "/" (a web address's "//host") is none.
 * Exact case; nothing else in the line is parsed (plain text, §79.7). The Mac's Core `GuideOverviewLinks` keeps the same
 * rule: both read the vectors in `engine/test/fixtures/overviewLinks.json`.
 */
export function overviewParts(line: string, paths: readonly string[]): OverviewPart[] {
  const out: OverviewPart[] = [];
  let from = 0;
  for (const m of line.matchAll(/[A-Za-z0-9_@\-./]+/g)) {
    const text = m[0].replace(/\.+$/, "");
    const path = reviewFileNamed(text, paths);
    if (path === null) continue;
    if (m.index > from) out.push({ text: line.slice(from, m.index) });
    out.push({ text, path });
    from = m.index + text.length;
  }
  if (from < line.length) out.push({ text: line.slice(from) });
  return out;
}

/** The one review file `name` names (overviewParts' rule); null when none or more than one. */
function reviewFileNamed(name: string, paths: readonly string[]): string | null {
  const key = name.startsWith("./") ? name.slice(2) : name;
  if (key === "" || key.startsWith("/") || !/[./]/.test(key)) return null;
  if (key.includes("/") && paths.includes(key)) return key;
  const hits = key.includes("/") ? paths.filter((p) => p.endsWith(`/${key}`)) : paths.filter((p) => p.slice(p.lastIndexOf("/") + 1) === key);
  return hits.length === 1 ? hits[0]! : null;
}

// ---------------------------------------------------------------- §80.2 inline answer cards

/** The current chat's threads asked at the code of `path` (no history, PR or quote anchor), not hidden, oldest first. */
export function inlineThreads(threads: readonly SideThread[], path: string, hidden: Readonly<Record<string, true>> = {}): SideThread[] {
  return threads
    .filter((th) => {
      const a = th.anchor;
      return a?.inline === true && a.path === path && !a.entryId && !a.pr && !a.quote && !hidden[th.id];
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Where the cards of a file sit: under a line (`side:line`), under a hunk's header, under the file's header. */
export type PlacedCards = {
  lines: Map<string, SideThread[]>;
  hunks: Map<number, SideThread[]>;
  file: SideThread[];
  /** Asked about another version of the file (folded, "이전 버전에 대한 질문이에요"). */
  earlier: Set<string>;
};

/**
 * §80.2: under `line` on its side, else under the hunk `hunkId`'s header, else under the file header — oldest first. A card
 * whose `blob` is not the file's current one is folded, and with a `hunkId` sits under the file header (hunk ids belong to
 * one diff). A line or hunk the diff does not have, and (a range other than the whole review, §34.1) an old-side line or a
 * hunk, go under the file header too: nothing disappears.
 */
export function placeCards(
  threads: readonly SideThread[],
  diff: { blob: string | undefined; lines: ReadonlySet<string>; hunks: ReadonlySet<number>; wholeReview: boolean },
): PlacedCards {
  const out: PlacedCards = { lines: new Map(), hunks: new Map(), file: [], earlier: new Set() };
  const push = <K>(map: Map<K, SideThread[]>, key: K, th: SideThread) => map.set(key, [...(map.get(key) ?? []), th]);
  for (const th of threads) {
    const a = th.anchor!;
    const earlier = a.blob !== undefined && a.blob !== diff.blob;
    if (earlier) out.earlier.add(th.id);
    if (typeof a.line === "number") {
      const side = a.side === "old" ? "old" : "new";
      const key = `${side}:${a.line}`;
      if ((side === "new" || diff.wholeReview) && diff.lines.has(key)) push(out.lines, key, th);
      else out.file.push(th);
    } else if (typeof a.hunkId === "number" && !earlier && diff.wholeReview && diff.hunks.has(a.hunkId)) push(out.hunks, a.hunkId, th);
    else out.file.push(th);
  }
  return out;
}
