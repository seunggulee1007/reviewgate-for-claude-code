/**
 * The two header rows of the diff pane (the Mac app's `DiffView.header`): status glyph, path,
 * `+n −m`, note count; then Full-file toggle, side-by-side / collapse-unchanged toggles, Open in
 * Editor, "⋯" (the Mac's `moreMenu`), Reject / Accept or the file's review-state label.
 */
import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { ChangedFileState } from "@reviewgate/engine";
import type { EditorKind } from "../../../shared/ipc";
import { t } from "../../i18n";
import { Menu, type MenuItem } from "../Menu";
import { ConfirmDialog } from "../dialogs/ConfirmDialog";
// accept-baseline — §66: "수락 이후 변경", the since-accepted letter, reject's words and the way back to the round's start
import { badgeStatus, offersRoundReject, roundRejectHelp, roundRejectLabel, roundRejectMessage, roundRejectTitle, sinceAcceptedHelp, sinceAcceptedLabel, sinceAcceptedRejectHelp } from "../../sinceAccepted";
import { statusWord } from "../../a11yText";
import { externalHelp, externalLabel, isExternalChange } from "../../reviewGate";
import { statusColor } from "../ChangedFiles";
import { EDITOR_CHOICES, OpenInEditor, editorTitle, openWithEditor } from "./OpenInEditor";
import { findInDiffUnder } from "./DiffTools";
import { useDiffPrefs } from "../../diffPrefs";
import { useIgnoreWhitespace, whitespaceViewNote } from "../../reviewLeftovers";
import { tKey } from "../../shortcutKeys";
import { showToast } from "../../toast";
import { EditReviewFile } from "../../fileEdit/EditButton"; // §83
import { NavHistoryButtons } from "../../nav/NavViews"; // §62
import { useStore } from "../../store"; // §77
import { summaryQuestion } from "../../explainQuestions"; // §77
import { askAtCode } from "../guide/InlineAsk"; // MARK: guide — §80.2
import { useGuideHeaderItems } from "../guide/GuideViews"; // MARK: guide — §79.7

export type DiffHeaderProps = {
  file: ChangedFileState;
  noteCount: number;
  absolutePath: string;
  /** Line the external editor should jump to. */
  editorLine: number;
  showFullFile: boolean;
  onToggleFullFile: () => void;
  /** Only meaningful while the full-file (Monaco) view is shown. */
  sideBySide: boolean;
  onToggleSideBySide: () => void;
  collapseUnchanged: boolean;
  onToggleCollapseUnchanged: () => void;
  /** A turn, its collection or a revert is in flight: accept / reject are disabled. */
  reviewLocked: boolean;
  /**
   * wave2 desktop-flow — §34.2: why accept / reject cannot be offered now (null: they can); they replace `reviewLocked`
   * when given — accept also works while a turn runs on this review, reject waits for its end.
   */
  acceptBlocked?: string | null;
  rejectBlocked?: string | null;
  onAccept: () => void;
  onReject: () => void;
  /** §66: why "라운드 시작으로 되돌리기" is off (null: on) and the reject it sends after its confirm. */
  roundRejectBlocked?: string | null;
  onRejectToRound?: () => void;
  /** MARK: guide — §80.2: the view below shows the answer cards (not the full-file or the whitespace-ignoring one). */
  cardsShown?: boolean;
  /** Why "⋯ › diff에서 찾기" is off (null: the line diff below takes it). */
  findBlocked?: string | null;
};

/** What the diff header's "⋯" works on: the file and view as shown, and what each item does. */
export type DiffMoreInput = {
  file: Pick<ChangedFileState, "status" | "isBinary">;
  showFullFile: boolean;
  ignoreWhitespace: boolean;
  wrap: boolean;
  findBlocked: string | null;
  /** §66 "라운드 시작으로 되돌리기…": null when not offered, else why it is off (`blocked` null: on). */
  roundReject: { blocked: string | null } | null;
  guideItems: MenuItem[];
  preferredEditor: EditorKind;
  act: {
    toggleWhitespace(): void;
    toggleWrap(): void;
    find(e: ReactMouseEvent): void;
    toggleFullFile(): void;
    askRoundReject(): void;
    openEditor(kind: EditorKind): void;
  };
};

/**
 * The diff header's "⋯", in the Mac's order (`DiffViewHeader.moreMenu`): 공백 무시 (not over the full file or a binary),
 * 줄바꿈, diff에서 찾기, 전체 파일; the way back to the round's start (§66); the file's guide items (§79.7); the editors.
 * An item that cannot run now stays, off, with the reason as its tooltip.
 */
