/**
 * MARK: guide — docs/PROTOCOL.md §79.7: the guide on screen. A block's row over its code (the level mark, what it does on
 * one line, "위험 N" / "문법 N"; a click expands it in place — a risk goes to its line, recorded for Back — and its "⋯": the
 * quick actions). The model's text is plain text, never markdown or HTML; every row is one line until opened.
 */
import { useState, type ReactNode, type SyntheticEvent } from "react";
import type { GuideBlock, GuideFileHead, GuideLevel } from "@reviewgate/engine";
import { blockLine, levelMark, levelTone, levelWord, rewriteGuideBlocker } from "../../guide";
import { startGuide, useGuide } from "../../guideStore";
import { t } from "../../i18n";
import { currentLocation, useNav } from "../../nav/navStore";
import { useStore } from "../../store";
import { showToast } from "../../toast";
import { Menu, type MenuItem } from "../Menu";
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
  const rewriteOff = useStore((s) => rewriteGuideBlocker(s.state.gate));
  const items: MenuItem[] = [];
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

/** "해설 숨기기": the rows and gutter marks go; the toast takes it back. */
export function hideGuideInDiff(): void {
  const guide = useGuide.getState();
  guide.setShowInDiff(false);
  showToast(t("The guide is hidden in the diff"), { action: { label: t("Undo"), run: () => useGuide.getState().setShowInDiff(true) } });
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

/** §79.7: a risk goes to its line (in this file: a scroll and a flash), recorded for Back. */
function goToLine(path: string, line: number): void {
  useNav.getState().openTarget({ path, line, column: 1 }, currentLocation());
}

/** §79.7: one block's row over its code (full width in split) — `extraItems` lead its "⋯" (§80 "여기에 묻기"). */
export function GuideBlockRow(props: { path: string; block: GuideBlock; head: Pick<GuideFileHead, "language"> | null; extraItems?: MenuItem[]; after?: ReactNode }) {
  const { path, block } = props;
  const [open, setOpen] = useState(false);
  const quick = useGuideQuickItems(path, props.head);
  const risks = block.risks ?? [];
  const syntax = block.syntax ?? [];
  const line = blockLine(block) || levelWord(block.level);
  const items: MenuItem[] = [...(props.extraItems ?? []), ...(props.extraItems?.length ? [{ kind: "sep" } as MenuItem] : []), ...quick];
  const canOpen = risks.length > 0 || syntax.length > 0;
  const body = (
    <>
      <GuideLevelMark level={block.level} />
      <span className="guide-does">{line}</span>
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
      {open && canOpen && (
        <div className="guide-detail" data-testid={`Guide row detail ${block.start}`}>
          {risks.map((r, i) =>
            typeof r.line === "number" ? (
              <button key={`r${i}`} type="button" className="guide-risk link" onClick={() => goToLine(path, r.line!)} title={t("Go to line {0}", r.line)}>
                <span className="red" aria-hidden="true">▲</span> <span className="guide-text">{r.text}</span> <span className="faint num">:{r.line}</span>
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
        </div>
      )}
      {props.after}
    </div>
  );
}
