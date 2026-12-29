/**
 * MARK: task-rules — docs/PROTOCOL.md §75.4 on Windows (the Mac's `TaskStartSheet`): "업무로 시작" in ONE step, from the
 * window with no project (card 2), the start screen (card 2) and the menu alike. One field for the task's link or number; at
 * once the rule it matches (or "no rule — the default settings" with "규칙 만들기…"), the base project ("바꾸기…": the
 * recent projects, `project_match`'s guess preselected) and what it will make. Start runs everything with a line per step
 * (taskRuleFlow.ts): read → latest code → workbench / branch → setup → open. A missing value pauses with a field each; a
 * read that failed offers 다시 시도 / 직접 입력; the task's workbench already there offers 열기. The end is ONE window on
 * the new workbench — the no-project window switches to it — and never a second task sheet. A project window may start from
 * another base project: the run goes through an engine on it and this window stays as it was (§75.10).
 * MARK: task-changes — §82.4: how it starts is chosen here (새 브랜치 · 이 창 / 새 폴더 · 워크벤치 / 지금 브랜치 그대로 — the
 * rule's, else this project's last, else Settings › Tasks); the base branch, the branch name and the folder are fields with
 * their suggestion a click away (↺); what Start would run into (`task_start_check`, 0.3 s after a value settles) is said
 * between the fields and the steps with its fix (taskStartPlan.ts `startChecks`); a step that fails offers its fix under it.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flowRepoRoot, workbenchSetupFor } from "../../../shared/flowSettings";
import { lastTaskStartChanges, lastTaskStartWay, taskRulesOf, taskStartChoicePatch, taskStartSettingsFor, TASK_START_WAYS, type TaskStartChanges, type TaskStartWay } from "../../../shared/taskStartSettings";
import { cloneURLForTask } from "../../cloneProject";
import { t } from "../../i18n";
import { Icon } from "../../icons";
import { isEnter } from "../../ime";
import { matchProjects, preselectProject, samePathLoose } from "../../newProject";
import { isShadowProject } from "../../noGit";
import { useRecentEntries } from "../../recentProjects";
import { hideStartScreen } from "../../startScreen";
import { lastComponent, useStore } from "../../store";
import { createTaskPreReads, preReadKey, withReadAhead, type PreRead, type TaskPreReads } from "../../taskPreRead";
import { backgroundTaskStartIO, baseBlocker, checkTaskStart, closeTaskBase, createTaskStart, liveTaskStartIO, pendingRuleDraft, readTaskAhead, type StartChoices, type StartCheckRequest, type TaskStart, type TaskStartIO } from "../../taskRuleFlow";
import { IDLE_RUN, guessPattern, locationFolder, startStepLabel, taskStartSpec, type StartRun } from "../../taskRules";
import {
  baseOptions,
  busyText,
  changesHelp,
  changesLabel,
  changesText,
  checkForFolder,
  folderNameFor,
  folderPathProblem,
  freeBranchName,
  fromRemoteHelp,
  hasPlaceholder,
  makeFolderLabel,
  movedFolderText,
  onRemoteOnlyText,
  preselectWay,
  remoteBranchNames,
  sheetBase,
  sheetChoices,
  sheetFolder,
  sheetNames,
  shortName,
  startChecks,
  wayDescription,
  wayLabel,
  type SheetEdits,
  type StartCheck,
  type StartNotice,
  type StartPlan,
} from "../../taskStartPlan";
import { showToast } from "../../toast";
import { Modal } from "../Menu";
import { displayPath } from "../Sidebar";
import "../dialogs/dialogs.css";
import "./start.css";

const DEFAULT_WORKTREE_ROOT = "~/.reviewgate/worktrees";
/** One run per task on one base project (다시 시도 goes on with it; another one starts afresh). */
const runKeyOf = (settled: string, base: string | null) => `${settled}\n${base ?? ""}`;
/** §82.4: the check runs once a value has stopped changing for this long. */
const CHECK_DELAY_MS = 300;

