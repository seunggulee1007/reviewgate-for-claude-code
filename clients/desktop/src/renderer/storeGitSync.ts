/**
 * MARK: git-sync — docs/PROTOCOL.md §68 on Windows (as the Mac's `AppState+GitSync`, Core `GitSync.swift`): Fetch and Pull
 * from the branch menu, their outcome — or refusal, with the files a pull would have replaced — as `gitSyncNotice` under
 * the branch line, and the quiet automatic fetch on project open / window focus (`settings.autoFetch`, the engine throttles
 * it to every 5 minutes; nothing is shown either way). Spread into `useStore` (store.ts).
 */
import type { StateCreator } from "zustand";
import { engineRequest, refusalOf } from "./engineRequest";
import { refusalMessage } from "./errorCodes";
import { currentBranch, fetchDisabledReason, fetchedText, fetchFailedNotice, pulledText, pullDisabledReason, pushDisabledReason, pushedText, pushItemShown, refusalNotice, syncOf, type GitSyncNotice } from "./gitSync";
import type { Store } from "./store";

export type GitSyncSlice = {
  /** What the last Fetch / Pull the user asked for came to (null: nothing to show). */
  gitSyncNotice: GitSyncNotice | null;
  /** §68.1 Fetch (every remote with `all`). */
  gitFetch(all?: boolean): Promise<void>;
  /** §68.2 Pull, fast-forward only; §68.3 with `rebase`; sweep 2 d.2 a merge commit when diverged with `merge`. */
  gitPull(rebase?: boolean, merge?: boolean): Promise<void>;
  /** Sweep 2 a.9: a Push from the branch menu runs. */
  gitPushing: boolean;
  /** Sweep 2 a.9: `push` of the current branch from the branch menu; its outcome — or refusal — becomes `gitSyncNotice`. */
  gitPush(): Promise<void>;
  /** §68.4: the quiet fetch — only with `settings.autoFetch` on; never shows anything. */
  autoFetch(): Promise<void>;
  dismissGitSyncNotice(): void;
};

export const createGitSyncSlice: StateCreator<Store, [], [], GitSyncSlice> = (set, get) => ({
  gitSyncNotice: null,
  gitPushing: false,

  async gitFetch(all = false) {
    const sync = syncOf(get().state);
    if (!sync || fetchDisabledReason(sync) !== null) return;
    set({ gitSyncNotice: null });
    try {
      const reply = await engineRequest({ type: "git_fetch", ...(all ? { all: true } : {}) });
      await get().settle();
      set({ gitSyncNotice: { kind: "info", text: fetchedText(reply), paths: [] } });
    } catch (e) {
      await get().settle();
      const r = refusalOf(e);
      set({ gitSyncNotice: r.code === "fetch_failed" ? fetchFailedNotice(r.error, all) : { kind: "error", text: refusalMessage(r), paths: [] } });
    }
  },

  async gitPull(rebase = false, merge = false) {
    const sync = syncOf(get().state);
    if (!sync || pullDisabledReason(sync) !== null) return;
    set({ gitSyncNotice: null });
    try {
      const reply = await engineRequest({ type: "git_pull", ...(rebase ? { rebase: true } : merge ? { merge: true } : {}) });
      await get().settle();
      set({ gitSyncNotice: { kind: reply.mode === "up_to_date" ? "info" : "success", text: pulledText(reply), paths: reply.files } });
    } catch (e) {
      await get().settle();
      const r = refusalOf(e);
      set({ gitSyncNotice: refusalNotice(r.code, refusalMessage(r), r.paths ?? [], r.error) });
    }
  },

  async gitPush() {
    const st = get().state;
    if (!pushItemShown(st) || pushDisabledReason(st, get().gitPushing) !== null) return;
    const before = currentBranch(st);
    set({ gitSyncNotice: null, gitPushing: true });
    try {
      await engineRequest({ type: "push" });
      await get().settle();
      set({ gitSyncNotice: { kind: "success", text: pushedText(before), paths: [] } });
    } catch (e) {
      await get().settle();
      const r = refusalOf(e);
      set({ gitSyncNotice: { kind: "error", text: refusalMessage(r), paths: [], code: r.code } });
    } finally {
      set({ gitPushing: false });
    }
  },

  async autoFetch() {
    if (!syncOf(get().state) || get().settings?.autoFetch === false) return;
    try {
      await engineRequest({ type: "git_fetch", auto: true });
    } catch {
      // quiet: the branch menu shows the last fetch error (`sync.lastFetchError`)
    }
  },

  dismissGitSyncNotice() {
    set({ gitSyncNotice: null });
  },
});
