/**
 * MARK: wave4c w4c-review — docs/PROTOCOL.md §41.3: the review diff with whitespace ignored ("공백 무시", git's `-w`;
 * `select_file {ignoreWhitespace}`). Its hunks are not the review's hunks, so this view is read-only: no part revert, no
 * line / part side question, no note — the row above the lines says so and the toggle goes back. Copy, find, the editor
 * and "20줄 더 보기" (the same B) stay. A file whose every change is whitespace (§34.7 `whitespaceOnly`) reads
 * "공백만 바뀌었어요" here. The guide's block rows and ▲ (§79.7) sit over the same new-side lines, without "여기에 묻기".
 */
import { useEffect, useState, type ReactNode } from "react";
import type { ChangedFileState, DiffSince, FileDiff } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../../engineRequest";
import { refusalMessage } from "../../errorCodes";
import { t } from "../../i18n";
import { useIgnoreWhitespace, whitespaceEmptyText, whitespaceViewNote } from "../../reviewLeftovers";
import { UnifiedDiff, type DiffContextSource } from "../UnifiedDiff";
import { useGuideDiff } from "../guide/useGuideDiff"; // §79.7
import { useNav } from "../../nav/navStore"; // §62 / §81.3
import { useFullFileContext } from "./UnifiedView";
import { newLineNear } from "../../diffTools";
import { editHereItem } from "../../fileEdit/EditButton"; // §83

/** The toolbar's "공백 무시" switch (shared by the normal and the whitespace-ignoring view). */
export function WhitespaceToggle(props: { file: Pick<ChangedFileState, "whitespaceOnly" | "isBinary"> }) {
  const ignore = useIgnoreWhitespace((s) => s.ignore);
  const toggle = useIgnoreWhitespace((s) => s.toggle);
  if (props.file.isBinary) return null;
  return (
    <button
      type="button"
      className={`small diff-tool ${ignore ? "active" : ""}`}
      aria-pressed={ignore}
      onClick={toggle}
      title={ignore ? whitespaceViewNote() : t("Hide changes that only touch whitespace (indentation, tabs ↔ spaces)")}
      data-testid="Ignore whitespace"
    >
      <span aria-hidden="true">␣</span> {t("Ignore whitespace")}
    </button>
  );
}

type Loaded = { key: string; diff: FileDiff | null; truncated: boolean; error: string | null };

/** `select_file {path, since, ignoreWhitespace: true}`, kept per (path, range, B). */
function useWhitespaceDiff(path: string, since: DiffSince, tree: string | null, sinceAccepted: boolean): Loaded | null {
  const key = `${tree ?? ""}\u0000${since}\u0000${path}`;
  const [box, setBox] = useState<Loaded | null>(null);
  useEffect(() => {
    let live = true;
    setBox({ key, diff: null, truncated: false, error: null });
    // §66: a file changed after its accept defaults to "since accepted" on the engine — its whole review is asked by name.
    const named = since !== "review" || sinceAccepted;
    engineRequest({ type: "select_file", path, ...(named ? { since } : {}), ignoreWhitespace: true })
      .then((reply) => {
        // An engine before §41.3 ignores the field: its reply is the normal diff — say so instead of passing it off.
        if (reply.ignoreWhitespace !== true) throw new Error(t("This engine cannot ignore whitespace — update ReviewGate"));
        if (live) setBox({ key, diff: reply.diff, truncated: reply.truncated, error: null });
      })
      .catch((e: unknown) => {
        if (live) setBox({ key, diff: null, truncated: false, error: e instanceof Error && !("code" in e) ? e.message : refusalMessage(refusalOf(e)) });
      });
    return () => {
      live = false;
    };
  }, [key, path, since, sinceAccepted]);
  return box && box.key === key ? box : null;
}

export function WhitespaceDiffBody(props: { file: ChangedFileState; since: DiffSince; tree: string | null }) {
  const { file } = props;
  const loaded = useWhitespaceDiff(file.path, props.since, props.tree, file.changedSinceAccepted === true);
  const context = useFullFileContext(file.path);
  // §81.3: a link (or a definition) to this file while no rows show here — an error, nothing but whitespace — is done.
  const reveal = useNav((s) => (s.reveal && s.reveal.path === file.path ? s.reveal : null));
  const noRows = loaded !== null && (loaded.error !== null || (loaded.diff !== null && loaded.diff.hunks.length === 0));
  useEffect(() => {
    if (reveal && noRows) useNav.getState().revealDone(reveal.seq, false);
  }, [reveal, noRows]);
  const toolbar = (
    <>
      <span className="pill gray diff-tools-note" title={whitespaceViewNote()} data-testid="Whitespace view note">
        {t("Whitespace ignored — read only")}
      </span>
      <WhitespaceToggle file={file} />
    </>
  );
  if (!loaded || (!loaded.diff && !loaded.error)) {
    return <div className="empty"><span className="spinner" /><div className="caption muted">{t("Loading diff…")}</div></div>;
  }
  if (loaded.error) {
    return (
      <div className="empty" data-testid="Whitespace diff error">
        <span className="glyph">⚠</span>
        <div className="caption">{loaded.error}</div>
        <WhitespaceToggle file={file} />
      </div>
    );
  }
  const diff = loaded.diff!;
  if (diff.hunks.length === 0) {
    return (
      <div className="empty" data-testid="Whitespace diff empty">
        <h2>{whitespaceEmptyText(file)}</h2>
        <div className="caption muted">{t("Turn “Ignore whitespace” off to see the whitespace changes")}</div>
        <WhitespaceToggle file={file} />
      </div>
    );
  }
  return <WhitespaceRows path={file.path} diff={diff} truncated={loaded.truncated} context={context} toolbar={toolbar} />;
}

/**
 * The loaded rows, with the guide's block rows and risk ▲ (§79.7) placed by new-side line as in the review's own diff — the
 * same B. Read-only: their "⋯" has no "여기에 묻기", and no answer cards show here.
 */
export function WhitespaceRows(props: { path: string; diff: FileDiff; truncated: boolean; context?: DiffContextSource; toolbar?: ReactNode }) {
  const guide = useGuideDiff(props.path);
  // §81.3: a risk's link (or Go to Definition) lands here as in the review's own diff — the same B, so the same new line.
  const reveal = useNav((s) => (s.reveal && s.reveal.path === props.path ? s.reveal : null));
  const revealDone = useNav((s) => s.revealDone);
  return (
    <UnifiedDiff
      diff={props.diff}
      path={props.path}
      truncated={props.truncated}
      context={props.context}
      toolbar={props.toolbar}
      above={guide.above}
      lineMarks={guide.lineMarks}
      reveal={reveal}
      onRevealed={revealDone}
      lineMenuItems={(line) => editHereItem(props.path, newLineNear(props.diff, line)) /* §83 */}
    />
  );
}
