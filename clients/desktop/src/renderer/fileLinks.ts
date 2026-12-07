/**
 * §81.3 (docs/PROTOCOL.md): links keep your place — the pure parts. A "↳ 쓰는 코드" chip opens the used file at `lines[i]`
 * (its declaration of `names[i]`), a "↰ 쓰는 곳" chip the using file at `usedAt[i]` (its first added line that uses it), a
 * turn-summary row the file at its first change; the diff brings that row into view — or, for a line it does not show
 * (outside the range), the first shown line after it. nav/reviewLinks.ts opens them with Back history.
 */
import type { DiffLine, FileDiff, FileUse } from "@reviewgate/engine";
import type { RevealMode } from "./nav/navStore";
import { mechanicalOf } from "./diffFold";

/**
 * `use.lines` / `use.usedAt` as sent — whole positive line numbers, as many as `names`; null for none, or for one of
 * another length (an engine that disagrees with itself is not trusted with a line).
 */
export function linkLines(use: Pick<FileUse, "names" | "lines" | "usedAt">, key: "lines" | "usedAt"): number[] | null {
  const lines: unknown = use[key];
  if (!Array.isArray(lines) || !Array.isArray(use.names) || lines.length !== use.names.length || lines.length === 0) return null;
  return lines.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0) ? (lines as number[]) : null;
}

/**
 * The diff row a reveal lands on: the line exactly (a new-side line); `near` — else the first new-side line after it, else
 * the last one before it, else the first change; `first` — the first added or removed line, past the parts §81.2 folds
 * (only imports / only whitespace) when another part has one. Undefined: nothing to land on.
 */
export function revealRow(diff: FileDiff, ask: { line: number; mode?: RevealMode }): DiffLine | undefined {
  const all = diff.hunks.flatMap((h) => h.lines);
  const changeIn = (lines: readonly DiffLine[]) => lines.find((l) => l.kind === "add" || l.kind === "del");
  const firstChange = () => changeIn(all);
  if (ask.mode === "first") return changeIn(diff.hunks.filter((h) => mechanicalOf(h) === null).flatMap((h) => h.lines)) ?? firstChange();
  const shown = all.filter((l) => l.newNo !== null && l.kind !== "del" && l.kind !== "hunkHeader");
  const exact = shown.find((l) => l.newNo === ask.line);
  if (exact || ask.mode !== "near") return exact;
  return shown.find((l) => l.newNo! > ask.line) ?? shown[shown.length - 1] ?? firstChange();
}
