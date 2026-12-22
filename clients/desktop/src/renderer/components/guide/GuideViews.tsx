/**
 * MARK: guide — docs/PROTOCOL.md §79.7: the guide on screen. A block's row over its code (the level mark, what it does,
 * "위험 N" / "문법 N"; open by itself unless it is routine with no risk (and, in a language the user does not know, no
 * syntax note) — its risks and syntax notes in place, a risk going
 * to its line, recorded for Back — a click folds or opens it, remembered for the session — and its "⋯": the quick
 * actions). The model's text is plain text, never markdown or HTML.
 */
import { Fragment, useMemo, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode, type SyntheticEvent } from "react";
import type { GuideBlock, GuideFileHead, GuideLevel, GuideRisk, GuideSyntax } from "@reviewgate/engine";
import {
  blockLine,
  guideFileStatus,
  guideOf,
  guideRunError,
  isUnwrittenGuide,
  knownGuideLanguage,
  levelMark,
  levelTone,
  levelWord,
  overviewParts,
  rewriteGuideBlocker,
  unwrittenGuideFiles,
  writeGuideBlocker,
  type GuideRow,
} from "../../guide";
import { cancelGuide, startGuide, useGuide } from "../../guideStore";
import { t } from "../../i18n";
import { openLineLink, openReviewLink } from "../../nav/reviewLinks"; // §81.3
import { useStore } from "../../store";
import { showToast } from "../../toast";
import { Menu, type MenuItem } from "../Menu";
import { useFileGuide, useGuideHead, useGuidePrefs } from "./guideHooks";
import "./guide.css";

/** The level mark (routine a faint dot, check ●, risk ▲) with its level in words. */
export function GuideLevelMark({ level, title }: { level: GuideLevel; title?: string }) {
  return (
    <span className={`guide-level ${levelTone(level)}`} title={title ?? levelWord(level)} aria-label={levelWord(level)} role="img">
      {levelMark(level)}
    </span>
  );
}

/**
 * The quick actions of a file's guide (a block row's "⋯", the diff header's "⋯"): "이 언어는 잘 알아요" (hidden without a
 * language or once known), "해설 다시 쓰기" (off while a run runs), "해설 숨기기" (diff에 해설 보이기 off, with Undo).
 */
export function useGuideQuickItems(path: string, head: Pick<GuideFileHead, "language"> | null): MenuItem[] {
  const known = useStore((s) => s.settings?.guideKnownLanguages);
  const saveSettings = useStore((s) => s.saveSettings);
  const starting = useGuide((g) => g.starting);
  const rewriteOff = useStore((s) => rewriteGuideBlocker(s.state.gate, starting));
  const knownItems = useGuideKnownLanguageItems(path, head);
  const items: MenuItem[] = [...knownItems];
  const language = head?.language;
  if (language && !(known ?? []).includes(language)) {
    items.push({
      kind: "item",
      label: t("I know this language"),
      title: t("Shows only the summary, level and risks for files in this language (Settings › Review › Guide)"),
      onClick: () => void saveSettings({ guideKnownLanguages: [...(known ?? []), language] }),
      testId: "Guide know language",
    });
  }
  items.push({
    kind: "item",
    label: t("Rewrite the guide"),
    disabled: rewriteOff !== null,
    title: rewriteOff ?? t("Writes this file's guide again"),
    onClick: () => void startGuide({ paths: [path] }),
    testId: "Guide rewrite",
  });
  items.push({
    kind: "item",
    label: t("Hide the guide"),
    title: t("Turns off \"Show the guide in the diff\" — the header line, the list marks and the overview stay"),
    onClick: hideGuideInDiff,
    testId: "Guide hide",
  });
  return items;
}

