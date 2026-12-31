/**
 * §85.2 / §85.5 / §85.10 on Windows — what the editor's (and the file view's) header says about the file's problems: the
 * language server's and ESLint's state when they are not answering ("언어 서버 시작 중…", a dimmed warning each), "오류 N · 경고 M"
 * of both, ESLint's offer and its consent question (a click on the count opens the list
 * under the header, F8 goes to the next one), the list itself — a click on a problem goes to its line and column — and a
 * Java / Kotlin file's compile check: its button, Stop, what it found, the build's own words, the consent question.
 */
import { useEffect, useState } from "react";
import type { BuildCheckEvent, BuildCheckFile, BuildCheckState, Diagnostic } from "@reviewgate/engine";
import { CopyButton } from "../components/common/CopyButton";
import { ConfirmDialog } from "../components/dialogs/ConfirmDialog";
import { relativeTime, t } from "../i18n";
import { Icon } from "../icons";
import { currentLocation, useNav } from "../nav/navStore";
import { useStore } from "../store";
import { buildDiagnosticsOf, buildSay, unavailableText } from "./buildModel";
import { answerConsent, cancelBuildCheck, doneRun, runBuildCheck, useBuildCheck } from "./buildStore";
import { allMarks, countOf, isBuildPath, isLivePath, lintTakes, sourceLabel, type Live, type LiveStatus, type SourceAnswer } from "./diagModel";
import { jumpToProblem, toggleProblemList, useDiagnostics, type DiagSlot } from "./diagStore";
import { answerLintConsent, askLintConsent, useLintConsent } from "./lintStore";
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

