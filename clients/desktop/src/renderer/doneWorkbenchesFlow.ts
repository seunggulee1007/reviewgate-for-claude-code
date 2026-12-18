/**
 * MARK: task-rules — docs/PROTOCOL.md §75.5 on Windows: finished workbenches. The window asks (`workbench_done_scan`) when its
 * project opens, every hour while it is open and from the workbench list's "끝난 워크벤치 찾기"; the items wait here for the
 * sidebar's quiet notice ("끝난 워크벤치 3개 · 정리…"), the "끝남" tag of the list and the clean-up sheet. With "끝난
 * 워크벤치 자동 정리" on (the default) an automatic scan removes, branch too, every item without a warning that is not this
 * window's own — and says how many. An engine without the scan (`unknown_command`) shows nothing. Which rows are ticked or
 * removable is doneWorkbenches.ts.
 */
import { create } from "zustand";
import type { EngineCommand } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "./engineRequest";
import { refusalMessage } from "./errorCodes";
import { autoRemovable, doneItemsOf, newSinceTicked, removeForce, type WorkbenchDone } from "./doneWorkbenches";
import { t } from "./i18n";
import { samePathLoose } from "./newProject";
import { isShadowProject } from "./noGit";
import { useStore } from "./store";
import { showToast } from "./toast";
import { workbenchHeld } from "./workbenchWindow";

type Bridge = Parameters<typeof engineRequest>[1];

export type DoneState = {
  items: WorkbenchDone[];
  /** False once the engine answered `unknown_command` (no notice, the menu item off with the reason). */
  supported: boolean;
  scanning: boolean;
  /** The project the items are of (a switch forgets them). */
  root: string | null;
  /** The notice was dismissed for this set of folders (it comes back when the set changes). */
  dismissed: string | null;
};

export const useDoneWorkbenches = create<DoneState>(() => ({ items: [], supported: true, scanning: false, root: null, dismissed: null }));

export const doneKey = (items: readonly WorkbenchDone[]): string => items.map((i) => i.path).sort().join("\n");

const log = (line: string) => useStore.setState((s) => ({ logs: [...s.logs, line].slice(-500) }));

/**
 * One `workbench_remove {path, deleteBranch, force}` (force for a row with a warning the user ticked anyway), the window that
 * has it (in this app) closed first; `item`: the row as it was when ticked; `note`: why not, or what was kept.
 */
export async function removeDoneWorkbench(item: WorkbenchDone, deleteBranch: boolean, force = removeForce(item), bridge?: Bridge): Promise<{ removed: boolean; note: string | null }> {
  try {
    const held = await workbenchHeld(item.path);
    if (held) return { removed: false, note: held };
    // Ticked for the warnings it had: what was changed there since the scan is not what the user gave up.
    if (force) {
      const items = doneItemsOf(await engineRequest({ type: "workbench_done_scan", fetch: false } as unknown as EngineCommand, bridge));
      useDoneWorkbenches.setState((s) => ({ items: s.items.map((i) => items.find((n) => n.path === i.path) ?? i) }));
      const now = items.find((i) => samePathLoose(i.path, item.path) && i.branch === item.branch);
      if (!now) return { removed: false, note: t("No longer listed as finished") };
      const fresh = newSinceTicked(item, now);
      if (fresh.length > 0) return { removed: false, note: fresh.join(" · ") };
    }
    // The head and branch of the row as ticked: the engine refuses one whose HEAD or branch changed since (a commit made
    // there meanwhile), forced or not.
    const seen = { ...(item.head ? { head: item.head } : {}), ...(item.branch ? { branch: item.branch } : {}) };
    const reply = (await engineRequest({ type: "workbench_remove", path: item.path, force, deleteBranch, ...seen } as EngineCommand, bridge)) as { branchKept?: unknown };
    // §75.3: the folder is gone but git kept the branch (`branchKept`: git's own line) — said short, logged in full.
    if (typeof reply?.branchKept === "string" && reply.branchKept) {
      log(`[info] workbench_remove: branch kept: ${reply.branchKept}`);
      return { removed: true, note: t("Removed — the branch was kept") };
    }
    return { removed: true, note: null };
  } catch (e) {
    const r = refusalOf(e);
    log(`[warn] workbench_remove: ${r.error}`);
    // §75.3: a live session holds it (`worktree_locked:<pid>`), or it has changes and no force (`worktree_dirty`).
    if (r.code === "worktree_locked" || r.code === "locked") return { removed: false, note: t("Open in another window") };
    if (r.code === "worktree_dirty") return { removed: false, note: t("Has uncommitted changes") };
    if (r.code === "worktree_head_changed") {
      // Looked at again: the row shows the new commit, and only the user ticks it again.
      const items = doneItemsOf(await engineRequest({ type: "workbench_done_scan", fetch: false } as unknown as EngineCommand, bridge).catch(() => null));
      useDoneWorkbenches.setState((s) => ({ items: s.items.map((i) => items.find((n) => n.path === i.path) ?? i) }));
      return { removed: false, note: t("Its commits changed since it was ticked") };
    }
    if (r.code === "cannot_remove_current") return { removed: false, note: t("This window's own workbench") };
    return { removed: false, note: refusalMessage(r) };
  }
}

