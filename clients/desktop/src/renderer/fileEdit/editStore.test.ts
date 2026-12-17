// §83 — the file being edited: the version a save goes with, what a refusal leaves, one save at a time, the question before
// anything that would replace the editor, and what the disk does meanwhile.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineCommand, ReviewState } from "@reviewgate/engine";

type Answer = { ok: true; reply: unknown } | { ok: false; error: string; code?: string; version?: string; reason?: string };
const sent: EngineCommand[] = [];
let answer: (cmd: EngineCommand) => Answer | Promise<Answer>;
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", setUI: async () => undefined, request: async () => ({}), requestDetailed: async (cmd: EngineCommand) => (sent.push(cmd), answer(cmd)), confirmProjectChange: undefined, focusProjectWindow: async () => false } };

(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };

const { useStore } = await import("../store");
const { useToast } = await import("../toast");
const { useNav } = await import("../nav/navStore");
const { afterEdit, heldByEdit, leaveEdit } = await import("./editGuard");
const edit = await import("./editStore");
const { useFileEdit, beginEdit, saveEdit, lookAtDisk, reloadEdit, doneEdit, setDocFactory, leave, settleEdit } = edit;

/** A document with undo: each text is a state with a number of its own. */
let doc: { type(text: string): void; undo(): void; disposed: boolean };
setDocFactory((_path, text) => {
  const states = [{ n: 1, text }];
  let next = 2;
  let cb = () => undefined as void;
  const put = (s: string) => {
    states.push({ n: next++, text: s });
    cb();
  };
  const self = { type: put, undo: () => (states.pop(), cb()), disposed: false };
  doc = self;
  return { text: () => states.at(-1)!.text, version: () => states.at(-1)!.n, replace: put, onChange: (f) => (cb = f), dispose: () => (self.disposed = true) };
});

const disk = { version: "v1", text: "one\ntwo\n" };
const tick = () => new Promise((r) => setTimeout(r, 0));
const session = () => useFileEdit.getState().session;
const saves = () => sent.filter((c) => c.type === "save_file");
const file = (path: string) => ({ path, status: "M", state: "pending", added: 1, deleted: 0, blob: "b1" });

beforeEach(async () => {
  sent.length = 0;
  Object.assign(disk, { version: "v1", text: "one\ntwo\n" });
  answer = (cmd) => {
    if (cmd.type === "project_file") return { ok: true, reply: { type: "project_file", path: cmd.path, lines: disk.text.split("\n"), isBinary: false, truncated: false, size: 8, edit: { version: disk.version, ...(cmd.text ? { text: disk.text } : {}) } } };
    if (cmd.type === "save_file") {
      if (cmd.version !== disk.version && cmd.overwrite !== disk.version) return { ok: false, error: "file_changed_on_disk:a.ts", code: "file_changed_on_disk", version: disk.version };
      Object.assign(disk, { version: `${disk.version}+`, text: cmd.text });
      return { ok: true, reply: { type: "file_saved", path: cmd.path, version: disk.version, size: 1 } };
    }
    return { ok: true, reply: {} };
  };
  useStore.setState((s) => ({ state: { ...s.state, project: { path: "/work/acme", root: "/work/acme", name: "acme", branch: "main" }, changedFiles: [file("a.ts"), file("b.ts")] } as unknown as ReviewState, selectedPath: "a.ts" }));
  beginEdit({ path: "a.ts", line: 2, origin: "review" });
  await tick();
});
afterEach(async () => {
  useFileEdit.getState().asking?.answer("cancel");
  await tick();
  if (session()) {
    const left = leave();
    await tick();
    useFileEdit.getState().asking?.answer("discard");
    await left;
  }
});

