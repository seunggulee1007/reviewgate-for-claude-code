/** Sidebar: Changes | PRs segmented control, project header (switcher + branch menu), changed files or the PR list. */
import { useEffect } from "react";
import type { WorkbenchInfo } from "@reviewgate/engine";
import { t } from "../i18n";
import { Icon } from "../icons";
import { revealInFolderLabel } from "../platformWords"; // MARK: wave4d w4d-windows (polish-07): Explorer on Windows
import { showItemInFolder } from "../reveal";
import { isMainWorkbench, lastComponent, repoDisplayName, useStore } from "../store";
import { BranchSwitcher } from "./BranchSwitcher";
import { ChangedFiles } from "./ChangedFiles";
import { HistoryList } from "./history/HistoryList";
import { Menu, type MenuItem } from "./Menu";
import { PRList } from "./pr/PRList";
import { PEER_MODES, peerModeLabel } from "../peer";
import { TabStatusDot } from "./TabAttention";
import { OtherSessionsSection } from "./OtherSessions"; // MARK: wave3 desktop-session
import { removeRecent, useRecentEntries } from "../recentProjects"; // MARK: wave4 w4-install
import { runAsTaskEnabled } from "../runAsTask"; // MARK: §49
import { isShadowProject, shadowProjectLine, trackWithoutGitHelp } from "../noGit"; // §59
import { noticeListsPaths, noticeOffersCommit, noticeOffersPull, noticeOffersTerminal, pullDisabledReason, syncOf } from "../gitSync"; // MARK: git-sync (§68.7)
import { commitBeforeSwitchBlocker } from "../branchFlow";
import { commitLockReason } from "../commitLock";
import { showPanelTab, showProjectFind } from "./terminal/ShellPanel";
import { FolderTreeButton } from "../tree/FolderTreeHost"; // §84
import { doneTagTitle } from "../doneWorkbenches"; // MARK: task-rules — §75.5
import { SCAN_EVERY_MS, doneKey, forgetDoneWorkbenches, scanDoneWorkbenches, useDoneWorkbenches } from "../doneWorkbenchesFlow";

export function Sidebar() {
  const tab = useStore((s) => s.tab);
  const setTab = useStore((s) => s.setTab);
  const project = useStore((s) => s.state.project);
  const gitInit = useStore((s) => s.state.gitInit);
  const width = useStore((s) => s.ui.sidebarWidth);
  const shadow = useStore((s) => isShadowProject(s.state)); // §59: no PRs without a repository
  return (
    <div className="sidebar" style={width ? { width } : undefined}>
      <div className="sidebar-tabs-row">
      <FolderTreeButton />{/* §84 */}
      <div className="segmented" role="tablist" data-testid="Sidebar tab">
        <button type="button" className={tab === "changes" ? "active" : ""} onClick={() => setTab("changes")}>{t("Changes")}<TabStatusDot /></button>
        {!shadow && <button type="button" className={tab === "prs" ? "active" : ""} onClick={() => setTab("prs")} data-testid="PRs tab">{t("PRs")}</button>}
        <button type="button" className={tab === "history" ? "active" : ""} onClick={() => setTab("history")} title={t("Review history")} data-testid="History tab">{t("History")}</button>
      </div>
      </div>
      <hr />
      {tab === "prs" && !shadow ? (
        <PRList />
      ) : tab === "history" && project ? (
        <HistoryList />
      ) : project || gitInit ? (
        <>
          <ProjectHeader />
          <hr />
          <ChangedFiles />
          {/* wave3 desktop-session — §36.9 "이 저장소의 다른 Claude 세션" */}
          <OtherSessionsSection />
        </>
      ) : (
        <div className="empty">
          <div className="glyph" aria-hidden="true"><Icon name="folder" size={40} /></div>
          <h2>{t("No project open")}</h2>
          <div>{t("Open a folder (⌘O) to start a Claude session.")}</div>
        </div>
      )}
    </div>
  );
}

