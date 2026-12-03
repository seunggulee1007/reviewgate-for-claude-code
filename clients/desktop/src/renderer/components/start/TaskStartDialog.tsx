/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows (the Mac's `TaskStartSheet`): "업무로 시작" in ONE step, from the
 * window with no project (card 2), the start screen (card 2) and the menu alike. One field for the task's link or number; at
 * once the rule it matches (or "no rule — the default settings" with "규칙 만들기…"), the base project ("바꾸기…": the
 * recent projects, `project_match`'s guess preselected) and the branch / folder it will make. Start runs everything with a
 * line per step (taskRuleFlow.ts): read → latest code → workbench / branch → setup → open. A missing value pauses with a
 * field each; a read that failed offers 다시 시도 / 직접 입력; the task's workbench already there offers 열기. The end is
 * ONE window on the new workbench — the no-project window switches to it — and never a second task sheet. A project window
 * may start from another base project: the run goes through an engine on it and this window stays as it was (§75.10).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { flowRepoRoot, workbenchSetupFor } from "../../../shared/flowSettings";
import { taskRulesOf, taskStartSettingsFor } from "../../../shared/taskStartSettings";
import { cloneURLForTask } from "../../cloneProject";
import { t } from "../../i18n";
import { Icon } from "../../icons";
import { isEnter } from "../../ime";
import { matchProjects, preselectProject, samePathLoose } from "../../newProject";
import { isShadowProject } from "../../noGit";
import { useRecentEntries } from "../../recentProjects";
import { lastComponent, useStore } from "../../store";
import { backgroundTaskStartIO, baseBlocker, createTaskStart, liveTaskStartIO, pendingRuleDraft, type TaskStart, type TaskStartIO } from "../../taskRuleFlow";
import { IDLE_RUN, guessPattern, locationFolder, startNames, startStepLabel, taskStartRef, taskStartSpec, type StartRun } from "../../taskRules";
import { showToast } from "../../toast";
import { blockerReason } from "../BranchSwitcher";
import { Modal } from "../Menu";
import { displayPath } from "../Sidebar";
import "../dialogs/dialogs.css";
import "./start.css";

const DEFAULT_WORKTREE_ROOT = "~/.reviewgate/worktrees";

export function TaskStartDialog({ onClose, initialRef, autoStart }: { onClose: () => void; initialRef?: string; autoStart?: boolean }) {
  const state = useStore((s) => s.state);
  const settings = useStore((s) => s.settings);
  const openDialog = useStore((s) => s.openDialog);
  const entries = useRecentEntries();
  const [refText, setRefText] = useState(initialRef ?? "");
  const [settled, setSettled] = useState(initialRef ?? ""); // what the rules were matched against (a paste at once, typing after 0.3 s)
  const [others, setOthers] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(null); // 바꾸기…
  const [picking, setPicking] = useState(false);
  const [match, setMatch] = useState<{ repo: string | null; matches: string[]; guess: string | null }>({ repo: null, matches: [], guess: null });
  const [run, setRun] = useState<StartRun>(IDLE_RUN);
  const [values, setValues] = useState<Record<string, string>>({});
  const starter = useRef<TaskStart | null>(null);
  const io = useRef<TaskStartIO | null>(null); // the run's: this window, or an engine on another base project
  const hadProject = useRef(state.project !== null);
  const seq = useRef(0);

  const windowRoot = state.project ? flowRepoRoot(state) : null;
  const rules = useMemo(() => taskRulesOf(settings?.taskRules), [settings?.taskRules]);
  const candidates = [...others, ...entries.filter((e) => e.exists).map((e) => e.path).filter((p) => !others.includes(p))];
  const ruleSpec = taskStartSpec(rules, taskStartSettingsFor(settings, windowRoot), settled);
  // The base: the user's pick, the rule's project, project_match's guess, this window's project, the most recent.
  const base = picked ?? (ruleSpec?.project || null) ?? (windowRoot ?? (preselectProject(match.guess, candidates) || null));
  // Settings › Tasks are per repository: the fallback reads the base's.
  const spec = taskStartSpec(rules, taskStartSettingsFor(settings, base ?? windowRoot), settled);
  const running = run.phase === "running";
  const busy = running || run.phase === "paused" || run.phase === "readFailed";
  const preview = spec ? startNames(spec, null, run.values, base) : null; // filled in as the read and the fields give values
  const refs = io.current?.refs() ?? { remoteDefault: (state.branches as { remoteDefault?: string | null }).remoteDefault ?? null, remotes: (state.branches.remotes ?? []).map((b) => b.name) };
  const from = spec ? taskStartRef(spec.base, refs.remoteDefault, refs.remotes).from : null;
  const elsewhere = windowRoot !== null && base !== null && !samePathLoose(base, windowRoot); // §75.10: another base project
  const shadow = state.project !== null && !elsewhere && isShadowProject(state);
  // The folder: the rule's template, else the base project's workbench location (§36.12) — `{name}` until it is known.
  const folder =
    preview && base && spec?.where === "workbench"
      ? preview.folder || locationFolder(workbenchSetupFor(settings, base).location, base, preview.branch, elsewhere || !state.project ? null : state.workbenches.managedRoot || null, settings?.worktreeRoot?.trim() || DEFAULT_WORKTREE_ROOT)
      : null;
  const createBlocker = spec?.where === "branch" && hadProject.current && state.branches.createBlocker ? blockerReason(state.branches.createBlocker) : null;
  const blocker = !refText.trim()
    ? t("Paste a task link or number")
    : !spec
      ? t("No task id in this — use a key (ACME-123), a number or a link")
      : (baseBlocker(base, windowRoot, spec.where) ?? createBlocker);

  // Typing settles after 0.3 s; a paste matches at once (onPaste).
  useEffect(() => {
    if (refText === settled) return;
    const timer = setTimeout(() => setSettled(refText), 300);
    return () => clearTimeout(timer);
  }, [refText, settled]);

  // The recent projects whose remote is the task's repository (a link or owner/repo#n names one): the guess is the base.
  useEffect(() => {
    const mine = ++seq.current;
    if (!settled.trim() || windowRoot) return setMatch({ repo: null, matches: [], guess: null });
    void matchProjects(settled.trim(), candidates).then((r) => {
      if (mine === seq.current) setMatch(r);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, candidates.length, windowRoot]);

  const start = () => {
    if (blocker !== null || busy || !spec || !base) return;
    hadProject.current = useStore.getState().state.project !== null;
    io.current = hadProject.current && elsewhere ? backgroundTaskStartIO() : liveTaskStartIO();
    const s = createTaskStart(spec, base, io.current, (next) => setRun(next));
    starter.current = s;
    setValues({});
    void s.start();
  };

  // §74.4: a project just cloned for this task — the sheet goes on by itself.
  useEffect(() => {
    if (autoStart && initialRef) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // §75.10: an engine opened on another base project goes with the sheet (once what it runs has answered).
  useEffect(() => () => void window.rg.taskBaseClose?.(), []);

  // The end: the workbench is on screen (this window switched, or its own window opened) — the sheet goes.
  useEffect(() => {
    if (run.phase === "done") {
      if (run.existingBranch) showToast(t("Opened the existing branch"));
      onClose();
    } else if (run.phase === "cancelled") {
      if (run.created) showToast(t("The workbench was created"));
      onClose();
    }
  }, [run.phase, run.existingBranch, run.created, onClose]);

  const close = () => {
    if (starter.current && (running || run.phase === "paused" || run.phase === "readFailed")) starter.current.cancel();
    else onClose();
  };

  const chooseOther = async () => {
    const path = await window.rg.chooseDirectory();
    if (!path) return;
    setOthers((o) => [path, ...o.filter((p) => p !== path)]);
    setPicked(path);
    setPicking(false);
  };

  const makeRule = () => {
    pendingRuleDraft.pattern = guessPattern(settled || refText);
    openDialog({ kind: "settings", tab: "tasks", highlight: "taskRules" });
  };

  const openExisting = () => {
    const path = run.existingPath;
    if (!path) return;
    void liveTaskStartIO().openWorkbench(path, !hadProject.current, false);
    if (hadProject.current) onClose();
  };

  const missingDone = run.missing.every((n) => (values[n] ?? "").trim());
  const startLabel = shadow ? t("Start in This Folder") : t("Start");
  const startHelp = blocker ?? (busy ? t("The task is starting") : spec?.autoSend ? t("Reads the task, gets the latest code, makes the workbench or branch and sends the first prompt") : t("Reads the task, gets the latest code, makes the workbench or branch and puts the first prompt into the message box"));
  const isMatch = (p: string) => match.repo !== null && match.matches.some((m) => samePathLoose(m, p));

  return (
    <Modal title={t("Start from a task")} onClose={close} wide testId="Task start dialog">
      <div className="col task-start" style={{ gap: 10 }}>
        <input
          type="text"
          autoFocus
          value={refText}
          disabled={run.phase !== "editing" && run.phase !== "failed"}
          placeholder={t("Paste a task link or number")}
          aria-label={t("Paste a task link or number")}
          title={t("A tracker link, a key (ACME-123), #42 or a GitHub issue link")}
          onChange={(e) => setRefText(e.target.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (pasted) setTimeout(() => setSettled((e.target as HTMLInputElement).value), 0);
          }}
          onKeyDown={(e) => {
            if (isEnter(e)) {
              e.preventDefault();
              setSettled(refText);
              start();
            }
          }}
          data-testid="Task reference"
        />
        {spec && (
          <div className="task-status" data-testid="Task rule line">
            {spec.rule ? (
              <span className="truncate" title={spec.rule.match}><Icon name="check" size={13} /> {t("Rule: {0}", spec.rule.name || spec.rule.match.split("\n")[0]!)}</span>
            ) : (
              <>
                <span className="muted truncate">{t("No rule matches — starting with the default settings")}</span>
                <button type="button" className="plain small" disabled={busy} title={busy ? t("The task is starting") : t("Settings › Tasks › Rules, with a pattern made from this link")} onClick={makeRule} data-testid="Task make rule">
                  {t("Make a Rule…")}
                </button>
              </>
            )}
          </div>
        )}
        <div className="row" style={{ gap: 8, minWidth: 0 }} data-testid="Task base project">
          <span className="bold" style={{ flex: "none" }}>{t("Base project")}</span>
          <span className="truncate grow" title={base ? displayPath(base) : undefined}>{base ? lastComponent(base) : t("Choose the base project")}</span>
          {base && isMatch(base) && <span className="caption green" style={{ flex: "none" }}>{t("Matches {0}", match.repo!)}</span>}
          <button
            type="button"
            className="small"
            disabled={busy}
            title={busy ? t("The task is starting") : t("Choose another project to start from")}
            aria-expanded={picking}
            onClick={() => setPicking((p) => !p)}
            data-testid="Task change base"
          >
            {t("Change…")}
          </button>
        </div>
        {picking && (
          <div className="start-recent" role="listbox" aria-label={t("Base project")} style={{ maxHeight: 160, overflow: "auto" }} data-testid="Task project list">
            {candidates.map((p) => (
              <button key={p} type="button" role="option" aria-selected={p === base} className={p === base ? "start-recent-row marked" : "start-recent-row"} title={displayPath(p)} onClick={() => { setPicked(p); setPicking(false); }}>
                <span className="col grow" style={{ gap: 1, minWidth: 0, alignItems: "flex-start" }}>
                  <span className="truncate" style={{ maxWidth: "100%" }}>{lastComponent(p)}</span>
                  <span className="caption muted truncate" style={{ maxWidth: "100%" }}>{displayPath(p)}</span>
                </span>
                {isMatch(p) && <span className="caption green">{t("Matches {0}", match.repo!)}</span>}
              </button>
            ))}
            <button type="button" className="start-recent-row" title={t("Choose the project's folder")} onClick={() => void chooseOther()} data-testid="Task project other folder">
              {t("Other Folder…")}
            </button>
          </div>
        )}
        {/* §74.4: no recent project has the task's repository — clone it, then this task goes on there. */}
        {!hadProject.current && match.repo && match.matches.length === 0 && run.phase === "editing" && (
          <div>
            <button type="button" className="small" title={t("Clones {0} with your own git sign-in, then continues with this task", match.repo)} onClick={() => openDialog({ kind: "cloneProject", url: cloneURLForTask(settled.trim(), match.repo!), taskRef: settled.trim() })} data-testid="Task project clone">
              {t("Clone {0}…", match.repo)}
            </button>
          </div>
        )}
        {preview && spec && !shadow && (
          <div className="task-preview" data-testid="Task preview">
            <div className="task-preview-row">
              <span className="task-preview-label">{t("Branch")}</span>
              <span className="mono truncate" title={preview.branch} data-testid="Task preview branch">{preview.branch}</span>
            </div>
            {folder && (
              <div className="task-preview-row">
                <span className="task-preview-label">{t("Folder")}</span>
                <span className="path" title={displayPath(folder)} data-testid="Task preview folder"><bdi>{displayPath(folder)}</bdi></span>
              </div>
            )}
            <div className="task-preview-note">
              <Icon name={spec.where === "workbench" ? "folder" : "branch"} size={12} />
              <span className="truncate">{spec.where === "workbench" ? t("A new workbench") : t("A new branch in this window")} · {spec.autoSend ? t("Sent once the chat opens") : t("Goes into the message box — you send it")}</span>
            </div>
          </div>
        )}
        {run.phase !== "editing" && <StepList run={run} where={spec?.where ?? "workbench"} from={from} />}
        {run.phase === "paused" && (
          <div className="col" style={{ gap: 6 }} data-testid="Task missing values">
            {run.missing.map((name) => (
              <label key={name} className="field-row" title={spec?.hints[name] ?? t("{0} is used in the branch or folder name", name)}>
                <span className="mono truncate">{name}</span>
                <input
                  type="text"
                  autoFocus={name === run.missing[0]}
                  value={values[name] ?? ""}
                  placeholder={spec?.hints[name] ?? ""}
                  aria-label={name}
                  onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (isEnter(e) && missingDone) {
                      e.preventDefault();
                      void starter.current?.resume(values);
                    }
                  }}
                  data-testid={`Task value ${name}`}
                />
              </label>
            ))}
            <div className="row" style={{ gap: 8 }}>
              <span className="spacer" />
              <button type="button" className="primary small" disabled={!missingDone} title={missingDone ? t("Goes on with these values") : t("Fill in every value first")} onClick={() => void starter.current?.resume(values)} data-testid="Task continue">
                {t("Keep Going")}
              </button>
            </div>
          </div>
        )}
        {run.phase === "readFailed" && (
          <div className="row" style={{ gap: 8 }} role="alert" data-testid="Task read failed">
            <span className="hint error grow">{t("Couldn't read the task: {0}", run.error ?? "")}</span>
            <button type="button" className="small" title={t("Reads the task again")} onClick={() => void starter.current?.retryRead()} data-testid="Task read retry">{t("Try Again")}</button>
            <button type="button" className="small" title={t("Type the values yourself")} onClick={() => void starter.current?.enterByHand()} data-testid="Task enter by hand">{t("Enter by Hand")}</button>
          </div>
        )}
        {run.phase === "exists" && (
          <div className="row" style={{ gap: 8 }} role="status" data-testid="Task workbench exists">
            <span className="grow">{t("This task already has a workbench")}</span>
            <button type="button" className="small primary" title={run.existingPath ? displayPath(run.existingPath) : undefined} onClick={openExisting} data-testid="Task open existing">{t("Open")}</button>
          </div>
        )}
        {run.phase === "failed" && <div className="hint error" role="alert" data-testid="Task start error">{run.error}</div>}
      </div>
      <div className="actions">
        <span className="spacer" />
        {running && <span className="spinner" aria-hidden="true" />}
        <button type="button" onClick={close} title={busy ? t("Stops what has not started yet — a workbench already made stays") : undefined} data-testid="Task start cancel">
          {t("Cancel")}
        </button>
        <button type="button" className="primary" disabled={blocker !== null || busy || run.phase === "exists"} title={run.phase === "exists" ? t("This task already has a workbench") : startHelp} onClick={start} data-testid="Task start">
          {startLabel}
        </button>
      </div>
    </Modal>
  );
}

/** The steps, a mark each: waiting · running · done · a warning (a fetch that failed: the local base was used) · failed. */
function StepList({ run, where, from }: { run: StartRun; where: "workbench" | "branch"; from: string | null }) {
  return (
    <ol className="task-steps" aria-label={t("Steps")} data-testid="Task steps">
      {run.steps
        .filter((s) => s.status !== "skipped")
        .map((s) => (
          <li key={s.id} className={`task-step ${s.status}`} data-testid={`Task step ${s.id}`}>
            <span className="task-step-mark" aria-hidden="true">
              {s.status === "running" ? <span className="spinner" /> : s.status === "done" ? <Icon name="check" size={13} /> : s.status === "failed" || s.status === "warning" ? <Icon name="warning" size={13} /> : <span className="task-step-dot" />}
            </span>
            <span className="truncate">{startStepLabel(s.id, where, from)}</span>
          </li>
        ))}
    </ol>
  );
}