export function TaskStartDialog({ onClose, initialRef, autoStart }: { onClose: () => void; initialRef?: string; autoStart?: boolean }) {
  const state = useStore((s) => s.state);
  const settings = useStore((s) => s.settings);
  const openDialog = useStore((s) => s.openDialog);
  const saveSettings = useStore((s) => s.saveSettings);
  const entries = useRecentEntries();
  const [refText, setRefText] = useState(initialRef ?? "");
  const [settled, setSettled] = useState(initialRef ?? ""); // what the rules were matched against (a paste at once, typing after 0.3 s)
  const [others, setOthers] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(null); // 바꾸기…
  const [picking, setPicking] = useState(false);
  // `for`: the text it was matched for (a guess for older text does not pick the base the task is read ahead on).
  const [match, setMatch] = useState<{ repo: string | null; matches: string[]; guess: string | null; for?: string }>({ repo: null, matches: [], guess: null });
  const [run, setRun] = useState<StartRun>(IDLE_RUN);
  const [values, setValues] = useState<Record<string, string>>({});
  // §82: the user's own choices — never overwritten by a later suggestion; each field's ↺ forgets it.
  const [wayPicked, setWayPicked] = useState<TaskStartWay | null>(null);
  const [edits, setEdits] = useState<SheetEdits>({});
  const [changesPicked, setChangesPicked] = useState<TaskStartChanges | null>(null);
  const [openingFor, setOpeningFor] = useState<string | null>(null); // 그 브랜치 열기: for this branch name
  const [checked, setChecked] = useState<{ key: string; path: string; check: StartCheck | null } | null>(null);
  const [cancelling, setCancelling] = useState(false); // Cancel waits for the create on its way (§82.4 item 4)
  const [preRead, setPreRead] = useState<{ key: string; read: PreRead } | null>(null); // §75.4: the task read ahead
  const preReads = useRef<TaskPreReads | null>(null);
  preReads.current ??= createTaskPreReads((key, read) => setPreRead({ key, read }));
  const starter = useRef<TaskStart | null>(null);
  const startedFor = useRef<string | null>(null);
  const io = useRef<TaskStartIO | null>(null); // the run's: this window, or an engine on another base project
  const hadProject = useRef(state.project !== null);
  const seq = useRef(0);
  const checkSeq = useRef(0);
  const branchField = useRef<HTMLInputElement>(null);
  const folderField = useRef<HTMLInputElement>(null);

  const windowRoot = state.project ? flowRepoRoot(state) : null;
  const rules = useMemo(() => taskRulesOf(settings?.taskRules), [settings?.taskRules]);
  const candidates = [...others, ...entries.filter((e) => e.exists).map((e) => e.path).filter((p) => !others.includes(p))];
  const ruleSpec = taskStartSpec(rules, taskStartSettingsFor(settings, windowRoot), settled);
  // The base: the user's pick, the rule's project, project_match's guess, this window's project, the most recent.
  const base = picked ?? (ruleSpec?.project || null) ?? (windowRoot ?? (preselectProject(match.guess, candidates) || null));
  // Settings › Tasks are per repository: the fallback reads the base's.
  const spec = taskStartSpec(rules, taskStartSettingsFor(settings, base ?? windowRoot), settled);
  const running = run.phase === "running";
  const locked = running || run.phase === "paused" || run.phase === "readFailed" || run.phase === "asking";
  // A branch made whose new chat did not open (that step's ✕): only the open is left — what made the branch stays as it was.
  const made = run.created && run.phase === "failed" ? t("The branch is made — Try Again opens its chat") : null;
  // After a failed step, or this task's workbench found there, the values can change and Start goes on with them.
  const editable = made === null && (run.phase === "editing" || run.phase === "failed" || run.phase === "exists");
  const elsewhere = windowRoot !== null && base !== null && !samePathLoose(base, windowRoot); // §75.10: another base project
  const shadow = state.project !== null && !elsewhere && isShadowProject(state);
  const windowBase = state.project !== null && base !== null && !elsewhere; // this window shows the base
  // This window's own folder when it shows the base (a branch is made here — in this workbench, if it is one).
  const checkPath = windowBase ? (state.project?.path ?? base) : base;

  // §82.3: what the engine said about the base (an answer for older values keeps only what does not depend on them; one
  // about another base project, nothing).
  const last = checked && checked.path === checkPath ? checked.check : null;
  const git = last ? last.git : null;
  // How it starts: only as it is without git; else the user's pick, the rule's, this project's last, Settings › Tasks.
  const way: TaskStartWay = shadow || git === false ? "current" : (wayPicked ?? (spec ? preselectWay(spec, lastTaskStartWay(settings, base), git) : "branch"));
  const changes = changesPicked ?? lastTaskStartChanges(settings, base);
  const remotes = last?.remotes ?? (windowBase ? (state.branches.remotes ?? []).map((b) => b.name) : []);
  const local = last?.branches ?? (windowBase ? state.branches.list.map((b) => b.name) : []);
  const remoteDefault = last?.remoteDefault ?? (windowBase ? (state.branches.remoteDefault ?? null) : null);
  const current = last?.current ?? (windowBase ? (state.project?.branch ?? null) : null);
  // The values: the suggestion (the rule's or the settings'), the user's own over it (taskStartPlan.ts sheetBase / sheetNames).
  const baseBranch = spec ? sheetBase(spec, edits, remotes, remoteDefault, last?.branch?.remote ?? null) : null;
  const from = baseBranch?.from ?? null;
  const fetchesBase = baseBranch?.fetches ?? false;
  // §75.4: the task read ahead for this task on this base — never another key's.
  const readKey = preReadKey(spec, base);
  const ahead = preRead && preRead.key === readKey ? preRead.read : null;
  // What the last run read is its task's: another task (or base) typed after a failure shows its own suggestion.
  const names = spec && base ? sheetNames(spec, base, startedFor.current === runKeyOf(settled, base) ? run.values : {}, edits, ahead?.status === "done" ? ahead.result : null) : null;
  const branch = names?.branch ?? "";
  const location = workbenchSetupFor(settings, base ?? windowRoot).location;
  const askedFolder = (edits.folder ?? names?.ruleFolder ?? "").trim(); // only the rule's or the user's goes into the check
  const checkable = (v: string) => v.length > 0 && !hasPlaceholder(v);
  const request: StartCheckRequest | null =
    checkPath && spec && !shadow
      ? {
          path: checkPath,
          location,
          ...(way !== "current" && checkable(branch.trim()) ? { branch: branch.trim() } : {}),
          ...(way === "workbench" && checkable(askedFolder) && !folderPathProblem(askedFolder) ? { folder: askedFolder } : {}),
          ...(names?.taskId ? { taskId: names.taskId } : {}),
        }
      : null;
  const checkKey = request ? JSON.stringify([request, way, windowBase ? (state.branches.uncommitted ?? null) : null]) : "";
  // Before the engine answers, this window's own state when it shows the base (said at once, then confirmed).
  const windowCheck: StartCheck | null =
    windowBase && !shadow && checkPath
      ? {
          path: checkPath,
          git: true,
          current: state.project?.branch ?? null,
          uncommitted: state.branches.uncommitted ?? (state.branches.isWorktreeDirty ? 1 : 0),
          branches: state.branches.list.map((b) => b.name),
          remotes: (state.branches.remotes ?? []).map((b) => b.name),
          remoteDefault: state.branches.remoteDefault ?? null,
          ...(request?.branch
            ? {
                branch: {
                  name: request.branch,
                  valid: true,
                  exists: state.branches.list.some((b) => b.name === request.branch),
                  // The branch checked out here is this folder's; another one's, the workbench that has it.
                  worktree: state.project?.branch === request.branch ? checkPath : (state.workbenches.list.find((w) => w.branch === request.branch)?.path ?? null),
                },
              }
            : {}),
        }
      : null;
  const check: StartCheck | null = checked?.key === checkKey && last ? last : (windowCheck ?? (last ? { ...last, branch: undefined, folder: undefined } : null));
  // The folder: the user's, else the rule's template, else the engine's default for this branch, else the location's.
  const { folder, suggested: folderSuggestion } = sheetFolder(
    edits.folder,
    names?.ruleFolder ?? "",
    check?.folder && !request?.folder ? check.folder.path : null,
    base ? locationFolder(location, base, branch, windowBase ? state.workbenches.managedRoot || null : null, settings?.worktreeRoot?.trim() || DEFAULT_WORKTREE_ROOT) : "",
  );

  const win = windowBase ? { switchBlocker: state.branches.switchBlocker, createBlocker: state.branches.createBlocker ?? null } : null;
  // Without a base there are no names to check yet (the base row says what is missing).
  const plan: StartPlan = names
    ? startChecks({ way, branch, from, changes, opening: openingFor !== null && openingFor === branch.trim(), ...(edits.folder !== undefined ? { folder: edits.folder } : {}) }, checkForFolder(check, way === "workbench" ? askedFolder : "", request?.folder), win, samePathLoose)
    : { notices: [], blocker: null, folder: null, existing: false, asksChanges: false };
  const wayOff = spec ? baseBlocker(base, windowRoot, way, git) : null;
  const blocker = !refText.trim()
    ? t("Paste a task link or number")
    : !spec
      ? t("No task id in this — use a key (ACME-123), a number or a link")
      : (wayOff ?? plan.blocker);
  const choices: StartChoices = sheetChoices({ way, picked: baseBranch?.picked ?? null, edits, plan, changes, changesPicked });
  // "그 브랜치 열기": Start switches to the branch that is there — no base to start from, nothing fetched (as the Mac).
  const opensExisting = way === "branch" && plan.existing;
  // A folder without git starts as it is (no branch to name — never "starts on HEAD"), as the Mac says.
  const describeWay = (w: TaskStartWay) => (w === "current" && git === false ? t("Not a git repository — the task starts in this folder as it is") : wayDescription(w, { from, current }));
  const wayLine = opensExisting ? t("This window switches to {0}, the branch that is there", branch.trim()) : describeWay(way);
  const choicesRef = useRef(choices);
  choicesRef.current = choices;
  // A failed start goes on from its failed step (다시 시도) only for the same task on the same base project.
  const runKey = runKeyOf(settled, base);

  // Another task: what was typed for the last one does not go with it; another base project: its branches are not the
  // last one's (as the Mac).
  const forget = (keys: readonly (keyof SheetEdits)[]) =>
    setEdits((e) => (keys.some((k) => k in e) ? (Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k as keyof SheetEdits))) as SheetEdits) : e));
  const firstTask = useRef(true);
  useEffect(() => {
    if (firstTask.current) return void (firstTask.current = false);
    forget(["branch", "folder"]);
    setOpeningFor(null);
    setValues({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled]);
  const firstBase = useRef(true);
  useEffect(() => {
    if (firstBase.current) return void (firstBase.current = false);
    forget(["base", "noFetch"]);
    setOpeningFor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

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
      if (mine === seq.current) setMatch({ ...r, for: settled.trim() });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, candidates.length, windowRoot]);

  // §82.3: what Start would run into — on open, on each mode change, and once a value stopped changing (this window's engine).
  useEffect(() => {
    if (!request || !editable) return;
    const mine = ++checkSeq.current;
    const key = checkKey;
    const timer = setTimeout(() => {
      void checkTaskStart(request).then((answer) => {
        if (mine === checkSeq.current) setChecked({ key, path: request.path, check: answer });
      });
    }, CHECK_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkKey, run.phase]);

  // §75.4: the task read ahead once the text has settled on a rule that reads it and the base is known — not one still to
  // be cloned, nor a guess for older text; one read per key (taskPreRead.ts), the fields editable all along.
  const needsClone = !hadProject.current && match.repo !== null && match.matches.length === 0;
  const baseKnown = picked !== null || !!ruleSpec?.project || windowRoot !== null || match.for === settled.trim();
  const wantedKey = !locked && made === null && baseKnown && !needsClone ? readKey : null;
  // Closing the sheet drops a read still on its way (revived first: StrictMode mounts it twice).
  useEffect(() => {
    preReads.current!.revive();
    return () => preReads.current?.drop();
  }, []);
  useEffect(() => {
    const s = spec;
    const b = base;
    const here = windowBase;
    preReads.current!.want(wantedKey, () => readTaskAhead(s!, b!, here));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey]);

  const start = () => {
    if (blocker !== null || locked || !spec || !base) return;
    // §82: the same task after a failed step (or this task's workbench found there) goes on from there with what the fields
    // changed — another way, name or folder (the read stays done).
    if ((run.phase === "failed" || run.phase === "exists") && starter.current && startedFor.current === runKey) {
      void starter.current.retry();
      return;
    }
    hadProject.current = useStore.getState().state.project !== null;
    const runIO = hadProject.current && elsewhere ? backgroundTaskStartIO() : liveTaskStartIO();
    // §75.4: the read done ahead is the run's (its step done at once); one on its way is awaited, never sent twice; a window
    // with no project closes the engine it read on before opening the base in itself.
    io.current = withReadAhead(runIO, readKey, preReads.current!, () => closeTaskBase());
    const s = createTaskStart(spec, base, io.current, (next) => setRun(next), () => choicesRef.current);
    starter.current = s;
    startedFor.current = runKey;
    setValues({});
    void s.start();
  };

  // §74.4: a project just cloned for this task — the sheet goes on by itself.
  useEffect(() => {
    if (autoStart && initialRef) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // §75.10: an engine opened on another base project goes with the sheet (once what it runs has answered).
  useEffect(() => () => void closeTaskBase(), []);

  // The end: the workbench is on screen (this window switched, or its own window opened) — the sheet goes.
  useEffect(() => {
    if (run.phase === "done") {
      if (run.existingBranch) showToast(t("Opened the existing branch"));
      onClose();
    } else if (run.phase === "cancelled") {
      // What a cancelled run made stays, and says so: a workbench with 열기 (its first prompt waits there, unsent), a branch —
      // this window is on it — without the prompt.
      const made = run.createdPath;
      if (made) {
        const here = !hadProject.current;
        const opener = io.current ?? liveTaskStartIO(); // the run's own: another base project's setup report comes with it
        showToast(t("The workbench was created"), { action: { label: t("Open"), run: () => void opener.openWorkbench(made, here, false) } });
      } else if (run.created) showToast(run.existingBranch ? t("Opened the existing branch — the task's prompt was not sent") : t("The branch was created — the task's prompt was not sent"));
      onClose();
    }
  }, [run.phase, run.existingBranch, run.created, run.createdPath, onClose]);

  // A create on its way (the fetch it asked for, the create, the open after it): Cancel lets it finish.
  const making = running && run.steps.some((s) => s.status === "running" && (s.id === "fetch" || s.id === "create" || s.id === "setup" || (s.id === "open" && way === "workbench")));
  const close = () => {
    if (!starter.current || !locked) return onClose();
    if (making) setCancelling(true);
    starter.current.cancel();
  };
  const cancelHelp = making || cancelling
    ? way === "workbench"
      ? t("Stops after the step that runs now — a workbench already made stays")
      : t("Stops after the step that runs now — a branch already made stays")
    : run.created
      ? t("Closes this sheet — what was made stays")
      : t("Closes without starting");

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

  /** 열기: a folder's own window (this window switches to it when it had no project). */
  const openFolder = (path: string | null) => {
    if (!path) return;
    void liveTaskStartIO().openWorkbench(path, !hadProject.current, false);
    if (hadProject.current) onClose();
  };

  // §82: a change of way or of the changes answer is this run's and the base project's next preselection.
  const remember = (choice: { way?: TaskStartWay; changes?: TaskStartChanges }) => {
    const patch = taskStartChoicePatch(settings, base, choice);
    if (patch) void saveSettings(patch);
  };
  const pickWay = (next: TaskStartWay) => {
    setWayPicked(next);
    remember({ way: next });
  };
  const pickChanges = (next: TaskStartChanges) => {
    setChangesPicked(next);
    remember({ changes: next });
  };
  const edit = (key: "base" | "branch" | "folder", value: string | undefined) =>
    setEdits((e) => {
      const next = { ...e };
      if (value === undefined) delete next[key];
      else next[key] = value;
      if (key === "base") delete next.noFetch; // a base picked again is fetched as any
      return next;
    });
  /** A fix during the run: the sheet keeps what it changed, the run goes on with it. */
  const retry = (patch: Partial<StartChoices> = {}) => void starter.current?.retry(patch);
  const inFolder = () => {
    pickWay("workbench");
    if (run.phase === "failed" || run.phase === "asking") retry({ way: "workbench", folder: null, existing: false });
  };
  const goToReview = () => {
    hideStartScreen();
    useStore.getState().setTab("changes");
    onClose();
  };
  const focusField = (field: RefObject<HTMLInputElement | null>) =>
    setTimeout(() => {
      field.current?.focus();
      field.current?.select();
    }, 0);
  const otherName = (name: string) => {
    edit("branch", name);
    setOpeningFor(null);
  };

  const missingDone = run.missing.every((n) => (values[n] ?? "").trim());
  const startLabel = shadow ? t("Start in This Folder") : run.phase === "failed" && startedFor.current === runKey ? t("Try Again") : t("Start");
  const startHelp =
    blocker ??
    (locked
      ? t("The task is starting")
      : (made ??
        (way === "current"
          ? describeWay("current")
          : spec?.autoSend
            ? t("Reads the task, gets the latest code, makes the workbench or branch and sends the first prompt")
            : t("Reads the task, gets the latest code, makes the workbench or branch and puts the first prompt into the message box"))));
  const isMatch = (p: string) => match.repo !== null && match.matches.some((m) => samePathLoose(m, p));
  const onFieldKey = (e: React.KeyboardEvent) => {
    if (isEnter(e)) {
      e.preventDefault();
      start();
    }
  };
  const fieldOff = locked ? t("The task is starting") : (made ?? undefined);
  const branchProblem = plan.notices.find((n): n is Extract<StartNotice, { kind: "branchName" }> => n.kind === "branchName")?.why ?? null;
  const folderProblem = plan.notices.find((n): n is Extract<StartNotice, { kind: "folder" }> => n.kind === "folder")?.why ?? null;
  const runBranch = names?.rendered ?? branch;
  // After a failed step its fix is said there: the notices it would repeat stay out.
  const repeated: Record<string, readonly StartNotice["kind"][]> = { busy: ["busy"], branchExists: ["branchExists"], branchOnRemote: ["branchOnRemote"], onBranch: ["onBranch"], otherFolder: ["otherFolder"], folder: ["folderMoved"], bring: ["changes"], stash: ["changes"], changes: ["changes"] };
  const notices = plan.notices.filter(
    (n) =>
      n.kind !== "branchName" &&
      n.kind !== "folder" &&
      !(run.phase === "failed" && run.fix && (repeated[run.fix.kind] ?? []).includes(n.kind)) &&
      !(run.phase === "exists" && n.kind === "taskWorkbench"), // said by the step list's own line
  );
  const baseList = baseOptions(local, remotes, remoteDefault, baseBranch?.suggested.from ?? null);
  // The run asks only when its own check found some: its count and branch, else what the sheet knows.
  const asked = run.fix?.kind === "changes" ? run.fix : null;
  const askedCount = asked?.count || check?.uncommitted || state.branches.uncommitted || 1;
  const askedOn = asked?.current ?? current ?? "HEAD";

  return (
    <Modal title={t("Start from a task")} onClose={close} wide testId="Task start dialog">
      <div className="col task-start" style={{ gap: 10 }}>
        <input
          type="text"
          autoFocus
          value={refText}
          disabled={!editable}
          placeholder={t("Paste a task link or number")}
          aria-label={t("Paste a task link or number")}
          title={editable ? t("A tracker link, a key (ACME-123), #42 or a GitHub issue link") : (made ?? t("The task is starting"))}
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
                <button type="button" className="plain small" disabled={locked} title={locked ? t("The task is starting") : t("Settings › Tasks › Rules, with a pattern made from this link")} onClick={makeRule} data-testid="Task make rule">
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
            disabled={locked || made !== null}
            title={locked ? t("The task is starting") : (made ?? t("Choose another project to start from"))}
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
              <button
                key={p}
                type="button"
                role="option"
                aria-selected={p === base}
                className={p === base ? "start-recent-row marked" : "start-recent-row"}
                title={displayPath(p)}
                onClick={() => {
                  setPicked(p);
                  setPicking(false);
                }}
              >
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
        {spec && !shadow && (
          <div className="col task-how" style={{ gap: 4 }} data-testid="Task start way">
            <div className="segmented task-ways" role="radiogroup" aria-label={t("How to start")}>
              {TASK_START_WAYS.map((w) => {
                const off = locked ? t("The task is starting") : (made ?? baseBlocker(base, windowRoot, w, git));
                return (
                  <button
                    key={w}
                    type="button"
                    role="radio"
                    aria-checked={way === w}
                    className={way === w ? "active" : ""}
                    disabled={off !== null && way !== w}
                    title={off ?? describeWay(w)}
                    onClick={() => pickWay(w)}
                    data-testid={`Task way ${w}`}
                  >
                    {wayLabel(w)}
                  </button>
                );
              })}
            </div>
            <span className="caption muted" title={opensExisting ? branch.trim() : undefined} data-testid="Task way description">{wayOff ?? wayLine}</span>
          </div>
        )}
        {spec && !shadow && way !== "current" && (
          <div className="task-fields" data-testid="Task fields">
            {!opensExisting && (
            <label className="task-field">
              <span className="task-field-label">{t("Base Branch")}</span>
              <select
                value={from ?? ""}
                disabled={!editable}
                aria-label={t("Base Branch")}
                title={fieldOff ?? (from && edits.noFetch ? t("Starts from the copy of {0} already here — it may be behind the remote", from) : fetchesBase ? t("The latest is fetched first") : t("The branch the new branch starts from"))}
                onChange={(e) => edit("base", e.target.value)}
                onKeyDown={onFieldKey}
                data-testid="Task base branch"
              >
                {baseList.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                {from && !baseList.includes(from) && <option value={from}>{from}</option>}
                <option value="">{t("The current branch (HEAD)")}</option>
              </select>
              <ResetButton shown={edits.base !== undefined} suggestion={baseBranch?.suggested.from ?? t("The current branch (HEAD)")} disabled={!editable} onReset={() => edit("base", undefined)} testId="Task base branch reset" />
            </label>
            )}
            {!opensExisting && fetchesBase && from && <span className="caption muted task-field-hint" data-testid="Task base fetched">{t("The latest is fetched first")}</span>}
            <label className="task-field">
              <span className="task-field-label">{t("Branch name")}</span>
              <input
                ref={branchField}
                type="text"
                className="mono"
                value={branch}
                disabled={!editable}
                aria-label={t("Branch name")}
                aria-invalid={branchProblem !== null}
                title={fieldOff ?? branchProblem ?? (hasPlaceholder(branch) ? t("The {name} parts are filled in once the task is read — or type the name yourself") : t("The new branch's name — edit it freely"))}
                onChange={(e) => edit("branch", e.target.value)}
                onKeyDown={onFieldKey}
                data-testid="Task branch name"
              />
              <ResetButton shown={edits.branch !== undefined} suggestion={names?.suggested ?? ""} disabled={!editable} onReset={() => edit("branch", undefined)} testId="Task branch name reset" />
            </label>
            {!locked && ahead?.status === "reading" && (
              <span className="caption muted task-field-hint task-read-ahead" role="status" title={spec.read === "github" ? t("Reads the GitHub issue to fill the branch and folder names") : t("Claude reads the task to fill the branch and folder names")} data-testid="Task reading ahead">
                <span className="spinner" aria-hidden="true" />
                {t("Reading the task…")}
              </span>
            )}
            {!locked && (ahead?.status === "failed" || ahead?.status === "unsupported") && (
              <span className="caption muted task-field-hint" title={ahead.status === "failed" ? ahead.why : t("This engine doesn't read tasks ahead — Start asks for the values it needs")} data-testid="Task read ahead failed">
                {t("Couldn't read the task ahead — Start reads it again")}
              </span>
            )}
            {branchProblem && <span className="hint error task-field-hint" role="alert" data-testid="Task branch name problem">{branchProblem}</span>}
            {way === "workbench" && (
              <>
                <label className="task-field">
                  <span className="task-field-label">{t("Folder")}</span>
                  <input
                    ref={folderField}
                    type="text"
                    className="mono"
                    value={folder}
                    placeholder={folderSuggestion}
                    disabled={!editable}
                    aria-label={t("Folder")}
                    aria-invalid={folderProblem !== null}
                    title={fieldOff ?? folderProblem ?? t("The new folder made for this task (a git worktree) — edit it freely")}
                    onChange={(e) => edit("folder", e.target.value)}
                    onKeyDown={onFieldKey}
                    data-testid="Task folder"
                  />
                  <button
                    type="button"
                    className="small"
                    disabled={!editable}
                    title={fieldOff ?? t("Choose where the new folder goes — it is named after the branch")}
                    onClick={() =>
                      void window.rg.chooseDirectory().then((dir) => {
                        if (dir) edit("folder", `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") && !dir.includes("/") ? "\\" : "/"}${folderNameFor(runBranch)}`);
                      })
                    }
                    data-testid="Task folder choose"
                  >
                    {t("Choose…")}
                  </button>
                  <ResetButton shown={edits.folder !== undefined} suggestion={folderSuggestion} disabled={!editable} onReset={() => edit("folder", undefined)} testId="Task folder reset" />
                </label>
                {folderProblem && <span className="hint error task-field-hint" role="alert" data-testid="Task folder problem">{folderProblem}</span>}
              </>
            )}
          </div>
        )}
        {spec && (
          <div className="task-preview-note" data-testid="Task preview">
            <Icon name={way === "workbench" ? "folder" : "branch"} size={12} />
            <span className="truncate">{wayLabel(way)} · {spec.autoSend ? t("Sent once the chat opens") : t("Goes into the message box — you send it")}</span>
          </div>
        )}
        {editable && notices.length > 0 && (
          <div className="col task-notices" style={{ gap: 6 }} data-testid="Task notices">
            {notices.map((n) => (
              <Notice
                key={n.kind}
                notice={n}
                onChanges={pickChanges}
                onFolder={inFolder}
                onReview={goToReview}
                onOpening={() => setOpeningFor(branch.trim())}
                onRemoteBase={(remote) => edit("base", remote)}
                onOtherName={otherName}
                onOpen={openFolder}
                onCurrent={() => pickWay("current")}
                onChangeFolder={() => focusField(folderField)}
              />
            ))}
          </div>
        )}
        {run.phase !== "editing" && (
          <StepList
            run={run}
            way={way}
            from={run.from ?? from}
            failure={
              run.phase === "failed" ? (
                <FailedStep
                  run={run}
                  current={current ?? "HEAD"}
                  freeBranch={freeBranchName(runBranch, [...local, ...remoteBranchNames(remotes)])}
                  onRetry={retry}
                  onFolder={inFolder}
                  onReview={goToReview}
                  onChanges={pickChanges}
                  onOpen={openFolder}
                  onOpening={() => {
                    setOpeningFor(runBranch);
                    retry({ existing: true });
                  }}
                  onEditBranch={(name) => {
                    if (name) {
                      otherName(name);
                      retry({ branch: name, existing: false });
                    } else focusField(branchField);
                  }}
                  onFolderPath={(path) => {
                    if (path) {
                      edit("folder", path);
                      retry({ folder: path });
                    } else focusField(folderField);
                  }}
                  onLocalBase={(name) => {
                    setEdits((e) => ({ ...e, base: name, noFetch: true }));
                    retry({ base: { from: name, fetch: false } });
                  }}
                  onRemoteBase={(remote) => {
                    edit("base", remote);
                    retry({ base: { from: remote, fetch: true } });
                  }}
                  onCurrent={() => {
                    pickWay("current");
                    retry({ way: "current" });
                  }}
                />
              ) : null
            }
          />
        )}
        {run.note && run.phase !== "editing" && <span className="caption muted" role="status" data-testid="Task run note">{run.note}</span>}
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
        {run.phase === "asking" && (
          <div className="col task-notice" style={{ gap: 6 }} role="group" aria-label={changesText(askedCount)} data-testid="Task asking changes">
            <span className="bold">{changesText(askedCount)}</span>
            <ChangesChoice value={changes} current={askedOn} onPick={pickChanges} />
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="link small" title={wayDescription("workbench", { from, current })} onClick={inFolder} data-testid="Task asking in folder">{t("Start in a New Folder")}</button>
              <span className="spacer" />
              <button
                type="button"
                className="primary small"
                title={changesHelp(changes, askedOn)}
                onClick={() => {
                  setChangesPicked(changes); // this answer for the tries after this one too
                  retry({ changes });
                }}
                data-testid="Task asking continue"
              >
                {t("Keep Going")}
              </button>
            </div>
          </div>
        )}
        {run.phase === "exists" && (
          <div className="row" style={{ gap: 8 }} role="status" data-testid="Task workbench exists">
            <span className="grow">{t("This task already has a workbench")}</span>
            <button type="button" className="small primary" title={run.existingPath ? displayPath(run.existingPath) : undefined} onClick={() => openFolder(run.existingPath)} data-testid="Task open existing">{t("Open")}</button>
          </div>
        )}
      </div>
      <div className="actions">
        <span className="spacer" />
        {running && <span className="spinner" aria-hidden="true" />}
        <button type="button" onClick={close} disabled={cancelling} title={cancelHelp} data-testid="Task start cancel">
          {t("Cancel")}
        </button>
        <button type="button" className="primary" disabled={blocker !== null || locked} title={startHelp} onClick={start} data-testid="Task start">
          {startLabel}
        </button>
      </div>
    </Modal>
  );
}

/** The small ↺ after a field the user changed: back to the suggestion (shown in its tooltip). */
function ResetButton({ shown, suggestion, disabled, onReset, testId }: { shown: boolean; suggestion: string; disabled: boolean; onReset: () => void; testId: string }) {
  if (!shown) return null;
  const label = t("Back to the Suggestion");
  return (
    <button type="button" className="plain small icon" disabled={disabled} title={disabled ? t("The task is starting") : suggestion ? `${label}: ${suggestion}` : label} aria-label={label} onClick={onReset} data-testid={testId}>
      ↺
    </button>
  );
}

/** §82: leave the changes on the current branch (the default) or bring them — two radio buttons. */
function ChangesChoice({ value, current, onPick }: { value: TaskStartChanges; current: string; onPick: (c: TaskStartChanges) => void }) {
  return (
    <div className="segmented mini task-changes" role="radiogroup" aria-label={t("What happens to your uncommitted changes")}>
      {(["leave", "bring"] as const).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} className={value === c ? "active" : ""} title={changesHelp(c, current)} onClick={() => onPick(c)} data-testid={`Task changes ${c}`}>
          {changesLabel(c, shortName(current))}
        </button>
      ))}
    </div>
  );
}

/** One thing Start would run into, said quietly with its fix (§82.4 item 3). */
function Notice(p: {
  notice: StartNotice;
  onChanges: (c: TaskStartChanges) => void;
  onFolder: () => void;
  onReview: () => void;
  onOpening: () => void;
  onRemoteBase: (remote: string) => void;
  onOtherName: (name: string) => void;
  onOpen: (path: string) => void;
  onCurrent: () => void;
  onChangeFolder: () => void;
}) {
  const n = p.notice;
  const inFolder = (
    <button type="button" className="link small" title={t("A folder, branch and window of its own — this folder's changes stay as they are")} onClick={p.onFolder} data-testid="Task notice in folder">
      {t("Start in a New Folder")}
    </button>
  );
  const otherName = (free: string) => (
    <button type="button" className="small" title={t("Uses {0} instead", free)} onClick={() => p.onOtherName(free)} data-testid="Task notice other name">
      {t("Use Another Name")}
    </button>
  );
  switch (n.kind) {
    case "changes":
      return (
        <div className="col task-notice" style={{ gap: 6 }} role="group" aria-label={changesText(n.count)} data-testid="Task notice changes">
          <span>{changesText(n.count)}</span>
          <ChangesChoice value={n.choice} current={n.current} onPick={p.onChanges} />
          <div className="row" style={{ gap: 8 }}>{inFolder}</div>
        </div>
      );
    case "busy":
      return (
        <div className="row task-notice" style={{ gap: 8, flexWrap: "wrap" }} role="status" data-testid="Task notice busy">
          <span className="grow">{busyText(n.review)}</span>
          {/* A review waiting or Claude working: the window shows it either way (as the Mac). */}
          <button type="button" className="small" title={n.review !== null ? t("Closes this and shows the changes waiting for review") : t("Closes this and shows this window, where Claude is working")} onClick={p.onReview} data-testid="Task notice review">
            {t("Go to Review")}
          </button>
          {inFolder}
        </div>
      );
    case "branchExists":
      return (
        <div className="row task-notice" style={{ gap: 8, flexWrap: "wrap" }} role="status" data-testid="Task notice branch exists">
          <span className="grow truncate" title={n.name}>{n.opening ? t("Starts on the existing branch") : t("That branch already exists")}</span>
          {!n.opening && (
            <button type="button" className="small" title={t("Starts the task on {0} as it is — no new branch", n.name)} onClick={p.onOpening} data-testid="Task notice open branch">
              {t("Open That Branch")}
            </button>
          )}
          {otherName(n.free)}
        </div>
      );
    case "branchOnRemote":
      return (
        <div className="row task-notice" style={{ gap: 8, flexWrap: "wrap" }} role="status" data-testid="Task notice branch on remote">
          <span className="grow truncate" title={n.remote}>{n.from ? t("Starts from the remote branch {0}", n.remote) : onRemoteOnlyText(n.remote)}</span>
          {!n.from && (
            <button type="button" className="small" title={fromRemoteHelp(n.remote)} onClick={() => p.onRemoteBase(n.remote)} data-testid="Task notice start from remote">
              {t("Start from {0}", shortName(n.remote))}
            </button>
          )}
          {otherName(n.free)}
        </div>
      );
    case "onBranch":
      return (
        <div className="row task-notice" style={{ gap: 8, flexWrap: "wrap" }} role="status" data-testid="Task notice on branch">
          <span className="grow truncate" title={n.name}>{t("You're on this branch now")}</span>
          <button type="button" className="small" title={wayDescription("current", { from: null, current: n.name })} onClick={p.onCurrent} data-testid="Task notice current">
            {t("Current branch as it is")}
          </button>
          {otherName(n.free)}
        </div>
      );
    case "otherFolder":
      return (
        <div className="row task-notice" style={{ gap: 8, flexWrap: "wrap" }} role="status" data-testid="Task notice other folder">
          <span className="grow truncate" title={displayPath(n.path)}>{t("Open in another folder")}</span>
          <button type="button" className="small" title={displayPath(n.path)} onClick={() => p.onOpen(n.path)} data-testid="Task notice open folder">
            {t("Open")}
          </button>
          {otherName(n.free)}
        </div>
      );
    case "taskWorkbench":
      return (
        <div className="row task-notice" style={{ gap: 8, flexWrap: "wrap" }} role="status" data-testid="Task notice task workbench">
          <span className="grow truncate" title={displayPath(n.path)}>{t("This task already has a workbench")}</span>
          <button type="button" className="small primary" title={displayPath(n.path)} onClick={() => p.onOpen(n.path)} data-testid="Task notice open workbench">
            {t("Open")}
          </button>
        </div>
      );
    case "folderMoved":
      return (
        <div className="row task-notice" style={{ gap: 8 }} role="status" data-testid="Task notice folder moved">
          <span className="grow truncate" title={`${displayPath(n.wanted)}\n→ ${displayPath(n.path)}`}>{movedFolderText(n.path)}</span>
          <button type="button" className="small" title={t("Type another folder")} onClick={p.onChangeFolder} data-testid="Task notice change folder">
            {t("Change")}
          </button>
        </div>
      );
    case "branchName":
    case "folder":
      return null; // said under its field
  }
}

/** §82.4 item 4: under the step that failed — why, and its fix in place. */
function FailedStep(p: {
  run: StartRun;
  current: string;
  freeBranch: string;
  onRetry: (patch?: Partial<StartChoices>) => void;
  onFolder: () => void;
  onReview: () => void;
  onChanges: (c: TaskStartChanges) => void;
  onOpen: (path: string) => void;
  onOpening: () => void;
  onEditBranch: (name: string | null) => void;
  onFolderPath: (path: string | null) => void;
  onLocalBase: (name: string) => void;
  onRemoteBase: (remote: string) => void;
  onCurrent: () => void;
}) {
  const fix = p.run.fix ?? { kind: "retry" as const };
  const retry = (
    <button type="button" className="small" title={t("Tries this step again")} onClick={() => p.onRetry()} data-testid="Task fix retry">
      {t("Try Again")}
    </button>
  );
  const inFolder = (
    <button type="button" className="small" title={t("A folder, branch and window of its own — this folder's changes stay as they are")} onClick={p.onFolder} data-testid="Task fix in folder">
      {t("Start in a New Folder")}
    </button>
  );
  const otherName = (
    <button type="button" className="small" title={t("Uses {0} instead", p.freeBranch)} onClick={() => p.onEditBranch(p.freeBranch)} data-testid="Task fix other name">
      {t("Use Another Name")}
    </button>
  );
  let buttons: ReactNode;
  switch (fix.kind) {
    case "fetch":
      buttons = (
        <>
          {retry}
          {fix.local && (
            <button type="button" className="small" title={t("Starts from the copy of {0} already here — it may be behind the remote", fix.local)} onClick={() => p.onLocalBase(fix.local!)} data-testid="Task fix local base">
              {t("Start from the {0} You Have", shortName(fix.local))}
            </button>
          )}
        </>
      );
      break;
    case "bring":
      // Leaving them failed too (a file the ignore patterns keep is in the way): bringing would meet the same files.
      buttons = fix.left ? (
        inFolder
      ) : (
        <>
          <button
            type="button"
            className="small"
            title={changesHelp("leave", p.current)}
            onClick={() => {
              p.onChanges("leave");
              p.onRetry({ changes: "leave" });
            }}
            data-testid="Task fix leave"
          >
            {t("Start, Leaving Them on {0}", shortName(p.current))}
          </button>
          {inFolder}
        </>
      );
      break;
    case "stash":
      buttons = (
        <>
          <button
            type="button"
            className="small"
            title={changesHelp("bring", p.current)}
            onClick={() => {
              p.onChanges("bring");
              p.onRetry({ changes: "bring" });
            }}
            data-testid="Task fix bring"
          >
            {t("Start, Bringing Them Along")}
          </button>
          {inFolder}
        </>
      );
      break;
    case "busy":
      buttons = (
        <>
          {fix.review && (
            <button type="button" className="small" title={t("Closes this and shows the changes waiting for review")} onClick={p.onReview} data-testid="Task fix review">
              {t("Go to Review")}
            </button>
          )}
          {retry}
          {inFolder}
        </>
      );
      break;
    case "folder":
      buttons = (
        <>
          {fix.free && (
            <button type="button" className="small primary" title={displayPath(fix.free)} onClick={() => p.onFolderPath(fix.free)} data-testid="Task fix free folder">
              {makeFolderLabel(fix.free)}
            </button>
          )}
          <button type="button" className="small" title={t("Type another folder")} onClick={() => p.onFolderPath(null)} data-testid="Task fix change folder">
            {t("Change")}
          </button>
        </>
      );
      break;
    case "branchExists":
      buttons = (
        <>
          <button type="button" className="small primary" title={t("Starts the task on {0} as it is — no new branch", fix.name)} onClick={p.onOpening} data-testid="Task fix open branch">
            {t("Open That Branch")}
          </button>
          {otherName}
        </>
      );
      break;
    case "branchOnRemote":
      buttons = (
        <>
          <button type="button" className="small primary" title={fromRemoteHelp(fix.remote)} onClick={() => p.onRemoteBase(fix.remote)} data-testid="Task fix start from remote">
            {t("Start from {0}", shortName(fix.remote))}
          </button>
          {otherName}
        </>
      );
      break;
    case "onBranch":
      buttons = (
        <>
          <button type="button" className="small primary" title={wayDescription("current", { from: null, current: fix.name })} onClick={p.onCurrent} data-testid="Task fix current">
            {t("Current branch as it is")}
          </button>
          {otherName}
        </>
      );
      break;
    case "otherFolder":
      buttons = (
        <>
          <button type="button" className="small primary" title={displayPath(fix.path)} onClick={() => p.onOpen(fix.path)} data-testid="Task fix open folder">
            {t("Open")}
          </button>
          {otherName}
        </>
      );
      break;
    case "branchName":
      buttons = (
        <button type="button" className="small" title={t("Edit the branch name, then start again")} onClick={() => p.onEditBranch(null)} data-testid="Task fix edit branch">
          {t("Change")}
        </button>
      );
      break;
    case "changes":
    case "retry":
      buttons = retry;
      break;
    default: {
      const unknown: never = fix; // every fix has its buttons
      buttons = unknown;
    }
  }
  const files = fix.kind === "bring" ? fix.paths : [];
  return (
    <div className="col task-notice failed" style={{ gap: 6 }} role="alert" data-testid="Task start error">
      <span className="hint error" style={{ userSelect: "text" }}>{p.run.error}</span>
      {files.length > 0 && <span className="tiny mono muted truncate" title={files.join("\n")} data-testid="Task fix files">{files.join(", ")}</span>}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>{buttons}</div>
    </div>
  );
}

/** The steps, a mark each: waiting · running · done · a warning · failed — the failure's words and fix under the failed one. */
function StepList({ run, way, from, failure }: { run: StartRun; way: TaskStartWay; from: string | null; failure: ReactNode }) {
  return (
    <ol className="task-steps" aria-label={t("Steps")} data-testid="Task steps">
      {run.steps
        .filter((s) => s.status !== "skipped")
        .map((s) => (
          <li key={s.id} className={`task-step ${s.status}`} data-testid={`Task step ${s.id}`}>
            <div className="task-step-line">
              <span className="task-step-mark" aria-hidden="true">
                {s.status === "running" ? <span className="spinner" /> : s.status === "done" ? <Icon name="check" size={13} /> : s.status === "failed" ? <Icon name="close" size={13} /> : s.status === "warning" ? <Icon name="warning" size={13} /> : <span className="task-step-dot" />}
              </span>
              <span className="truncate">{startStepLabel(s.id, way, from)}</span>
            </div>
            {s.status === "failed" && failure}
          </li>
        ))}
    </ol>
  );
}
