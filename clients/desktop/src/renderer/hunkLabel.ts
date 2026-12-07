/**
 * §81.1 (docs/PROTOCOL.md): a review hunk's header names the declaration it changes — the engine's `DiffHunk.label` — in
 * place of git's function context (the class line above an indented member, or the method before the one changed):
 * "OrderService › cancelOrder()", then " · New" / " · Removed" when the hunk adds / removes it and " +N more" for other
 * declarations it touches. Where the row is narrow the range shrinks to the new start line ("+38") so the name stays in
 * view; the tooltip keeps git's whole header. Pure (hunkLabel.test.ts).
 */
import type { DefinitionKind, HunkLabel } from "@reviewgate/engine";
import { t } from "./i18n";

/** The kinds that read as a call: "cancelOrder()". */
const CALLABLE: ReadonlySet<string> = new Set<DefinitionKind>(["function", "method", "constructor"]);

/** A wire label as shown; null for none or junk (an older engine sends none — git's header shows as before). */
export function readHunkLabel(v: unknown): HunkLabel | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const name = typeof o["name"] === "string" ? o["name"].trim() : "";
  if (!name) return null;
  const kind = (typeof o["kind"] === "string" ? o["kind"] : "") as DefinitionKind;
  const line = typeof o["line"] === "number" && Number.isFinite(o["line"]) ? o["line"] : 0;
  const container = typeof o["container"] === "string" && o["container"].trim() ? o["container"].trim() : undefined;
  const change = o["change"] === "added" || o["change"] === "removed" ? o["change"] : undefined;
  const more = typeof o["more"] === "number" && Number.isInteger(o["more"]) && o["more"] > 0 ? o["more"] : undefined;
  return { name, kind, line, ...(container ? { container } : {}), ...(o["side"] === "old" ? { side: "old" as const } : {}), ...(change ? { change } : {}), ...(more ? { more } : {}) };
}

/** "OrderService › cancelOrder() · New +1 more" (Korean "… · 새로 추가 외 1개"). */
export function hunkLabelText(label: HunkLabel): string {
  const name = `${label.container ? `${label.container} › ` : ""}${label.name}${CALLABLE.has(label.kind) ? "()" : ""}`;
  const changed = label.change === "added" ? t("{0} · New", name) : label.change === "removed" ? t("{0} · Removed", name) : name;
  return label.more !== undefined && label.more > 0 ? t("{0} +{1} more", changed, label.more) : changed;
}

/** A hunk header line split for the label: git's range ("@@ -38,7 +38,9 @@"), the short one ("+38") and git's context. */
export type HunkHeaderParts = { range: string; short: string | null; context: string };

const HEADER = /^(@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@)(.*)$/;

export function hunkHeaderParts(header: string): HunkHeaderParts {
  const m = HEADER.exec(header);
  if (!m) return { range: header, short: null, context: "" };
  return { range: m[1]!, short: `+${m[2]}`, context: m[3]!.trim() };
}
