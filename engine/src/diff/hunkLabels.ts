// MARK: §81.1 — docs/PROTOCOL.md §81.1: the declaration each hunk of a review diff changes (`DiffHunk.label`), in place of
// git's function context (the line above the hunk's first context line at column 0: the class line for an indented member,
// or with `diff=java` the method before the one changed). The new side's declaration spans (files/symbols.ts
// `declarationSpans`) for a hunk that adds lines, the old side's for one that only deletes.
import type { HunkLabel } from "../protocol.js";
import { declarationSpans, symbolLang, type DeclarationSpan } from "../files/symbols.js";
import type { DiffHunk, DiffLine, FileDiff } from "./parse.js";

/** A side larger than this (bytes) is not read for labels. */
export const LABEL_MAX_BYTES = 1024 * 1024;

/** Changed lines that say nothing about where the change is — blank, or closing brackets / separators only — count last. */
const FILLER = /^[\s)\]};,]*$/;

/** The innermost span holding `line`: the greatest depth; a tie, the later start. */
function innermost(spans: readonly DeclarationSpan[], line: number): DeclarationSpan | null {
  let best: DeclarationSpan | null = null;
  for (const s of spans) {
    if (line < s.start || line > s.end) continue;
    if (!best || s.depth > best.depth || (s.depth === best.depth && s.start > best.start)) best = s;
  }
  return best;
}

const keyOf = (s: DeclarationSpan): string => `${s.container ?? ""}\0${s.name}\0${s.kind}`;
const typeName = (container: string): string => container.slice(container.lastIndexOf(".") + 1);

/**
 * §81.1 the label of one hunk. Its changed lines are its added lines (new numbers, `spans.new`), else its deleted lines
 * (old numbers, `spans.old`, `side: "old"`), blank and bracket-only lines last; the label is the innermost declaration
 * holding the first of them any span holds. `change`: the declaration's line is one of those lines and the other side
 * declares fewer of that container, name and kind (a new method or overload — not a changed signature); `more`: the other
 * innermost declarations holding a changed line.
 */
export function hunkLabel(h: Pick<DiffHunk, "lines">, spans: { new: readonly DeclarationSpan[] | null; old: readonly DeclarationSpan[] | null }): HunkLabel | undefined {
  const added = h.lines.filter((l) => l.kind === "add");
  const side = added.length > 0 ? "new" : "old";
  const changed: DiffLine[] = side === "new" ? added : h.lines.filter((l) => l.kind === "del");
  const own = side === "new" ? spans.new : spans.old;
  if (!own || changed.length === 0) return undefined;
  const no = (l: DiffLine): number | null => (side === "new" ? l.newNo : l.oldNo);
  const ordered = [...changed.filter((l) => !FILLER.test(l.text)), ...changed.filter((l) => FILLER.test(l.text))];
  let label: DeclarationSpan | null = null;
  const others = new Set<DeclarationSpan>();
  for (const l of ordered) {
    const n = no(l);
    const s = n === null ? null : innermost(own, n);
    if (!s) continue;
    if (!label) label = s;
    else if (s !== label && !FILLER.test(l.text)) others.add(s);
  }
  if (!label) return undefined;
  let change: HunkLabel["change"];
  if (changed.some((l) => no(l) === label.line)) {
    const other = side === "new" ? spans.old : spans.new;
    const k = keyOf(label);
    if (own.filter((s) => keyOf(s) === k).length > (other ?? []).filter((s) => keyOf(s) === k).length) change = side === "new" ? "added" : "removed";
  }
  // A constructor is named by its type (JS `constructor`, Swift `init`).
  const name = label.kind === "constructor" && label.container && (label.name === "constructor" || label.name === "init") ? typeName(label.container) : label.name;
  return {
    name,
    kind: label.kind,
    ...(label.container ? { container: label.container } : {}),
    line: label.line,
    ...(side === "old" ? { side: "old" as const } : {}),
    ...(change ? { change } : {}),
    ...(others.size > 0 ? { more: others.size } : {}),
  };
}

/** What a side is read from — `GitCheckpoint` has both (kept structural, so this module stays free of git). */
export type ContentSource = {
  blobSize(tree: string, path: string): Promise<number | null>;
  fileContent(path: string, tree: string | null): Promise<Buffer>;
};
/** The two sides of a review diff: a path null where that side has no file. */
export type LabelSides = { oldPath: string | null; oldTree: string; newPath: string | null; newTree: string };

/** Spans per `tree:path` — a tree never changes, so an entry never goes stale; the newest few are kept. */
const SPANS_MAX = 32;
const spansCache = new Map<string, Promise<DeclarationSpan[] | null>>();

/** The declaration spans of `path` in `tree`; null when it is absent, over 1 MB, binary or not in a §62 language. */
function spansAt(src: ContentSource, tree: string, path: string): Promise<DeclarationSpan[] | null> {
  const lang = symbolLang(path);
  if (!lang || lang === "tld") return Promise.resolve(null);
  const key = `${tree}\0${path}`;
  const hit = spansCache.get(key);
  if (hit) {
    spansCache.delete(key);
    spansCache.set(key, hit);
    return hit;
  }
  const read = (async (): Promise<DeclarationSpan[] | null> => {
    const size = await src.blobSize(tree, path);
    if (size === null || size > LABEL_MAX_BYTES) return null;
    const buf = await src.fileContent(path, tree);
    return buf.includes(0) ? null : declarationSpans(path, buf.toString("utf8"));
  })().catch(() => {
    spansCache.delete(key); // a failed read is tried again next time
    return null;
  });
  spansCache.set(key, read);
  while (spansCache.size > SPANS_MAX) spansCache.delete(spansCache.keys().next().value!);
  return read;
}

/**
 * §81.1 on a review diff, in place: each hunk's `label` (absent when it has none). An `import` hunk (§81.2 — classes first)
 * has none. Best effort: never throws.
 */
export async function markLabels(diff: FileDiff, src: ContentSource, at: LabelSides): Promise<void> {
  for (const h of diff.hunks) delete h.label;
  if (diff.isBinary || diff.hunks.length === 0) return;
  try {
    const [newSpans, oldSpans] = await Promise.all([
      at.newPath !== null ? spansAt(src, at.newTree, at.newPath) : null,
      at.oldPath !== null ? spansAt(src, at.oldTree, at.oldPath) : null,
    ]);
    if (!newSpans && !oldSpans) return;
    for (const h of diff.hunks) {
      if (h.mechanical === "import") continue;
      const label = hunkLabel(h, { new: newSpans, old: oldSpans });
      if (label) h.label = label;
    }
  } catch {
    // best effort (§81.1): the diff goes without labels
  }
}
