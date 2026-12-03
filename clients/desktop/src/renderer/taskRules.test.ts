import { describe, expect, it } from "vitest";
import {
  IDLE_RUN,
  beginRun,
  cancelRun,
  cleanBranchValue,
  compilePattern,
  guessPattern,
  locationFolder,
  matchPattern,
  matchTaskRule,
  missingVariables,
  patternError,
  patternVariables,
  pauseForValues,
  readFailed,
  renderBranch,
  renderFolder,
  repoVariables,
  runExists,
  stepRunning,
  taskInputOf,
  taskStartRef,
  templateVariables,
  variablesToRead,
  withCreateProgress,
} from "./taskRules";
import { taskRuleOf, taskRulesOf, type TaskRule } from "../shared/taskStartSettings";

// MARK: task-rules — docs/PROTOCOL.md §75 on Windows: §75.8's vectors (the same cases as the Mac's Core TaskRuleTests), the
// lenient rule reader, the variables, the sheet's steps and which finished workbenches are ticked / cleaned up by themselves.

const rule = (over: Partial<TaskRule> = {}): TaskRule => ({ id: "r", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: "none", branch: "feature/{project}/{number}", where: "workbench", autoSend: true, ...over });

describe("§75.8 the shared vectors", () => {
  const tracker = "https://tasks.example.com/task/{projectId}/{taskId}";
  const cases: [string, string, Record<string, string> | null][] = [
    [tracker, "https://tasks.example.com/task/123/456", { projectId: "123", taskId: "456" }],
    [tracker, "https://TASKS.example.com/task/123/456/?x=1#c", { projectId: "123", taskId: "456" }],
    [tracker, "see https://tasks.example.com/task/1/2 please", { projectId: "1", taskId: "2" }],
    [tracker, "https://tasks.example.com/project/1/2", null],
    ["#{project}/{number}", "#acme/7", { project: "acme", number: "7" }],
    ["{project}-{number}", "ACME-123", { project: "ACME", number: "123" }],
    ["https://*.example.com/t/{id*}", "https://a.example.com/t/x/y", { id: "x/y" }],
    ["https://github.com/{owner}/{repo}/issues/{n}", "https://github.com/acme/web/issues/9", { owner: "acme", repo: "web", n: "9" }],
  ];
  for (const [pattern, input, captures] of cases) {
    it(`${pattern} ← ${input}`, () => {
      expect(matchPattern(pattern, taskInputOf(input))).toEqual(captures);
    });
  }

  it("branch, folder and the missing variables", () => {
    expect(renderBranch("feature/{project}/{number}", { project: "acme web", number: "7" })).toBe("feature/acme-web/7");
    expect(renderBranch("feature/{project}/{number}", { project: "../x", number: "7" })).toBe("feature/x/7");
    expect(renderFolder("{repoParent}/{repo}-wt/{branch}", { ...repoVariables("/work/acme"), branch: "feature/acme/7" })).toBe("/work/acme-wt/feature/acme/7");
    expect(variablesToRead(rule(), { projectId: "1", taskId: "2" })).toEqual(["project", "number"]);
    expect(missingVariables(rule(), { projectId: "1", taskId: "2" })).toEqual(["project", "number"]);
  });
});

