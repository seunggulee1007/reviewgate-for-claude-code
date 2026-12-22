/**
 * Files changed on disk during the last turn (git checkpoint diff), with review state, Accept / Reject and Commit accepted (M12).
 * §31–32 (wave1 desktop-review): grouped into "설정·hook (Claude 동작 변경)" (mods files, with their risks), "Claude 변경" and
 * "앱 밖 변경" (origin external — Reject all leaves them); uncaptured files cannot be rejected, gitignored ones are not committed;
 * "리뷰 끝내기" empties the list without touching any file.
 * §34 (wave2 desktop-flow): "봤음" by content ("본 뒤 바뀜" per file and counted), "수락 뒤 바뀜", sent notes apart from the
 * unsent ones, accept during a running turn while reject waits (disabled with the reason on screen), the running turn's
 * "진행 중 변경" section, the previous round's decided files dimmed while a fresh turn runs, and the list's own order
 * (groups, risky first) shared with ⌘] / ⌘[ and the move after accept (store `riskFirst`).
 */
import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ChangedFileState, ChangeStatus, GateState, SideThread } from "@reviewgate/engine";
import { t } from "../i18n";
import { committedBadge, committedHelp } from "../gitNotices"; // MARK: r1-git
import { MENTION_DRAG_TYPE } from "../mentions";
import { externalHelp, externalLabel, finishReviewBlocked, groupChanges, groupHelp, groupLabel, modsRiskHelp, modsRiskLabel, modsRisksOf, showsGroupHeaders, splitAccepted, uncapturedText, type ChangeGroup, type ChangeGroupKind } from "../reviewGate";
import { ALL_RISKS, mechanicalTag, riskHelp, riskKinds, riskLabel, riskTone, sortForList, useUsesFirst } from "../risk";
import { commitOf, pendingFiles, useStore } from "../store";
import { GateNotices } from "./GateNotices";
import { suggestedNow, useRoundOrder } from "../listOrder"; // §79.7
import { OrderMenu } from "./OrderMenu";
import { AskButton, SideBadge, useSideThreads } from "./side/SideAsk";
import { threadsOnFile } from "../sideThreads";
// MARK: wave2 desktop-flow
import { acceptBlockedReason, changedSinceViewed, collectFailedReason, diffTreeOf, hasReviewRound2, isTurnActive, rejectBlockedReason, roundProgress, unchangedSinceRequest, viewStateOf, type ViewState } from "../reviewRound";
import { scheduledBadge, scheduledHelp } from "../rejectSchedule"; // MARK: r2-review-flow (M32)
import { needsAcceptAllDialog, runAcceptAll } from "../acceptAllAction"; // MARK: r2-review-flow (M28)
// MARK: accept-continue-ui — §58.1
import { continueAnywayItem, continueCaption, continueLeavingRestBlocker, continueLeavingRestHelp, continuePrimary, continuePrimaryBlocker, continuePrimaryHelp, continuePrimaryTitle, continueWithoutAccepting, liveContinueChat, runContinuePrimary, type ContinuePrimary } from "../acceptAllContinue";
import { Menu, type MenuItem } from "./Menu";
import { subscribeTerminals, terminalsVersion } from "../terminal/termHost";
import { useTerminalChats } from "../terminal/terminalChat";
import { useViewing } from "../viewedChat";
import { commitEntry } from "../commitEntry";
// accept-baseline — §66: "수락 이후 변경", the since-accepted letter, reject's words, the engine's accepted count
import { acceptedGroupCount, badgeStatus, sinceAcceptedHelp, sinceAcceptedLabel, sinceAcceptedRejectHelp } from "../sinceAccepted";
import { tKey } from "../shortcutKeys";
import { LiveChanges } from "./LiveChanges";
import { staleBannerShown } from "./diff/DiffRound";
import { PreReviewBadge, PreReviewHead } from "./flow/PreReview"; // MARK: wave3 desktop-flow
import { GroupByMenu, GroupedFiles } from "./GroupedFiles"; // MARK: wave4b w4b-files — §40.2 (wraps w4b-bigturn's BulkFolders)
import { compactPath, useGroupBy } from "../fileGroups"; // MARK: wave4b w4b-files
import { useFileCauses } from "./FileCauses"; // MARK: wave4c w4c-review
import { isBulk } from "../bigTurn"; // MARK: wave4b w4b-files
import { ReviewListNotices } from "./StorageNotices";
import { ViewingReviewNote } from "./chat/ViewingChat"; // MARK: wave4b w4b-tabs (§39.2)
import { GuideListMark, GuideOverview, GuideUnwrittenFiles, useGuideListItems } from "./guide/GuideViews"; // MARK: guide — §79.7
import "./reviewGate.css";
import "./reviewRound.css";
import { AuthorFilterChips, FileAuthorChips, useAuthorFilter } from "./agents/AgentGlanceBits"; // MARK: wave4b w4b-agents
import type { FileAuthor } from "../agentGlance";
import { AutoAcceptedBadge } from "./trust/TrustViews"; // MARK: wave4c w4c-trust (§41.2)
import { countsText, stateWord, statusWord } from "../a11yText"; // MARK: wave4d w4d-speed
import "./a11y.css";
import { afterEdit } from "../fileEdit/editGuard"; // §83