function ProjectHeader() {
  const state = useStore((s) => s.state);
  const refreshBranches = useStore((s) => s.refreshBranches);
  const refreshWorkbenches = useStore((s) => s.refreshWorkbenches);
  const dismissedPRURL = useStore((s) => s.dismissedPRURL);
  const dismissPRBanner = useStore((s) => s.dismissPRBanner);
  const refresh = useStore((s) => s.refresh);
  const isRefreshing = useStore((s) => s.isRefreshing);
  const info = state.project;
  const root = info?.root ?? state.project?.path ?? state.gitInit?.path ?? "";
  useEffect(() => {
    if (info?.root) {
      void refreshBranches();
      void refreshWorkbenches();
      void useStore.getState().autoFetch(); // MARK: git-sync — §68.4 (the engine throttles it; quiet)
    }
    // MARK: task-rules — §75.5: the finished workbenches when the project opens, then every hour (fetch as Auto-fetch says)
    forgetDoneWorkbenches(info?.root ?? null);
    if (!info?.root) return;
    const scan = () => void scanDoneWorkbenches({ fetch: useStore.getState().settings?.autoFetch !== false, auto: true });
    scan();
    const timer = setInterval(scan, SCAN_EVERY_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.root]);
  useEffect(() => {
    const onFocus = () => {
      if (!useStore.getState().state.project) return;
      void refreshWorkbenches();
      void useStore.getState().autoFetch(); // MARK: git-sync — §68.4: back to the front → a quiet fetch (at most every 5 min)
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshWorkbenches]);
  const pr = state.pr.lastCreatedPR;
  return (
    <div className="col" style={{ padding: "10px 12px", gap: 3, flex: "none" /* never squeezed by a long file list in a short window */ }}>
      <div className="row" style={{ gap: 6 }}>
        <ProjectSwitcher />
        {!isMainWorkbench(state) && (
          <span className="pill" title={t("A git worktree of {0} with its own Claude session", repoDisplayName(state))} data-testid="Workbench badge">
            {t("workbench")}
          </span>
        )}
        <span className="spacer" />
        {/* §65.9: Search Everywhere — the button names its keys (Shift twice, Ctrl+P for files) */}
        <button
          type="button"
          className="plain small icon"
          title={t("Search Everywhere — classes, files and symbols (Shift twice; Ctrl+P for files)")}
          aria-label={t("Search Everywhere")}
          disabled={!info}
          onClick={() => void import("../nav/navStore").then((m) => m.useNav.getState().openPalette("everywhere", "all"))}
          data-testid="Search everywhere"
        >
          <Icon name="search" size={14} />
        </button>
        {/* §47: Find in project — the bottom panel's tab (Ctrl+Shift+F), the text of every file */}
        <button
          type="button"
          className="plain small icon"
          title={info ? t("Find in project — the text in every file of the project (⌘⇧F)") : t("Open a project first")}
          aria-label={t("Find in project")}
          disabled={!info}
          onClick={() => showProjectFind()}
          data-testid="Find in project button"
        >
          <Icon name="lines" size={14} />
        </button>
        {isRefreshing ? (
          <span className="spinner" data-testid="Refreshing" />
        ) : (
          <button type="button" className="plain small icon" title={t("Refresh (⌘R)")} disabled={!info} onClick={() => void refresh()} data-testid="Refresh">
            ↻
          </button>
        )}
      </div>
      <div className="caption muted truncate" title={root} data-testid="Project root">{displayPath(root)}</div>
      {info && isShadowProject(state) ? (
        // §59: tracked without git — no branch, no remote; one calm line instead
        <div className="caption muted truncate" title={trackWithoutGitHelp()} data-testid="Not a git repository">{shadowProjectLine()}</div>
      ) : info && (
        <div className="row" style={{ gap: 6 }}>
          <BranchSwitcher />
          {info.remoteURL ? (
            <span className="caption muted truncate" title={info.remoteURL} data-testid="Project remote">☁ {info.remoteURL}</span>
          ) : (
            <span className="caption faint" data-testid="Project remote">{t("no remote")}</span>
          )}
        </div>
      )}
      <GitSyncNoticeRow />
      <DoneWorkbenchesNotice />
      {state.session.model && <div className="tiny faint">{state.session.model}</div>}
      {pr && dismissedPRURL !== pr.url && (
        <div className="banner green" style={{ borderRadius: 8, marginTop: 4, padding: "6px 8px" }} data-testid="PR created banner">
          <div className="col grow" style={{ gap: 1 }}>
            <span className="caption bold">{t("PR created")}</span>
            <span className="tiny muted truncate">{pr.url}</span>
          </div>
          <button type="button" className="small" onClick={() => void window.rg.openExternal(pr.url)}>{t("Open")}</button>
          <button type="button" className="plain small" onClick={dismissPRBanner} title={t("Dismiss")} aria-label={t("Dismiss")}>✕</button>{/* MARK: wave4d w4d-speed — polish-10 */}
        </div>
      )}
    </div>
  );
}

/** MARK: git-sync — §68: what the last Fetch / Pull came to (a refused pull names the files it would replace). */
function GitSyncNoticeRow() {
  const notice = useStore((s) => s.gitSyncNotice);
  const dismiss = useStore((s) => s.dismissGitSyncNotice);
  const gitFetch = useStore((s) => s.gitFetch);
  const gitPull = useStore((s) => s.gitPull);
  const pullOff = useStore((s) => pullDisabledReason(syncOf(s.state)));
  const commitOff = useStore((s) => commitBeforeSwitchBlocker(s.state));
  const commitLocked = useStore((s) => commitLockReason(s.state) !== null);
  const openDialog = useStore((s) => s.openDialog);
  if (!notice) return null;
  const tone = notice.kind === "error" ? "orange" : notice.kind === "success" ? "green" : "";
  return (
    <div className={`banner ${tone}`.trim()} style={{ borderRadius: 8, marginTop: 4, padding: "6px 8px" }} role={notice.kind === "error" ? "alert" : "status"} data-testid={notice.kind === "error" ? "Sync error" : "Sync notice"}>
      <span className="col grow" style={{ gap: 2, minWidth: 0 }} title={notice.paths.length > 0 ? `${notice.text}\n\n${notice.paths.join("\n")}` : notice.text}>
        <span className="caption" style={{ userSelect: "text" }}>{notice.text}</span>
        {/* The files a refused pull names, on one line of their own: never a name broken across lines. */}
        {noticeListsPaths(notice) && <span className="tiny mono muted truncate" data-testid="Sync notice files">{notice.paths.join(", ")}</span>}
        {/* Sweep 2 d.4 (the Mac's 4.1): the way out where the refusal says it — commit those files, then pull again */}
        {/* Sweep 2 d.5: off only with its reason; with nothing left to commit the button goes, not greyed without a word */}
        {noticeOffersCommit(notice) && (commitOff === null || commitLocked) && (
          <span>
            <button type="button" className="small" disabled={commitOff !== null} title={commitOff ?? t("Commit these changes, then pull again")} onClick={() => openDialog({ kind: "commit" })} data-testid="Commit from pull refusal">
              {t("Commit…")}
            </button>
          </span>
        )}
        {/* Sweep 4.6: git's own line, under a disclosure — the sentence above says it in plain words */}
        {notice.detail && (
          <details className="tiny muted" data-testid="Sync notice detail">
            <summary>{t("Details")}</summary>
            <span className="mono" style={{ userSelect: "text", overflowWrap: "anywhere" }}>{notice.detail}</span>
          </details>
        )}
      </span>
      {notice.retry && (
        <button type="button" className="small" onClick={() => void gitFetch(notice.retry === "fetchAll")} title={t("Fetch again")} data-testid="Retry fetch">
          {t("Retry")}
        </button>
      )}
      {/* Sweep 2 d.1: a push the remote rejected — pull its new commits (git pull --no-rebase), then push again */}
      {noticeOffersPull(notice) && (
        <button type="button" className="small" disabled={pullOff !== null} onClick={() => void gitPull(false, true)} title={pullOff ?? t("Brings in the remote's new commits (git pull --no-rebase) — then push")} data-testid="Pull from sync notice">
          {t("Pull")}
        </button>
      )}
      {/* Sweep 2 d.2: a merge / rebase that hit a conflict — the terminal is where it can be merged and resolved */}
      {noticeOffersTerminal(notice) && (
        <button type="button" className="small" onClick={() => showPanelTab("terminal")} title={t("Merge in the terminal (git pull --no-rebase) and resolve the conflicts yourself")} data-testid="Open terminal from sync notice">
          {t("Open Terminal")}
        </button>
      )}
      <button type="button" className="plain small" onClick={dismiss} title={t("Dismiss")} aria-label={t("Dismiss")} data-testid="Dismiss sync notice">✕</button>
    </div>
  );
}

/** MARK: task-rules — §75.5 the quiet line under the project: "끝난 워크벤치 3개 · 정리…" (gone when dismissed until the set changes). */
function DoneWorkbenchesNotice() {
  const items = useDoneWorkbenches((s) => s.items);
  const dismissed = useDoneWorkbenches((s) => s.dismissed);
  const openDialog = useStore((s) => s.openDialog);
  if (items.length === 0 || dismissed === doneKey(items)) return null;
  return (
    <div className="banner" style={{ borderRadius: 8, marginTop: 4, padding: "4px 8px" }} role="status" data-testid="Done workbenches notice">
      <span className="caption grow truncate" title={items.map((i) => i.branch || i.path).join("\n")}>{t("{0} finished workbenches", items.length)}</span>
      <button type="button" className="small" title={t("Shows them with what each would lose, to remove the ones you tick")} onClick={() => openDialog({ kind: "doneWorkbenches" })} data-testid="Done workbenches clean up">
        {t("Clean Up…")}
      </button>
      <button type="button" className="plain small" title={t("Dismiss")} aria-label={t("Dismiss")} onClick={() => useDoneWorkbenches.setState({ dismissed: doneKey(items) })} data-testid="Dismiss done workbenches">✕</button>
    </div>
  );
}

/** Displayed with the OS separator; the engine always receives paths as given. */
export function displayPath(p: string): string {
  return window.rg.sep === "\\" ? p.replace(/\//g, "\\") : p;
}

function ProjectSwitcher() {
  const state = useStore((s) => s.state);
  const requestSwitch = useStore((s) => s.requestSwitch);
  const chooseAndOpen = useStore((s) => s.chooseAndOpen);
  const closeProject = useStore((s) => s.closeProject);
  const openDialog = useStore((s) => s.openDialog);
  const runAsTask = useStore((s) => runAsTaskEnabled(s.settings)); // MARK: §49
  const pruneWorkbenches = useStore((s) => s.pruneWorkbenches);
  const setPeerMode = useStore((s) => s.setPeerMode);
  const doneItems = useDoneWorkbenches((s) => s.items); // MARK: task-rules — §75.5 the "끝남" tag
  const doneSupported = useDoneWorkbenches((s) => s.supported);
  const doneScanning = useDoneWorkbenches((s) => s.scanning);
  const current = state.project?.path ?? state.gitInit?.path ?? null;
  // MARK: wave4 w4-install (daily-17): no temp folders; a folder that is gone is listed (never opened) and removable.
  const recentList = useRecentEntries();
  const recents = recentList.filter((e) => e.exists).map((e) => e.path);
  const missing = recentList.filter((e) => !e.exists).map((e) => e.path);
  const items: MenuItem[] = [];
  if (recentList.length === 0) items.push({ kind: "item", label: t("No recent projects"), disabled: true });
  // M19: ⌥-click (or the item below) opens a project in its own window instead of switching this one.
  const newWindowHint = t("⌥-click to open in a new window");
  for (const p of recents) {
    const isCurrent = current !== null && samePath(p, current);
    items.push({
      kind: "item",
      label: lastComponent(p),
      title: `${displayPath(p)}\n${newWindowHint}`,
      checked: isCurrent,
      disabled: isCurrent,
      onClick: (e) => (e.altKey ? void window.rg.openInNewWindow(p) : requestSwitch(p)),
    });
  }
  // MARK: wave4 w4-install (daily-17)
  for (const p of missing) {
    items.push({ kind: "item", label: t("{0} — not found", lastComponent(p)), title: t("Not found: {0}", displayPath(p)), disabled: true, testId: `Missing recent ${p}` });
  }
  if (missing.length > 0) items.push({ kind: "item", label: t("Remove Missing from List"), onClick: () => void removeRecent(null), testId: "Remove missing recents" });
  // §59: a folder tracked without git has no workbenches — the whole section is left out.
  if (!isShadowProject(state)) {
    items.push({ kind: "sep" }, { kind: "head", label: t("Workbenches") });
    for (const wb of state.workbenches.list) {
      const isCurrent = current !== null && samePath(wb.path, current);
      const ended = doneTagTitle(doneItems, wb.path, samePath);
      items.push({
        kind: "item",
        label: ended ? `${workbenchTitle(wb, isCurrent)} · ${t("Ended")}` : workbenchTitle(wb, isCurrent),
        title: ended ? `${displayPath(wb.path)}\n${ended}` : displayPath(wb.path),
        disabled: isCurrent,
        testId: `Workbench ${wb.branch ?? wb.path}`,
        onClick: () => void window.rg.openWorkbenchWindow(wb.path),
      });
    }
    if (state.workbenches.list.length === 0) items.push({ kind: "item", label: t("No workbenches"), disabled: true });
    items.push(
      { kind: "item", label: t("New Workbench…"), disabled: !state.project, onClick: () => openDialog({ kind: "newWorkbench" }), testId: "New Workbench…" },
      // MARK: §49 — "업무로 실행…" starts with an empty task
      ...(runAsTask ? [{ kind: "item" as const, label: t("Run as Task…"), disabled: !state.project, onClick: () => openDialog({ kind: "newWorkbench", task: "" }), testId: "Run as Task…" }] : []),
      { kind: "item", label: t("Prune"), disabled: !state.project, onClick: () => void pruneWorkbenches() },
      // MARK: task-rules — §75.5: ask now (with a fetch), then the clean-up sheet when there are any
      {
        kind: "item",
        label: t("Find Finished Workbenches"),
        disabled: !state.project || !doneSupported || doneScanning,
        title: !state.project ? t("Open a project first") : !doneSupported ? t("This engine cannot find finished workbenches yet — update ReviewGate") : doneScanning ? t("Looking for finished workbenches…") : t("Fetches, then lists the workbenches whose PR was merged, whose branch is in the base branch or whose remote branch is gone"),
        testId: "Find Finished Workbenches",
        onClick: () => void scanDoneWorkbenches({ fetch: true, manual: true }).then((found) => found.length > 0 && openDialog({ kind: "doneWorkbenches" })),
      },
    );
  }
  items.push(
    { kind: "sep" },
    { kind: "item", label: t("Open Project…"), onClick: () => void chooseAndOpen("switch") },
    { kind: "item", label: t("Open in New Window…"), title: newWindowHint, onClick: () => void window.rg.openInNewWindow(), testId: "Open in New Window…" },
    { kind: "item", label: revealInFolderLabel(window.rg.platform), disabled: !current, onClick: () => current && showItemInFolder(current) },
    { kind: "item", label: t("Close Project"), onClick: () => void closeProject() },
  );
  // MARK: wave1 desktop-session — §29 this project's own choice (`peer_set`; the effective mode is `session.peerInbound`).
  items.push({ kind: "sep" }, { kind: "head", label: t("Messages from other sessions (this project)") });
  for (const mode of PEER_MODES) {
    items.push({ kind: "item", label: peerModeLabel(mode), checked: state.session.peerInbound === mode, disabled: !state.project, onClick: () => void setPeerMode(mode), testId: `Peer mode ${mode}` });
  }
  return <Menu label={<span className="bold" style={{ fontSize: 14 }}>{repoDisplayName(state)}</span>} items={items} title={t("Switch project (⌘⇧O)")} testId="Project switcher" />;
}

export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

/** `branch · primary · ✓ · ● (dirty) · in use` — menus cannot render badges, so the row is text. */
function workbenchTitle(wb: WorkbenchInfo, isCurrent: boolean): string {
  const parts = [wb.branch ?? t("detached")];
  if (wb.isMain) parts.push(t("primary"));
  if (isCurrent) parts.push("✓");
  if (wb.dirty === true) parts.push("●");
  if (wb.locked && !isCurrent) parts.push(t("in use"));
  return parts.join(" · ");
}