describe("editing", () => {
  it("opens the whole text at the line, clean; typing marks it and undo takes the mark back", () => {
    expect(session()).toMatchObject({ path: "a.ts", line: 2, version: "v1", dirty: false });
    doc.type("one\n2\n");
    expect(session()!.dirty).toBe(true);
    doc.undo();
    expect(session()!.dirty).toBe(false);
  });

  it("does not open a file the engine keeps read-only", async () => {
    await leave();
    answer = () => ({ ok: true, reply: { type: "project_file", path: "c.bin", lines: [], isBinary: true, truncated: false, size: 1, edit: { blocked: "binary" } } });
    beginEdit({ path: "c.bin", line: 1, origin: "file" });
    await tick();
    expect(session()).toBeNull();
  });

  it("saves over the version it was opened with, and the next save goes with the new one", async () => {
    doc.type("one\n2\n");
    expect(await saveEdit()).toBe(true);
    expect(session()).toMatchObject({ version: "v1+", dirty: false, saved: 1 });
    doc.type("one\n22\n");
    await saveEdit();
    expect(saves().map((c) => c.version)).toEqual(["v1", "v1+"]);
  });

  it("sends nothing while there is nothing to save — also when a composition wrote the same text again", async () => {
    doc.type("one\ntwo\n");
    expect(session()!.dirty).toBe(true);
    settleEdit();
    expect(session()!.dirty).toBe(false);
    expect(await saveEdit()).toBe(true);
    expect(saves()).toHaveLength(0);
  });

  it("keeps one save at a time; what is typed meanwhile is unsaved, and a save asked meanwhile runs after it", async () => {
    let release!: () => void;
    const plain = answer;
    answer = async (cmd) => (cmd.type === "save_file" && saves().length === 1 ? new Promise<Answer>((r) => (release = () => r(plain(cmd) as Answer))) : plain(cmd));
    doc.type("A\n");
    const first = saveEdit();
    await tick();
    doc.type("B\n");
    const second = saveEdit();
    expect(saves()).toHaveLength(1);
    release();
    await Promise.all([first, second]);
    expect(saves().map((c) => [c.text, c.version])).toEqual([["A\n", "v1"], ["B\n", "v1+"]]);
    expect(session()!.dirty).toBe(false);
  });

  it("asks for the running turn's changes again after a save", async () => {
    const refreshLive = vi.fn(async () => undefined);
    useStore.setState((s) => ({ refreshLive, state: { ...s.state, gate: { ...s.state.gate, phase: "running" } } as ReviewState }));
    doc.type("A\n");
    await saveEdit();
    expect(refreshLive).toHaveBeenCalledOnce();
    useStore.setState((s) => ({ state: { ...s.state, gate: { ...s.state.gate, phase: "idle" } } as ReviewState }));
  });

  it("never saves into another project", async () => {
    doc.type("A\n");
    useStore.setState((s) => ({ state: { ...s.state, project: { ...s.state.project!, root: "/work/other" } } as ReviewState }));
    expect(await saveEdit()).toBe(false);
    expect(saves()).toHaveLength(0);
    expect(edit.elsewhere(session()!, "/work/other")?.kind).toBe("failed");
    useStore.setState((s) => ({ state: { ...s.state, project: { ...s.state.project!, root: "/work/acme" } } as ReviewState }));
  });
});

