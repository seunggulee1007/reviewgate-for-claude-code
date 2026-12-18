// §84 on Windows: the folder tree's requests — the root and the remembered open folders when a project opens, everything open
// asked again when treeVersion differs (a lower one after an engine restart too), a failed folder retried alone, a gone one
// dropped, an old engine leaving the column away. `list_dir` is answered by a fake engine.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry, EngineCommand } from "@reviewgate/engine";
import { projectRootHash } from "../../shared/hash";

type Answer = { entries: DirEntry[]; treeVersion?: number } | { refuse: string } | { hang: true };
const answers = new Map<string, Answer>();
const asked: string[] = [];
/** The engine's treeVersion now: a reply carries it unless the answer names another. */
let engineVersion = 1;

vi.mock("../engineRequest", async (orig) => {
  const real = await orig<typeof import("../engineRequest")>();
  return {
    ...real,
    engineRequest: async (cmd: EngineCommand) => {
      if (cmd.type !== "list_dir") throw new real.EngineRefusal("unknown_command", "unknown_command");
      asked.push(cmd.path);
      const a = answers.get(cmd.path) ?? { refuse: `not_a_folder:${cmd.path}` };
      if ("hang" in a) return new Promise(() => undefined); // an answer that never comes (a lost request)
      if ("refuse" in a) throw new real.EngineRefusal(a.refuse, a.refuse.split(":")[0]);
      return { type: "dir", path: cmd.path, entries: a.entries, truncated: false, total: a.entries.length, treeVersion: a.treeVersion ?? engineVersion };
    },
  };
});

type Mods = { store: typeof import("../store"); tree: typeof import("./treeStore") };
let m: Mods;
let unmountTree: () => void = () => undefined;
const ROOT_A = "/work/acme";
const ROOT_B = "/work/acme-wb";

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

/** `treeVersion` null: an engine before §84 (no `state.files`). */
function openProject(root: string | null, treeVersion: number | null = 1): void {
  if (treeVersion !== null) engineVersion = treeVersion;
  const s = m.store.useStore.getState();
  m.store.useStore.setState({
    state: { ...s.state, project: root ? ({ path: root, root, name: "acme", branch: "main" } as never) : null, ...(treeVersion === null ? { files: undefined } : { files: { treeVersion } }) },
  });
}

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true, querySelector: () => null };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { platform: "win32", setUI: async () => undefined },
  };
  m = { store: await import("../store"), tree: await import("./treeStore") };
  unmountTree = m.tree.treeMounted(); // the column is drawn (FolderTree.tsx mounts it)
  const ui = { [projectRootHash(ROOT_A)]: { treeExpanded: ["src", "src/main"] } };
  m.store.useStore.setState({ settings: { ...(m.store.useStore.getState().settings ?? {}), ui } as never });
});
afterAll(() => vi.restoreAllMocks());

beforeEach(async () => {
  openProject(null);
  await flush();
  asked.length = 0;
  answers.clear();
  answers.set("", { entries: [{ name: "docs", kind: "dir" }, { name: "src", kind: "dir" }, { name: "README.md", kind: "file" }] });
  answers.set("src", { entries: [{ name: "main", kind: "dir" }, { name: "app.ts", kind: "file" }] });
  answers.set("src/main", { entries: [{ name: "Svc.java", kind: "file" }] });
  answers.set("docs", { entries: [{ name: "x.md", kind: "file" }] });
});