export function diffHeaderMoreItems(p: DiffMoreInput): MenuItem[] {
  const deleted = p.file.status === "D";
  const items: MenuItem[] = [];
  if (!p.showFullFile && !p.file.isBinary) {
    items.push({
      kind: "item",
      label: t("Ignore whitespace"),
      checked: p.ignoreWhitespace,
      title: p.ignoreWhitespace ? whitespaceViewNote() : t("Hide changes that only touch whitespace (indentation, tabs ↔ spaces)"),
      onClick: p.act.toggleWhitespace,
      testId: "Diff more ignore whitespace",
    });
  }
  items.push(
    { kind: "item", label: t("Wrap lines"), checked: p.wrap, title: t("Wrap lines"), onClick: p.act.toggleWrap, testId: "Diff more wrap lines" },
    { kind: "item", label: t("Find in diff"), disabled: p.findBlocked !== null, title: p.findBlocked ?? tKey("Find in diff", "Find in Diff…"), onClick: p.act.find, testId: "Diff more find" },
    {
      kind: "item",
      label: t("Full file"),
      checked: p.showFullFile,
      disabled: deleted,
      title: deleted ? t("The file was deleted — there is no full file to show") : t("Full file"),
      onClick: p.act.toggleFullFile,
      testId: "Diff more full file",
    },
  );
  if (p.roundReject) {
    items.push(
      { kind: "sep" },
      {
        kind: "item",
        label: `${roundRejectLabel()}…`,
        danger: true,
        disabled: p.roundReject.blocked !== null,
        title: p.roundReject.blocked ?? roundRejectHelp(),
        onClick: p.act.askRoundReject,
        testId: "Revert to the start of the round",
      },
    );
  }
  if (p.guideItems.length > 0) items.push({ kind: "sep" }, ...p.guideItems);
  items.push(
    { kind: "sep" },
    { kind: "head", label: tKey("Open in Editor", "Open in Editor") },
    ...EDITOR_CHOICES.map((kind) => ({
      kind: "item" as const,
      label: editorTitle(kind),
      checked: p.preferredEditor === kind,
      disabled: deleted,
      title: deleted ? t("A deleted file is no longer on disk") : undefined,
      onClick: () => p.act.openEditor(kind),
      testId: `Diff more open in ${kind}`,
    })),
  );
  return items;
}

/**
 * §66: the round-reject confirm opened for `asked` (the file's path when "⋯" asked) still stands — the same file, still
 * pending with an accepted base. Accepted, rejected or another file selected meanwhile: it is gone.
 */
export function roundRejectAsked(asked: string | null, file: Pick<ChangedFileState, "path" | "state" | "acceptedBase">): boolean {
  return asked !== null && asked === file.path && offersRoundReject(file);
}

/** The confirm's 되돌리기: sends only while it still stands; blocked meanwhile (a turn started), says why instead. */
export function confirmRoundReject(asked: string | null, file: Pick<ChangedFileState, "path" | "state" | "acceptedBase">, blocked: string | null, send: () => void, say: (why: string) => void): void {
  if (!roundRejectAsked(asked, file)) return;
  if (blocked !== null) say(blocked);
  else send();
}

/** "⋯"'s tooltip: what it holds — with "해설" while the file's guide items are in it (the Mac's `moreHelp`). */
export function diffHeaderMoreHelp(hasGuide: boolean): string {
  return hasGuide
    ? t("More: Ignore whitespace, Wrap lines, Find in diff, Full file, the guide, Open in Editor")
    : t("More: Ignore whitespace, Wrap lines, Find in diff, Full file, Open in Editor");
}

