import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewState, SessionMeta } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import { projectRootHash as hashOf } from "../shared/hash";

// MARK: task-start — docs/PROTOCOL.md §63.4 / §63.3 on Windows: the start screen's three choices, its recent chats and its
// checkbox, and §75.4's one-step task dialog — rendered to static HTML with the stores' initial state as the scene.

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true, addEventListener: () => undefined, removeEventListener: () => undefined, activeElement: null };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: {} }), notify: async () => true, onEvent: () => () => undefined, platform: "win32" },
  };
  const { useStore } = await import("./store");
  const { useStartScreen } = await import("./startScreen");
  const { StartScreen } = await import("./components/start/StartScreen");
  const { TaskStartDialog } = await import("./components/start/TaskStartDialog");
  return { useStore, useStartScreen, StartScreen, TaskStartDialog };
}

const meta = (id: string, title: string, over: Partial<SessionMeta> = {}): SessionMeta =>
  ({ id, title, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", turns: 2, costUSD: 0, lastUserText: "Fix the cart", ...over }) as SessionMeta;

describe("the start screen and the task dialog (§63)", () => {
  let m: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  afterAll(() => initI18n("en", "darwin"));

  const scene = (list: SessionMeta[], over: Partial<ReviewState> = {}) => {
    const init = m.useStore.getInitialState();
    Object.assign(init, {
      settings: { skipStartScreen: false },
      state: {
        ...init.state,
        project: { path: "C:\\work\\acme", root: "C:\\work\\acme", name: "acme", branch: "main", remoteURL: null },
        sessions: { list, currentId: list[0]?.id ?? null, openTabIds: [] },
        ...over,
      },
    });
    Object.assign(m.useStartScreen.getInitialState(), { shown: true, mark: { choice: 1 } });
  };

  it("three choices, the recent chats (kind, title, the open one) and the checkbox", () => {
    scene([meta("s1", "Cart total"), meta("s2", "Login", { kind: "terminal", updatedAt: "2026-01-01T00:00:00Z" })]);
    const out = renderToStaticMarkup(createElement(m.StartScreen));
    for (const n of [1, 2, 3]) expect(out).toContain(`data-testid="Start choice ${n}"`);
    expect(out).toContain("How do you want to start?");
    expect(out).toContain("Start now");
    expect(out).toContain("A task&#x27;s branch and first prompt");
    expect(out.match(/data-testid="Start recent chat"/g)).toHaveLength(2);
    expect(out).toContain("Terminal chat");
    expect(out).toContain("Open now");
    expect(out).toContain('data-testid="Skip the start screen"');
    expect(out).toContain("Start straight away next time");
    expect(out).toContain("1 · 2 · 3, ↑ ↓ Enter — Esc starts now"); // Windows keys
    expect(out).toMatch(/class="start-card marked"[^>]*data-testid="Start choice 1"/);
  });

  it("without earlier chats 채팅 이어가기 is off, with its reason; a folder without git starts here", () => {
    scene([meta("s1", "New chat", { turns: 0, lastUserText: null })], { project: { path: "C:\\work\\notes", root: "C:\\work\\notes", name: "notes", branch: null, remoteURL: null, vcs: "shadow" } as ReviewState["project"] });
    const out = renderToStaticMarkup(createElement(m.StartScreen));
    expect(out).toMatch(/disabled=""[^>]*title="This project has no earlier chats"/);
    expect(out).not.toContain("Recent chats");
    expect(out).toContain("From a task, in this folder");
    const dialog = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined }));
    expect(dialog).toContain("Start in This Folder");
    expect(dialog).not.toContain('data-testid="Task branch"');
  });

  it("the one-step task dialog (§75.4): the field, Start off with its reason until a task is pasted", () => {
    scene([meta("s1", "Cart total")]);
    const out = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined }));
    expect(out).toContain('data-testid="Task reference"');
    expect(out).toContain('placeholder="Paste a task link or number"');
    expect(out).toContain("A tracker link, a key (ACME-123), #42 or a GitHub issue link");
    expect(out).not.toContain('data-testid="Task rule line"');
    expect(out).not.toContain('data-testid="Task preview"');
    expect(out).toContain('data-testid="Task base project"');
    expect(out).toMatch(/disabled=""[^>]*title="Paste a task link or number"[^>]*data-testid="Task start"/);
  });

  it("a pasted task: the rule line, the base project with Change…, how it starts, the branch and folder as fields, and Start on", () => {
    scene([meta("s1", "Cart total")]);
    const init = m.useStore.getInitialState();
    init.settings = {
      skipStartScreen: false,
      taskRules: [{ id: "r1", name: "Acme tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: "none", branch: "feature/{project}/{taskId}", folder: "", where: "workbench", autoSend: true }],
    } as unknown as typeof init.settings;
    const out = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "https://tasks.example.com/task/12/34" }));
    expect(out).toContain('data-testid="Task rule line"');
    expect(out).toContain("Rule: Acme tracker");
    expect(out).toMatch(/data-testid="Task base project">.*acme.*<button[^>]*title="Choose another project to start from"[^>]*data-testid="Task change base">Change…/);
    // §82.4: how it starts — the rule's way chosen, a line saying what it does
    expect(out).toMatch(/role="radiogroup" aria-label="How to start"/);
    expect(out).toMatch(/role="radio" aria-checked="true" class="active"[^>]*data-testid="Task way workbench">New folder · workbench</);
    expect(out).toContain("A folder, branch and window of its own — this folder&#x27;s changes stay as they are");
    // every generated value is a field (the {name} parts until the task is read)
    expect(out).toMatch(/aria-label="Branch name"[^>]*data-testid="Task branch name" value="feature\/\{project\}\/34"/);
    expect(out).toMatch(/aria-label="Folder"[^>]*data-testid="Task folder" value="[^"]*acme-…[\\/]feature-\{project\}-34"/);
    expect(out).toMatch(/title="Choose where the new folder goes — it is named after the branch"[^>]*data-testid="Task folder choose">Choose…</);
    expect(out).not.toContain('data-testid="Task notices"');
    expect(out).toContain("New folder · workbench · Sent once the chat opens");
    expect(out).toMatch(/<button type="button" class="primary"[^>]*title="Reads the task, gets the latest code, makes the workbench or branch and sends the first prompt"[^>]*data-testid="Task start">Start</);
    expect(out).not.toMatch(/disabled=""[^>]*data-testid="Task start"/);
  });

  // MARK: task-changes — §82.4 item 3: what Start would run into, said before Start with its fix (this window's state at once).
  const branchRule = { id: "r2", name: "Acme branch", match: "ACME-{number}", read: "none", base: "develop", branch: "feature/ACME-{number}", folder: "", where: "branch", autoSend: false };
  const branches = (over: Partial<ReviewState["branches"]>) => {
    const init = m.useStore.getInitialState();
    return { ...init.state.branches, list: [{ name: "main", isCurrent: true }], remotes: [{ name: "origin/main" }, { name: "origin/develop" }], remoteDefault: "origin/main", ...over } as ReviewState["branches"];
  };
  const withRule = (rule: object, extra: object = {}) => {
    const init = m.useStore.getInitialState();
    init.settings = { skipStartScreen: false, taskRules: [rule], ...extra } as unknown as typeof init.settings;
  };

  it("uncommitted changes and a new branch here: leave (the project's last answer) or bring, or a new folder — Start stays on", () => {
    scene([meta("s1", "Cart total")], { branches: branches({ uncommitted: 2, isWorktreeDirty: true }) });
    withRule(branchRule, { projectTaskStartChanges: {} });
    const out = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "ACME-7" }));
    expect(out).toMatch(/aria-checked="true" class="active"[^>]*data-testid="Task way branch">New branch · this window</);
    expect(out).toContain("Makes a branch from origin/develop; this window switches to it");
    expect(out).toMatch(/<select[^>]*title="The latest is fetched first"[^>]*data-testid="Task base branch"><option value="origin\/develop" selected="">origin\/develop<\/option>/);
    expect(out).toContain('data-testid="Task base fetched">The latest is fetched first<');
    expect(out).toMatch(/data-testid="Task branch name" value="feature\/ACME-7"/);
    expect(out).not.toContain('data-testid="Task folder"');
    expect(out).toContain('data-testid="Task notice changes"');
    expect(out).toContain("Uncommitted changes (2)");
    expect(out).toMatch(/role="radio" aria-checked="true" class="active"[^>]*data-testid="Task changes leave">Leave Them on main</);
    expect(out).toMatch(/role="radio" aria-checked="false"[^>]*data-testid="Task changes bring">Bring Them to the New Branch</);
    expect(out).toContain('data-testid="Task notice in folder">Start in a New Folder<');
    expect(out).not.toMatch(/disabled=""[^>]*data-testid="Task start"/);
  });

  it("in Korean: §82.5's words — the ways, the fields, the changes and their choice", () => {
    scene([meta("s1", "Cart total")], { branches: branches({ uncommitted: 2, isWorktreeDirty: true }) });
    withRule(branchRule);
    initI18n("ko", "win32");
    try {
      const out = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "ACME-7" }));
      for (const words of ["시작 방법", "새 브랜치 · 이 창", "새 폴더 · 워크벤치", "지금 브랜치 그대로", "origin/develop에서 새 브랜치를 만들고 이 창이 그 브랜치로 바뀌어요", "기준 브랜치", "브랜치 이름", "시작할 때 최신 코드를 먼저 받아요", "커밋하지 않은 변경이 있어요 (2개)", "main에 두기", "새 브랜치로 가져가기", "새 폴더로 시작"]) {
        expect(out).toContain(words);
      }
    } finally {
      initI18n("en", "win32");
    }
  });

  it("a branch already there waits for 그 브랜치 열기 or another name; a pending review offers 리뷰로 가기 — Start off with the reason", () => {
    scene([meta("s1", "Cart total")], { branches: branches({ list: [{ name: "main", isCurrent: true }, { name: "feature/ACME-7", isCurrent: false }] as never }) });
    withRule(branchRule);
    const exists = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "ACME-7" }));
    expect(exists).toContain("That branch already exists");
    expect(exists).toContain('data-testid="Task notice open branch">Open That Branch<');
    expect(exists).toMatch(/title="Uses feature\/ACME-7-2 instead"[^>]*data-testid="Task notice other name">Use Another Name</);
    expect(exists).toMatch(/disabled=""[^>]*title="That branch already exists"[^>]*data-testid="Task start"/);

    scene([meta("s1", "Cart total")], { branches: branches({ switchBlocker: { kind: "pendingReview", count: 3 } }) });
    withRule(branchRule);
    const review = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "ACME-7" }));
    expect(review).toContain("3 changes wait for review in this window");
    expect(review).toContain('data-testid="Task notice review">Go to Review<');
    expect(review).toMatch(/disabled=""[^>]*title="3 changes wait for review in this window"[^>]*data-testid="Task start"/);
  });

  it("the task's branch is the one checked out here: 지금 브랜치 그대로 or another name — Start waits (as the Mac)", () => {
    scene([meta("s1", "Cart total")], {
      project: { path: "C:\\work\\acme", root: "C:\\work\\acme", name: "acme", branch: "feature/ACME-7", remoteURL: null } as ReviewState["project"],
      branches: branches({ list: [{ name: "feature/ACME-7", isCurrent: true }, { name: "main", isCurrent: false }] as never, uncommitted: 1 }),
    });
    withRule(branchRule);
    const out = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "ACME-7" }));
    expect(out).toContain('data-testid="Task notice on branch"');
    expect(out).toContain("You&#x27;re on this branch now");
    expect(out).toMatch(/title="No new branch, no switch: starts on feature\/ACME-7"[^>]*data-testid="Task notice current">Current branch as it is</);
    expect(out).toMatch(/title="Uses feature\/ACME-7-2 instead"[^>]*data-testid="Task notice other name">Use Another Name</);
    // Nothing is set aside or brought when nothing is made: no question about the changes.
    expect(out).not.toContain('data-testid="Task notice changes"');
    expect(out).toMatch(/disabled=""[^>]*title="You&#x27;re on this branch now"[^>]*data-testid="Task start"/);
  });

  it("the way remembered for this project is preselected when no rule names one (the current branch: no fields)", () => {
    scene([meta("s1", "Cart total")], { branches: branches({}) });
    const init = m.useStore.getInitialState();
    init.settings = { skipStartScreen: false, projectTaskStartMode: { [hashOf("C:\\work\\acme")]: "current" } } as unknown as typeof init.settings;
    const out = renderToStaticMarkup(createElement(m.TaskStartDialog, { onClose: () => undefined, initialRef: "ACME-123" }));
    expect(out).toMatch(/aria-checked="true" class="active"[^>]*data-testid="Task way current">Current branch as it is</);
    expect(out).toContain("No new branch, no switch: starts on main");
    expect(out).not.toContain('data-testid="Task fields"');
  });
});