describe("the file changed on disk", () => {
  beforeEach(() => {
    doc.type("mine\n");
    Object.assign(disk, { version: "v2", text: "theirs\n" });
  });

  it("keeps the question when the version on disk is too large to open", async () => {
    await saveEdit();
    const { problem } = session()!;
    answer = () => ({ ok: true, reply: { type: "project_file", path: "a.ts", lines: [], isBinary: false, truncated: true, size: 3e6, edit: { blocked: "too_large" } } });
    await edit.toggleCompare();
    await reloadEdit();
    expect(useFileEdit.getState().compare).toBeNull();
    expect(session()!.problem).toEqual(problem);
    expect(edit.editText()).toBe("mine\n");
  });

  it("writes nothing and keeps the text; Overwrite names the version that was told", async () => {
    expect(await saveEdit()).toBe(false);
    expect(disk.text).toBe("theirs\n");
    expect(session()).toMatchObject({ dirty: true, version: "v1", problem: { kind: "disk", version: "v2", refused: true } });
    Object.assign(disk, { version: "v3" }); // once more since
    expect(await saveEdit("v2")).toBe(false);
    expect(session()!.problem).toEqual({ kind: "disk", version: "v3", refused: true, again: true });
    expect(await saveEdit("v3")).toBe(true);
    expect(disk.text).toBe("mine\n");
    expect(session()).toMatchObject({ dirty: false, problem: null });
  });

  it("Reload takes the text on disk as a step undo brings back", async () => {
    await reloadEdit();
    expect(edit.editText()).toBe("theirs\n");
    expect(session()).toMatchObject({ dirty: false, version: "v2", problem: null });
    doc.undo();
    expect(edit.editText()).toBe("mine\n");
    expect(session()!.dirty).toBe(true);
  });

  it("is told before a save runs into it, the text untouched", async () => {
    await lookAtDisk();
    expect(session()!.problem).toEqual({ kind: "disk", version: "v2", refused: false, again: false });
    expect(edit.editText()).toBe("mine\n");
  });

  describe("and once more while the user decides", () => {
    const compare = () => useFileEdit.getState().compare;
    const third = () => Object.assign(disk, { version: "v3", text: "theirs again\n" });

    it("a look says so and closes the comparison, which shows what is no longer there", async () => {
      await saveEdit();
      await edit.toggleCompare();
      expect(compare()).toEqual({ version: "v2", text: "theirs\n" });
      await lookAtDisk();
      expect([compare()?.version, session()!.problem]).toEqual(["v2", { kind: "disk", version: "v2", refused: true, again: false }]);
      third();
      await lookAtDisk();
      expect(compare()).toBeNull();
      expect(session()!.problem).toEqual({ kind: "disk", version: "v3", refused: true, again: true });
      await edit.toggleCompare();
      expect(compare()).toEqual({ version: "v3", text: "theirs again\n" });
      expect(session()!.problem).toEqual({ kind: "disk", version: "v3", refused: true, again: false });
    });

    it("Overwrite of the version that was shown writes nothing then, and says the same", async () => {
      await saveEdit();
      await edit.toggleCompare();
      third();
      expect(await saveEdit("v2")).toBe(false);
      expect(disk.text).toBe("theirs again\n");
      expect([compare(), session()!.problem]).toEqual([null, { kind: "disk", version: "v3", refused: true, again: true }]);
    });

    it("is told without the comparison too, until it was looked at", async () => {
      await lookAtDisk();
      third();
      await lookAtDisk();
      expect(session()!.problem).toEqual({ kind: "disk", version: "v3", refused: false, again: true });
      await lookAtDisk();
      expect(session()!.problem).toMatchObject({ again: true });
    });

    it("the comparison goes with its notice when the disk is back at what was opened", async () => {
      await saveEdit();
      await edit.toggleCompare();
      Object.assign(disk, { version: "v1", text: "one\ntwo\n" });
      await lookAtDisk();
      expect([compare(), session()!.problem]).toEqual([null, null]);
    });
  });

  it("a look that a save overtook says nothing", async () => {
    Object.assign(disk, { version: "v1" });
    const plain = answer;
    let release!: () => void;
    answer = (cmd) => (cmd.type === "project_file" ? new Promise<Answer>((r) => (release = () => r({ ok: true, reply: { edit: { version: "v1" } } }))) : plain(cmd));
    const look = lookAtDisk();
    await tick();
    await saveEdit();
    release();
    await look;
    expect(session()).toMatchObject({ version: "v1+", problem: null });
  });
});

