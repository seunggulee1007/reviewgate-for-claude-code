/**
 * Window-wide review shortcuts (docs/AUDIT-2026-09-14.md §1.11): ⌘] / ⌘[ (Ctrl on other platforms)
 * select the next / previous pending file; ⌘⇧D toggles the diff pane (M16); ⌥⌘A the agent activity panel, ⌥⌘S the side
 * questions and ⌘. stops the turn — the Mac's keys (docs/SHORTCUTS.md, wave4d w4d-windows). Accept (⌘⇧A)
 * lives in DiffPane, Reject (⌘⇧R) in src/renderer/rejectShortcut.ts, the commit dialog (⌘⇧K) in ChangedFiles and ⌘⇧C
 * (focus composer / request changes) in Composer.
 * ⌥⌘/ asks a side question (§21) about the selected diff lines, else the selected file, else the conversation — lines
 * selected in the focused review diff open "여기에 묻기" there instead (§80.1).
 * §81.4: ⌥⌘] / ⌥⌘[ (Ctrl+Alt+] / Ctrl+Alt+[) go to the next / previous change (changeNavCommand.ts).
 */
import { useEffect } from "react";
import type { SideAnchor } from "@reviewgate/engine";
import { isRunning, useStore } from "./store";
import { isAskAboutKey } from "./keymap";
import { windowKey } from "./keymap"; // MARK: wave4d w4d-windows
import { runAcceptAll } from "./acceptAllAction"; // MARK: r2-review-flow (M28)
import { diffCollapsedNow, liveTerminalChatId, stopLiveTerminal } from "./terminal/terminalChat"; // §57.5 / §57.17
import { useDiffPrefs } from "./diffPrefs"; // §34.11
import { changeKey } from "./keymap"; // §81.4
import { prCreateBlocker } from "./branchFlow";
import { readKeyboardLayout } from "./keyboardLayout"; // §81.4
import { goToChange } from "./changeNavCommand";
import { diffSelectionCode } from "./diffSelection"; // §80
import { selectionSpot, useInlineAsk, type AskSpot } from "./inlineAsk"; // MARK: guide — §80.1
import { useIgnoreWhitespace } from "./reviewLeftovers"; // MARK: guide — §80.1

/** The anchor of the current diff selection: the first selected line of the shown file (+ the selected text). */
export function selectionAnchor(): { anchor: SideAnchor | null; context?: string } {
  const s = useStore.getState();
  const history = s.historyView;
  const path = history ? history.path : s.selectedPath;
  const base: SideAnchor | null = path ? { path, ...(history ? { entryId: history.entry.id } : {}) } : null;
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  const text = sel && !sel.isCollapsed ? sel.toString() : "";
  if (!base || !sel || !text.trim() || sel.rangeCount === 0) return { anchor: base };
  const range = sel.getRangeAt(0);
  const el = (n: Node | null) => (n ? (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement) : null);
  const startLine = el(range.startContainer)?.closest<HTMLElement>(".unified .line");
  if (!startLine) return { anchor: base };
  const lines = [startLine, el(range.endContainer)?.closest<HTMLElement>(".unified .line") ?? startLine];
  const first = lines.find((l) => l.dataset["line"]) ?? null;
  const hunk = Number(startLine.dataset["hunk"]);
  const code = diffSelectionCode(sel) ?? text; // the code only — no guide row, card or other side (diffSelection.ts)
  const context = code.length > 4000 ? code.slice(0, 4000) + "…" : code;
  if (first && first.dataset["line"]) {
    return { anchor: { ...base, line: Number(first.dataset["line"]), side: first.dataset["side"] === "old" ? "old" : "new" }, context };
  }
  return { anchor: Number.isFinite(hunk) ? { ...base, hunkId: hunk } : base, context };
}

/**
 * MARK: guide — §80.1: ⌥⌘/ (Ctrl+Alt+/) with lines selected in the review diff (classic or the terminal chat's drawer —
 * not history, live or PR diffs, not the full-file or whitespace-ignoring view) and the focus in it: the selection as the
 * composer's spot. Null: the side panel asks as before.
 */
export function reviewSelectionSpot(): AskSpot | null {
  const s = useStore.getState();
  if (s.historyView || !s.selectedPath || useIgnoreWhitespace.getState().ignore || typeof document === "undefined") return null;
  const active = document.activeElement;
  const diff = active && typeof active.closest === "function" ? active.closest('[data-testid="Diff pane"] .unified') : null;
  const sel = typeof window !== "undefined" && typeof window.getSelection === "function" ? window.getSelection() : null;
  if (!diff || !sel?.anchorNode || !diff.contains(sel.anchorNode)) return null;
  return selectionSpot(s.selectedPath, s.diffSince === "review");
}

