/**
 * §57.5 (sweep 2 m.2 / m.4, as the Mac's `TerminalReviewFiles`): a terminal chat's review panel while the file list is
 * stepped aside — the review's files in a compact list on top, in the Changes list's order: each row the state mark, the
 * status letter, the folder dimmed and the name bold, +n −m; the file on screen marked, a click shows its diff. The header
 * says "변경 4개 · 대기 3개" ("변경 4개 · 모두 결정했어요"), folds the list away (remembered), and carries ‹ / › to the
 * previous / next file still waiting (Ctrl+[ / Ctrl+]) — off with the reason when no other file waits; once nothing waits,
 * the sidebar's Commit… in their place (the same dialog, tooltip and reason, commitEntry.ts). §79.7: the header's order
 * menu is the sidebar's (the drawer had no order control), and its "⋯" the sidebar's guide items (해설 쓰기 / 해설 멈추기,
 * the same reasons) — with the sidebar hidden a long run can still be stopped. §81.2: a mechanical-only file's row says so
 * after its name, dimmed (the sidebar's tag).
 */
import { mechanicalTag, useUsesFirst } from "../../risk"; // §76 / §81.2
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangedFileState } from "@reviewgate/engine";
import { statusWord } from "../../a11yText";
import { commitEntry } from "../../commitEntry";
import { t } from "../../i18n";
import { suggestedNow, useRoundOrder } from "../../listOrder"; // §79.7
import { useNav } from "../../nav/navStore";
import { displayOrder } from "../../reviewRound";
import { badgeStatus } from "../../sinceAccepted";
import { useStore } from "../../store";
import { PathText, StateIndicator, statusColor } from "../ChangedFiles";
import { Menu } from "../Menu";
import { OrderMenu } from "../OrderMenu";
import { GuideListMark, GuideOverview, GuideUnwrittenFiles, useGuideListItems } from "../guide/GuideViews"; // MARK: guide — §79.7
import { heldByEdit } from "../../fileEdit/editGuard"; // §83

const FOLDED_KEY = "rg.terminalReviewFilesFolded";

