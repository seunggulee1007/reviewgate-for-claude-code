/**
 * MARK: wave2 desktop-diff — the slim row above a diff's lines: the pane's own controls on the left (the review pane's
 * hunk-reject bar), "diff에서 찾기" (⌘F inside the diff) and the "줄바꿈" toggle on the right; and the find bar itself.
 * Store-free (the line renderer is rendered in node tests).
 */
import { useEffect, useRef, type ReactNode } from "react";
import { useDiffPrefs } from "../../diffPrefs";
import type { FindOptions } from "../../findPattern";
import { t } from "../../i18n";
import { isComposing, isEnter } from "../../ime";
import { findStepKey } from "../../keymap";
import { tKey } from "../../shortcutKeys";
import { FindToggles } from "../common/FindToggles";
import type { DiffLayout } from "../../diffSplit";

/** "줄바꿈": wrap long lines (default) or scroll every row together. Shared by every diff view, the full-file one included. */
export function WrapToggle() {
  const wrap = useDiffPrefs((s) => s.wrap);
  const toggle = useDiffPrefs((s) => s.toggleWrap);
  return (
    <button type="button" className={`small diff-tool ${wrap ? "active" : ""}`} aria-pressed={wrap} onClick={toggle} title={t("Wrap lines")} data-testid="Wrap lines">
      <span aria-hidden="true">↵</span> {t("Wrap lines")}
    </button>
  );
}

/**
 * §34.11 "합쳐 보기 | 나란히 보기" (remembered, Ctrl+Alt+L / ⌥⌘L). Sweep 3.2: never a greyed-out choice whose reason hides
 * in a tooltip — Split can always be chosen; while the pane is too narrow for two columns it shows unified with the reason
 * on the row ("나란히 보기에는 좁아서 합쳐 보여요") and goes to split by itself once wide enough. When hiding the sidebar
 * alone would make room, the row offers exactly that ("사이드바 숨기고 나란히 보기").
 */
export function LayoutToggle(props: { fits: boolean; shown: DiffLayout; chosen?: DiffLayout; onHideSidebar?: (() => void) | null }) {
  const setLayout = useDiffPrefs((s) => s.setLayout);
  const { shown } = props;
  const narrowReason = t("Too narrow for split — widen the pane or hide the sidebar");
  const title = props.fits ? tKey("Unified: one column · Split: the old version on the left, the new on the right", "Split Diff") : narrowReason;
  const waiting = !props.fits && props.chosen === "split";
  return (
    <>
      {waiting && (
        <span className="tiny muted diff-layout-why" title={narrowReason} data-testid="Split too narrow">
          {t("Too narrow for split — showing unified")}
        </span>
      )}
      {waiting && props.onHideSidebar && (
        <button type="button" className="small diff-tool" onClick={props.onHideSidebar} title={t("Hide the sidebar to make room for split")} data-testid="Hide sidebar for split">
          {t("Hide Sidebar and Split")}
        </button>
      )}
      <div className="diff-layout" role="radiogroup" aria-label={t("Diff layout")} title={title} data-testid="Diff layout">
        {(["unified", "split"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={shown === value}
            className={`small diff-tool ${shown === value ? "active" : ""}`}
            onClick={() => setLayout(value)}
            title={value === "split" && !props.fits ? narrowReason : undefined}
            data-testid={`Diff layout ${value}`}
          >
            {t(value === "unified" ? "Unified" : "Split")}
          </button>
        ))}
      </div>
    </>
  );
}

/** `layout`: the unified / split toggle and what the lines show (the line diffs; not the full-file view, which has its own). */
export function DiffToolsRow(props: { children?: ReactNode; onFind?: () => void; layout?: { fits: boolean; shown: DiffLayout; chosen?: DiffLayout; onHideSidebar?: (() => void) | null } }) {
  return (
    <div className="diff-tools" data-testid="Diff tools">
      <div className="diff-tools-start">{props.children}</div>
      {props.layout && <LayoutToggle fits={props.layout.fits} shown={props.layout.shown} chosen={props.layout.chosen} onHideSidebar={props.layout.onHideSidebar} />}
      {props.onFind && (
        <button type="button" className="small diff-tool" onClick={props.onFind} title={`${t("Find in diff")} (${t("⌘F")})`} aria-label={t("Find in diff")} data-testid="Find in diff">
          <span aria-hidden="true">⌕</span> {t("Find in diff")}
        </button>
      )}
      <WrapToggle />
    </div>
  );
}

/**
 * The diff header's "⋯ › diff에서 찾기": the line diff under `root` (the pane the header heads) opens its find bar. False
 * when no diff there took it (none mounted: the whitespace view loading, failed or empty).
 */
export const FIND_IN_DIFF_EVENT = "rg:find-in-diff";
export function findInDiffUnder(root: Element | null): boolean {
  return !window.dispatchEvent(new CustomEvent<Element | null>(FIND_IN_DIFF_EVENT, { detail: root, cancelable: true }));
}

/** A line diff's side of it: true (and the event marked taken) when `pane` is under the asking header's pane. */
export function takesFindInDiff(e: Event, pane: Element | null): boolean {
  const root = (e as CustomEvent<Element | null>).detail;
  if (!root || !pane || !root.contains(pane)) return false;
  e.preventDefault();
  return true;
}

/** The find bar over the diff: Enter / ⇧Enter step (not while a Korean syllable is being composed), Esc closes. */
export function DiffFindBar(props: {
  query: string;
  onQuery: (q: string) => void;
  options: FindOptions;
  onOptions: (options: FindOptions) => void;
  /** Why the regular expression is not valid. */
  error: string | null;
  /** The regular expression gave up (findRegex.ts). */
  slow?: boolean;
  /** The regular expression is still being searched. */
  searching?: boolean;
  count: number;
  /** -1: no current hit. */
  current: number;
  /** More hits than are listed. */
  capped: boolean;
  onStep: (dir: 1 | -1) => void;
  onClose: () => void;
  /** Bumped by every ⌘F: the input takes the focus again and selects its text. */
  focusSeq: number;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [props.focusSeq]);
  const typed = props.query.trim().length > 0;
  const none = typed && props.count === 0;
  return (
    <div className="diff-find" role="search" data-testid="Diff find bar">
      <input
        ref={ref}
        value={props.query}
        placeholder={t("Find in diff")}
        aria-label={t("Find in diff")}
        onChange={(e) => props.onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (isComposing(e)) return;
          const stepKey = findStepKey(e);
          if (stepKey) {
            e.preventDefault();
            props.onStep(stepKey);
          } else if (isEnter(e)) {
            e.preventDefault();
            props.onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
        data-testid="Diff find input"
      />
      <FindToggles options={props.options} onChange={props.onOptions} prefix="Diff find" />
      <span className={`count num ${none ? "none" : ""}`} data-testid="Diff find count" title={props.error ?? undefined}>
        {!typed ? "" : props.error !== null ? t("Invalid regex") : props.slow ? t("Search too slow") : props.searching ? "" : props.count === 0 ? t("No results") : `${props.current + 1}/${props.count}${props.capped ? "+" : ""}`}
      </span>
      <button type="button" disabled={props.count === 0} onClick={() => props.onStep(-1)} title={tKey("Previous match", "Find Previous")} aria-label={t("Previous match")}>↑</button>
      <button type="button" disabled={props.count === 0} onClick={() => props.onStep(1)} title={tKey("Next match", "Find Next")} aria-label={t("Next match")}>↓</button>
      <button type="button" onClick={props.onClose} title={t("Close (Esc)")} aria-label={t("Close find")} data-testid="Diff find close">×</button>
    </div>
  );
}
