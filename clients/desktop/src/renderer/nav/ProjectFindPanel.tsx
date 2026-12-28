/**
 * §47 on Windows — the bottom panel's Find in project tab (next to References): the field, [Aa] match case, [W] words,
 * [.*] regular expression, and under them the summary ("12개 찾음 · 파일 3개") or why nothing was searched; then the
 * matches by file (name, folder, count; line number, the line without its indent, the matches marked). A click or Enter
 * opens a match where §62 opens a result; F3 / Shift+F3 (in the field or the list) open the next / previous one, Esc gives
 * the keyboard back. A row's right-click copies its path or line. State: projectFindStore.ts.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { Icon } from "../icons";
import { isEnter } from "../ime";
import { useStore } from "../store";
import { copyWithToast } from "../components/common/CopyButton";
import { PointerMenu, type AgentMenuItem } from "../components/agents/AgentBits";
import { absolutePathOf } from "../tree/treeModel";
import { PLAIN_FIND } from "../findPattern";
import { useRegexSearch } from "../findRegex";
import { findPattern, findSummary, markedLine, markedParts, regexJob, shownLine, typingSearches } from "./projectFindModel";
import { useProjectFind, type FindResult } from "./projectFindStore";
import { NavHistoryButtons } from "./NavBits";
import "./nav.css";

/** F3 / Shift+F3 and Esc, in the field and in the list alike; true: the key was the panel's. */
function panelKey(e: React.KeyboardEvent): boolean {
  if (e.key === "F3" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    useProjectFind.getState().step(e.shiftKey ? -1 : 1);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    (e.currentTarget as HTMLElement).blur();
    return true;
  }
  return false;
}

function Toggle(props: { on: boolean; label: string; help: string; onChange: (on: boolean) => void; testId: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      className={`small find-toggle${props.on ? " active" : ""}`}
      aria-pressed={props.on}
      aria-label={props.label}
      title={props.help}
      onClick={() => props.onChange(!props.on)}
      data-testid={props.testId}
    >
      {props.children}
    </button>
  );
}

/** The rows' lines as they show, for the worker that marks a regex result. */
const rowTexts = (r: FindResult): string[] => r.reply.matches.map((m) => shownLine(m.text));

/** The last `focusSeq` the field answered: the panel is mounted again on every project switch and reopening, and only a new ask (Ctrl+Shift+F) may take the keyboard. */
let focusedSeq = 0;