describe("leaving the editor (§83.7)", () => {
  it("goes at once while nothing is unsaved", () => {
    const go = vi.fn();
    afterEdit(go);
    expect(go).toHaveBeenCalledOnce();
    expect(session()).toBeNull();
    expect(doc.disposed).toBe(true);
  });

  it("asks while something is: Cancel keeps the text, Discard goes on, Save saves first", async () => {
    doc.type("mine\n");
    const go = vi.fn();
    expect(heldByEdit(go)).toBe(true);
    useFileEdit.getState().asking!.answer("cancel");
    await tick();
    expect([go.mock.calls.length, session()!.dirty, useFileEdit.getState().asking]).toEqual([0, true, null]);
    heldByEdit(go);
    useFileEdit.getState().asking!.answer("save");
    await tick();
    expect(go).toHaveBeenCalledOnce();
    expect(disk.text).toBe("mine\n");
    expect(session()).toBeNull();
  });

  it("tells main that a save went out because of the question: what asked may be about to delete the folder", async () => {
    doc.type("mine\n");
    const saved = leave();
    await tick();
    useFileEdit.getState().asking!.answer("save");
    expect(await saved).toBe("saved");
    beginEdit({ path: "a.ts", line: 1, origin: "review" });
    await tick();
    doc.type("mine 2\n");
    const dropped = leave();
    await tick();
    useFileEdit.getState().asking!.answer("discard");
    expect(await dropped).toBe(true);
  });

  it("stays when the save is refused", async () => {
    doc.type("mine\n");
    disk.version = "v2";
    const left = leaveEdit();
    await tick();
    useFileEdit.getState().asking!.answer("save");
    expect(await left).toBe(false);
    expect(session()).toMatchObject({ dirty: true, problem: { refused: true } });
  });

  it("a newer question takes the older one's place", async () => {
    doc.type("mine\n");
    const [a, b] = [vi.fn(), vi.fn()];
    heldByEdit(a);
    heldByEdit(b);
    await tick();
    expect(useFileEdit.getState().asking).not.toBeNull();
    useFileEdit.getState().asking!.answer("discard");
    await tick();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([0, 1]);
  });

  it("keeps the text for a window that may still stay open", async () => {
    doc.type("mine\n");
    const left = leave(true);
    await tick();
    useFileEdit.getState().asking!.answer("discard");
    expect(await left).toBe(true);
    expect(session()!.dirty).toBe(true);
  });

  // `save_file` waits on the engine's main lane: a commit's or a push's hook can hold it without a limit.
  describe("while a save waits in the engine", () => {
    const asking = () => useFileEdit.getState().asking;
    let waiting: (() => void)[];
    const letOneThrough = async () => {
      waiting.shift()?.();
      await tick();
    };
    beforeEach(() => {
      waiting = [];
      const plain = answer;
      answer = (cmd) => (cmd.type === "save_file" ? new Promise<Answer>((r) => waiting.push(() => r(plain(cmd) as Answer))) : plain(cmd));
      doc.type("mine\n");
    });
    afterEach(async () => {
      while (waiting.length) await letOneThrough();
    });

    it("says so at once, and Cancel keeps the window with the save still on its way", async () => {
      void saveEdit();
      const left = leave(true);
      await tick();
      expect(asking()).toMatchObject({ saving: true });
      asking()!.answer("cancel");
      expect(await left).toBe(false);
      expect([asking(), session()!.saving]).toEqual([null, true]);
      await letOneThrough();
      expect(session()).toMatchObject({ saving: false, dirty: false, version: "v1+" });
    });

    it("goes on by itself when the save is done", async () => {
      void saveEdit();
      const go = vi.fn();
      heldByEdit(go);
      await tick();
      expect([go.mock.calls.length, asking()?.saving]).toEqual([0, true]);
      await letOneThrough();
      expect([go.mock.calls.length, session(), asking()]).toEqual([1, null, null]);
    });

    it("asks about what was typed since once the save is done", async () => {
      void saveEdit();
      doc.type("mine 2\n");
      const left = leave();
      await tick();
      expect(asking()).toMatchObject({ saving: true });
      await letOneThrough();
      expect(asking()).toMatchObject({ saving: false });
      asking()!.answer("cancel");
      expect(await left).toBe(false);
      expect(edit.editText()).toBe("mine 2\n");
    });

    it("Save chosen in the question: Cancel and Discard still answer", async () => {
      const first = leave(true);
      await tick();
      asking()!.answer("save");
      await tick();
      expect(asking()).toMatchObject({ saving: true });
      asking()!.answer("cancel");
      await tick();
      expect(asking()).toBeNull();
      expect(await first).toBe(false);
      const second = leave(true);
      await tick();
      asking()!.answer("discard");
      expect(await second).toBe("saved");
      expect(saves()).toHaveLength(1);
    });

    it("not waited for: what asked still learns that the text may be written, so a folder about to be deleted stays — once", async () => {
      void saveEdit();
      const left = leave();
      await tick();
      asking()!.answer("discard");
      expect(await left).toBe("saved");
      expect(session()).toBeNull();
      expect(await leave()).toBe(true);
    });

    it("a file opened without waiting has saves of its own, and the late one does not touch it", async () => {
      void saveEdit();
      heldByEdit(() => beginEdit({ path: "b.ts", line: 1, origin: "review" }));
      await tick();
      expect(asking()).not.toBeNull();
      asking()!.answer("discard");
      await tick();
      expect(session()).toMatchObject({ path: "b.ts", saving: false, dirty: false });
      doc.type("b\n");
      void saveEdit();
      await tick();
      expect(saves().map((c) => c.path)).toEqual(["a.ts", "b.ts"]);
      await letOneThrough();
      expect(session()).toMatchObject({ path: "b.ts", saving: true, dirty: true, version: "v1", saved: 0 });
      // One more asked for while b.ts' own save runs waits for that one.
      void saveEdit();
      expect(saves()).toHaveLength(2);
    });

    it("a save the user did not wait for says so when it is refused, with the file's name — and nothing when it went through", async () => {
      useToast.setState({ text: null });
      void saveEdit();
      heldByEdit(() => undefined);
      asking()!.answer("discard");
      await tick();
      await letOneThrough();
      expect([session(), disk.text, useToast.getState().text]).toEqual([null, "mine\n", null]);

      beginEdit({ path: "a.ts", line: 1, origin: "review" });
      await tick();
      doc.type("mine 2\n");
      void saveEdit();
      heldByEdit(() => undefined);
      asking()!.answer("discard");
      await tick();
      disk.version = "v9";
      await letOneThrough();
      expect(useToast.getState().text).toMatch(/a\.ts/);
      expect(disk.text).toBe("mine\n");
    });

    it("main keeps hearing of unsaved text while the save runs, also when undo went back to the text on disk", () => {
      const told: (string | null)[] = [];
      const stop = edit.reportUnsaved((name) => told.push(name));
      void saveEdit();
      doc.undo();
      stop();
      expect(told).toEqual([]);
    });
  });

  it("main hears again of text typed after a Discard whose window is still open", async () => {
    const told: (string | null)[] = [];
    const stop = edit.reportUnsaved((name) => told.push(name));
    doc.type("mine\n");
    const left = leave(true);
    await tick();
    useFileEdit.getState().asking!.answer("discard");
    await left;
    expect(told).toEqual(["a.ts"]);
    doc.type("mine 2\n");
    doc.type("mine 3\n");
    expect(told).toEqual(["a.ts", "a.ts"]);
    stop();
  });

  it("holds another file, a past round, the PRs tab and a project switch", async () => {
    doc.type("mine\n");
    const s = useStore.getState();
    const held = async (act: () => unknown) => {
      void act();
      await tick();
      const asked = useFileEdit.getState().asking !== null;
      useFileEdit.getState().asking?.answer("cancel");
      await tick();
      return asked && session()?.dirty === true;
    };
    expect(await held(() => s.revealFile("b.ts"))).toBe(true);
    expect(await held(() => s.selectPending(1))).toBe(true);
    expect(await held(() => s.openHistoryDiff({ id: "r1" } as never, "a.ts"))).toBe(true);
    expect(await held(() => s.openLiveDiff("b.ts"))).toBe(true);
    expect(await held(() => s.setTab("prs"))).toBe(true);
    expect(await held(() => s.switchProject("/work/other"))).toBe(true);
    expect(await held(() => s.openProject("/work/other"))).toBe(true);
    expect(await held(() => s.closeProject())).toBe(true);
    expect(await held(() => useNav.getState().openTarget({ path: "b.ts", line: 3, column: 1 }, null))).toBe(true);
    expect(useStore.getState()).toMatchObject({ selectedPath: "a.ts", tab: "changes", historyView: null });
    expect(sent.some((c) => c.type === "switch_project" || c.type === "open_project" || c.type === "close_project")).toBe(false);
  });

  it("a selection that changes by itself leaves the editor, and a link into the file moves the caret", () => {
    doc.type("mine\n");
    useStore.getState().selectFile("b.ts");
    expect(session()!.dirty).toBe(true);
    useNav.getState().openTarget({ path: "a.ts", line: 1, column: 1 }, null);
    expect([session()!.line, useFileEdit.getState().asking]).toEqual([1, null]);
  });

  it("Done goes back to the review's diff near the caret's line", async () => {
    edit.setEditCaret(2);
    await doneEdit();
    expect(session()).toBeNull();
    expect(useNav.getState().reveal).toMatchObject({ path: "a.ts", line: 2, mode: "near" });
  });
});