const MODS_LEGEND = ["hook", "script", "mcp", "permissions", "env"];

export function ChangedFiles() {
  const state = useStore((s) => s.state);
  const selectedPath = useStore((s) => s.selectedPath);
  const select = useStore((s) => s.selectFile);
  const selectFile = useCallback((path: string) => afterEdit(() => select(path)), [select]); // §83
  const accept = useStore((s) => s.accept);
  const reject = useStore((s) => s.reject);
  const retryCollect = useStore((s) => s.retryCollect);
  const openDialog = useStore((s) => s.openDialog);
  const pending = pendingFiles(state).length;
  // wave2 desktop-flow — §34.2: accept also while a turn runs on this review; reject waits for the turn's end.
  const acceptBlocked = acceptBlockedReason(state);
  const rejectBlocked = rejectBlockedReason(state);
  const bannerSaysWhy = useStore(staleBannerShown);
  const commit = commitOf(state);
  // MARK: r2-review-flow — M28: the commit dialog takes pending files too (accepted as the commit goes).
  const commitButton = commitEntry(state); // M28 / §68.5 — the terminal drawer's Commit… reads the same (commitEntry.ts)
  const canOpenCommit = commitButton.canOpen;
  // §34.4: 💬 counts the notes still to send; the sent ones ("요청함") apart.
  const noteCount = (path: string) => state.reviewNotes.filter((n) => n.path === path && !n.sent).length;
  const sentCount = (path: string) => state.reviewNotes.filter((n) => n.path === path && n.sent).length;
  const viewedPaths = useStore((s) => s.viewedPaths);
  const riskFirst = useStore((s) => s.riskFirst);
  // MARK: accept-continue-ui — §58.1: accepted files (not committed yet) fold into one group at the bottom, out of the progress.
  const split = useMemo(() => splitAccepted(state.changedFiles), [state.changedFiles]);
  // §76: "쓰이는 코드 먼저" wins over risky first; §79.7: the guide's order wins while it is the list's (OrderMenu).
  const usesFirst = useUsesFirst((s) => s.on);
  const round = useRoundOrder((s) => s.round);
  const picked = useRoundOrder((s) => s.picked);
  const suggested = useMemo(() => suggestedNow(state.gate, riskFirst, usesFirst, { round, picked }), [state.gate, riskFirst, usesFirst, round, picked]);
  const groups = useMemo(() => groupChanges(split.open).map((g) => ({ ...g, files: sortForList(g.files, riskFirst, usesFirst, suggested) })), [riskFirst, usesFirst, suggested, split.open]);
  const acceptedFiles = useMemo(() => groupChanges(split.accepted).flatMap((g) => sortForList(g.files, riskFirst, usesFirst, suggested)), [riskFirst, usesFirst, suggested, split.accepted]);
  const [acceptedOpen, setAcceptedOpen] = useState(false);
  const headers = showsGroupHeaders(groups);
  // §58.1: "Accept All & Continue" — the live chat's kind decides how Claude is told (the terminal's PTY and prompt too).
  useViewing();
  useTerminalChats((s) => s.bySession);
  useSyncExternalStore(subscribeTerminals, terminalsVersion, terminalsVersion);
  const continueChat = liveContinueChat();
  // MARK: continue-states — §58.1: the primary follows the review (none when there is nothing to tell Claude).
  const primary = continuePrimary(state);
  const continueBlocked = continuePrimaryBlocker(state, continueChat);
  const leaveRestBlocked = continueLeavingRestBlocker(state, continueChat);
  const viewStates = useMemo(() => new Map(state.changedFiles.map((f) => [f.path, viewStateOf(f, viewedPaths)] as const)), [state.changedFiles, viewedPaths]);
  const isViewed = (f: ChangedFileState) => viewStates.get(f.path) === "viewed" || f.state !== "pending";
  const changedAfterView = changedSinceViewed(state.changedFiles, viewedPaths).length;
  // §34.2: a fresh turn runs — the list still shows the previous round's decided files, which have no diff any more.
  const previousRound = hasReviewRound2(state.gate) && diffTreeOf(state.gate) === null && isTurnActive(state.gate) && state.changedFiles.length > 0;
  const sideThreads = useSideThreads();
  const finishBlocked = finishReviewBlocked(state);
  // MARK: wave4b w4b-agents — agents-13: which agent changed each file; "전체 · 메인 · <에이전트>" with two or more authors.
  const authorFilter = useAuthorFilter(state.changedFiles);
  // MARK: wave4c w4c-review — §41.3 "원인별": each file's subagent · Bash command · turn (⌘] / ⌘[ follow it too)
  const causes = useFileCauses(state.changedFiles, authorFilter.authors);
  // MARK: wave4b w4b-files — §40.2 (comp-14): "묶기", kept per project; ⌘] / ⌘[ follow it (`displayOrder`).
  const groupBy = useGroupBy((s) => s.current);
  const chooseGroupBy = useGroupBy((s) => s.choose);
  const setGroupRoot = useGroupBy((s) => s.setRoot);
  const projectRoot = state.project?.root ?? "";
  useEffect(() => setGroupRoot(projectRoot), [projectRoot, setGroupRoot]);
  const bulkList = isBulk(state.changedFiles.length);

  // ⌘⇧K (Ctrl on other platforms) opens the commit dialog.
  useEffect(() => {
    if (!canOpenCommit) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!useStore.getState().dialog) openDialog({ kind: "commit" });
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canOpenCommit, openDialog]);

  // Sweep 3.8: as on the Mac, two actions stay on screen — the review's Continue and Commit… — and "⋯" holds the rest
  // (Continue leaving the rest pending, Accept all, Reject all, Finish review…), each with its reason when it is off.
  // Sweep 1.8: before a file waits there is nothing to decide — no review buttons, only Commit… (files outside the review
  // can still be committed, §68.5) and the list's "Nothing to review yet".
  const hasReview = state.changedFiles.length > 0 || state.reviewNotes.length > 0;
  // Sweep 2 a.3: "진행 중 변경" (LiveChanges) is up — its files come to this list when the turn ends
  const liveShown = useStore((s) => s.state.gate.phase === "running" && ((s.state.hud.turnFiles ?? 0) > 0 || s.live.files.length > 0));
  const more = reviewMoreItems({
    pending,
    acceptBlocked,
    rejectBlocked,
    finishBlocked,
    leaveRest: primary ? { blocked: leaveRestBlocked, help: continueLeavingRestHelp(state, continueChat) } : null,
    continueAnyway: continueAnywayItem(state, continueChat, needsAcceptAllDialog()), // §58.1: Claude asked something
    openDialog,
  });
  const guideItems = useGuideListItems(); // MARK: guide — §79.7
  return (
    <div className="col grow">
      {state.changedFiles.length > 0 && (
        <div className="row" style={{ padding: "6px 12px 0", gap: 6 }}>
          <span className="muted caption truncate grow" title={t("Next pending file ⌘] · previous ⌘[")} data-testid="Changed summary">{t("{0} changed · {1} pending", state.changedFiles.length, pending)}</span>
        </div>
      )}
      {/* Wraps rather than clips: a long primary ("나머지 1개 수락하고 계속") keeps its words; Commit… and ⋯ go under it */}
      <div className="row" style={{ padding: "6px 12px", gap: 6, flexWrap: "wrap" }}>
        {/* MARK: accept-continue-ui — §58.1: accept every pending file and let Claude go on, nothing typed; the summary
            dialog first when a file still needs a look. Off with its reason (Claude working, a card, the terminal busy).
            continue-states: accept the rest once some are decided, Continue once all are, the change request while
            notes wait; ⋯ continues and leaves the pending files as they are. */}
        {primary && (
          <button
            type="button"
            // Sweep2 a.8: "Continue" once everything is decided is optional — not the primary action (the decisions go with
            // the next message anyway); the caption under it says so.
            className={primary.kind === "continue" ? "small" : "small primary"}
            style={{ flex: "1 0 auto" }}
            disabled={continueBlocked !== null}
            onClick={() => runContinuePrimary()}
            title={continueBlocked ?? continuePrimaryHelp(state, continueChat, needsAcceptAllDialog())}
            aria-label={continuePrimaryTitle(primary)}
            data-testid="Accept all and continue"
          >
            {continuePrimaryTitle(primary)}
          </button>
        )}
        <button
          type="button"
          className="small"
          style={{ flex: "1 0 auto" }}
          disabled={!canOpenCommit /* MARK: r2-review-flow M28: pending files are committed (accepted) from the dialog too */}
          onClick={() => openDialog({ kind: "commit" })}
          title={commitButton.help}
          aria-label={t("Commit accepted")}
          data-testid="Commit accepted"
        >
          {/* The Mac's and the terminal drawer's words: "커밋 (N)…" — the tooltip says it commits the accepted files. */}
          {commit.acceptedPaths.length > 0 ? t("Commit ({0})…", commit.acceptedPaths.length) : t("Commit…")}
        </button>
        {hasReview && (
          <Menu
            label="⋯"
            ariaLabel={t("More review actions")}
            title={t("More: Continue leaving the rest pending, Accept all, Reject all, Finish review, Write or stop the guide")}
            align="right"
            testId="Changes header more"
            items={[...more, { kind: "sep" }, ...guideItems /* MARK: guide — §79.7 해설 쓰기 / 해설 멈추기 */]}
          />
        )}
      </div>
      {primary?.kind === "continue" && !primary.question && continueCaption(state.gate) && (
        <div className="caption muted" style={{ padding: "0 12px 6px" }} data-testid="Continue tells Claude">{continueCaption(state.gate)}</div>
      )}
      <ViewingReviewNote /* MARK: wave4b w4b-tabs — §39.2 "실행 중인 채팅('…')의 리뷰예요" while another chat is shown */ />
      {/* wave2 desktop-flow — a blocked action stays visible, disabled, with its reason in one line (once on screen: the
          diff's "이번 턴 전 기준" banner says it when it is up). */}
      {pending > 0 && rejectBlocked !== null && state.gate.phase !== "reverting" && collectFailedReason(state) === null && !bannerSaysWhy && (
        <div className="caption muted round-reason" data-testid="Reject blocked reason">{rejectBlocked}</div>
      )}
      <GateNotices />
      <hr />
      {state.gate.collectError && (
        <div className="banner orange col" style={{ alignItems: "flex-start", gap: 4 }} data-testid="Collect error">
          <span className="bold">{t("Could not collect the turn's changes")}</span>
          <span className="mono caption" style={{ color: "var(--fg)" }}>{state.gate.collectError}</span>
          <button type="button" className="small" onClick={retryCollect} data-testid="Retry collect">{t("Retry")}</button>
        </div>
      )}
      <LiveChanges />
      <ReviewListNotices />{/* MARK: wave4b w4b-bigturn — §39.1 large files left out, "대량 변경: 파일 N개" */}
      {split.open.length > 0 && <ReviewProgress files={split.open} round={roundProgress(state.gate.reviewSummary, state.changedFiles)} isViewed={isViewed} changedAfterView={changedAfterView} />}
      {/* MARK: wave3 desktop-flow — §36.13 AI 사전 리뷰: status, cancel, effort */}
      <PreReviewHead />
      <GuideOverview /* MARK: guide — §79.7 the overview's first line */ />
      <GuideUnwrittenFiles /* §79.7 the files no guide was written for, "모두 쓰기" */ />
      <ul
        className={`list scroll ${previousRound ? "previous-round" : ""}`}
        title={previousRound ? t("From the previous round — a new review starts when this turn ends") : undefined}
        data-testid="Changed files"
      >
        <li className="section row" style={{ gap: 4 }}>
          <span className="grow">{t("Changes")}</span>
          {/* §79.7: the active order as a menu (추천 순서 while the guide has one) — the cycling toggle it replaces */}
          {state.changedFiles.length > 1 && <OrderMenu testId="Risk sort" />}
          {state.changedFiles.length > 1 && (
            <GroupByMenu value={groupBy} onChange={chooseGroupBy} disabledReason={bulkList ? t("A bulk change is folded by folder") : null} /> /* MARK: wave4b w4b-files */
          )}
          <RiskLegend />
        </li>
        <AuthorFilterChips offered={authorFilter.offered} value={authorFilter.value} onChange={authorFilter.setValue} />
        {/* Sweep 1.8: the Mac's words — what this list is for, before anything is in it */}
        {state.changedFiles.length === 0 && liveShown && (
          <li className="col empty-changes" style={{ gap: 2, cursor: "default" }} data-testid="Empty changes live">
            <span className="caption muted">{t("You review them here when the turn ends")}</span>
          </li>
        )}
        {state.changedFiles.length === 0 && !liveShown && (
          <li className="col empty-changes" style={{ gap: 2, cursor: "default" }} data-testid="Empty changes">
            <span className="bold">{t("Nothing to review yet")}</span>
            <span className="caption muted">{t("When Claude changes files, you accept or reject them here one by one")}</span>
            <button type="button" className="small" style={{ alignSelf: "flex-start", marginTop: 4 }} onClick={() => useStore.getState().setTab("history")} title={t("Open the History tab — the reviews of this worktree")} data-testid="Empty changes show history">
              {t("Show past reviews")}
            </button>
          </li>
        )}
        {groups.map((g) => (
          <Fragment key={g.kind}>
            {headers && <GroupHeader group={g} />}
            {/* MARK: wave4b w4b-bigturn — §39.1 a bulk list by folder, folded from the files the §39.3 author filter keeps
                (a folder counts what it opens to; one with none of them is not listed), as on the Mac */}
            <GroupedFiles by={groupBy /* MARK: wave4b w4b-files — §40.2: sections inside the group */} files={g.files.filter((f) => authorFilter.keep(f.path))} groupKey={g.kind} causeOf={(f) => causes.get(f.path) ?? ""} render={(f) => (
              <FileRow
                authors={authorFilter.authors.get(f.path)}
                key={f.path}
                f={f}
                group={g.kind}
                gate={state.gate}
                selected={selectedPath === f.path}
                viewed={isViewed(f)}
                viewState={viewStates.get(f.path) ?? "unviewed"}
                notes={noteCount(f.path)}
                sentNotes={sentCount(f.path)}
                threads={threadsOnFile(sideThreads, f.path)}
                acceptBlocked={acceptBlocked}
                rejectBlocked={rejectBlocked}
                onSelect={selectFile}
                onAccept={accept}
                onReject={reject}
              />
            )} />
          </Fragment>
        ))}
        {acceptedFiles.length > 0 && (
          <AcceptedGroup count={acceptedGroupCount(state.gate, acceptedFiles.length)} open={acceptedOpen} onToggle={() => setAcceptedOpen((v) => !v)} />
        )}
        {acceptedOpen && acceptedFiles.filter((f) => authorFilter.keep(f.path)).map((f) => (
          <FileRow
            authors={authorFilter.authors.get(f.path)}
            key={f.path}
            f={f}
            group={groupChanges([f])[0]?.kind ?? "claude"}
            gate={state.gate}
            selected={selectedPath === f.path}
            viewed={isViewed(f)}
            viewState={viewStates.get(f.path) ?? "unviewed"}
            notes={noteCount(f.path)}
            sentNotes={sentCount(f.path)}
            threads={threadsOnFile(sideThreads, f.path)}
            acceptBlocked={acceptBlocked}
            rejectBlocked={rejectBlocked}
            onSelect={selectFile}
            onAccept={accept}
            onReject={reject}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * Sweep 3.8: the Changes header's "⋯" — what the Mac's menu holds (Continue leaving the rest pending, Accept all, Reject all,
 * Finish review…). Every item that is off says why in its tooltip (sweep 1.9: Reject all too when nothing waits).
 */
export function reviewMoreItems(p: {
  pending: number;
  acceptBlocked: string | null;
  rejectBlocked: string | null;
  finishBlocked: "busy" | "empty" | null;
  /** Only with a primary Continue: Claude goes on, the pending files stay pending. */
  leaveRest: { blocked: string | null; help: string } | null;
  /** §58.1: only while the primary answers Claude's question — the continuing primary, "Continue." sent. */
  continueAnyway?: { blocked: string | null; help: string; primary: ContinuePrimary } | null;
  openDialog: (d: { kind: "rejectAll" } | { kind: "finishReview" }) => void;
}): MenuItem[] {
  const items: MenuItem[] = [];
  const anyway = p.continueAnyway;
  if (anyway) {
    items.push({
      kind: "item",
      label: t("Continue Anyway (Sends “Continue.”)"),
      disabled: anyway.blocked !== null,
      title: anyway.blocked ?? anyway.help,
      onClick: () => runContinuePrimary(anyway.primary),
      testId: "Continue anyway",
    });
  }
  if (p.leaveRest) {
    items.push({
      kind: "item",
      label: t("Continue, Leave the Rest Pending"),
      disabled: p.leaveRest.blocked !== null,
      title: p.leaveRest.blocked ?? p.leaveRest.help,
      onClick: () => void continueWithoutAccepting(),
      testId: "Continue leaving the rest pending",
    });
  }
  items.push(
    {
      kind: "item",
      label: t("Accept all"),
      disabled: p.pending === 0 || p.acceptBlocked !== null,
      // MARK: r2-review-flow M28: at once with an undo toast; the dialog only when a file needs a look
      title: p.pending === 0 ? t("No pending files") : (p.acceptBlocked ?? tKey("Accept every pending file — the notice that follows can undo it", "Accept All…")),
      onClick: runAcceptAll,
      testId: "Accept all",
    },
    {
      kind: "item",
      label: t("Reject all"),
      disabled: p.pending === 0 || p.rejectBlocked !== null,
      title: p.pending === 0 ? t("No pending files") : (p.rejectBlocked ?? t("Revert Claude's pending changes to the start of the turn; changes from outside the app stay unless you add them")),
      onClick: () => p.openDialog({ kind: "rejectAll" }),
      testId: "Reject all",
    },
    { kind: "sep" },
    {
      kind: "item",
      label: t("Finish review…"),
      disabled: p.finishBlocked !== null,
      title: p.finishBlocked === "busy" ? t("Wait until Claude's work and its collection finish") : p.finishBlocked === "empty" ? t("Nothing to review yet") : t("Empty the review list without touching any file"),
      onClick: () => p.openDialog({ kind: "finishReview" }),
      testId: "Finish review",
    },
  );
  return items;
}

/** §31–32: the group's name, its pending count and (outside changes) what Reject all does with them. */
function GroupHeader({ group }: { group: ChangeGroup }) {
  return (
    <>
      <li className={`section row group-head ${group.kind}`} title={groupHelp(group.kind, group.files)} data-testid={`Group ${group.kind}`}>
        <span className="grow truncate">{groupLabel(group.kind, group.files)}</span>
        <span className="group-count num" title={t("{0} pending · {1} in all", group.pending, group.files.length)} aria-label={t("{0} pending · {1} in all", group.pending, group.files.length)}>
          {group.pending}
        </span>
      </li>
      {group.kind === "external" && <li className="group-hint caption faint">{t("Reject all leaves these as they are")}</li>}
    </>
  );
}

/** §58.1: "수락함 · 커밋 전 N" — folded until clicked; the commit dialog takes these files as before. */
function AcceptedGroup({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <li className="section row group-head accepted" data-testid="Accepted group">
      <button
        type="button"
        className="plain row grow accepted-toggle"
        aria-expanded={open}
        onClick={onToggle}
        title={t("Files you accepted that are not committed yet — Commit… takes them; Undo Accept makes one pending again")}
        data-testid="Accepted group toggle"
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span className="tiny bold green" aria-hidden="true">✓</span>
        <span className="grow truncate">{t("Accepted · not committed ({0})", count)}</span>
      </button>
    </li>
  );
}

function FileRow(props: {
  f: ChangedFileState;
  group: ChangeGroupKind;
  gate: GateState;
  selected: boolean;
  viewed: boolean;
  /** wave2 desktop-flow — §34.5: "changed" = viewed, then its content changed. */
  viewState: ViewState;
  notes: number;
  /** §34.4: notes already sent with request changes. */
  sentNotes: number;
  threads: SideThread[];
  /** §34.2: why accept / reject wait (null: they are offered). */
  acceptBlocked: string | null;
  rejectBlocked: string | null;
  onSelect: (path: string) => void;
  onAccept: (path: string) => void;
  onReject: (path: string) => void;
  /** MARK: wave4b w4b-agents — the agents whose calls changed it (agents-13). */
  authors?: FileAuthor[] | undefined;
}) {
  const { f, viewed } = props;
  // Inside the "outside changes" group the badge would only repeat the header.
  const risks = riskKinds(f).filter((k) => !(k === "external" && props.group === "external"));
  const mechanical = mechanicalTag(f); // §81.2
  const uncaptured = f.uncaptured === true;
  const pending = f.state === "pending";
  const changedAfterView = pending && props.viewState === "changed";
  return (
    <li
      className={props.selected ? "selected" : ""}
      onClick={() => props.onSelect(f.path)}
      title={f.oldPath ? t("{0} (from {1})", f.path, f.oldPath) : f.path}
      data-testid={`File ${f.path}`}
      draggable
      onDragStart={(e) => {
        // §23: dropped on the composer, the file becomes an @-mention.
        e.dataTransfer.setData(MENTION_DRAG_TYPE, f.path);
        e.dataTransfer.setData("text/plain", f.path);
        e.dataTransfer.effectAllowed = "copy";
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onSelect(f.path);
      }}
    >
      <div className="file-row">
        {changedAfterView ? (
          <span className="viewed-dot changed" title={t("Changed since viewed")} aria-label={t("Changed since viewed")} data-testid="Changed since viewed" />
        ) : (
          <span className={`viewed-dot ${viewed ? "on" : ""}`} title={viewed ? t("Viewed") : t("Not viewed yet")} aria-label={viewed ? t("Viewed") : t("Not viewed yet")} data-testid={viewed ? "Viewed" : "Not viewed"} />
        )}
        {/* MARK: wave4d w4d-speed — polish-10: "수정됨", not "M"; "12줄 추가, 3줄 삭제"; the review mark has a name */}
        <span className={`glyph ${statusColor(badgeStatus(f))}`} aria-hidden="true">{badgeStatus(f)}</span>
        <span className="sr-only" data-find-skip>{statusWord(badgeStatus(f))}</span>
        <div className="grow col" style={{ gap: 2 }}>
          <div className="path">
            <GuideListMark path={f.path} /* MARK: guide — §79.7 */ />
            <PathText path={compactPath(f.path) /* MARK: wave4b w4b-files — §40.2: the module kept, the title has it all */} />
            <span className="spacer" />
            <span className="tiny num green" aria-hidden="true">+{f.added}</span>
            <span className="tiny num red" aria-hidden="true">−{f.deleted}</span>
            <span className="sr-only" data-find-skip>{countsText(f.added, f.deleted)}</span>
            {props.notes > 0 && (
              <span className="tiny bold orange" title={t("{0} notes", props.notes)} aria-label={t("{0} notes", props.notes)} data-testid={`Note badge ${f.path}`}>💬{props.notes}</span>
            )}
            {props.sentNotes > 0 && (
              <span className="tiny bold faint" title={t("{0} sent note(s)", props.sentNotes)} aria-label={t("{0} sent note(s)", props.sentNotes)} data-testid={`Sent note badge ${f.path}`}>↩{props.sentNotes}</span>
            )}
            <StateIndicator state={f.state} />
          </div>
          <div className="tools">
            {/* MARK: r1-git — §46: Claude's own commit holds the change; the file stays in the review */}
            {f.committedIn && (
              <span className="pill gray risk" title={committedHelp(f.committedIn)} aria-label={committedBadge(f.committedIn)} data-testid={`Committed ${f.path}`}>{committedBadge(f.committedIn)}</span>
            )}
            {f.state === "accepted" && <AutoAcceptedBadge rule={f.autoAccepted} path={f.path} />}{/* MARK: wave4c w4c-trust (§41.2) */}
            {/* MARK: r2-review-flow — M32 (§34.2): rejected while Claude works, reverted when the turn ends */}
            {pending && f.rejectScheduled === true && (
              <span className="pill red risk" title={scheduledHelp()} data-testid={`Reject scheduled ${f.path}`}>{scheduledBadge()}</span>
            )}
            {/* MARK: wave2 desktop-flow — §34.2 / §34.4 / §34.5 */}
            {f.acceptedBase ? (
              <span className="pill orange risk" title={sinceAcceptedHelp()} data-testid={`Changed since accepted ${f.path}`}>{sinceAcceptedLabel()}</span>
            ) : pending && f.changedSinceAccepted && (
              <span className="pill orange risk" title={t("Accepted earlier, then changed again — “Since accepted” shows what changed")} data-testid={`Changed after accept ${f.path}`}>{t("Changed after accept")}</span>
            )}
            {changedAfterView && (
              <span className="pill blue risk" title={t("The file changed after you viewed its diff")} data-testid={`Changed since viewed ${f.path}`}>{t("Changed since viewed")}</span>
            )}
            {unchangedSinceRequest(f, props.gate) && (
              <span className="pill gray risk" title={t("The follow-up to your request did not change this file")} data-testid={`Unchanged since request ${f.path}`}>{t("Unchanged since request")}</span>
            )}
            <SideBadge threads={props.threads} testId={`Side badge ${f.path}`} />
            {/* MARK: wave3 desktop-flow — §36.13 */}
            <PreReviewBadge path={f.path} />
            {f.partial && (
              <span className="pill orange risk" title={t("Some parts of this file were reverted; the rest is still under review")} data-testid={`Partial ${f.path}`}>
                ↶ {t("Partly reverted {0}", f.rejectedHunks ?? 0)}
              </span>
            )}
            {risks.map((k) => (
              <span key={k} className={`pill ${riskTone(k)} risk`} title={k === "external" ? externalHelp(f) : riskHelp(k)} data-testid={`Risk ${k}`}>{k === "external" ? externalLabel(f) : riskLabel(k)}</span>
            ))}
            {/* §81.2: every change mechanical — it sorts last; the tag says why */}
            {mechanical && (
              <span className="pill gray" title={mechanical.help} data-testid={`Mechanical ${f.path}`}>{mechanical.text}</span>
            )}
            {modsRisksOf(f).map((r) => (
              <span key={r} className="pill red risk" title={modsRiskHelp(r)} data-testid={`Mods risk ${r}`}>{modsRiskLabel(r)}</span>
            ))}
            {uncaptured && (
              <span className="pill orange risk" title={uncapturedText(f, props.gate)} data-testid={`Uncaptured ${f.path}`}>{t("Not captured")}</span>
            )}
            {f.ignored && (
              <span className="pill gray risk" title={t("gitignored — not committed")} data-testid={`Ignored ${f.path}`}>{t("gitignored")}</span>
            )}
            {f.tools.filter((tool) => tool !== "Bash").map((tool) => (
              <span key={tool} className="pill gray tool-pill" title={tool}>{toolTag(tool)}</span>
            ))}
            <FileAuthorChips authors={props.authors} />
          </div>
        </div>
        <AskButton anchor={{ path: f.path }} label="" className="hover icon-only" title={t("Why did {0} change? Ask a side question", f.path)} testId={`Ask file ${f.path}`} />
        {f.state === "pending" && (
          <span className="row" style={{ gap: 2, flex: "none" /* the path gives way, not ✓ / ↶ (they pushed the list sideways) */ }}>
            <button
              type="button"
              className="plain small"
              title={props.acceptBlocked ?? t("Accept (⌘⇧A)")}
              aria-label={t("Accept (⌘⇧A)")}
              disabled={props.acceptBlocked !== null}
              onClick={(e) => {
                e.stopPropagation();
                props.onAccept(f.path);
              }}
            >
              ✓
            </button>
            <button
              type="button"
              className="plain small"
              title={uncaptured ? uncapturedText(f, props.gate) : f.rejectScheduled === true ? scheduledHelp() : (props.rejectBlocked ?? sinceAcceptedRejectHelp(f) ?? t("Reject (⌘⇧R)"))}
              aria-label={t("Reject (⌘⇧R)")}
              disabled={props.rejectBlocked !== null || uncaptured || f.rejectScheduled === true}
              onClick={(e) => {
                e.stopPropagation();
                props.onReject(f.path);
              }}
            >
              ↶
            </button>
          </span>
        )}
      </div>
    </li>
  );
}

/**
 * "3/7 viewed" with a two-layer bar: decided (accepted / rejected / changes requested) over viewed. wave2 desktop-flow
 * (§34.5): "본 뒤 바뀜 N개" — pending files whose content changed after they were viewed (they count as not viewed).
 */
function ReviewProgress({ files, round, isViewed, changedAfterView }: { files: ChangedFileState[]; round: { files: number; decided: number }; isViewed: (f: ChangedFileState) => boolean; changedAfterView: number }) {
  // `files`: the ones still open ("3/7 viewed"); sweep2 a.4: decided counts the whole round (a rejected file left the list).
  const open = files.length;
  const viewed = files.filter(isViewed).length;
  const { files: total, decided } = round;
  const pct = (n: number) => `${Math.round((n / Math.max(total, 1)) * 100)}%`;
  const complete = decided === total;
  return (
    <div className="review-progress" title={t("{0} of {1} files viewed · {2} decided", viewed, open, decided)} data-testid="Review progress">
      <div className="row" style={{ gap: 6 }}>
        <span className={`caption bold num ${viewed === open ? "green" : ""}`}>{t("{0}/{1} viewed", viewed, open)}</span>
        {changedAfterView > 0 && (
          <span className="caption bold blue num" title={t("You viewed these files, then their content changed")} data-testid="Changed since viewed count">
            · {t("{0} changed since viewed", changedAfterView)}
          </span>
        )}
        <span className="spacer" />
        <span className="tiny muted num" data-testid="Review decided">{complete ? "✓ " + t("All decided") : t("{0} of {1} decided", decided, total)}</span>
      </div>
      <div className="bar" aria-hidden="true">
        <div className="viewed" style={{ width: pct(decided + viewed) }} />
        <div className="decided" style={{ width: pct(decided) }} />
      </div>
    </div>
  );
}

/** "?" next to the sort toggle: what each risk badge means. */
function RiskLegend() {
  const [open, setOpen] = useState(false);
  return (
    <span className="menu-anchor" onMouseLeave={() => setOpen(false)}>
      <button type="button" className="plain tiny legend-btn" onClick={() => setOpen((v) => !v)} onMouseEnter={() => setOpen(true)} aria-label={t("Badge legend")} data-testid="Risk legend">?</button>
      {open && (
        <div className="menu right risk-legend" role="tooltip">
          <div className="head">{t("Badges")}</div>
          {ALL_RISKS.map((k) => (
            <div key={k} className="legend-item">
              <span className={`pill ${riskTone(k)}`}>{riskLabel(k)}</span>
              <span className="caption muted">{riskHelp(k)}</span>
            </div>
          ))}
          {MODS_LEGEND.map((r) => (
            <div key={r} className="legend-item">
              <span className="pill red">{modsRiskLabel(r)}</span>
              <span className="caption muted">{modsRiskHelp(r)}</span>
            </div>
          ))}
          <div className="legend-item">
            <span className="pill orange">{t("Not captured")}</span>
            <span className="caption muted">{t("Content not captured (large file / binary) — cannot be reverted")}</span>
          </div>
          <div className="legend-item">
            <span className="pill gray">{t("gitignored")}</span>
            <span className="caption muted">{t("gitignored — not committed")}</span>
          </div>
          <div className="legend-item">
            <span className="viewed-dot on" />
            <span className="caption muted">{t("Viewed — the diff was opened (hollow: not yet)")}</span>
          </div>
          <div className="footer">{t("Risky first puts these files at the top; ties keep git order.")}</div>
        </div>
      )}
    </span>
  );
}

/**
 * Directory in secondary color, last path component bold. §81.4: a long one gives way in the middle, as the Mac's — the
 * folder first, then the start of the name, so the name's end (its type, the extension) stays (`.path-text`, styles.css).
 */
export function PathText({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <span className="path-text">
      {slash >= 0 && <span className="dir">{path.slice(0, slash + 1)}</span>}
      <NameText name={path.slice(slash + 1)} />
    </span>
  );
}

/** §81.4: the characters of a long file name that always stay — "Service.java" of "OrderServiceImpl…Service.java". */
export const NAME_TAIL = 12;

/** A file name: past NAME_TAIL + 4 characters its start can shrink to "…" while its last NAME_TAIL stay. */
export function NameText({ name }: { name: string }) {
  if (name.length <= NAME_TAIL + 4) return <span className="name">{name}</span>;
  return (
    <span className="name split">
      <span className="name-head">{name.slice(0, -NAME_TAIL)}</span>
      <span className="name-tail">{name.slice(-NAME_TAIL)}</span>
    </span>
  );
}

/**
 * Sweep 3.9: a file's tool tag in the UI's language — Korean says "수정" / "새 파일" beside "설정" / "테스트", English keeps
 * Claude Code's tool names (Edit / Write). The tooltip always has the tool's own name.
 */
export function toolTag(tool: string): string {
  const key = `${tool} (tool tag)`;
  const s = t(key);
  return s === key ? tool : s;
}

export function StateIndicator({ state }: { state: ChangedFileState["state"] }) {
  switch (state) {
    // MARK: wave4d w4d-speed — polish-10: a name for the screen reader, not only a tooltip
    case "pending":
      return <span className="dot" title={t("Pending review")} role="img" aria-label={stateWord(state)} />;
    case "accepted":
      return <span className="tiny bold green" title={t("Accepted")} role="img" aria-label={stateWord(state)}>✓</span>;
    case "rejected":
      return <span className="tiny bold orange" title={t("Rejected")} role="img" aria-label={stateWord(state)}>↶</span>;
    case "changesRequested":
      return <span className="tiny bold orange" title={t("Changes requested")} role="img" aria-label={stateWord(state)}>!</span>;
  }
}

export function statusColor(status: ChangeStatus): string {
  switch (status) {
    case "A":
      return "green";
    case "M":
      return "orange";
    case "D":
      return "red";
    case "R":
      return "blue";
    default:
      return "muted";
  }
}
