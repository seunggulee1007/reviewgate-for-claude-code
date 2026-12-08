/**
 * MARK: task-rules — docs/PROTOCOL.md §75 on Windows, the same rules as Core `TaskRule` on the Mac: a rule's link pattern
 * (`TaskRulePattern`: `{name}`, `{name*}`, `*`), the rule a pasted task matches, its variables, the branch and folder they
 * render to (cleaned for git and the file system), what is still missing, the guessed pattern of "규칙 만들기…", and the
 * one-step sheet's steps. Pure (taskRules.test.ts carries §75.8's shared vectors).
 */
import type { WorkbenchStep } from "@reviewgate/engine";
import { t } from "./i18n";
import { defaultTaskTemplate, fetchesFromGitHub, parseTaskReference, renderTaskPrompt, taskBranchName, taskHint, type TaskReference } from "./taskStart";
import type { TaskRule, TaskRuleRead, TaskRuleWhere, TaskStartSettings, TaskStartWay } from "../shared/taskStartSettings";
import type { StartFix } from "./taskStartPlan";

// ---------------------------------------------------------------- the input

const LINK = /^https?:\/\//i;

/** What a pattern is matched against: the text trimmed; in a sentence, its first link (trailing punctuation left out). */
export function taskInputOf(text: string): string {
  const raw = text.trim();
  if (!/\s/.test(raw)) return raw;
  const link = raw.split(/\s+/).find((w) => LINK.test(w));
  return link ? link.replace(/[)\]}>.,;:!?'"]+$/, "") : raw;
}

// ---------------------------------------------------------------- the pattern

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SCHEME_HOST = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*/i;

type Token = { kind: "literal"; text: string } | { kind: "var"; name: string; rest: boolean } | { kind: "any" };

export type CompiledPattern = { ok: true; regex: RegExp; names: string[] } | { ok: false; error: string };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** One pattern line → its anchored regex (`{name}` one path part, `{name*}` anything, `*` anything uncaptured), or why it is invalid. */
export function compilePattern(pattern: string): CompiledPattern {
  const p = pattern.trim();
  if (!p) return { ok: false, error: t("The pattern is empty") };
  // Scheme and host compare without case: their literal letters are matched lower-cased (the input's are lowered too).
  const hostEnd = SCHEME_HOST.exec(p)?.[0].length ?? 0;
  const tokens: Token[] = [];
  const names: string[] = [];
  let literal = "";
  const flush = () => {
    if (literal) tokens.push({ kind: "literal", text: literal });
    literal = "";
  };
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "{") {
      const close = p.indexOf("}", i);
      if (close < 0) return { ok: false, error: t("“{” is not closed with “}”") };
      const inner = p.slice(i + 1, close);
      const rest = inner.endsWith("*");
      const name = rest ? inner.slice(0, -1) : inner;
      if (!NAME.test(name)) return { ok: false, error: t("“{{0}}” is not a variable name — use letters, digits and _", inner) };
      if (names.includes(name)) return { ok: false, error: t("{{0}} appears twice", name) };
      flush();
      tokens.push({ kind: "var", name, rest });
      names.push(name);
      i = close;
    } else if (c === "}") {
      return { ok: false, error: t("“}” without “{”") };
    } else if (c === "*") {
      flush();
      tokens.push({ kind: "any" });
    } else {
      literal += i < hostEnd ? c.toLowerCase() : c;
    }
  }
  flush();
  const body = tokens
    .map((tok, i) => {
      const last = i === tokens.length - 1;
      if (tok.kind === "literal") return escape(tok.text);
      if (tok.kind === "any") return ".*?";
      if (tok.rest) return `(?<${tok.name}>.+${last ? "" : "?"})`;
      return `(?<${tok.name}>[^/?#\\s]+${last ? "" : "?"})`;
    })
    .join("");
  return { ok: true, regex: new RegExp(`^${body}$`), names };
}

/** A rule's patterns: one per non-empty line. */
export const patternLines = (match: string): string[] => match.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);

