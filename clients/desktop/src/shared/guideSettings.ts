/**
 * MARK: guide — docs/PROTOCOL.md §79.7: the guide's settings as main sends them (`engineSettings`) and the renderer reads
 * them (the known-language rule applied at once): unknown language ids dropped, each once; the detail "risks" unless "off".
 */
// The language list comes from protocol.ts itself, not the engine's index: the renderer bundles this file, and the index
// pulls in the whole engine (git, the Agent SDK, node:*), which Vite cannot build for the browser.
import { GUIDE_LANGUAGES, type GuideKnownDetail, type GuideLanguageId } from "../../../../engine/src/protocol";

export { GUIDE_LANGUAGES };

const IDS: ReadonlySet<string> = new Set(GUIDE_LANGUAGES.map((l) => l.id));

/** `guideKnownLanguages` as the engine takes it: the known ids of §79.6, each once, in the order given. */
export function guideKnownLanguagesOf(v: unknown): GuideLanguageId[] {
  if (!Array.isArray(v)) return [];
  const out: GuideLanguageId[] = [];
  for (const id of v) if (typeof id === "string" && IDS.has(id) && !out.includes(id as GuideLanguageId)) out.push(id as GuideLanguageId);
  return out;
}

/** `guideKnownDetail`: "off" only when set so; anything else is the default "risks". */
export function guideKnownDetailOf(v: unknown): GuideKnownDetail {
  return v === "off" ? "off" : "risks";
}