function readFolded(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeFolded(on: boolean): void {
  try {
    localStorage.setItem(FOLDED_KEY, on ? "1" : "0");
  } catch {
    // blocked storage: the fold lasts until the window reloads
  }
}

/** "변경 4개 · 대기 3개" / "변경 4개 · 모두 결정했어요" — never "1 files". */
export function drawerFilesSummary(count: number, pending: number): string {
  return pending > 0 ? t("{0} changed · {1} pending", count, pending) : t("{0} changed · all decided", count);
}

/** The ‹ / › buttons: on while another file than the one on screen waits, else the reason. */
export function drawerStepBlocker(files: readonly Pick<ChangedFileState, "path" | "state">[], selected: string | null): string | null {
  return files.some((f) => f.state === "pending" && f.path !== selected) ? null : t("No other file is waiting for review");
}

export function TerminalReviewFiles() {
  const state = useStore((s) => s.state);
  const riskFirst = useStore((s) => s.riskFirst);
  const selected = useStore((s) => s.selectedPath);
  const navFile = useNav((s) => s.file !== null);
  const historyOpen = useStore((s) => s.historyView !== null);
  const liveOpen = useStore((s) => s.liveView !== null);
  const [folded, setFolded] = useState(readFolded);
  const files = state.changedFiles;
  const uses = useUsesFirst((s) => s.on); // §76
  const round = useRoundOrder((s) => s.round);
  const picked = useRoundOrder((s) => s.picked);
  const gate = state.gate;
  const order = useMemo(() => displayOrder(files, riskFirst, undefined, uses, suggestedNow(gate, riskFirst, uses, { round, picked })), [files, gate, riskFirst, uses, round, picked]);
  const guideItems = useGuideListItems(); // §79.7
  const listRef = useRef<HTMLUListElement>(null);
  // The file on screen stays in view.
  useEffect(() => {
    if (!selected || folded) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(selected)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selected, folded]);
  if (files.length === 0) return null;
  const pending = files.filter((f) => f.state === "pending").length;
  const requested = files.filter((f) => f.state === "changesRequested").length;
  const summary = drawerFilesSummary(files.length, pending);
  const fold = () => {
    writeFolded(!folded);
    setFolded(!folded);
  };
  const show = (path: string) => {
    if (heldByEdit(() => show(path))) return; // §83
    const s = useStore.getState();
    if (useNav.getState().file) useNav.getState().closeFile();
    if (s.historyView) s.closeHistoryView();
    s.selectFile(path);
  };
  return (
    <div className="drawer-files" role="group" aria-label={t("Files in this review")} data-testid="Review drawer files">
      <div className="drawer-files-head">
        <button
          type="button"
          className="plain drawer-files-fold"
          aria-expanded={!folded}
          onClick={fold}
          title={folded ? t("Show the files of this review") : t("Hide the file list — the diff takes its room")}
          data-testid="Review drawer files fold"
        >
          <span className="chev" aria-hidden="true">{folded ? "▸" : "▾"}</span>
          <span className="truncate">{summary}</span>
        </button>
        <span className="grow" />
        {files.length > 1 && <OrderMenu testId="Review drawer order" /> /* ‹ / › follow it, folded or not */}
        <Menu
          label="⋯"
          className="drawer-guide-menu"
          ariaLabel={t("Guide actions")}
          title={t("Write the guide for the files without one, or stop it while it is written")}
          align="right"
          testId="Review drawer guide"
          items={guideItems /* §79.7: the sidebar's, with their reasons */}
        />
        {pending > 0 || requested > 0 ? <StepButtons /> : <CommitButton />}
      </div>
      {!folded && <GuideOverview /* MARK: guide — §79.7 above the drawer's list */ />}
      {!folded && <GuideUnwrittenFiles /* §79.7 the files no guide was written for, "모두 쓰기" */ />}
      {!folded && (
        <ul className="drawer-files-list" ref={listRef} data-testid="Review drawer file list">
          {order.map((f) => {
            const current = f.path === selected && !navFile && !historyOpen && !liveOpen;
            const status = badgeStatus(f);
            const mechanical = mechanicalTag(f); // §81.2
            return (
              <li key={f.path}>
                <button
                  type="button"
                  className={`drawer-file${current ? " current" : ""}${f.state === "pending" || current ? "" : " decided"}`}
                  aria-current={current ? "true" : undefined}
                  onClick={() => show(f.path)}
                  title={f.path}
                  data-path={f.path}
                  data-testid={`Review drawer file ${f.path}`}
                >
                  <span className="mark"><StateIndicator state={f.state} /></span>
                  <span className={`status mono bold ${statusColor(status)}`} title={statusWord(status)}>{status}</span>
                  <GuideListMark path={f.path} /* MARK: guide — §79.7 */ />
                  <span className="path">
                    <PathText path={f.path} /* §81.4: a long one gives way in the middle, the name's end stays */ />
                  </span>
                  {mechanical && (
                    <span className="mech" title={mechanical.help} data-testid={`Review drawer mechanical ${f.path}`}>
                      {mechanical.text}
                    </span>
                  )}
                  <span className="counts num">
                    <span className="green">+{f.added}</span> <span className="red">−{f.deleted}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** ‹ / ›: the previous / next file waiting for a verdict, wrapping (the Changes list's Ctrl+[ / Ctrl+]). */
function StepButtons() {
  const files = useStore((s) => s.state.changedFiles);
  const selected = useStore((s) => s.selectedPath);
  const selectPending = useStore((s) => s.selectPending);
  const off = drawerStepBlocker(files, selected);
  return (
    <>
      <button
        type="button"
        className="plain small icon"
        disabled={off !== null}
        onClick={() => selectPending(-1)}
        title={off ?? t("Previous file waiting for review (⌘[)")}
        aria-label={t("Previous pending file")}
        data-testid="Review drawer previous pending"
      >
        ‹
      </button>
      <button
        type="button"
        className="plain small icon"
        disabled={off !== null}
        onClick={() => selectPending(1)}
        title={off ?? t("Next file waiting for review (⌘])")}
        aria-label={t("Next pending file")}
        data-testid="Review drawer next pending"
      >
        ›
      </button>
    </>
  );
}

/** Sweep 2 m.4: nothing waits — the sidebar's Commit…, stepped aside with the list: the same dialog, tooltip and reason. */
function CommitButton() {
  const state = useStore((s) => s.state);
  const openDialog = useStore((s) => s.openDialog);
  const entry = commitEntry(state);
  return (
    <button
      type="button"
      className="small primary"
      disabled={!entry.canOpen}
      onClick={() => openDialog({ kind: "commit" })}
      title={entry.help}
      aria-label={t("Commit accepted")}
      data-testid="Review drawer commit"
    >
      {entry.accepted > 0 ? t("Commit ({0})…", entry.accepted) : t("Commit…")}
    </button>
  );
}