/** The first invalid line's reason (null: every line is a pattern). */
export function patternError(match: string): string | null {
  const lines = patternLines(match);
  if (lines.length === 0) return t("The pattern is empty");
  for (const line of lines) {
    const c = compilePattern(line);
    if (!c.ok) return lines.length > 1 ? `${line}: ${c.error}` : c.error;
  }
  return null;
}

/** Every variable a rule's patterns capture (in order, once). */
export function patternVariables(match: string): string[] {
  const out: string[] = [];
  for (const line of patternLines(match)) {
    const c = compilePattern(line);
    if (c.ok) for (const n of c.names) if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** The input as one pattern sees it: a link's scheme and host lower-cased; its `#fragment`, `?query` and trailing `/` left out unless the pattern names them. */
function inputFor(pattern: string, input: string): string {
  const host = SCHEME_HOST.exec(input)?.[0];
  if (!host) return input;
  let s = host.toLowerCase() + input.slice(host.length);
  if (!pattern.includes("#")) s = s.replace(/#.*$/s, "");
  if (!pattern.includes("?")) s = s.replace(/\?.*$/s, "");
  if (!pattern.endsWith("/") && s.length > host.length) s = s.replace(/\/+$/, "");
  return s;
}

/** The captures when one pattern line matches the (already taken) input; null when it does not. */
export function matchPattern(pattern: string, input: string): Record<string, string> | null {
  const c = compilePattern(pattern);
  if (!c.ok) return null;
  const m = c.regex.exec(inputFor(pattern.trim(), input));
  if (!m) return null;
  const out: Record<string, string> = {};
  for (const n of c.names) {
    const v = m.groups?.[n];
    if (v !== undefined) {
      try {
        out[n] = decodeURIComponent(v);
      } catch {
        out[n] = v;
      }
    }
  }
  return out;
}

export type RuleMatch = { rule: TaskRule; captures: Record<string, string>; pattern: string };

/** The first rule one of whose patterns matches what the user pasted (`taskInputOf`), with its captures. */
export function matchTaskRule(rules: readonly TaskRule[], text: string): RuleMatch | null {
  const input = taskInputOf(text);
  if (!input) return null;
  for (const rule of rules) {
    for (const pattern of patternLines(rule.match)) {
      const captures = matchPattern(pattern, input);
      if (captures) return { rule, captures, pattern };
    }
  }
  return null;
}

/** "규칙 만들기…": a pattern from a pasted link — its host and path with the numeric parts as `{p1}` `{p2}` …; other text: its digit runs. */
export function guessPattern(text: string): string {
  const input = taskInputOf(text);
  let n = 0;
  const numbered = (s: string) => s.replace(/\d+/g, () => `{p${++n}}`);
  const host = SCHEME_HOST.exec(input)?.[0];
  if (!host) return numbered(input.replace(/[{}*]/g, ""));
  const path = input.slice(host.length).replace(/[?#].*$/s, "").replace(/\/+$/, "");
  const parts = path.split("/").map((part) => (/^\d+$/.test(part) ? `{p${++n}}` : part.replace(/[{}*]/g, "")));
  return host.toLowerCase() + parts.join("/");
}

// ---------------------------------------------------------------- variables

/** What the app fills in itself (the read's `title` aside: a branch that uses it asks for it when nothing read it). */
export const BUILT_IN_VARIABLES = ["id", "title", "url", "repo", "repoParent", "branch", "summary"] as const;
const PROVIDED = new Set<string>(["id", "url", "repo", "repoParent", "branch", "summary"]);

/** The `{name}` variables a template uses, in order, once each. */
export function templateVariables(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** The variables a rule's branch and folder use that no capture gives (what the read is asked for, else the sheet asks). */
export function variablesToRead(rule: Pick<TaskRule, "branch" | "folder">, captures: Record<string, string>): string[] {
  return [...templateVariables(rule.branch), ...templateVariables(rule.folder ?? "")].filter((n, i, all) => all.indexOf(n) === i && !(n in captures) && !BUILT_IN_VARIABLES.includes(n as never));
}

/** What is still unknown after the read: the branch / folder variables with no value (never a silent empty). */
export function missingVariables(rule: Pick<TaskRule, "branch" | "folder">, values: Record<string, string>): string[] {
  return [...templateVariables(rule.branch), ...templateVariables(rule.folder ?? "")].filter((n, i, all) => all.indexOf(n) === i && !PROVIDED.has(n) && !(values[n] ?? "").trim());
}

/** `{repo}` (the base project's folder name) and `{repoParent}` (the folder it is in) of a base project path. */
export function repoVariables(projectPath: string): { repo: string; repoParent: string } {
  const p = projectPath.replace(/[\\/]+$/, "");
  const cut = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return cut < 0 ? { repo: p, repoParent: "" } : { repo: p.slice(cut + 1), repoParent: p.slice(0, cut) || p.slice(0, cut + 1) };
}

// ---------------------------------------------------------------- cleaning and rendering

/** One part of a branch name: whitespace → `-`, only `[A-Za-z0-9._-]` (TaskBranchName.cleanPrefix), never `..`, no leading `-` / `.`. */
function cleanBranchPart(part: string): string {
  return part
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._-]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|\.+$/g, "")
    .replace(/\.lock$/i, "");
}

/** A value going into a branch: each `/` part cleaned, empty parts dropped (`../x` → `x`, `acme web` → `acme-web`). */
export function cleanBranchValue(value: string): string {
  return value.split("/").map(cleanBranchPart).filter((p) => p.length > 0).join("/");
}

/** One part of a folder path: as a branch part's rules, and never `\ : * ? " < > |`. */
function cleanFolderPart(part: string): string {
  return part
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[\\:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|\.+$/g, "");
}

export function cleanFolderValue(value: string): string {
  return value.split(/[\\/]/).map(cleanFolderPart).filter((p) => p.length > 0).join("/");
}

const fill = (template: string, value: (name: string) => string | null) => template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => value(name) ?? whole);

/** The branch from its template; a variable with no value yet stays `{name}` (the sheet's preview). */
export function renderBranch(template: string, values: Record<string, string>): string {
  const out = fill(template, (n) => {
    const v = values[n];
    return v !== undefined && v.trim() ? cleanBranchValue(v) : null;
  });
  return out.replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
}

/** The workbench folder from its template: `{repoParent}` as it is, `{branch}` the rendered branch, every other value cleaned. */
export function renderFolder(template: string, values: Record<string, string>): string {
  const out = fill(template, (n) => {
    const v = values[n];
    if (v === undefined || !v.trim()) return null;
    if (n === "repoParent") return v;
    if (n === "branch") return v;
    return cleanFolderValue(v);
  });
  const parent = values.repoParent ?? "";
  return parent.includes("\\") && !parent.includes("/") ? out.replace(/\//g, "\\") : out;
}

/** The engine's folder name of a branch (`slugify`: `feature/x y` → `feature-x-y`); a `{name}` not known yet stays as it is. */
function branchSlug(branch: string): string {
  const names: string[] = [];
  const marked = branch.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_w, n: string) => `QvarQ${names.push(n) - 1}QvarQ`);
  const slug = marked.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return (slug || "branch").replace(/QvarQ(\d+)QvarQ/g, (_w, i: string) => `{${names[Number(i)]}}`);
}

/**
 * Where a task's workbench goes when its rule names no folder: the base project's workbench location (§36.12). `sibling`:
 * `<parent>/<repo>-<branch tail>`; `managed`: `<managed root>/<branch slug>` — the engine's `state.workbenches.managedRoot`
 * when this window shows the base, else `<worktree folder>/<repo>-…` (the engine names that folder with a hash of the
 * repository it alone knows).
 */
export function locationFolder(location: "managed" | "sibling", basePath: string, branch: string, managedRoot: string | null, worktreeRoot: string): string {
  const main = basePath.replace(/[\\/]+$/, "");
  const cut = Math.max(main.lastIndexOf("/"), main.lastIndexOf("\\"));
  const repo = main.slice(cut + 1);
  if (location === "sibling") {
    const tail = branch.split("/").filter(Boolean).pop() ?? branch;
    return `${main.slice(0, Math.max(cut, 0))}${cut >= 0 ? main[cut] : ""}${repo}-${branchSlug(tail)}`;
  }
  const known = managedRoot?.replace(/[\\/]+$/, "");
  const root = known || worktreeRoot.replace(/[\\/]+$/, "");
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return known ? `${root}${sep}${branchSlug(branch)}` : `${root}${sep}${repo}-…${sep}${branchSlug(branch)}`;
}

// ---------------------------------------------------------------- the base

/** The remote a project's task branches start from: `state.branches.remoteDefault`'s, else its first remote-tracking branch's; null without a remote. */
export function taskRemote(remoteDefault: string | null | undefined, remotes: readonly string[]): string | null {
  const first = remoteDefault?.trim() || remotes[0] || "";
  return first.includes("/") ? first.slice(0, first.indexOf("/")) : null;
}

/**
 * The ref a task's branch starts from (§75.3), fetched first: `<remote>/<base>` — the rule's base, else the remote's default
 * branch (`state.branches.remoteDefault`). Without a remote: the local base; null = the current branch.
 */
export function taskStartRef(base: string | undefined, remoteDefault: string | null | undefined, remotes: readonly string[]): { from: string | null; fetch: boolean } {
  const b = (base ?? "").trim();
  const remote = taskRemote(remoteDefault, remotes);
  if (!b) return remoteDefault?.trim() ? { from: remoteDefault.trim(), fetch: true } : { from: null, fetch: false };
  if (!remote) return { from: b, fetch: false };
  return { from: b.startsWith(`${remote}/`) ? b : `${remote}/${b}`, fetch: true };
}

// ---------------------------------------------------------------- the sheet's steps

export type StartStepId = "read" | "fetch" | "create" | "setup" | "open";
export type StartStepStatus = "waiting" | "running" | "done" | "warning" | "failed" | "skipped";
export type StartStep = { id: StartStepId; status: StartStepStatus };
/**
 * editing: nothing started · running · paused (a value is missing) · readFailed · asking (§82: uncommitted changes the
 * sheet could not know of before the base opened — the choice, then 계속) · failed (the step that failed and `fix`) ·
 * exists (the task's workbench is there) · done · cancelled.
 */
export type StartPhase = "editing" | "running" | "paused" | "readFailed" | "asking" | "failed" | "exists" | "done" | "cancelled";
/**
 * `values`: what the read and the user gave so far (the sheet's branch / folder line shows them filled in). §82: `fix` — what
 * the failed step offers in place; `note` — what the run decided on its own (a free folder next to a taken one); `from` — the
 * base the branch or workbench came from (the steps' words, the fixes). `created`: the branch or workbench was made (a run
 * cancelled while it was being made keeps it — `createdPath` is that workbench, for the sheet's 열기).
 */
export type StartRun = {
  phase: StartPhase;
  steps: StartStep[];
  error: string | null;
  missing: string[];
  existingPath: string | null;
  created: boolean;
  createdPath?: string;
  existingBranch: boolean;
  values: Record<string, string>;
  fix: StartFix | null;
  note: string | null;
  from: string | null;
};

export const IDLE_RUN: StartRun = { phase: "editing", steps: [], error: null, missing: [], existingPath: null, created: false, existingBranch: false, values: {}, fix: null, note: null, from: null };

/**
 * The steps a start runs, in order; reading and fetching are skipped when nothing needs them, the setup until one runs.
 * §82 `current` (the current branch as it is): no fetch and nothing made — the prompt only.
 */
export function beginRun(o: { read: boolean; fetch: boolean; way?: TaskStartWay }): StartRun {
  const makes = o.way !== "current";
  return {
    ...IDLE_RUN,
    phase: "running",
    steps: [
      { id: "read", status: o.read ? "waiting" : "skipped" },
      { id: "fetch", status: o.fetch && makes ? "waiting" : "skipped" },
      { id: "create", status: makes ? "waiting" : "skipped" },
      { id: "setup", status: "skipped" },
      { id: "open", status: "waiting" },
    ],
  };
}

/** §82: the steps again for another way (새 폴더로 시작 after a refused branch): what is done stays done. */
export function rerunSteps(run: StartRun, o: { fetch: boolean; way: TaskStartWay }): StartRun {
  const fresh = beginRun({ read: false, fetch: o.fetch, way: o.way });
  const read = run.steps.find((s) => s.id === "read")?.status ?? "skipped";
  return { ...run, phase: "running", error: null, fix: null, steps: fresh.steps.map((s) => (s.id === "read" ? { ...s, status: read === "failed" ? "done" : read } : s)) };
}

const setStep = (run: StartRun, id: StartStepId, status: StartStepStatus): StartRun => ({ ...run, steps: run.steps.map((s) => (s.id === id ? { ...s, status } : s)) });

/** A step starts: the ones before it that were waiting are done. */
export function stepRunning(run: StartRun, id: StartStepId): StartRun {
  const at = run.steps.findIndex((s) => s.id === id);
  return { ...run, phase: "running", error: null, missing: [], steps: run.steps.map((s, i) => (i < at && (s.status === "waiting" || s.status === "running") ? { ...s, status: "done" } : i === at ? { ...s, status: "running" } : s)) };
}

export const stepDone = (run: StartRun, id: StartStepId, status: StartStepStatus = "done"): StartRun => setStep(run, id, status);

/** After the read, values are missing: the steps wait at the read with one field each. */
export const pauseForValues = (run: StartRun, missing: string[]): StartRun => ({ ...setStep(run, "read", run.steps.find((s) => s.id === "read")?.status === "skipped" ? "skipped" : "done"), phase: "paused", missing });

/** "업무를 읽지 못했어요: <why>" — 다시 시도 or 직접 입력. */
export const readFailed = (run: StartRun, why: string): StartRun => ({ ...setStep(run, "read", "failed"), phase: "readFailed", error: why });

export const runFailed = (run: StartRun, id: StartStepId, why: string): StartRun => ({ ...setStep(run, id, "failed"), phase: "failed", error: why });

/**
 * §82: the step that failed is marked — not the one before it. A step still shown running that never ran goes back to
 * waiting (a create_branch refused before its fetch); with `ranBefore` the steps before the failed one did run (done).
 */
export function runFailedAt(run: StartRun, id: StartStepId, why: string, fix: StartFix | null, ranBefore = false): StartRun {
  const at = run.steps.findIndex((s) => s.id === id);
  const steps = run.steps.map((s, i): StartStep => {
    if (s.id === id) return { ...s, status: "failed" };
    if (s.status !== "running") return s;
    return { ...s, status: ranBefore && i < at ? "done" : "waiting" };
  });
  return { ...run, steps, phase: "failed", error: why, fix };
}

/**
 * §82: the run waits for the answer about uncommitted changes (the base opened at Start had some): nothing failed. `seen`:
 * how many and on which branch, when the run's own check said so.
 */
export const askChanges = (run: StartRun, seen: { count?: number; current?: string } = {}): StartRun => ({
  ...run,
  phase: "asking",
  error: null,
  fix: { kind: "changes", ...(seen.count ? { count: seen.count } : {}), ...(seen.current ? { current: seen.current } : {}) },
  steps: run.steps.map((s) => (s.status === "running" ? { ...s, status: "waiting" } : s)),
});

/** `branch_in_use:<path>`: this task's workbench is there — "열기" instead of a new one. */
export const runExists = (run: StartRun, path: string): StartRun => ({ ...run, phase: "exists", existingPath: path, steps: run.steps.map((s) => (s.status === "waiting" || s.status === "running" ? { ...s, status: "skipped" } : s)) });

/** Esc / 취소: what has not started is not started; a workbench already made stays (the sheet says so). */
export const cancelRun = (run: StartRun): StartRun => ({ ...run, phase: "cancelled", steps: run.steps.map((s) => (s.status === "waiting" || s.status === "running" ? { ...s, status: "skipped" } : s)) });

/** A `workbench_create`'s progress (§36.12) on the sheet's steps: fetch → fetch, create / copy → create, setup → setup. */
export function withCreateProgress(run: StartRun, progress: readonly { step: WorkbenchStep; exitCode?: number | null }[]): StartRun {
  let next = run;
  const seen = new Set(progress.map((p) => p.step));
  const failed = (step: WorkbenchStep) => {
    const ev = progress.find((p) => p.step === step);
    return ev?.exitCode !== undefined && ev.exitCode !== null && ev.exitCode !== 0;
  };
  if (seen.has("fetch")) next = setStep(next, "fetch", failed("fetch") ? "warning" : seen.has("create") || seen.has("copy") || seen.has("setup") || seen.has("done") ? "done" : "running");
  if (seen.has("create") || seen.has("copy")) next = setStep(next, "create", seen.has("setup") || seen.has("done") ? "done" : "running");
  if (seen.has("setup")) next = setStep(next, "setup", failed("setup") ? "warning" : seen.has("done") ? "done" : "running");
  return next;
}

/** A step's line, as it runs (§75.7). */
export function startStepLabel(id: StartStepId, where: TaskRuleWhere | TaskStartWay, from: string | null): string {
  switch (id) {
    case "read":
      return t("Reading the task…");
    case "fetch":
      return from ? t("Getting the latest code ({0})…", from) : t("Getting the latest code…");
    case "create":
      return where === "workbench" ? t("Creating the workbench…") : t("Creating the branch…");
    case "setup":
      return t("Running the setup command…");
    case "open":
      return t("Opening…");
  }
}

// ---------------------------------------------------------------- what one start does

/**
 * What the sheet starts for the pasted text: the matching rule's read, names, base and where — or, no rule matching, §63.3's
 * settings (the built-in fallback: `branchTemplate` null names the branch `<prefix><id>-<slug>`, the prompt is a draft).
 */
export type TaskStartSpec = {
  input: string;
  ref: TaskReference | null;
  rule: TaskRule | null;
  captures: Record<string, string>;
  read: TaskRuleRead;
  server: string;
  hints: Record<string, string>;
  branchTemplate: string | null;
  folderTemplate: string;
  where: TaskRuleWhere;
  autoSend: boolean;
  promptTemplate: string | null;
  base: string;
  /** The rule's base project ("" = picked in the sheet). */
  project: string;
  fallback: TaskStartSettings | null;
};

export function taskStartSpec(rules: readonly TaskRule[], fallback: TaskStartSettings, text: string): TaskStartSpec | null {
  const input = taskInputOf(text);
  if (!input) return null;
  const ref = parseTaskReference(text);
  const hit = matchTaskRule(rules, text);
  if (hit) {
    const r = hit.rule;
    return {
      input,
      ref,
      rule: r,
      captures: hit.captures,
      read: r.read,
      server: r.mcpServer?.trim() ?? "",
      hints: r.fieldHints ?? {},
      branchTemplate: r.branch,
      folderTemplate: r.folder?.trim() ?? "",
      where: r.where,
      autoSend: r.autoSend,
      promptTemplate: r.prompt ?? null,
      base: r.base?.trim() ?? "",
      project: r.project?.trim() ?? "",
      fallback: null,
    };
  }
  if (!ref) return null;
  return {
    input,
    ref,
    rule: null,
    captures: {},
    read: fetchesFromGitHub(ref, fallback.platform) ? "github" : "none",
    server: fallback.mcpServer.trim(),
    hints: {},
    branchTemplate: null,
    folderTemplate: "",
    where: fallback.location,
    autoSend: false,
    promptTemplate: fallback.promptTemplate ?? null,
    base: "",
    project: "",
    fallback,
  };
}

/** What a read gave (`task_read`, or `task_fetch` for a GitHub issue). */
export type TaskReadResult = { title: string; fields: Record<string, string>; summary: string; body: string; labels: string[] };

/** The fields `task_read` is asked for: the branch / folder variables no capture gives, with the rule's hints. */
export function readFields(spec: TaskStartSpec): { name: string; hint?: string }[] {
  if (!spec.branchTemplate) return [];
  return variablesToRead({ branch: spec.branchTemplate, folder: spec.folderTemplate }, spec.captures).map((name) => (spec.hints[name] ? { name, hint: spec.hints[name] } : { name }));
}

/** Something is read before the start: GitHub's issue, or Claude's read of a rule's task (title and summary always wanted). */
export const needsRead = (spec: TaskStartSpec): boolean => (spec.read === "github" ? spec.ref?.issueRef != null : spec.read === "mcp" && spec.server !== "");

const isAbsolutePath = (p: string) => p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(p);

const PLACEHOLDER = /\{[A-Za-z_][A-Za-z0-9_]*\}/;

/**
 * The names a start uses — the variables (captures, the read's fields, what the user typed, the built-ins), what is still
 * missing, the branch, the workbench folder ("" = the location setting) and the first prompt. Before the read (`read`
 * null) the unknown ones show as `{name}` (the sheet's preview).
 */
export function startNames(
  spec: TaskStartSpec,
  read: TaskReadResult | null,
  typed: Record<string, string>,
  basePath: string | null,
  /**
   * §82: the branch / folder the user typed in the sheet — used as they are (their template's values are not asked for); one
   * still holding a `{name}` of the suggestion is filled in like the rule's template.
   */
  own: { branch?: string | null; folder?: string | null } = {},
): { values: Record<string, string>; missing: string[]; branch: string; folder: string; prompt: string } {
  const id = spec.ref?.id ?? Object.values(spec.captures).pop() ?? "";
  const url = LINK.test(spec.input) ? spec.input : (spec.ref?.url ?? "");
  // As the Mac: `{summary}` is Claude's read (task_read), `{body}` a GitHub issue's text (task_fetch) — never the same twice.
  const summary = read?.summary.trim() ?? "";
  const values: Record<string, string> = {
    ...spec.captures,
    ...(read?.fields ?? {}),
    ...Object.fromEntries(Object.entries(typed).filter(([, v]) => v.trim())),
    id,
    url,
    summary,
    ...(basePath ? repoVariables(basePath) : {}),
  };
  const title = typed.title?.trim() || read?.title.trim() || "";
  if (title) values.title = title;
  const ownBranch = own.branch?.trim() || null;
  const ownFolder = own.folder?.trim() || null;
  const branchTemplate = ownBranch === null ? spec.branchTemplate : PLACEHOLDER.test(ownBranch) ? ownBranch : null;
  const folderTemplate = ownFolder === null ? (spec.branchTemplate ? spec.folderTemplate : "") : PLACEHOLDER.test(ownFolder) ? ownFolder : "";
  const missing = branchTemplate || folderTemplate ? missingVariables({ branch: branchTemplate ?? "", folder: folderTemplate }, values) : [];
  const branch = branchTemplate ? renderBranch(branchTemplate, values) : (ownBranch ?? taskBranchName(spec.fallback?.branchPrefix ?? "", id, title, read?.labels ?? []));
  let folder = folderTemplate ? renderFolder(folderTemplate, { ...values, branch }) : (ownFolder ?? (spec.folderTemplate ? renderFolder(spec.folderTemplate, { ...values, branch }) : ""));
  if (folder && !ownFolder && !isAbsolutePath(folder) && values.repoParent) folder = `${values.repoParent}${values.repoParent.includes("\\") ? "\\" : "/"}${folder}`;
  const task = { id, title, url, body: read?.body.trim() ?? "", labels: read?.labels ?? [] };
  const github = spec.read === "github";
  // How Claude gets the task when nothing read it: the fallback's §63.3 hint; a rule read by MCP whose read did not run.
  const hint = spec.fallback
    ? taskHint(spec.fallback.platform, spec.fallback.mcpServer, task, github)
    : spec.read === "mcp" && !summary
      ? taskHint("mcp", spec.server, task, false)
      : github && !read
        ? taskHint("github", "", task, true)
        : "";
  const prompt = renderTaskPrompt(spec.promptTemplate ?? defaultTaskTemplate(), task, hint, values);
  return { values, missing, branch, folder, prompt };
}