describe("an Edit still loading when the project is switched", () => {
  // The same path in a worktree of the same repository can have the same bytes: the version would not tell them apart.
  let load: () => Promise<void>;
  beforeEach(async () => {
    await leave();
    const plain = answer;
    let reply!: () => void;
    answer = (cmd) => (cmd.type === "project_file" ? new Promise<Answer>((r) => (reply = () => r(plain(cmd) as Answer))) : plain(cmd));
    load = async () => {
      reply();
      await tick();
    };
  });
  afterEach(() => useStore.setState({ openingPath: null }));

  it("does not open after it", async () => {
    beginEdit({ path: "a.ts", line: 1, origin: "review" });
    await tick();
    expect(await leaveEdit()).toBe(true); // every switch asks this first; the page still shows the old project
    await load();
    expect(session()).toBeNull();
  });

  it("nor when it was pressed while the other project opens", async () => {
    useStore.setState({ openingPath: "/work/other" });
    beginEdit({ path: "a.ts", line: 1, origin: "review" });
    await tick();
    await load();
    expect(session()).toBeNull();
  });
});

describe("no project is open under the editor (an Edit while the project was closing)", () => {
  const project = (root: string | null) => useStore.setState((s) => ({ state: { ...s.state, project: root === null ? null : { path: root, root, name: "acme", branch: "main" } } as unknown as ReviewState }));
  beforeEach(() => {
    doc.type("mine\n");
    project(null);
  });
  afterEach(() => project("/work/acme"));

  it("opening it again — as a subfolder, through a link — leaves the text there, and it can be saved", async () => {
    await useStore.getState().openProject("/links/acme/src");
    expect(useFileEdit.getState().asking).toBeNull();
    expect(sent.some((c) => c.type === "open_project")).toBe(true);
    expect([session()!.dirty, edit.editText()]).toEqual([true, "mine\n"]);
    project("/work/acme"); // the engine's own name of the folder, as before
    expect(await saveEdit()).toBe(true);
    expect(disk.text).toBe("mine\n");
  });

  it("another project leaves it there too, says where it belongs, and saves nothing into it", async () => {
    await useStore.getState().openProject("/work/other");
    project("/work/other");
    expect(edit.elsewhere(session()!, "/work/other")).toMatchObject({ kind: "failed", message: expect.stringContaining("acme") });
    expect(edit.elsewhere(session()!, "/work/acme")).toBeNull();
    expect(await saveEdit()).toBe(false);
    expect(saves()).toEqual([]);
  });

  it("a file with nothing unsaved goes", async () => {
    doc.undo();
    await useStore.getState().openProject("/work/other");
    expect(session()).toBeNull();
  });
});

