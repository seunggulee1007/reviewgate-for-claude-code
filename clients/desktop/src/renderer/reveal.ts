/**
 * "Show in Explorer": what main did with the path (main/revealInProject.ts) — a refusal is said in a toast, each in its own
 * words; "shown" says nothing.
 */
import type { RevealResult } from "../shared/ipc";
import { t } from "./i18n";
import { showToast } from "./toast";

export function sayRevealResult(r: RevealResult | undefined): void {
  if (!r || r === "shown") return;
  if (r === "not_found") showToast(t("It is not on disk any more"));
  else if (r === "no_project") showToast(t("Open a project first"));
  else if (r === "outside_project") showToast(t("This path is outside the project"));
  else showToast(t("This version can't do that — update ReviewGate")); // bad_request: main and the page disagree
}

/** An absolute path in the file manager (`rg:showItemInFolder`), and why not when main refuses it. */
export function showItemInFolder(path: string): void {
  void window.rg.showItemInFolder(path).then(sayRevealResult);
}