describe("the pattern (§75.1)", () => {
  it("builds the regex as the spec writes it", () => {
    const c = compilePattern("https://tasks.example.com/task/{projectId}/{taskId}");
    expect(c.ok && c.regex.source).toBe("^https:\\/\\/tasks\\.example\\.com\\/task\\/(?<projectId>[^/?#\\s]+?)\\/(?<taskId>[^/?#\\s]+)$");
    const any = compilePattern("https://*.example.com/t/{id*}");
    expect(any.ok && any.regex.source).toBe("^https:\\/\\/.*?\\.example\\.com\\/t\\/(?<id>.+)$");
  });

  it("names why a pattern is invalid", () => {
    expect(patternError("")).not.toBeNull();
    expect(patternError("https://x.example.com/{a")).toMatch(/not closed/);
    expect(patternError("{a}-}")).toMatch(/without/);
    expect(patternError("{a b}")).toMatch(/variable name/);
    expect(patternError("{a}/{a}")).toMatch(/twice/);
    expect(patternError("{project}-{number}\n#{project}/{number}")).toBeNull();
  });

  it("keeps a query, fragment or trailing slash the pattern names; host case never matters, path case does", () => {
    expect(matchPattern("https://x.example.com/t/{id}?tab={tab}", "https://x.example.com/t/5?tab=log")).toEqual({ id: "5", tab: "log" });
    expect(matchPattern("https://x.example.com/t/{id}", "https://x.example.com/T/5")).toBeNull();
    expect(matchPattern("https://X.example.com/t/{id}", "https://x.EXAMPLE.com/t/5")).toEqual({ id: "5" });
    expect(matchPattern("https://x.example.com/t/{id}", "https://x.example.com/t/a%20b")).toEqual({ id: "a b" });
  });

  it("first rule and first pattern line win; a sentence is matched by its first link", () => {
    const rules = [rule({ id: "a", match: "{project}-{number}" }), rule({ id: "b", match: "#{project}/{number}\nhttps://tasks.example.com/task/{projectId}/{taskId}" })];
    expect(matchTaskRule(rules, "ACME-12")?.rule.id).toBe("a");
    expect(matchTaskRule(rules, "please do https://tasks.example.com/task/3/4.")).toMatchObject({ rule: { id: "b" }, captures: { projectId: "3", taskId: "4" } });
    expect(matchTaskRule(rules, "장바구니 고치기")).toBeNull();
    expect(patternVariables("#{project}/{number}\n{a}-{project}")).toEqual(["project", "number", "a"]);
  });

  it("guesses a rule's pattern from a link: host and path, numbers as {p1} {p2}", () => {
    expect(guessPattern("https://Tasks.example.com/task/123/456?x=1#c")).toBe("https://tasks.example.com/task/{p1}/{p2}");
    expect(guessPattern("ACME-7")).toBe("ACME-{p1}");
  });
});

describe("variables and names", () => {
  it("lists a template's variables once, in order", () => {
    expect(templateVariables("feature/{project}/{number}-{project}")).toEqual(["project", "number"]);
  });

  it("asks for a title the branch uses when nothing read it; built-ins are never asked", () => {
    const r = rule({ branch: "feature/{id}-{title}", folder: "{repoParent}/{repo}-wt/{branch}" });
    expect(variablesToRead(r, {})).toEqual([]);
    expect(missingVariables(r, { id: "7" })).toEqual(["title"]);
    expect(missingVariables(r, { id: "7", title: "Cart" })).toEqual([]);
  });

  it("cleans values for git and folders; unknown ones stay {name} for the preview", () => {
    expect(cleanBranchValue(" -.Ac me~^:?*[\\..x ")).toBe("Ac-me.x");
    expect(renderBranch("feature/{project}/{number}", { project: "acme" })).toBe("feature/acme/{number}");
    expect(renderBranch("fix/{a}/{b}", { a: "", b: "3" })).toBe("fix/{a}/3");
    expect(renderFolder("D:/wt/{project}", { project: 'a:b*c?"d<e>|f' })).toBe("D:/wt/abcdef");
    expect(renderFolder("{repoParent}\\{repo}-wt\\{branch}", { ...repoVariables("C:\\Users\\dev\\src\\acme"), branch: "feature/acme/7" })).toBe("C:\\Users\\dev\\src\\acme-wt\\feature\\acme\\7");
  });

  it("a rule without a folder: the base project's workbench location, unknown values as {name}", () => {
    expect(locationFolder("sibling", "/work/acme", "feature/ACME/7", null, "~/.reviewgate/worktrees")).toBe("/work/acme-7");
    expect(locationFolder("sibling", "C:\\Users\\dev\\acme\\", "feature/{project}/{number}", null, "")).toBe("C:\\Users\\dev\\acme-{number}");
    expect(locationFolder("managed", "/work/acme", "feature/ACME 7", "/home/dev/.reviewgate/worktrees/acme-1a2b3c4d/", "~/.reviewgate/worktrees")).toBe("/home/dev/.reviewgate/worktrees/acme-1a2b3c4d/feature-ACME-7");
    expect(locationFolder("managed", "/work/acme", "feature/{project}/{number}", null, "~/.reviewgate/worktrees")).toBe("~/.reviewgate/worktrees/acme-…/feature-{project}-{number}");
    expect(locationFolder("managed", "C:\\src\\acme", "fix/x", null, "D:\\wt")).toBe("D:\\wt\\acme-…\\fix-x");
  });

  it("starts from the remote's base, fetched first", () => {
    expect(taskStartRef("develop", "origin/main", ["origin/main", "origin/develop"])).toEqual({ from: "origin/develop", fetch: true });
    expect(taskStartRef("", "origin/main", [])).toEqual({ from: "origin/main", fetch: true });
    expect(taskStartRef(undefined, null, ["upstream/main"])).toEqual({ from: null, fetch: false });
    expect(taskStartRef("develop", null, ["upstream/main"])).toEqual({ from: "upstream/develop", fetch: true });
    expect(taskStartRef("origin/develop", "origin/main", [])).toEqual({ from: "origin/develop", fetch: true });
    expect(taskStartRef("develop", null, [])).toEqual({ from: "develop", fetch: false }); // no remote: the local base
  });
});