export function DiffHeader(props: DiffHeaderProps) {
  const { file } = props;
  const renamed = file.oldPath && file.oldPath !== file.path;
  const ignoreWhitespace = useIgnoreWhitespace((s) => s.ignore);
  const wrap = useDiffPrefs((s) => s.wrap);
  const guideItems = useGuideHeaderItems(file.path);
  const preferredEditor = useStore((s) => s.settings?.preferredEditor ?? "auto");
  // §66: the path the round-reject confirm was opened for; it closes once that no longer stands.
  const [askedRound, setAskedRound] = useState<string | null>(null);
  const roundAsked = roundRejectAsked(askedRound, file);
  useEffect(() => {
    if (askedRound !== null && !roundAsked) setAskedRound(null);
  }, [askedRound, roundAsked]);
  const moreItems = diffHeaderMoreItems({
    file,
    showFullFile: props.showFullFile,
    ignoreWhitespace,
    wrap,
    findBlocked: props.findBlocked ?? null,
    roundReject: offersRoundReject(file) && props.onRejectToRound ? { blocked: props.roundRejectBlocked ?? null } : null,
    guideItems,
    preferredEditor,
    act: {
      toggleWhitespace: () => useIgnoreWhitespace.getState().toggle(),
      toggleWrap: () => useDiffPrefs.getState().toggleWrap(),
      // Nothing took it (the whitespace view loading, failed or empty): say so rather than do nothing.
      find: (e) => {
        if (!findInDiffUnder(e.currentTarget.closest(".pane"))) showToast(t("This file has no diff lines to search"));
      },
      toggleFullFile: props.onToggleFullFile,
      askRoundReject: () => setAskedRound(file.path),
      openEditor: (kind) => openWithEditor(props.absolutePath, props.editorLine, kind, true),
    },
  });
  return (
    <div className="pane-header diff-header" data-testid="Diff header">
      <div className="row" style={{ gap: 8 }}>
        <span className={`glyph mono bold ${statusColor(badgeStatus(file))}`} style={{ width: 14, textAlign: "center" }} title={statusWord(badgeStatus(file))}>{badgeStatus(file)}</span>
        <div className="col grow" style={{ gap: 1 }}>
          <MiddlePath path={file.path} className="bold" testId="Diff path" />
          {renamed && <MiddlePath path={file.oldPath ?? ""} className="caption muted" prefix={t("from")} />}
        </div>
        <span className="caption num green">+{file.added}</span>
        <span className="caption num red">−{file.deleted}</span>
        {file.acceptedBase && (
          <span className="pill orange" style={{ flex: "none" }} title={sinceAcceptedHelp()} data-testid="Diff changed since accepted">
            {sinceAcceptedLabel()}
          </span>
        )}
        {file.partial && (
          <span className="pill orange" style={{ flex: "none" }} title={t("Some parts of this file were reverted; the rest is still under review")} data-testid="Partial badge">
            {t("Partly reverted {0}", file.rejectedHunks ?? 0)}
          </span>
        )}
        {isExternalChange(file) && (
          <span className="pill gray external" style={{ flex: "none" }} title={externalHelp(file)} data-testid="External badge">
            {externalLabel(file)}
          </span>
        )}
        {props.noteCount > 0 && (
          <span className="caption orange" style={{ whiteSpace: "nowrap" }} data-testid="Note count">💬 {t("{0} notes", props.noteCount)}</span>
        )}
      </div>
      {/* A narrow diff pane (a laptop window's chat beside it) wraps the controls onto a second line instead of pushing
          Accept, the last, past the pane's edge (the Mac's header folds them into "⋯"). */}
      <div className="row wrap" style={{ gap: 8, justifyContent: "flex-end" }} data-testid="Diff header controls">
        <button
          type="button"
          className={`small ${props.showFullFile ? "active" : ""}`}
          aria-pressed={props.showFullFile}
          disabled={file.status === "D"}
          onClick={props.onToggleFullFile}
          title={file.status === "D" ? t("The file was deleted — there is no full file to show") : t("Full file")}
          data-testid="Full file"
        >
          {t("Full file")}
        </button>
        {props.showFullFile && (
          <button
            type="button"
            className={`small ${props.sideBySide ? "active" : ""}`}
            aria-pressed={props.sideBySide}
            onClick={props.onToggleSideBySide}
            title={t("Side by side")}
            data-testid="Side by side"
          >
            {props.sideBySide ? t("Side by side") : t("Inline")}
          </button>
        )}
        {props.showFullFile && (
          <button
            type="button"
            className={`small ${props.collapseUnchanged ? "active" : ""}`}
            aria-pressed={props.collapseUnchanged}
            onClick={props.onToggleCollapseUnchanged}
            title={t("Fold unchanged regions (3 context lines)")}
            data-testid="Collapse unchanged"
          >
            {t("Collapse unchanged")}
          </button>
        )}
        <SummarizeButton path={file.path} cardsShown={props.cardsShown === true} /* §77 */ />
        <NavHistoryButtons /* §62: after a Go to Definition */ />
        <EditReviewFile file={file} line={props.editorLine} /* §83 */ />
        <OpenInEditor keyOpens absolutePath={props.absolutePath} line={props.editorLine} ide={{ path: file.path, line: props.editorLine }} />
        <Menu
          label="⋯"
          align="right"
          title={diffHeaderMoreHelp(guideItems.length > 0)}
          ariaLabel={t("More diff options")}
          testId="Diff header more"
          items={moreItems}
        />
        <StateControls
          file={file}
          acceptBlocked={props.acceptBlocked !== undefined ? props.acceptBlocked : props.reviewLocked ? t("Claude is working…") : null}
          rejectBlocked={props.rejectBlocked !== undefined ? props.rejectBlocked : props.reviewLocked ? t("Claude is working…") : null}
          turnRunning={props.reviewLocked}
          onAccept={props.onAccept}
          onReject={props.onReject}
        />
      </div>
      {roundAsked && props.onRejectToRound && (
        // §66: the accepted content goes too, so it asks first (the plain Reject restores it).
        <ConfirmDialog
          title={roundRejectTitle(file.path)}
          message={roundRejectMessage(file)}
          confirmLabel={roundRejectLabel()}
          danger
          onConfirm={() => {
            setAskedRound(null);
            confirmRoundReject(askedRound, file, props.roundRejectBlocked ?? null, () => props.onRejectToRound?.(), showToast);
          }}
          onCancel={() => setAskedRound(null)}
          testId="Round reject dialog"
        />
      )}
    </div>
  );
}