/**
 * A file in a language the user knows: the menu says so (a head, "Python — 잘 아는 언어: 위험만 보여요") and takes it back —
 * "이 언어도 해설해 주세요" takes the language off the known ones (the guide shows by it at once). Its language is its
 * guide's, else its extension's, so a file "해설 안 함" left without a guide has it in the diff header's menu too.
 */
export function useGuideKnownLanguageItems(path: string, head: Pick<GuideFileHead, "language"> | null): MenuItem[] {
  const prefs = useGuidePrefs();
  const known = useStore((s) => s.settings?.guideKnownLanguages);
  const saveSettings = useStore((s) => s.saveSettings);
  const language = knownGuideLanguage(path, head, prefs);
  if (!language) return [];
  return [
    { kind: "head", label: prefs.detail === "off" ? t("{0} — a language you know: no guide", language.name) : t("{0} — a language you know: risks only", language.name) },
    {
      kind: "item",
      label: t("Explain this language too"),
      title: t("Takes {0} off the languages you know: its files get what each change does and syntax notes again — a guide written before shows them once it is written again (Settings › Review › Guide)", language.name),
      onClick: () => void saveSettings({ guideKnownLanguages: (known ?? []).filter((id) => id !== language.id) }),
      testId: "Guide unknow language",
    },
  ];
}

/** "해설 숨기기": the rows and gutter marks go; the toast takes it back. */
export function hideGuideInDiff(): void {
  const guide = useGuide.getState();
  guide.setShowInDiff(false);
  showToast(t("The guide is hidden in the diff"), { action: { label: t("Undo"), run: () => useGuide.getState().setShowInDiff(true) } });
}

// ---------------------------------------------------------------- the file header

/** What the file header's guide line says: the summary, "해설 쓰는 중…", "해설을 못 썼어요 · 다시", or nothing. */
export type GuideLine = { kind: "summary"; head: GuideFileHead } | { kind: "writing" } | { kind: "failed" } | { kind: "unwritten" } | null;

export function useGuideLine(path: string): GuideLine {
  const fileGuide = useFileGuide(path);
  const status = useStore((s) => guideFileStatus(path, guideOf(s.state.gate), s.state.gate.reviewEndTree));
  const starting = useGuide((g) => g.starting);
  const unwritten = useStore((s) => isUnwrittenGuide(path, guideOf(s.state.gate), s.state.gate.reviewEndTree, starting));
  if (fileGuide) return { kind: "summary", head: fileGuide.head };
  if (status === "writing") return { kind: "writing" };
  if (status === "failed") return { kind: "failed" };
  return unwritten ? { kind: "unwritten" } : null;
}

/** Why a file has no guide: the automatic one comes only after a turn (§79.1) — the tooltip of "해설 없음" and "해설 없는 파일 N개". */
const UNWRITTEN_WHY = "Guides are written by themselves only when a turn ends — not for a review restored after a restart, files that came in outside a turn, or with automatic guides off";

/**
 * "해설 없음 · 쓰기" — quiet: the file has no guide and nothing writes it; 쓰기 writes it (`guide_start {paths}`), off with its
 * reason. `select`: the code browser's, which shows the file in the review first ("해설 쓰는 중…" there).
 */
export function GuideUnwrittenLink({ path, select = false }: { path: string; select?: boolean }) {
  const starting = useGuide((g) => g.starting);
  const off = useStore((s) => rewriteGuideBlocker(s.state.gate, starting));
  const [said, link] = t("No guide · Write").split(" · ");
  return (
    <span className="guide-unwritten" data-testid="Guide unwritten">
      <span title={t(UNWRITTEN_WHY)}>{said}</span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        className="guide-link"
        disabled={off !== null}
        title={off ?? t("Write this file's guide — beside your work, read-only")}
        aria-label={t("Write the file's guide")}
        onClick={() => {
          if (select) openReviewLink(path, "first");
          void startGuide({ paths: [path] });
        }}
        data-testid="Guide write unwritten"
      >
        {link ?? said}
      </button>
    </span>
  );
}