describe("taskRules as stored (§75.1, read leniently)", () => {
  it("drops a bad rule and keeps the others, defaults filled in", () => {
    const rules = taskRulesOf([{ id: "a", match: "{p}-{n}", branch: "f/{n}" }, { id: "", match: "x", branch: "y" }, "junk", { id: "b", match: "m", branch: "b", read: "jira", where: "elsewhere", autoSend: "yes", fieldHints: { project: "code", "bad key": "x", n: 3 } }]);
    expect(rules.map((r) => r.id)).toEqual(["a", "b"]);
    expect(rules[0]).toEqual({ id: "a", name: "", match: "{p}-{n}", read: "none", branch: "f/{n}", where: "workbench", autoSend: true });
    expect(rules[1]).toMatchObject({ read: "none", where: "workbench", autoSend: true, fieldHints: { project: "code" } });
    expect(taskRulesOf("nope")).toEqual([]);
    expect(taskRuleOf({ id: "c", match: "m" })).toBeNull();
  });
});

describe("the one-step sheet's steps (§75.4)", () => {
  it("runs read → fetch → create → open, skipping what is not needed", () => {
    let run = beginRun({ read: false, fetch: true });
    expect(run.steps.map((s) => `${s.id}:${s.status}`)).toEqual(["read:skipped", "fetch:waiting", "create:waiting", "setup:skipped", "open:waiting"]);
    run = stepRunning(run, "fetch");
    run = withCreateProgress(run, [{ step: "fetch", exitCode: 0 }, { step: "create" }]);
    expect(run.steps.find((s) => s.id === "fetch")?.status).toBe("done");
    expect(run.steps.find((s) => s.id === "create")?.status).toBe("running");
    run = withCreateProgress(run, [{ step: "fetch", exitCode: 1 }, { step: "create" }, { step: "setup" }]);
    expect(run.steps.map((s) => s.status)).toEqual(["skipped", "warning", "done", "running", "waiting"]);
    run = stepRunning(run, "open");
    expect(run.steps.map((s) => s.status)).toEqual(["skipped", "warning", "done", "done", "running"]);
  });

  it("pauses for missing values, offers retry or entry after a failed read, and stops what has not started", () => {
    let run = stepRunning(beginRun({ read: true, fetch: true }), "read");
    expect(readFailed(run, "timeout")).toMatchObject({ phase: "readFailed", error: "timeout" });
    run = pauseForValues(run, ["project"]);
    expect(run).toMatchObject({ phase: "paused", missing: ["project"] });
    expect(run.steps[0]!.status).toBe("done");
    run = stepRunning(run, "fetch");
    const cancelled = cancelRun(run);
    expect(cancelled.phase).toBe("cancelled");
    expect(cancelled.steps.map((s) => s.status)).toEqual(["done", "skipped", "skipped", "skipped", "skipped"]);
    expect(runExists(run, "/work/acme-wt/x")).toMatchObject({ phase: "exists", existingPath: "/work/acme-wt/x" });
    expect(IDLE_RUN.phase).toBe("editing");
  });
});
