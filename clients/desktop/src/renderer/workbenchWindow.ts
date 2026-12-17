/** The window that has a workbench open, before the workbench is removed (both removal dialogs and the automatic clean-up). */
import { t } from "./i18n";

/** Closes it; why the workbench must stay, null: go on. With `force` the engine would delete what was just saved there (§83.7). */
export async function workbenchHeld(path: string): Promise<string | null> {
  const said = await window.rg?.closeProjectInWindow?.(path).catch(() => null);
  if (said === "kept") return t("Nothing was removed — a file is still being edited in its window");
  if (said === "saved") return t("Nothing was removed — a file was just saved in its window");
  return null;
}