describe("folder tree store (§84)", () => {
  it("opens with the root and the folders remembered open for this project", async () => {
    openProject(ROOT_A);
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
    const t = m.tree.useFolderTree.getState().tree;
    expect(t.expanded).toEqual(["src", "src/main"]);
    expect(Object.keys(t.dirs).sort()).toEqual(["", "src", "src/main"]);
  });

  it("asks everything open again when treeVersion differs — up, and down after an engine restart", async () => {
    openProject(ROOT_A, 4);
    await flush();
    asked.length = 0;
    openProject(ROOT_A, 4);
    await flush();
    expect(asked).toEqual([]);
    answers.set("", { entries: [{ name: "src", kind: "dir" }], treeVersion: 5 });
    openProject(ROOT_A, 5);
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
    asked.length = 0;
    answers.set("", { entries: [{ name: "src", kind: "dir" }], treeVersion: 1 });
    openProject(ROOT_A, 1);
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
  });

  it("asks nothing while no column is drawn, and reads what it shows once it is", async () => {
    unmountTree();
    openProject(ROOT_A);
    await flush();
    expect(asked).toEqual([]);
    unmountTree = m.tree.treeMounted();
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
  });

  it("starts over on another workbench: its own root and its own open folders", async () => {
    openProject(ROOT_A);
    await flush();
    asked.length = 0;
    openProject(ROOT_B);
    await flush();
    expect(asked).toEqual([""]);
    expect(m.tree.useFolderTree.getState().tree.expanded).toEqual([]);
  });

  it("drops a folder that is gone and shows a failed one's retry for that folder only", async () => {
    answers.set("src/main", { refuse: "not_a_folder:src/main" });
    answers.set("src", { refuse: "list_dir_failed:timed out after 15 s" });
    openProject(ROOT_A);
    await flush();
    let t = m.tree.useFolderTree.getState().tree;
    expect(t.status.src).toEqual({ kind: "failed", message: expect.stringContaining("timed out after 15 s") });
    expect(t.dirs[""]).toBeDefined();
    expect(t.expanded).toEqual(["src"]); // src/main answered not_a_folder: dropped with its open state
    answers.set("src", { entries: [{ name: "app.ts", kind: "file" }] });
    asked.length = 0;
    m.tree.retryFolder("src");
    await flush();
    expect(asked).toEqual(["src"]);
    t = m.tree.useFolderTree.getState().tree;
    expect(t.status.src).toBeUndefined();
    expect(t.dirs.src!.entries.map((e) => e.name)).toEqual(["app.ts"]);
  });

  it("keeps the column away for an engine before §84 (no state.files, or unknown_command)", async () => {
    openProject(ROOT_A, null);
    await flush();
    expect(m.store.useStore.getState().state.files).toBeUndefined();
    expect(m.tree.useFolderTree.getState().unsupported).toBe(true);
    expect(m.tree.treeShown(m.tree.useFolderTree.getState())).toBe(false);
    openProject(null);
    await flush();
    answers.set("", { refuse: "unknown_command" });
    openProject(ROOT_A);
    await flush();
    expect(m.tree.useFolderTree.getState().unsupported).toBe(true);
  });

  it("asks everything open again after an engine restart, whose treeVersion is lower than the last one seen", async () => {
    openProject(ROOT_A, 1_766_000_000_500);
    await flush();
    asked.length = 0;
    openProject(ROOT_A, 1_766_000_000_501);
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
    asked.length = 0;
    // the restarted engine started its counter at an earlier clock reading than the old one had counted up to
    openProject(ROOT_A, 1_765_999_999_000);
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
    expect(m.tree.useFolderTree.getState().tree.dirs[""]!.treeVersion).toBe(1_765_999_999_000);
  });

  it("asks a listing read at an older version than the state's again, once", async () => {
    answers.set("", { entries: [{ name: "src", kind: "dir" }], treeVersion: 2 });
    openProject(ROOT_A, 3);
    await flush();
    expect(asked.filter((p) => p === "")).toEqual(["", ""]);
  });

  it("does not send list_dir again for a folder whose request is still out (a refresh, the window to the front)", async () => {
    openProject(ROOT_A);
    await flush();
    asked.length = 0;
    m.tree.refreshTree();
    m.tree.onWindowFocus(); // before the replies land
    await flush();
    expect(asked.sort()).toEqual(["", "src", "src/main"]);
  });

  it("takes a request that never got its answer as lost after a while, and asks that folder again", async () => {
    answers.set("src", { hang: true });
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(1_000_000);
      openProject(ROOT_A);
      await flush();
      expect(asked.filter((p) => p === "src")).toEqual(["src"]);
      m.tree.refreshTree(); // still out: not sent twice
      await flush();
      expect(asked.filter((p) => p === "src")).toEqual(["src"]);
      clock.mockReturnValue(1_000_000 + m.tree.IN_FLIGHT_LIMIT_MS);
      answers.set("src", { entries: [{ name: "app.ts", kind: "file" }] });
      m.tree.refreshTree();
      await flush();
      expect(asked.filter((p) => p === "src")).toEqual(["src", "src"]);
      expect(m.tree.useFolderTree.getState().tree.dirs.src!.entries.map((e) => e.name)).toEqual(["app.ts"]);
    } finally {
      clock.mockRestore();
    }
  });
});