/** Path with the directory truncated (ellipsis) and the file name always visible. */
function MiddlePath(props: { path: string; className?: string; prefix?: string; testId?: string }) {
  const slash = props.path.lastIndexOf("/");
  const dir = slash < 0 ? "" : props.path.slice(0, slash + 1);
  const name = slash < 0 ? props.path : props.path.slice(slash + 1);
  return (
    <span className={`path-middle ${props.className ?? ""}`} title={props.path} data-testid={props.testId}>
      {props.prefix && <span className="faint" style={{ flex: "none" }}>{props.prefix}&nbsp;</span>}
      <span className="head truncate">{dir}</span>
      <span className="tail">{name}</span>
    </span>
  );
}

function StateControls(props: {
  file: ChangedFileState;
  acceptBlocked: string | null;
  rejectBlocked: string | null;
  turnRunning: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  switch (props.file.state) {
    case "pending":
      return (
        <>
          <button
            type="button"
            className="small"
            disabled={props.rejectBlocked !== null || props.file.uncaptured === true}
            onClick={props.onReject}
            // §66: a file reviewed since its accept goes back to the accepted content — never "deleted".
            title={props.file.uncaptured ? t("Content not captured (large file / binary) — cannot be reverted") : (props.rejectBlocked ?? sinceAcceptedRejectHelp(props.file) ?? t("Reject (⌘⇧R)"))}
            data-testid="Reject"
          >
            ↶ {t("Reject")}
          </button>
          <button
            type="button"
            // Sweep 2 b.2: while Claude works the diff is the one from before the turn — Accept still works (§34.2) but is
            // not the primary action until the turn ends.
            className={props.turnRunning ? "small" : "primary small"}
            disabled={props.acceptBlocked !== null}
            onClick={props.onAccept}
            // wave2 desktop-flow — §34.2: an accept while the turn runs holds only if the turn leaves the file alone.
            title={props.acceptBlocked ?? (props.turnRunning ? t("Accept now (⌘⇧A) — if this turn changes the file again, it comes back as pending") : t("Accept (⌘⇧A)"))}
            data-testid="Accept"
          >
            ✓ {t("Accept")}
          </button>
        </>
      );
    case "accepted":
      return <span className="green bold" data-testid="State label">✓ {t("Accepted")}</span>;
    case "rejected":
      return <span className="orange bold" data-testid="State label">↶ {t("Rejected")}</span>;
    case "changesRequested":
      return <span className="orange bold" data-testid="State label">! {t("Changes requested")}</span>;
  }
}

/**
 * §77 "변경 요약": what changed in the file and why, asked in a side question (the whole diff is its context) — MARK: guide —
 * §80.2: at the code, its card above the diff (`{path, inline, blob}`); a refusal is a toast. Where the view below shows no
 * cards (the full-file or the whitespace-ignoring one) the side panel opens on it, as before.
 */
export function askSummary(path: string, cardsShown: boolean): void {
  if (cardsShown) {
    void askAtCode({ path }, summaryQuestion(path));
    return;
  }
  const s = useStore.getState();
  const blob = s.state.changedFiles.find((f) => f.path === path)?.blob;
  s.askNow({ path, inline: true, ...(blob ? { blob } : {}) }, summaryQuestion(path));
}

function SummarizeButton({ path, cardsShown }: { path: string; cardsShown: boolean }) {
  const hasProject = useStore((s) => s.state.project !== null);
  if (!hasProject) return null;
  return (
    <button
      type="button"
      className="small"
      onClick={() => askSummary(path, cardsShown)}
      title={
        cardsShown
          ? t("Ask Claude what changed in this file and why — the answer opens above the diff; the main conversation is not affected")
          : t("Ask Claude in a side question what changed in this file and why — the main conversation is not affected")
      }
      data-testid="Summarize change"
    >
      {t("Summarize")}
    </button>
  );
}
