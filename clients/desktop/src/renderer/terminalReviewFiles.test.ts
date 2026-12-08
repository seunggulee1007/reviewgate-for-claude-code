/**
 * §57.5 Windows (sweep 2 m.2 / m.4, as the Mac's TerminalReviewFiles): the terminal review drawer's compact file list —
 * its header, the file on screen, ‹ / › with their reason, and the sidebar's Commit… once nothing waits.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, EngineCommand, GateState, ReviewState } from "@reviewgate/engine";

async function loadStore() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => ({ ok: true, reply: { type: "result", ok: true, command: c.type } }),
      setSettings: async (patch: Record<string, unknown>) => patch,
      getSettings: async () => ({}),
      setUI: async () => undefined,
      notify: async () => true,
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  };
  return (await import("./store")).useStore;
}

const file = (path: string, p: Partial<ChangedFileState> = {}): ChangedFileState =>
  ({ path, oldPath: null, status: "M", added: 2, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool", ...p }) as ChangedFileState;

describe("the terminal review drawer's files (sweep 2 m.2 / m.4)", () => {
  let useStore: Awaited<ReturnType<typeof loadStore>>;
  beforeEach(async () => {
    useStore = await loadStore();
  });
  const show = (files: ChangedFileState[], selectedPath: string | null, commit?: { acceptedPaths: string[]; canCommit: boolean }) => {
    const s = useStore.getState().state;
    const gate = { ...s.gate, phase: "reviewing", pendingCount: files.filter((f) => f.state === "pending").length } as GateState;
    useStore.setState({
      selectedPath,
      riskFirst: false,
      historyView: null,
      liveView: null,
      state: { ...s, changedFiles: files, gate, project: { path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: null }, ...(commit ? { commit: { ...(s as ReviewState & { commit?: object }).commit, ...commit } } : {}) } as ReviewState,
    });
  };
  const render = async () => {
    const { TerminalReviewFiles } = await import("./components/terminal/TerminalReviewFiles");
    Object.assign(useStore.getInitialState(), useStore.getState());
    return renderToStaticMarkup(createElement(TerminalReviewFiles));
  };

  it("says how many changed and wait, never \"1 files\"", async () => {
    const { drawerFilesSummary } = await import("./components/terminal/TerminalReviewFiles");
    expect(drawerFilesSummary(4, 3)).toBe("4 changed · 3 pending");
    expect(drawerFilesSummary(1, 0)).toBe("1 changed · all decided");
    // the Mac's catalog words in Korean
    const { initI18n } = await import("./i18n");
    initI18n("ko", "win32");
    try {
      expect(drawerFilesSummary(4, 3)).toBe("변경 4개 · 대기 3개");
      expect(drawerFilesSummary(4, 0)).toBe("변경 4개 · 모두 결정했어요");
    } finally {
      initI18n("en", "win32");
    }
  });

  it("lists the files with the one on screen marked; ‹ / › go to another waiting file", async () => {
    show([file("src/a.ts"), file("src/b.ts", { status: "A" }), file("c.ts", { state: "accepted" })], "src/a.ts");
    const html = await render();
    expect(html).toContain("3 changed · 2 pending");
    expect(html).toMatch(/class="drawer-file current"[^>]*aria-current="true"[^>]*data-path="src\/a.ts"/);
    expect(html).toMatch(/class="drawer-file decided"[^>]*data-path="c.ts"/);
    expect(html).toContain('<span class="dir">src/</span><span class="name">b.ts</span>');
    expect(html).not.toMatch(/disabled=""[^>]*data-testid="Review drawer next pending"/);
    expect(html).not.toContain("Review drawer commit");
  });

  it("‹ / › are off with the reason when no other file waits", async () => {
    show([file("src/a.ts"), file("c.ts", { state: "accepted" })], "src/a.ts");
    expect(await render()).toMatch(/disabled="" title="No other file is waiting for review"[^>]*data-testid="Review drawer next pending"/);
  });

  it("once nothing waits, the sidebar's Commit (N)… with its tooltip", async () => {
    show([file("src/a.ts", { state: "accepted" }), file("c.ts", { state: "rejected" })], "src/a.ts", { acceptedPaths: ["src/a.ts"], canCommit: true });
    const html = await render();
    expect(html).toContain("2 changed · all decided");
    expect(html).toMatch(/title="Commit the accepted files \(Ctrl\+Shift\+K\)"[^>]*data-testid="Review drawer commit">Commit \(1\)…/);
    expect(html).not.toContain("Review drawer next pending");
  });

  it("§79.7: the header's ⋯ — the sidebar's guide items, so a run can be stopped with the sidebar hidden", async () => {
    show([file("src/a.ts")], "src/a.ts");
    expect(await render()).toMatch(/<div class="menu-anchor drawer-guide-menu"><button[^>]*title="Write the guide for the files without one, or stop it while it is written" aria-label="Guide actions"[^>]*data-testid="Review drawer guide">⋯/);
  });

  it("§81.2: a mechanical-only file says so after its name, dimmed, with the sidebar tag's tooltip", async () => {
    show([file("src/a.ts", { mechanical: "import" } as Partial<ChangedFileState>), file("pkg/lock.json", { mechanical: "generated" } as Partial<ChangedFileState>), file("src/b.ts")], "src/b.ts");
    const html = await render();
    expect(html).toContain('<span class="name">a.ts</span></span></span><span class="mech" title="Only import lines changed — it comes last in the list" data-testid="Review drawer mechanical src/a.ts">Imports only</span><span class="counts num">');
    expect(html).toContain('data-testid="Review drawer mechanical pkg/lock.json">Generated</span>');
    expect(html).not.toContain("Review drawer mechanical src/b.ts");
  });

  it("nothing in the review: no list", async () => {
    show([], null);
    expect(await render()).toBe("");
  });

  it("§81.4: a long name gives way in the middle — its start can shrink, its last 12 characters stay (as in the list)", async () => {
    show([file("app/src/main/kotlin/OrderCancellationServiceTest.kt"), file("README.md")], "README.md");
    const html = await render();
    expect(html).toContain('<span class="path-text"><span class="dir">app/src/main/kotlin/</span><span class="name split"><span class="name-head">OrderCancellationSe</span><span class="name-tail">rviceTest.kt</span></span></span>');
    expect(html).toContain('<span class="path-text"><span class="name">README.md</span></span>');
  });
});