/**
 * §79.7: the line in the "Why it changed" slot — the level mark and the summary, up to two lines (the whole text as the
 * tooltip; a click shows all of it); while it is written a quiet "해설 쓰는 중…" (no spinner); "해설을 못 썼어요 · 다시"
 * when it failed.
 */
export function GuideSummaryLine({ path, line }: { path: string; line: GuideLine }) {
  const [open, setOpen] = useState(false);
  if (!line) return null;
  if (line.kind === "writing") {
    return (
      <div className="guide-summary quiet" data-testid="Guide summary writing">
        {t("Writing the guide…")}
      </div>
    );
  }
  if (line.kind === "failed") return <GuideFailedLine path={path} />;
  if (line.kind === "unwritten") {
    return (
      <div className="guide-summary quiet" data-testid="Guide summary unwritten">
        <GuideUnwrittenLink path={path} />
      </div>
    );
  }
  const { head } = line;
  return (
    <div className="guide-summary" data-testid="Guide summary">
      <button type="button" className={`guide-summary-main ${open ? "open" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)} title={head.summary}>
        <GuideLevelMark level={head.level} />
        <span className={open ? "guide-summary-text" : "guide-summary-text guide-clamp2"}>{head.summary}</span>
      </button>
    </div>
  );
}

/**
 * "해설을 못 썼어요 · 다시": 다시 writes this file's guide again. (Failed is the latest run's verdict: once another run starts,
 * the file is no longer "failed" — its header menu offers 해설 쓰기, off while that run runs.)
 */
function GuideFailedLine({ path }: { path: string }) {
  const error = useStore((s) => guideOf(s.state.gate)?.run?.error);
  // A run that wrote none of its files because the code changed under it (`stale`, §79.2) says so in its own words.
  const [said, retry] = (error === "stale" ? t("The code changed while it was writing, so no guide was written · Retry") : t("Couldn't write the guide · Retry")).split(" · ");
  const starting = useGuide((g) => g.starting);
  const off = useStore((s) => rewriteGuideBlocker(s.state.gate, starting));
  const reason = guideRunError(error);
  return (
    <div className="guide-summary failed" data-testid="Guide summary failed">
      <span>{said}</span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        className="guide-link"
        disabled={off !== null}
        onClick={() => void startGuide({ paths: [path] })}
        title={off ?? (reason ? t("Write this file's guide again — {0}", reason) : t("Writes this file's guide again"))}
        data-testid="Guide retry"
      >
        {retry ?? t("Retry")}
      </button>
    </div>
  );
}

/**
 * §79.7: the diff header's guide menu — "해설 쓰기" for a file in `missing` that is neither written nor failed (off while a
 * run runs), the quick actions of a file with a guide, and "diff에 해설 보이기" to bring the rows back once hidden. Empty
 * while there is nothing to do (an engine before the guide, a file the guide does not write, "해설 안 함").
 */
export function useGuideHeaderItems(path: string): MenuItem[] {
  const guide = useStore((s) => guideOf(s.state.gate));
  const starting = useGuide((g) => g.starting);
  const writeOff = useStore((s) => rewriteGuideBlocker(s.state.gate, starting));
  const status = useStore((s) => guideFileStatus(path, guideOf(s.state.gate), s.state.gate.reviewEndTree));
  const fileGuide = useFileGuide(path);
  const shown = useGuide((s) => s.showInDiff);
  const quick = useGuideQuickItems(path, fileGuide?.head ?? null);
  const knownItems = useGuideKnownLanguageItems(path, null); // "해설 안 함" left it without a guide: the way back
  if (!guide) return [];
  if (!fileGuide && !guide.missing.includes(path)) return knownItems;
  const items: MenuItem[] = [];
  if (!fileGuide && status === null) {
    items.push({ kind: "item", label: t("Write the guide"), disabled: writeOff !== null, title: writeOff ?? t("Writes this file's guide"), onClick: () => void startGuide({ paths: [path] }), testId: "Guide write file" });
  }
  if (!fileGuide) items.push(...knownItems);
  if (fileGuide) items.push(...(shown ? quick : quick.filter((it) => it.kind !== "item" || it.testId !== "Guide hide")));
  if (fileGuide && !shown) {
    items.push({ kind: "item", label: t("Show the guide in the diff"), title: t("Shows the guide's rows and risk marks in the diff again"), onClick: () => useGuide.getState().setShowInDiff(true), testId: "Guide show in diff" });
  }
  return items;
}

/** The diff header's "해설 ▾" (Windows' header has no general "⋯": a menu of its own, after 변경 요약). */
export function GuideHeaderMenu({ path }: { path: string }) {
  const items = useGuideHeaderItems(path);
  if (items.length === 0) return null;
  return <Menu label={t("Guide")} items={items} align="right" className="guide-header-menu" ariaLabel={t("Guide actions")} title={t("Write, rewrite or hide this file's guide")} testId="Guide header menu" />;
}

/**
 * A menu inside the diff's scroll area: its popover is clipped by that area, so near the bottom it opens upwards. Measured
 * when it is pressed (before the click that opens it).
 */
function DiffMenu(props: Parameters<typeof Menu>[0]) {
  const [up, setUp] = useState(false);
  const measure = (e: SyntheticEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const box = e.currentTarget.closest(".unified")?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const below = box.bottom - r.bottom;
    setUp(below < 150 && r.top - box.top > below);
  };
  return (
    <span className={`guide-menu-wrap ${up ? "up" : ""}`} onPointerDownCapture={measure} onKeyDownCapture={measure}>
      <Menu {...props} />
    </span>
  );
}

/**
 * §79.7: a block row opens by itself unless there is nothing to read in it — a routine block without risks, and (in a
 * language the user does not know: `known` false) without syntax notes, which are what that reader came for.
 */
export function guideRowOpensByDefault(block: Pick<GuideBlock, "level" | "risks" | "syntax">, known: boolean): boolean {
  return block.level !== "routine" || (block.risks?.length ?? 0) > 0 || (!known && (block.syntax?.length ?? 0) > 0);
}

/**
 * The block rows the user opened or closed (per file and block range), for the window's life: a row drawn again — a
 * re-render, the diff remounted, the drawer and the classic diff — keeps the choice, so a row that opens by itself and
 * was closed stays closed. (Mac: `GuideRowMemory`.)
 */
const rowChoices = new Map<string, boolean>();
const rowListeners = new Set<() => void>();
let rowVersion = 0;
const rowKey = (path: string, block: Pick<GuideBlock, "start" | "end">) => `${path}#${block.start}-${block.end}`;
const subscribeRows = (listener: () => void) => {
  rowListeners.add(listener);
  return () => void rowListeners.delete(listener);
};
const rowsVersion = () => rowVersion;

/** Whether a block's row is open: the user's choice for it, else its default (`known`: the file's language is known). */
export function guideRowOpen(path: string, block: Pick<GuideBlock, "start" | "end" | "level" | "risks" | "syntax">, known: boolean): boolean {
  return rowChoices.get(rowKey(path, block)) ?? guideRowOpensByDefault(block, known);
}

/** Remembers the user's open or close of a block's row; every row drawn for it follows. */
export function setGuideRowOpen(path: string, block: Pick<GuideBlock, "start" | "end">, open: boolean): void {
  rowChoices.set(rowKey(path, block), open);
  rowVersion += 1;
  for (const listener of rowListeners) listener();
}

/** Tests: forget every choice. */
export function forgetGuideRowChoices(): void {
  rowChoices.clear();
  rowVersion += 1;
  for (const listener of rowListeners) listener();
}

/**
 * §79.7: one block's row over its code (full width in split) — `extraItems` lead its "⋯" (§80 "여기에 묻기"). Its chips
 * count all the block's notes; open, it shows `risks` / `syntax`, the notes that stayed in it (default: all of them) — those
 * naming another shown line are drawn above that line (`GuideLineNotesRow`).
 */
export function GuideBlockRow(props: { path: string; block: GuideBlock; head: Pick<GuideFileHead, "language"> | null; known?: boolean; risks?: GuideRisk[]; syntax?: GuideSyntax[]; extraItems?: MenuItem[]; after?: ReactNode }) {
  const { path, block } = props;
  useSyncExternalStore(subscribeRows, rowsVersion, rowsVersion);
  const open = guideRowOpen(path, block, props.known ?? false);
  const setOpen = (next: boolean) => setGuideRowOpen(path, block, next);
  const quick = useGuideQuickItems(path, props.head);
  const risks = block.risks ?? [];
  const syntax = block.syntax ?? [];
  const line = blockLine(block) || levelWord(block.level);
  const items: MenuItem[] = [...(props.extraItems ?? []), ...(props.extraItems?.length ? [{ kind: "sep" } as MenuItem] : []), ...quick];
  const canOpen = risks.length > 0 || syntax.length > 0;
  const staying = (props.risks ?? risks).length > 0 || (props.syntax ?? syntax).length > 0;
  const body = (
    <>
      <GuideLevelMark level={block.level} />
      <span className={open ? "guide-does" : "guide-does guide-clamp2"}>{line}</span>
      {risks.length > 0 && (
        <span className="pill red guide-chip" title={risks.map((r) => `• ${r.text}`).join("\n")}>
          {t("Risks {0}", risks.length)}
        </span>
      )}
      {syntax.length > 0 && (
        <span className="pill gray guide-chip" title={syntax.map((s) => `• ${s.term}`).join("\n")}>
          {t("Syntax {0}", syntax.length)}
        </span>
      )}
    </>
  );
  return (
    <div className={`guide-block level-${block.level}`} data-testid={`Guide row ${block.start}`}>
      <div className="guide-row">
        {canOpen ? (
          <button
            type="button"
            className="guide-row-main"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            title={`${line}\n${open ? t("Click to fold") : t("Click to show the risks and syntax notes")}`}
            data-testid={`Guide row open ${block.start}`}
          >
            {body}
          </button>
        ) : (
          <div className="guide-row-main static" title={line}>
            {body}
          </div>
        )}
        <DiffMenu label="⋯" items={items} align="right" className="guide-menu" ariaLabel={t("Guide actions")} title={t("Guide actions")} testId={`Guide row menu ${block.start}`} />
      </div>
      {open && canOpen && staying && (
        <div className="guide-detail" data-testid={`Guide row detail ${block.start}`}>
          <GuideNotes path={path} risks={props.risks ?? risks} syntax={props.syntax ?? syntax} />
        </div>
      )}
      {props.after}
    </div>
  );
}

/**
 * §79.7: a block's notes on one shown line, in a compact row right above it — drawn while their block's row is open,
 * hidden with it.
 */
export function GuideLineNotesRow({ path, row, known = false }: { path: string; row: GuideRow; known?: boolean }) {
  useSyncExternalStore(subscribeRows, rowsVersion, rowsVersion);
  if (!guideRowOpen(path, row.block, known)) return null;
  return (
    <div className={`guide-block guide-line-notes ${row.risks.length > 0 ? "level-risk" : ""}`} data-testid={`Guide notes ${row.line}`}>
      <div className="guide-detail">
        <GuideNotes path={path} risks={row.risks} syntax={row.syntax} />
      </div>
    </div>
  );
}

/** A guide row's risks (one naming a line goes to it, recorded for Back), then its syntax notes "term — text". */
function GuideNotes({ path, risks, syntax }: { path: string; risks: readonly GuideRisk[]; syntax: readonly GuideSyntax[] }) {
  return (
    <>
      {risks.map((r, i) =>
        typeof r.line === "number" ? (
          <button key={`r${i}`} type="button" className="guide-risk link" onClick={() => openLineLink(path, r.line!) /* §81.3: in this file a scroll and a flash, recorded for Back */} title={t("Go to line {0}", r.line)}>
            <span className="red" aria-hidden="true">▲</span> <span className="faint mono guide-risk-num">{r.line}</span> <span className="guide-text">{r.text}</span>
          </button>
        ) : (
          <div key={`r${i}`} className="guide-risk">
            <span className="red" aria-hidden="true">▲</span> <span className="guide-text">{r.text}</span>
          </div>
        ),
      )}
      {syntax.map((s, i) => (
        <div key={`s${i}`} className="guide-syntax">
          <span className="mono bold">{s.term}</span> — <span className="guide-text">{s.text}</span>
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- the lists

/**
 * §79.7: a list row's level mark before the name (the sidebar's and the drawer's; nothing for routine), the summary as its
 * tooltip. While the round has a guide (a run, or a file written) a row without a mark keeps the mark's room, so the names
 * stay in one column and do not move as the files' guides come in.
 */
export function GuideListMark({ path }: { path: string }) {
  const head = useGuideHead(path);
  const inUse = useStore((s) => {
    const guide = guideOf(s.state.gate);
    return guide !== null && (guide.run !== null || guide.files.length > 0);
  });
  if (head && head.level !== "routine") return <GuideLevelMark level={head.level} title={head.summary} />;
  return inUse ? <span className="guide-level" aria-hidden="true" /> : null;
}

const NO_LINES: readonly string[] = [];

/**
 * §79.7: above the list (and the drawer's): the overview's first line; a click shows all of them, where a file name that
 * names one review file is a link to its first change (§81.3, Back recorded) — the lines sit beside the fold button, not in
 * it. Nothing without a line.
 */
export function GuideOverview({ className }: { className?: string }) {
  const lines = useStore((s) => guideOf(s.state.gate)?.overview ?? NO_LINES);
  const [open, setOpen] = useState(false);
  if (lines.length === 0) return null;
  if (open) return <GuideOverviewOpen lines={lines} className={className} onFold={() => setOpen(false)} />;
  return (
    <div className={`guide-overview ${className ?? ""}`} data-testid="Guide overview">
      <button type="button" className="guide-overview-main " aria-expanded={false} onClick={() => setOpen(true)} title={lines.join("\n")}>
        <span className="guide-overview-label">{t("Guide")}</span>
        <span className="guide-overview-text">{lines[0]}</span>
        {lines.length > 1 && <span className="faint num">+{lines.length - 1}</span>}
      </button>
    </div>
  );
}

/** The overview opened: "Guide" folds it (so does a click on the text outside a link); each line with its file links. */
export function GuideOverviewOpen({ lines, className, onFold }: { lines: readonly string[]; className?: string; onFold: () => void }) {
  const files = useStore((s) => s.state.changedFiles);
  const paths = useMemo(() => files.map((f) => f.path), [files]);
  const foldUnlessLink = (e: ReactMouseEvent) => {
    const target = e.target as Element | null;
    if (!target?.closest?.(".guide-overview-link")) onFold();
  };
  return (
    <div className={`guide-overview open ${className ?? ""}`} data-testid="Guide overview">
      <button type="button" className="guide-overview-main open" aria-expanded={true} onClick={onFold} title={t("Click to fold")}>
        <span className="guide-overview-label">{t("Guide")}</span>
      </button>
      <div className="guide-overview-lines" onClick={foldUnlessLink}>
        {lines.map((line, i) => (
          <span key={i}>
            {overviewParts(line, paths).map((part, j) =>
              part.path === undefined ? (
                <Fragment key={j}>{part.text}</Fragment>
              ) : (
                <button
                  key={j}
                  type="button"
                  className="guide-overview-link"
                  onClick={() => openReviewLink(part.path!, "first")}
                  title={`${part.path}\n${t("Opens at its first change")}`}
                  data-testid={`Guide overview link ${part.path}`}
                >
                  {part.text}
                </button>
              ),
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * §79.7: under the overview above the list (and the drawer's) — the files without a guide while no run is live, "해설 없는
 * 파일 N개 · 모두 쓰기" (`guide_start {}`, off with its reason); "해설 없는 파일 N개"'s tooltip says why none was written.
 */
export function GuideUnwrittenFiles({ className }: { className?: string }) {
  const starting = useGuide((g) => g.starting);
  const files = useStore((s) => unwrittenGuideFiles(guideOf(s.state.gate), starting));
  const off = useStore((s) => writeGuideBlocker(s.state.gate, s.state.changedFiles.length, starting));
  if (files.length === 0) return null;
  const [said, link] = t("{0} files without a guide · Write all", files.length).split(" · ");
  return (
    <div className={`guide-unwritten-files ${className ?? ""}`} data-testid="Guide unwritten files">
      <span className="guide-overview-label" title={t(UNWRITTEN_WHY)}>
        {said}
      </span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        className="guide-link"
        disabled={off !== null}
        title={off ?? t("Write a guide for the files that have none — beside your work, read-only")}
        onClick={() => void startGuide()}
        data-testid="Guide write all unwritten"
      >
        {link ?? said}
      </button>
    </div>
  );
}

/**
 * §79.7: a review file opened in the code browser (the folder tree, Go to File, Search Everywhere, Recent Files) — its
 * guide is read in the review's diff: "리뷰 diff에서 해설 보기" opens it there (Back returns); with none, "해설 없음 · 쓰기"
 * writes it and opens it there. Nothing for a file the review does not have.
 */
export function GuideBrowserLink({ path }: { path: string }) {
  const inReview = useStore((s) => s.state.changedFiles.some((f) => f.path === path));
  const starting = useGuide((g) => g.starting);
  const unwritten = useStore((s) => unwrittenGuideFiles(guideOf(s.state.gate), starting).includes(path));
  const head = useGuideHead(path);
  if (!inReview) return null;
  if (head) {
    return (
      <button
        type="button"
        className="guide-link guide-browser-link"
        onClick={() => openReviewLink(path, "first")}
        title={t("This file is in the review — its guide (what each change does, its risks and syntax notes) is read in the review's diff")}
        data-testid="Guide in review diff"
      >
        {t("See the guide in the review diff")}
      </button>
    );
  }
  return unwritten ? <GuideUnwrittenLink path={path} select /> : null;
}

/**
 * §79.7: the list's guide items — 해설 쓰기 (`guide_start {}`, off with its reason), 해설 멈추기 while a run runs: in the
 * Changes list header's "⋯" (after its review actions) and in the terminal drawer's own "⋯" (TerminalReviewFiles.tsx).
 */
export function useGuideListItems(): MenuItem[] {
  const starting = useGuide((g) => g.starting);
  const blocked = useStore((s) => writeGuideBlocker(s.state.gate, s.state.changedFiles.length, starting));
  const running = useStore((s) => {
    const run = guideOf(s.state.gate)?.run;
    return run?.status === "running" ? run.guideId : null;
  });
  const items: MenuItem[] = [
    {
      kind: "item",
      label: t("Write the guide"),
      disabled: blocked !== null,
      title: blocked ?? t("Writes a guide for the files without one — what each change does, what to watch, and syntax notes"),
      onClick: () => void startGuide(),
      testId: "Guide write",
    },
  ];
  if (running) items.push({ kind: "item", label: t("Stop the guide"), title: t("Stops writing the guide — the files written so far keep theirs"), onClick: () => void cancelGuide(running), testId: "Guide stop" });
  return items;
}