describe("a save waits and undo goes back to the saved text (§83.7)", () => {
  it("closing still asks: the undone text may be written — and once it is, about the text that is not", async () => {
    const plain = answer;
    let release!: () => void;
    answer = (cmd) => (cmd.type === "save_file" ? new Promise<Answer>((r) => (release = () => r(plain(cmd) as Answer))) : plain(cmd));
    doc.type("mine\n");
    void saveEdit();
    doc.undo();
    expect(session()).toMatchObject({ dirty: false, saving: true });
    const left = leave(true);
    await tick();
    expect(useFileEdit.getState().asking).toMatchObject({ saving: true });
    release();
    await tick();
    expect(useFileEdit.getState().asking).toMatchObject({ saving: false });
    expect([disk.text, edit.editText(), session()!.dirty]).toEqual(["mine\n", "one\ntwo\n", true]);
    useFileEdit.getState().asking!.answer("cancel");
    expect(await left).toBe(false);
    answer = plain;
  });
});

describe("one file under two names (§83.2)", () => {
  // The disk's name and git's: macOS keeps a decomposed Korean name git has composed; macOS and Windows ignore case.
  const DISK = { "src/\u1106\u1166\u1106\u1169.ts": "src/메모.ts", "src/Readme.ts": "src/README.ts" };
  const openAs = async (path: string, diskName: string, gitName: string) => {
    await leave();
    const before = answer;
    answer = async (cmd) => {
      const same = (p: string) => p.normalize("NFC").toLowerCase() === gitName.toLowerCase();
      if (cmd.type === "project_file" && !same(cmd.path)) return { ok: true, reply: { type: "project_file", path: cmd.path, lines: [], isBinary: false, truncated: false, size: 1, edit: { version: "o1", text: "other\n" } } };
      const r = (await before(cmd)) as { ok: true; reply: object };
      if (!r.ok) return r;
      if (cmd.type === "project_file") return { ok: true, reply: { ...r.reply, path: diskName } };
      if (cmd.type === "save_file") return { ok: true, reply: { ...r.reply, path: gitName } };
      return r;
    };
    beginEdit({ path, line: 1, origin: "file" });
    await tick();
    expect(session()!.path).toBe(path);
  };

  for (const [diskName, gitName] of Object.entries(DISK)) {
    it(`goes on with the reply's path, and the other spelling is the same editor: ${gitName}`, async () => {
      await openAs(diskName, diskName, gitName);
      doc.type("mine\n");
      const id = session()!.id;
      // Before any save: git's name (the review's list), from a link and from Edit.
      useNav.getState().openTarget({ path: gitName, line: 2, column: 1 }, null);
      await tick();
      expect([session()!.id, session()!.line, useFileEdit.getState().asking]).toEqual([id, 2, null]);
      beginEdit({ path: gitName, line: 1, origin: "review" });
      await tick();
      expect([session()!.id, session()!.line, session()!.dirty, useFileEdit.getState().asking]).toEqual([id, 1, true, null]);

      expect(await saveEdit()).toBe(true);
      expect(session()).toMatchObject({ id, path: gitName, dirty: false });
      doc.type("mine 2\n");
      await saveEdit();
      expect(saves().map((c) => [c.path, c.text])).toEqual([[diskName, "mine\n"], [gitName, "mine 2\n"]]);
      // and the disk's name after it
      useNav.getState().openTarget({ path: diskName, line: 2, column: 1 }, null);
      expect([session()!.id, session()!.line]).toEqual([id, 2]);
    });
  }

  it("two files whose names differ only in case stay two (a file system that tells them apart)", async () => {
    await openAs("src/README.ts", "src/README.ts", "src/README.ts");
    const before = answer;
    answer = (cmd) => (cmd.type === "project_file" && cmd.path === "src/readme.ts" ? { ok: true, reply: { type: "project_file", path: "src/readme.ts", lines: [], isBinary: false, truncated: false, size: 1, edit: { version: "o1", text: "other\n" } } } : before(cmd));
    doc.type("mine\n");
    beginEdit({ path: "src/readme.ts", line: 1, origin: "file" });
    await tick();
    expect(session()!.path).toBe("src/README.ts");
    useFileEdit.getState().asking!.answer("discard");
    await tick();
    await tick();
    expect(session()).toMatchObject({ path: "src/readme.ts", dirty: false });
    expect(edit.editText()).toBe("other\n");
  });
});

