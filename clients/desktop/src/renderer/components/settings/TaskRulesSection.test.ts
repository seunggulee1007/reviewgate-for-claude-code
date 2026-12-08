/**
 * MARK: task-changes — docs/PROTOCOL.md §82.4 item 7 on Windows: the rule editor's folder is the NEW folder each task gets;
 * a template without a per-task part says "every task gets the same folder" with a one-click fix (react-dom/server, the
 * store's initial state as the scene).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initI18n } from "../../i18n";

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true, addEventListener: () => undefined, removeEventListener: () => undefined, activeElement: null };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: {} }), notify: async () => true, onEvent: () => () => undefined, platform: "win32" },
  };
  const { TaskRulesSection } = await import("./TaskRulesSection");
  return { TaskRulesSection };
}

const rule = { id: "r1", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: "none", branch: "feature/{taskId}", where: "workbench", autoSend: true };
const render = (m: Awaited<ReturnType<typeof load>>, over: object) =>
  renderToStaticMarkup(createElement(m.TaskRulesSection, { settings: { taskRules: [{ ...rule, ...over }] } as never, servers: [] }));

describe("the rule editor's folder (§82.4 item 7)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  afterAll(() => initI18n("en", "darwin"));

  it("is named the new folder per task, its example has a per-task part", () => {
    const out = render(m, {});
    expect(out).toContain("New folder (per task)");
    expect(out).toMatch(/placeholder="\{repoParent\}\/\{repo\}-\{id\}" aria-label="New folder \(per task\)"[^>]*data-testid="Task rule folder"/);
    expect(out).not.toContain('data-testid="Task rule folder warning"');
  });

  it("a template that is the same for every task says so; the fix appends -{id}, the task's own key", () => {
    const out = render(m, { folder: "{repoParent}/acme-wt" });
    expect(out).toContain('data-testid="Task rule folder warning"');
    expect(out).toContain("Every task gets the same folder");
    expect(out).toMatch(/title="Adds -\{id\} so each task gets its own folder: \{repoParent\}\/acme-wt-\{id\}"[^>]*data-testid="Task rule folder fix">Append -\{id\}</);
    // A per-task part: nothing to say.
    expect(render(m, { folder: "{repoParent}/acme-{taskId}" })).not.toContain("Every task gets the same folder");
    // A rule that starts in this window: its task can still start in a new folder from the sheet, which uses this one — the
    // field stays open and says so too.
    const branchRule = render(m, { folder: "{repoParent}/acme-wt", where: "branch" });
    expect(branchRule).toContain("Every task gets the same folder");
    const field = branchRule.match(/<input[^>]*data-testid="Task rule folder"[^>]*>/)?.[0] ?? "";
    expect(field).not.toBe("");
    expect(field).not.toContain("disabled");
  });

  it("in Korean: 업무마다 같은 폴더가 돼요 with the fix", () => {
    initI18n("ko", "win32");
    try {
      const out = render(m, { folder: "{repoParent}/acme-wt" });
      expect(out).toContain("업무마다 같은 폴더가 돼요");
      expect(out).toContain("새 폴더 (업무마다)");
    } finally {
      initI18n("en", "win32");
    }
  });
});
