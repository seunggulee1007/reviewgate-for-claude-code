/**
 * MARK: guide — docs/PROTOCOL.md §79.7 / §80.2: the guide's client state, in its own store (as the status line's): the
 * detail cache (the last `GuideFile` per path, from `guide` events and `file_diff.guide`; guide.ts `freshGuideFile` serves
 * it only while `gate.guide.files` lists the same blob and run), "diff에 해설 보이기" (localStorage `rg.guide.showInDiff`,
 * default on), the answer cards hidden from the diff for the app's run, and `guide_start` / `guide_cancel` with their
 * refusals in words (a toast). The heads, the run, `missing`, the overview and the order ride in `state.gate.guide`.
 */
import { create } from "zustand";
import type { EngineEvent, GuideFile } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "./engineRequest";
import { refusalMessage } from "./errorCodes";
import { t } from "./i18n";
import { showToast } from "./toast";

export const GUIDE_SHOW_KEY = "rg.guide.showInDiff";

function readShow(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(GUIDE_SHOW_KEY) !== "false";
  } catch {
    return true;
  }
}

type GuideStore = {
  /** The detail cache: the last guide of each path (check it with guide.ts `freshGuideFile`). */
  files: Record<string, GuideFile>;
  /** "diff에 해설 보이기": off hides the block rows and the gutter marks (the header line, list marks and overview stay). */
  showInDiff: boolean;
  /** §80.2 ×: answer cards taken off the diff for the app's run (the thread stays in the side panel). */
  hiddenCards: Record<string, true>;
  /** §79.2: this window's `guide_start` is in flight (Core `GuideStore.isStarting`): the guide counts as busy meanwhile. */
  starting: boolean;
  put(file: GuideFile): void;
  setShowInDiff(on: boolean): void;
  hideCard(threadId: string): void;
};

export const useGuide = create<GuideStore>((set) => ({
  files: {},
  showInDiff: readShow(),
  hiddenCards: {},
  starting: false,
  put(file) {
    if (!file || typeof file.path !== "string" || !Array.isArray(file.blocks)) return;
    set((s) => ({ files: { ...s.files, [file.path]: file } }));
  },
  setShowInDiff(on) {
    try {
      localStorage.setItem(GUIDE_SHOW_KEY, String(on));
    } catch {
      // blocked storage: the choice lasts until the window reloads
    }
    set({ showInDiff: on });
  },
  hideCard(threadId) {
    set((s) => ({ hiddenCards: { ...s.hiddenCards, [threadId]: true } }));
  },
}));

/** `guide {run, file?}`: a written file goes into the cache (the state carries the rest). True when it was one. */
export function applyGuideEvent(ev: EngineEvent): boolean {
  if (ev.type !== "guide") return false;
  if (ev.file) useGuide.getState().put(ev.file);
  return true;
}

/** A refusal of `guide_start` / `guide_cancel` in the user's words. */
export function guideRefusal(e: unknown): string {
  const r = refusalOf(e);
  switch (r.code) {
    case "guide_running":
      return t("The guide is being written");
    case "guide_nothing":
      return t("Every file has a guide");
    case "no_review":
      return t("There are no files to review");
    case "unknown_command":
      return t("Update ReviewGate to write a guide");
    case "interrupted": // the side queries were stopped as it started: a project closed, a chat switch (§79.2 Stopping)
      return t("The project or chat changed as it started, so it stopped");
    default:
      return refusalMessage(r);
  }
}

type Bridge = Parameters<typeof engineRequest>[1];

/** "해설 쓰기" (`{}`), "해설 다시 쓰기" / "다시" (`{paths: [path]}`): null, or the refusal (also shown as a toast). */
export async function startGuide(args: { paths?: string[]; rewrite?: boolean } = {}, bridge?: Bridge): Promise<string | null> {
  if (useGuide.getState().starting) return null; // a second click while the first is on its way
  useGuide.setState({ starting: true });
  try {
    await engineRequest({ type: "guide_start", ...(args.paths ? { paths: args.paths } : {}), ...(args.rewrite ? { rewrite: true } : {}) }, bridge);
    return null;
  } catch (e) {
    const text = guideRefusal(e);
    showToast(text);
    return text;
  } finally {
    useGuide.setState({ starting: false });
  }
}

/** "해설 멈추기": null when it stopped, or had ended (or been replaced) meanwhile — no refusal, as on the Mac. */
export async function cancelGuide(guideId: string, bridge?: Bridge): Promise<string | null> {
  try {
    await engineRequest({ type: "guide_cancel", guideId }, bridge);
    return null;
  } catch (e) {
    const code = refusalOf(e).code;
    if (code === "not_running" || code === "unknown_guide") return null;
    const text = guideRefusal(e);
    showToast(text);
    return text;
  }
}
