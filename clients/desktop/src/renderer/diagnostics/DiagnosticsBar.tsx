/**
 * §85.2 on Windows — what the editor's header says about the file's problems: the language server's state when it is not
 * answering ("언어 서버 시작 중…", a dimmed warning), "오류 N · 경고 M" (a click opens the list under the header, F8 goes
 * to the next one), and the list itself — a click on a problem goes to its line and column.
 */
import type { Diagnostic } from "@reviewgate/engine";
import { t } from "../i18n";
import { Icon } from "../icons";
import { countOf, sourceLabel, type Live, type LiveStatus } from "./diagModel";
import { jumpToProblem, toggleProblemList, useDiagnostics } from "./diagStore";
import "./diagnostics.css";

/** The language server's state, when it is not simply answering (nothing for `ok`, `unavailable`, off). */
export function LiveStatusNote({ status }: { status: LiveStatus }) {
  if (status === "starting")
    return (
      <span className="caption muted diag-status" role="status" title={t("The language server checks this file once it has started")} data-testid="Diagnostics status">
        {t("Starting the language server…")}
      </span>
    );
  if (status === "timeout" || status === "failed") {
    const why = status === "timeout" ? t("The language server did not answer in time") : t("The language server can't be used");
    return (
      <span className="caption muted diag-status" role="status" title={`${why} — ${t("the marks shown may be out of date")}`} aria-label={why} data-testid="Diagnostics status">
        <Icon name="warning" size={13} />
      </span>
    );
  }
  return null;
}

/** "오류 N · 경고 M" — a click opens (closes) the list. */
export function ProblemCount({ list, truncated, open }: { list: readonly Diagnostic[]; truncated: boolean; open: boolean }) {
  const { errors, warnings } = countOf(list);
  const tone = errors > 0 ? "red" : warnings > 0 ? "orange" : "gray";
  const label = t("Errors {0} · Warnings {1}", errors, warnings) + (truncated ? ` ${t("+ more")}` : "");
  return (
    <button
      type="button"
      className={`small plain pill ${tone} diag-count`}
      aria-expanded={open}
      onClick={() => toggleProblemList()}
      title={open ? t("Hide the problems") : t("Show the problems — F8 goes to the next one, Shift+F8 to the previous")}
      data-testid="Problem count"
    >
      {label}
    </button>
  );
}

/** The problems of the file in the editor's header — nothing until the language server answered. */
export function DiagnosticsHeader({ path }: { path: string }) {
  const live = useDiagnostics((s) => (s.live?.path === path ? s.live : null));
  const open = useDiagnostics((s) => s.listOpen);
  return <DiagnosticsHeaderView live={live} open={open} />;
}

export function DiagnosticsHeaderView({ live, open }: { live: Live | null; open: boolean }) {
  if (!live || live.status === "off" || live.status === "unavailable") return null;
  const answered = (live.status !== "waiting" && live.status !== "starting") || live.diagnostics.length > 0;
  if (!answered && live.status === "waiting") return null;
  return (
    <span className="row diag-header" style={{ gap: 6 }}>
      <LiveStatusNote status={live.status} />
      {answered && <ProblemCount list={live.diagnostics} truncated={live.truncated} open={open} />}
    </span>
  );
}

const SEVERITY_WORD = () => ({ error: t("Error"), warning: t("Warning"), info: t("Hint") });

/** The list under the header: each problem with its place and source; a click goes there. */
export function ProblemList({ path }: { path: string }) {
  const open = useDiagnostics((s) => s.listOpen);
  const list = useDiagnostics((s) => (s.live?.path === path ? s.live.diagnostics : null));
  return open && list ? <ProblemListView list={list} /> : null;
}

export function ProblemListView({ list }: { list: readonly Diagnostic[] }) {
  const words = SEVERITY_WORD();
  return (
    <div className="diag-list" role="list" aria-label={t("Problems")} data-testid="Problem list">
      {list.length === 0 ? (
        <div className="caption muted diag-empty">{t("No problems in this file")}</div>
      ) : (
        list.map((d, i) => (
          <button
            key={`${d.line}:${d.column}:${i}`}
            type="button"
            role="listitem"
            className={`plain diag-item ${d.severity}`}
            onClick={() => jumpToProblem(d)}
            title={`${words[d.severity]} · ${t("Line {0}, column {1}", d.line, d.column)} · ${sourceLabel(d)}\n${d.message}`}
            data-testid="Problem"
          >
            <span className={`diag-dot ${d.severity}`} aria-label={words[d.severity]} />
            <span className="diag-message truncate">{d.message.split("\n")[0]}</span>
            <span className="caption muted mono diag-where">{sourceLabel(d)} · {d.line}:{d.column}</span>
          </button>
        ))
      )}
    </div>
  );
}