export function useReviewShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      // wave4 w4-input (polish-05): ⌥⌘/ (Ctrl+Alt+/) — macOS keeps ⌘⇧/ for its Help menu search.
      if (isAskAboutKey(e)) {
        if (s.dialog || s.tab === "prs" || !s.state.project) return;
        e.preventDefault();
        // MARK: guide — §80.1: lines selected in the review diff that has the focus — "여기에 묻기" opens right there
        const spot = reviewSelectionSpot();
        if (spot) {
          useInlineAsk.getState().open(spot, s.state.changedFiles.find((f) => f.path === spot.path)?.blob);
          return;
        }
        const { anchor, context } = selectionAnchor();
        s.askAbout(anchor, context ? { context } : {});
        return;
      }
      // MARK: wave4d w4d-windows (polish-08): ⌥⌘A agent panel (was ⌘⇧E), ⌥⌘S side questions, ⌘. stop — the Mac's keys
      // (docs/SHORTCUTS.md). ⌥⌘F is the diff's own (components/UnifiedDiff.tsx).
      const wk = windowKey(e);
      if (wk === "stop") {
        if (s.dialog) return;
        if (!isRunning(s.state)) {
          if (s.state.session.shell != null) {
            e.preventDefault();
            s.interrupt(); // §67.2: stops the running `!` command
          }
          return;
        }
        // §57.17: in a terminal chat Stop is Esc to its Claude Code — unless a shell of the bottom panel has the keyboard.
        if (liveTerminalChatId(s.state) !== null) {
          if ((e.target as Element | null)?.closest?.(".shell-panel")) return;
          e.preventDefault();
          stopLiveTerminal();
          return;
        }
        e.preventDefault();
        s.interrupt();
        return;
      }
      // §34.11: ⌥⌘L (Ctrl+Alt+L) — every diff unified or split (a pane too narrow for split stays unified).
      if (wk === "diffLayout") {
        if (s.dialog) return;
        e.preventDefault();
        useDiffPrefs.getState().toggleLayout();
        return;
      }
      // ⌥⌘1 / ⌥⌘2 / ⌥⌘3 (Ctrl+Alt+1…3): the Changes, History and PR tab; ⌥⌘K: Create PR from this branch (as its menu item
      // and the branch menu — not while the branch cannot have one, branchFlow.ts); Open in Editor (⌥⌘E) is OpenInEditor's.
      if (wk === "tabChanges" || wk === "tabHistory" || wk === "tabPrs") {
        if (s.dialog || !s.state.project) return;
        e.preventDefault();
        s.setTab(wk === "tabChanges" ? "changes" : wk === "tabHistory" ? "history" : "prs");
        return;
      }
      if (wk === "createPR") {
        if (s.dialog || !s.state.project || prCreateBlocker(s.state) !== null) return;
        e.preventDefault();
        s.openDialog({ kind: "createPR" });
        return;
      }
      // MARK: wave5 w5-board — §43.1: ⌥⌘B (Ctrl+Alt+B) opens / closes the agent board.
      if (wk === "board") {
        if (s.dialog || !s.state.project) return;
        e.preventDefault();
        s.toggleBoard();
        return;
      }
      if (wk === "agentPanel" || wk === "sidePanel") {
        if (s.dialog || !s.state.project || s.tab === "prs" || (wk === "agentPanel" && s.tab !== "changes")) return;
        e.preventDefault();
        if (wk === "agentPanel") s.toggleAgentPanel();
        else s.toggleSidePanel();
        return;
      }
      // §81.4: ⌥⌘] / ⌥⌘[ (Ctrl+Alt+] / Ctrl+Alt+[) — the next / previous change of the diff on screen; past a file's last /
      // first one, the next / previous file of the Changes list (the Mac's Review › Next Change / Previous Change).
      const change = changeKey(e);
      // a layout switched since it was read (keyboardLayout.ts): the next press knows
      if (e.isTrusted && e.altKey && (e.code === "BracketRight" || e.code === "BracketLeft")) readKeyboardLayout();
      if (change) {
        if (s.dialog || !s.state.project) return;
        e.preventDefault();
        goToChange(change);
        return;
      }
      // MARK: r2-review-flow — M28: ⌥⌘⇧A (Ctrl+Alt+Shift+A) accepts every pending file — at once with an undo toast, the summary
      // dialog only when a file still needs a look (the Mac's Review › Accept All…).
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.shiftKey && (e.code === "KeyA" || e.key.toLowerCase() === "a")) {
        if (s.dialog || s.tab !== "changes" || !s.state.project) return;
        e.preventDefault();
        runAcceptAll();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (s.dialog || s.tab !== "changes") return;
      if (e.shiftKey) {
        if (e.key.toLowerCase() !== "d" || !s.state.project) return;
        e.preventDefault();
        s.toggleDiffPane(diffCollapsedNow()); // §57.5: what is on screen (a terminal chat has its own rule)
        return;
      }
      if (e.key !== "]" && e.key !== "[") return;
      e.preventDefault();
      s.selectPending(e.key === "]" ? 1 : -1);
    };
    document.addEventListener("keydown", onKey);
    // §81.4: the keyboard layout, for Ctrl+Alt+] / [ (keymap.ts `changeKey`) — read now and on each focus of the window
    readKeyboardLayout();
    window.addEventListener("focus", readKeyboardLayout);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", readKeyboardLayout);
    };
  }, []);
}