export function ProjectFindPanel() {
  const s = useProjectFind();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; index: number } | null>(null);

  useEffect(() => {
    if (s.focusSeq <= focusedSeq) return;
    focusedSeq = s.focusSeq;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [s.focusSeq]);
  useEffect(() => {
    listRef.current?.querySelector(".nav-ref.selected")?.scrollIntoView({ block: "nearest" });
  }, [s.current, s.result]);

  const result = s.result;
  const pattern = result ? findPattern(result.query, result.options) : null;
  // A regex result is marked by the worker (a backtracking pattern cannot freeze the window): its rows stay unmarked
  // until it answers, and when it was too slow.
  const job = result?.options.regex && pattern ? regexJob(pattern) : null;
  const regexMarks = useRegexSearch(job ? result : null, rowTexts, job?.query ?? "", job?.options ?? PLAIN_FIND);
  const regexRanges = job && regexMarks.result?.source === result ? regexMarks.result.ranges : null;
  const parts = (text: string, index: number) =>
    job ? markedParts(shownLine(text), (regexRanges?.[index] ?? []).map((r) => [r.start, r.end] as const)) : markedLine(text, pattern);
  const matches = result?.reply.matches ?? [];
  const label = t("Find in project");

  const onFieldKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (panelKey(e)) return;
    if (isEnter(e)) {
      e.preventDefault();
      s.enter(e.shiftKey ? -1 : 1);
    } else if (e.key === "ArrowDown" && matches.length > 0) {
      e.preventDefault();
      s.select(s.current < 0 ? 0 : s.current);
      listRef.current?.focus();
    }
  };
  const onListKey = (e: React.KeyboardEvent) => {
    if (panelKey(e) || matches.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = matches.length;
      s.select(s.current < 0 ? 0 : (s.current + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (isEnter(e)) {
      e.preventDefault();
      s.open(s.current < 0 ? 0 : s.current);
    }
  };

  const menuItems = (index: number): AgentMenuItem[] => {
    const m = matches[index];
    if (!m) return [];
    const root = useStore.getState().state.project?.root ?? "";
    const platform = window.rg?.platform ?? "win32";
    return [
      { label: t("Copy Path"), hint: t("Copy the full path"), onClick: () => void copyWithToast(absolutePathOf(root, m.path, platform)), testId: "Find in project copy path" },
      { label: t("Copy path:line"), onClick: () => void copyWithToast(`${m.path}:${m.line}`), testId: "Find in project copy path line" },
      { label: t("Copy line"), onClick: () => void copyWithToast(m.text), testId: "Find in project copy line" },
    ];
  };

  const status = s.error ? (
    <span className="caption red find-status" role="alert" data-testid="Find in project error">{s.error}</span>
  ) : result ? (
    <span className={`caption find-status ${result.reply.truncated || result.reply.timedOut ? "orange" : "muted"}`} role="status" data-testid="Find in project summary">
      {findSummary(result.reply, result.groups.length)}
    </span>
  ) : typingSearches(s.query) === "wait" && !s.searching ? (
    <span className="caption muted find-status">{t("Press Enter to search for one character")}</span>
  ) : null;

  return (
    <div className="nav-refs-tab find-tab" role="region" aria-label={label} data-testid="Find in project">
      <div className="nav-refs-head find-head">
        <div className="find-field">
          <Icon name="search" size={12} />
          <input
            ref={inputRef}
            type="text"
            value={s.query}
            onChange={(e) => s.setQuery(e.target.value)}
            onKeyDown={onFieldKey}
            placeholder={label}
            aria-label={label}
            aria-invalid={s.error !== null && s.regex}
            title={t("Searches as you type (two characters or more) — Enter searches now, then goes to the next match; F3 / Shift+F3: next / previous")}
            spellCheck={false}
            data-testid="Find in project field"
          />
          {s.searching ? (
            <span className="spinner" role="status" aria-label={t("Searching…")} />
          ) : s.query !== "" ? (
            <button type="button" className="plain small" onClick={() => { s.clear(); inputRef.current?.focus(); }} title={t("Clear the search")} aria-label={t("Clear")} data-testid="Find in project clear">
              <Icon name="close" size={10} />
            </button>
          ) : null}
        </div>
        <Toggle on={s.caseSensitive} label={t("Match case")} help={t("Match case")} onChange={(on) => s.setOption("caseSensitive", on)} testId="Find in project match case">
          Aa
        </Toggle>
        <Toggle on={s.wholeWord} label={t("Whole word")} help={t("Whole word")} onChange={(on) => s.setOption("wholeWord", on)} testId="Find in project whole word">
          <u>W</u>
        </Toggle>
        <Toggle on={s.regex} label={t("Use regular expression")} help={t("Use regular expression")} onChange={(on) => s.setOption("regex", on)} testId="Find in project regex">
          .*
        </Toggle>
        <span className="grow" />
        <span className="tiny faint">{t("F3 / Shift+F3: next / previous")}</span>
        <NavHistoryButtons />
      </div>
      {status && <div className="find-status-row">{status}</div>}
      {matches.length === 0 ? (
        <div className="nav-refs-tab empty-tab" data-testid="Find in project empty">
          {s.query === "" && <span className="muted">{t("Search every file of the project — the results open the file at their line")}</span>}
        </div>
      ) : (
        <div ref={listRef} className="nav-refs-list find-list" role="listbox" tabIndex={0} aria-label={label} onKeyDown={onListKey} data-testid="Find in project results">
          {result!.groups.map((g) => (
            <div key={g.path} role="group" aria-label={g.path}>
              <button type="button" className="nav-refs-file find-file" title={g.path} onClick={() => s.open(g.matches[0]!.index)} data-testid={`Find in project file ${g.path}`}>
                <Icon name="file" size={12} />
                <span className="name">{g.name}</span>
                <span className="folder">{g.folder}</span>
                <span className="grow" />
                <span className="tiny faint">{g.matches.length}</span>
              </button>
              {g.matches.map(({ match, index }) => (
                <button
                  key={`${match.line}:${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === s.current}
                  className={`nav-ref${index === s.current ? " selected" : ""}`}
                  onClick={() => s.open(index)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    s.select(index);
                    setMenu({ x: e.clientX, y: e.clientY, index });
                  }}
                  title={`${match.path}:${match.line}\n${match.text.trim()}`}
                  data-testid={`Find in project match ${match.path}:${match.line}`}
                >
                  <span className="no">{match.line}</span>
                  <span className="nav-preview">
                    {parts(match.text, index).map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {menu && <PointerMenu at={menu} items={menuItems(menu.index)} onClose={() => setMenu(null)} />}
    </div>
  );
}