/**
 * `workbench_done_scan`: the finished workbenches of this window's repository. `auto` (on open, hourly): the automatic
 * clean-up may run after it; `manual` (the menu): says so when there are none.
 */
export async function scanDoneWorkbenches(o: { fetch: boolean; auto?: boolean; manual?: boolean }, bridge?: Bridge): Promise<WorkbenchDone[]> {
  const s = useStore.getState();
  const project = s.state.project;
  if (!project || isShadowProject(s.state) || !useDoneWorkbenches.getState().supported || useDoneWorkbenches.getState().scanning) return useDoneWorkbenches.getState().items;
  const root = project.root ?? project.path;
  useDoneWorkbenches.setState({ scanning: true });
  let items: WorkbenchDone[] = [];
  try {
    items = doneItemsOf(await engineRequest({ type: "workbench_done_scan", fetch: o.fetch } as unknown as EngineCommand, bridge));
  } catch (e) {
    const r = refusalOf(e);
    log(`[info] workbench_done_scan: ${r.error}`);
    const unsupported = r.code === "unknown_command" || /^unknown command\b/.test(r.error);
    useDoneWorkbenches.setState({ scanning: false, ...(unsupported ? { supported: false, items: [] } : {}) });
    if (o.manual) showToast(unsupported ? t("This engine cannot find finished workbenches yet — update ReviewGate") : refusalMessage(r));
    return [];
  }
  // A switch meanwhile: these are another project's.
  if (useStore.getState().state.project?.path !== project.path) {
    useDoneWorkbenches.setState({ scanning: false });
    return [];
  }
  if (o.auto && useStore.getState().settings?.autoCleanDoneWorkbenches !== false) {
    const removable = items.filter((i) => autoRemovable(i, project.path, samePathLoose));
    const removed: string[] = [];
    for (const item of removable) if ((await removeDoneWorkbench(item, true, false, bridge)).removed) removed.push(item.path);
    if (removed.length > 0) {
      items = items.filter((i) => !removed.includes(i.path));
      showToast(t("Cleaned up {0} finished workbenches", removed.length));
      void useStore.getState().refreshWorkbenches();
    }
  }
  useDoneWorkbenches.setState({ items, scanning: false, root });
  if (o.manual && items.length === 0) showToast(t("No finished workbenches"));
  return items;
}

/** A new project in the window: the last one's items go (its scan comes with the open). */
export function forgetDoneWorkbenches(root: string | null): void {
  if (useDoneWorkbenches.getState().root !== root) useDoneWorkbenches.setState({ items: [], root, dismissed: null });
}

export const SCAN_EVERY_MS = 60 * 60_000;