/** §85.10: ESLint's state when it did not answer — a dimmed warning whose tooltip says why, with ESLint's own first line. */
export function LintStatusNote({ answer }: { answer: Pick<SourceAnswer, "status" | "error"> }) {
  if (answer.status !== "timeout" && answer.status !== "failed") return null;
  const why = answer.status === "timeout" ? t("ESLint didn't finish within 30 seconds") : t("ESLint couldn't run");
  const first = answer.error?.split("\n").find((l) => l.trim() !== "")?.trim();
  return (
    <span className="caption muted diag-status" role="status" title={`${why}${first ? `\n${first}` : ""}\n${t("the marks shown may be out of date")}`} aria-label={why} data-testid="Lint status">
      <Icon name="warning" size={13} />
    </span>
  );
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

/** The problems of the file in the header: the language server's (JS / TS / Vue) or the compile check's (Java / Kotlin). */
export function DiagnosticsHeader({ path, slot = "edit" }: { path: string; slot?: DiagSlot }) {
  const live = useDiagnostics((s) => shownIn(s, slot, path));
  const open = useDiagnostics((s) => s.listOpen);
  const build = useBuildCheck();
  const bc = useStore((s) => s.state.buildCheck);
  if (live || !isBuildPath(path))
    return (
      <>
        <DiagnosticsHeaderView live={live} open={open} />
        <LintOffer path={path} />
      </>
    );
  if (!bc) return null;
  const done = doneRun(build);
  return <BuildHeaderView check={bc} run={build.root === rootNow() ? build.run : null} done={done} list={buildDiagnosticsOf(done, path)} open={open} />;
}

const rootNow = () => useStore.getState().state.project?.root ?? "";

/** The language server's answer for `path` in the editor or the file view (null: another file's, or none). */
function shownIn(s: { live: Live | null; view: Live | null }, slot: DiagSlot, path: string): Live | null {
  const shown = slot === "edit" ? s.live : s.view;
  return shown?.path === path ? shown : null;
}

/** A source said something worth a count: an answer (not `unavailable`), its marks kept, or that it did not answer. */
const said = (a: SourceAnswer) => a.diagnostics.length > 0 || (a.status !== "waiting" && a.status !== "starting" && a.status !== "off" && a.status !== "unavailable");

export function DiagnosticsHeaderView({ live, open }: { live: Live | null; open: boolean }) {
  if (!live) return null;
  const answered = said(live) || said(live.eslint);
  if (!answered && live.status !== "starting") return null;
  return (
    <span className="row diag-header" style={{ gap: 6 }}>
      <LiveStatusNote status={live.status} />
      <LintStatusNote answer={live.eslint} />
      {answered && <ProblemCount list={allMarks(live)} truncated={live.truncated || live.eslint.truncated} open={open} />}
    </span>
  );
}

/**
 * §85.10: the offer — while `state.lint` is there and not allowed, a file ESLint would lint has a small ESLint button (off
 * with the reason while ESLint is not installed); a click asks. None after an older engine refused `lint_consent`.
 */
function LintOffer({ path }: { path: string }) {
  const lint = useStore((s) => s.state.lint);
  const unsupported = useLintConsent((s) => s.unsupported);
  if (!lint || lint.allowed || unsupported || !isLivePath(path) || !lintTakes(lint, path)) return null;
  return <LintOfferView config={lint.config} unavailable={lint.unavailable !== undefined} />;
}

export function LintOfferView({ config, unavailable }: { config: string; unavailable: boolean }) {
  return (
    <button
      type="button"
      className="small"
      disabled={unavailable}
      onClick={askLintConsent}
      title={unavailable ? t("ESLint isn't installed in this project — install its dependencies first") : t("Checks with this project's ESLint ({0})", config)}
      data-testid="Lint offer"
    >
      ESLint
    </button>
  );
}

/** §85.10: "이 프로젝트의 ESLint를 실행할까요?" — what it runs: the project's config and its plugins; 허용 sends the consent (it opens on 취소). */
export function LintConsentDialog() {
  const asking = useLintConsent((s) => s.asking && s.root === rootNow()); // another project's question is not this one's
  const busy = useLintConsent((s) => s.busy);
  const config = useStore((s) => s.state.lint?.config);
  return asking && config ? <LintConsentView config={config} busy={busy} /> : null;
}

export function LintConsentView({ config, busy }: { config: string; busy: boolean }) {
  return (
    <ConfirmDialog
      title={t("Run this project's ESLint?")}
      message={
        <>
          <p>{t("ESLint runs the project's config file ({0}) and its plugins. Allow it only for a project you trust.", config)}</p>
          <p className="caption muted">{t("Its config can run any code it loads. This applies to this project folder only; take it back in Settings › Review › Code navigation.")}</p>
        </>
      }
      confirmLabel={t("Allow")}
      consent
      busy={busy}
      onConfirm={() => void answerLintConsent(true)}
      onCancel={() => void answerLintConsent(false)}
      testId="Lint consent"
    />
  );
}

/** How long "컴파일 오류 없음" stays. */
const OK_MS = 4000;

/**
 * §85.5: a Java / Kotlin file's header — the file's count from the last check, 컴파일 검사 (off with the reason), while it
 * runs a spinner, "컴파일 중…" and 중지, then what it found.
 */
export function BuildHeaderView(props: { check: BuildCheckState; run: BuildCheckEvent | null; done: BuildCheckEvent | null; list: readonly Diagnostic[]; open: boolean; now?: number }) {
  const { check, run, done, list, open } = props;
  const say = buildSay(run, check.running);
  const [, redraw] = useState(0);
  const okUntil = say?.kind === "ok" && run?.finishedAt ? Date.parse(run.finishedAt) + OK_MS : 0;
  const now = props.now ?? Date.now();
  useEffect(() => {
    if (okUntil <= Date.now()) return;
    const timer = setTimeout(() => redraw((n) => n + 1), okUntil - Date.now());
    return () => clearTimeout(timer);
  }, [okUntil]);
  const off = check.unavailable ? unavailableText(check.unavailable, t) : null;
  const totals = done ? ` · ${t("Last check: {0} errors, {1} warnings ({2})", done.errors, done.warnings, relativeTime(done.finishedAt ?? done.startedAt))}` : "";
  return (
    <span className="row diag-header" style={{ gap: 6 }} data-testid="Build check">
      {done && <ProblemCount list={list} truncated={done.truncated === true} open={open} />}
      {say?.kind === "running" ? (
        <>
          <span className="spinner" aria-hidden="true" />
          <span className="caption muted diag-status" role="status">{t("Compiling…")}</span>
          <button type="button" className="small" onClick={cancelBuildCheck} title={t("Stop the compile check")} data-testid="Stop build check">
            {t("Stop")}
          </button>
        </>
      ) : (
        <>
          {say?.kind === "ok" && now < okUntil && (
            <span className="pill green diag-status" role="status" data-testid="Build check result">{t("No compile errors")}</span>
          )}
          {say?.kind === "errors" && (
            <button type="button" className="small plain pill red diag-count" onClick={() => toggleProblemList(true)} title={t("{0} errors and {1} warnings in {2} files — the list shows them", say.errors, say.warnings, say.files)} data-testid="Build check result">
              {t("{0} compile errors", say.errors)}
            </button>
          )}
          {say?.kind === "failed" && <span className="pill red diag-status" role="status" title={t("The build's own words are under the header")} data-testid="Build check result">{t("The build failed")}</span>}
          {say?.kind === "timeout" && <span className="pill orange diag-status" role="status" title={t("The build's own words are under the header")} data-testid="Build check result">{t("Stopped — it did not finish within 180 seconds")}</span>}
          <button
            type="button"
            className="small"
            disabled={off !== null}
            onClick={() => void runBuildCheck()}
            title={off ?? `${t("Compiles with the project's Gradle/Maven to find errors — {0}", check.command)}${totals}`}
            data-testid="Run build check"
          >
            {t("Check build")}
          </button>
        </>
      )}
    </span>
  );
}

/** §85.5: a failed check that explained nothing, or one that timed out — the build's own last lines, folded. */
export function BuildTail() {
  const build = useBuildCheck();
  const bc = useStore((s) => s.state.buildCheck);
  const run = build.root === rootNow() ? build.run : null;
  return bc ? <BuildTailView run={run} running={bc.running} /> : null;
}

export function BuildTailView({ run, running }: { run: BuildCheckEvent | null; running: boolean }) {
  const say = buildSay(run, running);
  if (!say || (say.kind !== "failed" && say.kind !== "timeout") || !say.tail) return null;
  return (
    <details className="diag-tail" data-testid="Build output">
      <summary className="caption" title={run?.command}>
        {say.kind === "failed" ? t("The build failed — its last lines") : t("Stopped after 180 seconds — the build's last lines")}
      </summary>
      <div className="diag-tail-body">
        <pre className="mono">{say.tail}</pre>
        <CopyButton className="small" text={say.tail} title={t("Copy the build's output")} testId="Copy build output" />
      </div>
    </details>
  );
}

/** §85.5: "이 프로젝트의 빌드를 실행할까요?" — what runs, in monospace; Allow sends the consent and then the check (it opens on 취소). */
export function BuildConsentDialog() {
  const asking = useBuildCheck((s) => s.asking && s.root === rootNow()); // another project's question is not this one's
  const busy = useBuildCheck((s) => s.busy);
  const command = useStore((s) => s.state.buildCheck?.command ?? "");
  return asking ? <BuildConsentView command={command} busy={busy} /> : null;
}

export function BuildConsentView({ command, busy }: { command: string; busy: boolean }) {
  return (
    <ConfirmDialog
      title={t("Run this project's build?")}
      message={
        <>
          <p>{t("The compile check runs the project's build scripts (Gradle/Maven). Allow it only for a project you trust.")}</p>
          <pre className="mono diag-command">{command}</pre>
          <p className="caption muted">{t("It runs the project's own Gradle or Maven, which can run any code the project's scripts hold. This applies to this project folder only; take it back in Settings › Review › Code navigation.")}</p>
        </>
      }
      confirmLabel={t("Allow and check")}
      consent
      busy={busy}
      onConfirm={() => void answerConsent(true)}
      onCancel={() => void answerConsent(false)}
      testId="Build check consent"
    />
  );
}

const SEVERITY_WORD = () => ({ error: t("Error"), warning: t("Warning"), info: t("Hint") });

/** The list under the header: each problem with its place and source; a click goes there. A Java / Kotlin file's list has the other files the check found below. */
export function ProblemList({ path, slot = "edit" }: { path: string; slot?: DiagSlot }) {
  const open = useDiagnostics((s) => s.listOpen);
  const live = useDiagnostics((s) => {
    const shown = shownIn(s, slot, path);
    return shown ? allMarks(shown) : null;
  });
  const build = useBuildCheck();
  if (!open) return null;
  if (live) return <ProblemListView list={live} />;
  const done = isBuildPath(path) ? doneRun(build) : null;
  if (!done) return null;
  return <ProblemListView list={buildDiagnosticsOf(done, path)} others={done.files.filter((f) => f.path !== path)} />;
}

function openOther(path: string, d: Diagnostic): void {
  useNav.getState().openTarget({ path, line: d.line, column: d.column }, currentLocation());
}

export function ProblemListView({ list, others = [] }: { list: readonly Diagnostic[]; others?: readonly BuildCheckFile[] }) {
  return (
    <div className="diag-list" role="list" aria-label={t("Problems")} data-testid="Problem list">
      {list.length === 0 ? <div className="caption muted diag-empty">{t("No problems in this file")}</div> : list.map((d, i) => <ProblemRow key={`${d.line}:${d.column}:${i}`} d={d} onClick={() => jumpToProblem(d)} />)}
      {others.map((f) => (
        <div key={f.path} role="group" aria-label={f.path}>
          <div className="caption muted truncate diag-file" title={f.path}>{f.path}</div>
          {f.diagnostics.map((d, i) => <ProblemRow key={`${d.line}:${d.column}:${i}`} d={d} onClick={() => openOther(f.path, d)} />)}
        </div>
      ))}
    </div>
  );
}

/**
 * A problem: its message first. When the source and place do not fit beside it (a long ESLint rule in a narrow pane), they
 * go to a second line of the row, where the source shrinks with an ellipsis and the place stays; the tooltip has it all.
 */
function ProblemRow({ d, onClick }: { d: Diagnostic; onClick: () => void }) {
  const words = SEVERITY_WORD();
  return (
    <button
      type="button"
      role="listitem"
      className={`plain diag-item ${d.severity}`}
      onClick={onClick}
      title={`${words[d.severity]} · ${t("Line {0}, column {1}", d.line, d.column)} · ${sourceLabel(d)}\n${d.message}`}
      data-testid="Problem"
    >
      <span className={`diag-dot ${d.severity}`} aria-label={words[d.severity]} />
      <span className="diag-text">
        <span className="diag-message truncate">{d.message.split("\n")[0]}</span>
        <span className="caption muted mono diag-where">
          <span className="diag-source truncate">{sourceLabel(d)}</span>
          <span className="diag-pos">· {d.line}:{d.column}</span>
        </span>
      </span>
    </button>
  );
}
