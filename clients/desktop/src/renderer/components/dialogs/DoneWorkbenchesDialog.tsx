/**
 * MARK: task-rules — docs/PROTOCOL.md §75.5 on Windows (the Mac's `DoneWorkbenchesSheet`): "끝난 워크벤치 정리". One row per
 * finished workbench — branch, folder, why it is finished, what removing it would lose. Rows without a warning are ticked;
 * a row with one is not (the user may tick it: it is removed with `force`); a row another window holds cannot be ticked.
 * "브랜치도 지우기" (on). "N개 정리" removes them one by one (`workbench_remove {path, deleteBranch, force}`; a window of
 * this app that has one open is closed first), each row says how it went, and a summary line ends it.
 */
import { useState } from "react";
import { doneReasonText, doneTickBlocker, doneTickable, doneTickedByDefault, doneWarnings, removeForce, type WorkbenchDone } from "../../doneWorkbenches";
import { removeDoneWorkbench, useDoneWorkbenches } from "../../doneWorkbenchesFlow";
import { t } from "../../i18n";
import { useStore } from "../../store";
import { Modal } from "../Menu";
import { displayPath } from "../Sidebar";
import "./dialogs.css";

type RowResult = { state: "removing" } | { state: "removed"; note: string | null } | { state: "failed"; why: string };

export function DoneWorkbenchesDialog({ onClose }: { onClose: () => void }) {
  const items = useDoneWorkbenches((s) => s.items);
  // Path → the row as it was when ticked: the hourly scan may change the rows under an open sheet.
  const [ticked, setTicked] = useState<Map<string, WorkbenchDone>>(() => new Map(items.filter((i) => doneTickable(i) && doneTickedByDefault(i)).map((i) => [i.path, i])));
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [results, setResults] = useState<Record<string, RowResult>>({});
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const chosen = items.filter((i) => ticked.has(i.path) && doneTickable(i));

  const clean = async () => {
    if (running || chosen.length === 0) return;
    setRunning(true);
    setSummary(null);
    const removed: string[] = [];
    const failed: string[] = [];
    // The forced ones last (their new scan renews the engine's merged-PR tips); what keeps a commit made meanwhile is the
    // row's head and branch, which the engine checks on every remove (§75.3).
    for (const item of [...chosen.filter((i) => !removeForce(i)), ...chosen.filter(removeForce)]) {
      setResults((r) => ({ ...r, [item.path]: { state: "removing" } }));
      const done = await removeDoneWorkbench(ticked.get(item.path) ?? item, deleteBranch, removeForce(item));
      setResults((r) => ({ ...r, [item.path]: done.removed ? { state: "removed", note: done.note } : { state: "failed", why: done.note ?? "" } }));
      if (done.removed) removed.push(item.path);
      else failed.push(item.branch || item.path);
    }
    // The notice and the list's "끝남" tags forget the removed ones (the rows stay here with how each went).
    useDoneWorkbenches.setState((s) => ({ items: s.items.filter((i) => !removed.includes(i.path)) }));
    void useStore.getState().refreshWorkbenches();
    setSummary(failed.length === 0 ? t("Cleaned up {0} finished workbenches", removed.length) : t("Cleaned up {0} — {1} could not be removed: {2}", removed.length, failed.length, failed.join(", ")));
    setTicked(new Map());
    setRunning(false);
  };

  const toggle = (item: WorkbenchDone, on: boolean) =>
    setTicked((s) => {
      const next = new Map(s);
      if (on) next.set(item.path, item);
      else next.delete(item.path);
      return next;
    });

  const cleanBlocker = running ? t("Cleaning up…") : chosen.length === 0 ? t("Tick the workbenches to remove") : null;

  return (
    <Modal title={t("Clean Up Finished Workbenches")} onClose={running ? undefined : onClose} wide testId="Done workbenches dialog">
      <div className="col" style={{ gap: 10, minWidth: 0 }}>
        {items.length === 0 && !summary ? (
          <div className="caption muted">{t("No finished workbenches")}</div>
        ) : (
          <div className="done-list" role="list" aria-label={t("Clean Up Finished Workbenches")} data-testid="Done workbenches list">
            {items.map((item) => {
              const warnings = doneWarnings(item);
              const blocker = doneTickBlocker(item);
              const result = results[item.path];
              return (
                <label key={item.path} role="listitem" className={`done-row${blocker ? " locked" : ""}`} title={blocker ?? displayPath(item.path)} data-testid="Done workbench row">
                  <input type="checkbox" checked={ticked.has(item.path) && !blocker} disabled={blocker !== null || running || result?.state === "removed"} aria-label={t("Remove {0}", item.branch || item.path)} onChange={(e) => toggle(item, e.target.checked)} />
                  <span className="col grow" style={{ gap: 2, minWidth: 0 }}>
                    <span className="row" style={{ gap: 8, minWidth: 0 }}>
                      <span className="mono truncate bold">{item.branch || t("detached")}</span>
                      <span className="caption green" style={{ flex: "none" }}>{doneReasonText(item)}</span>
                    </span>
                    <span className="caption muted truncate">{displayPath(item.path)}</span>
                    {warnings.length > 0 && <span className="caption orange">{warnings.join(" · ")}</span>}
                  </span>
                  {result && (
                    <span className={`caption ${result.state === "failed" ? "red" : "muted"}`} style={{ flex: "none", maxWidth: 220 }} title={result.state === "failed" ? result.why : result.state === "removed" ? (result.note ?? undefined) : undefined} data-testid="Done workbench result">
                      {result.state === "removing" ? <span className="spinner" aria-label={t("Cleaning up…")} /> : result.state === "removed" ? (result.note ?? t("Removed")) : result.why}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        )}
        <label className="row" style={{ gap: 6 }} title={t("git branch -d after the folder is removed (a branch git refuses to delete is kept)")}>
          <input type="checkbox" checked={deleteBranch} disabled={running} onChange={(e) => setDeleteBranch(e.target.checked)} data-testid="Done delete branches" />
          {t("Delete the branches too")}
        </label>
        {summary && <div className="caption" role="status" data-testid="Done workbenches summary">{summary}</div>}
      </div>
      <div className="actions">
        <span className="spacer" />
        {running && <span className="spinner" aria-hidden="true" />}
        <button type="button" onClick={onClose} disabled={running} title={running ? t("Cleaning up…") : undefined} data-testid="Done workbenches close">
          {summary ? t("Close") : t("Cancel")}
        </button>
        <button type="button" className="primary" disabled={cleanBlocker !== null} title={cleanBlocker ?? (deleteBranch ? t("Removes the ticked workbenches' folders and their branches") : t("Removes the ticked workbenches' folders"))} onClick={() => void clean()} data-testid="Done workbenches clean">
          {t("Clean Up {0}", chosen.length)}
        </button>
      </div>
    </Modal>
  );
}