describe("what keeps the text", () => {
  it("an engine that stopped answers the save: the text stays, and the same save can be sent again", async () => {
    const before = answer;
    answer = () => ({ ok: false, error: "engine_disposed", code: "engine_disposed" });
    doc.type("mine\n");
    expect(await saveEdit()).toBe(false);
    expect(session()).toMatchObject({ dirty: true, saving: false, version: "v1", problem: { kind: "failed" } });
    expect(edit.editText()).toBe("mine\n");
    answer = before;
    expect(await saveEdit()).toBe(true);
    expect(session()).toMatchObject({ dirty: false, problem: null });
  });

  it("the PRs tab asks about unsaved text only: a saved file stays open behind it, its undo history with it", async () => {
    doc.type("mine\n");
    await saveEdit();
    const { id } = session()!;
    useStore.getState().setTab("prs");
    expect(useStore.getState().tab).toBe("prs");
    useStore.getState().setTab("changes");
    expect([session()?.id, doc.disposed]).toEqual([id, false]);
    doc.undo();
    expect([edit.editText(), session()!.dirty]).toEqual(["one\ntwo\n", true]);
  });
});

describe("a save without an answer (§83.2): the engine stopped, and the text may be on disk or not", () => {
  let plain: typeof answer;
  /** The save reaches the disk (`written`) or not; its answer never comes, and no engine is there until `back()`. */
  const lose = async (written: boolean) => {
    plain = answer;
    answer = (cmd) => {
      if (cmd.type === "save_file" && written) plain(cmd);
      return { ok: false, error: "engine disposed (c7)" };
    };
    expect(await saveEdit()).toBe(false);
  };
  const back = () => (answer = plain);
  beforeEach(() => doc.type("mine\r\nand more\n"));

  it("stays unsaved text, is not sent again by itself, and main still asks before the window goes", async () => {
    const told: (string | null)[] = [];
    const stop = edit.reportUnsaved((name) => told.push(name));
    await lose(true);
    expect(session()).toMatchObject({ dirty: true, saving: false, version: "v1", problem: { kind: "unknown" } });
    await lookAtDisk(); // no engine yet
    expect(session()!.problem).toEqual({ kind: "unknown" });
    doc.undo();
    expect(session()!.dirty).toBe(true); // the disk may hold what was sent
    expect(told).toEqual([]);
    stop();
    expect(saves()).toHaveLength(1);
    back();
    await lookAtDisk();
  });

  it("was saved when the disk has the text that was sent, line endings aside: it goes on with the new version", async () => {
    await lose(true);
    back();
    disk.text = "mine\nand more\n";
    sent.length = 0;
    await lookAtDisk();
    expect(sent).toEqual([{ type: "project_file", path: "a.ts", text: true }]);
    expect(session()).toMatchObject({ dirty: false, version: "v1+", saved: 1, problem: null });
    doc.type("later\n");
    expect(await saveEdit()).toBe(true);
    expect(saves().at(-1)).toMatchObject({ version: "v1+", text: "later\n" });
  });

  it("“Check the file” says when the file cannot be read, and the text stays; once it can, it says nothing", async () => {
    await lose(true);
    useToast.setState({ text: null });
    await edit.checkSave();
    expect(useToast.getState().text).toBeTruthy();
    expect(edit.editText()).toBe("mine\r\nand more\n");
    expect(session()).toMatchObject({ dirty: true, problem: { kind: "unknown" } });
    useToast.setState({ text: null });
    back();
    await edit.checkSave();
    expect([useToast.getState().text, session()!.problem]).toEqual([null, null]);
  });

  it("keeps what was typed since as unsaved", async () => {
    await lose(true);
    doc.type("later\n");
    back();
    await lookAtDisk();
    expect(session()).toMatchObject({ dirty: true, version: "v1+", problem: null });
  });

  it("was not written when the disk has the version it went with; the user can save again", async () => {
    await lose(false);
    back();
    await lookAtDisk();
    expect(session()).toMatchObject({ dirty: true, version: "v1", problem: { kind: "failed" } });
    expect(saves()).toHaveLength(1);
    expect(await saveEdit()).toBe(true);
    expect(session()).toMatchObject({ dirty: false, problem: null });
  });

  it("is told as a change on disk when it is neither", async () => {
    await lose(false);
    back();
    Object.assign(disk, { version: "v9", text: "theirs\n" });
    await lookAtDisk();
    expect(session()).toMatchObject({ dirty: true, problem: { kind: "disk", version: "v9", refused: true } });
    expect(edit.editText()).toBe("mine\r\nand more\n");
  });

  it("a Save before that looks first, and sends nothing while no engine answers", async () => {
    await lose(true);
    expect(await saveEdit()).toBe(false);
    expect(saves()).toHaveLength(1);
    back();
    expect(await saveEdit()).toBe(true);
    expect(saves()).toHaveLength(1);
    expect(session()).toMatchObject({ dirty: false, version: "v1+" });
  });
});
