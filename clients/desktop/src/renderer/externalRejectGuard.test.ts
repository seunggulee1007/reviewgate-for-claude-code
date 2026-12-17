import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChangedFileState, EngineCommand, GateState, ReviewState } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import { planRejectAll } from "./reviewGate";

// wave2 check-clients — §31.2 / handoff M3 as on the Mac (77f055a): "앱 밖 변경도 되돌리기" reverts exactly the outside
// changes its second confirm listed. When a newer snapshot changed that list while the confirm was open (another IDE save,
// a pull), nothing is reverted
// and the banner says to check again. The same for one outside file that is no longer an outside change.

type Reply = { ok: true; reply: unknown } | { ok: false; error: string; code?: string; paths?: string[] };
const sent: EngineCommand[] = [];
const OK: Reply = { ok: true, reply: { type: "result", ok: true } };
let respond: (cmd: EngineCommand) => Reply = () => OK;

async function loadStore() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: (c: EngineCommand) => sent.push(c),
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => {
        sent.push(c);
        return respond(c);
      },
      getSettings: async () => ({ appearance: "system", budgetMaxFiles: 10, budgetMaxLines: 400 }),
      setUI: async () => undefined,
      notify: async () => true,
      onEvent: () => () => undefined,
      platform: "darwin",
    },
  };
  return (await import("./store")).useStore;
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

const file = (path: string, p: Partial<ChangedFileState> = {}): ChangedFileState => ({
  path,
  oldPath: null,
  status: "M",
  added: 1,
  deleted: 0,
  isBinary: false,
  tools: ["Edit"],
  toolUseIds: ["toolu_" + path],
  state: "pending",
  noteCount: 0,
  origin: "tool",
  ...p,
});
const ext = (path: string, p: Partial<ChangedFileState> = {}) => file(path, { tools: [], toolUseIds: [], origin: "external", ...p });

const rejects = () => sent.filter((c) => c.type.startsWith("reject"));
const CHANGED = "그사이 파일 목록이 바뀌어 아무것도 되돌리지 않았어요 — 목록을 다시 확인해 주세요";

describe("reverting outside changes needs the list the user confirmed", () => {
  let useStore: Awaited<ReturnType<typeof loadStore>>;
  let seq = 100;
  const snapshot = (files: ChangedFileState[]) => {
    const s = useStore.getState().state;
    const pending = files.filter((f) => f.state === "pending");
    useStore.getState().handleEvent({
      type: "state",
      state: {
        ...s,
        seq: ++seq,
        project: { path: "/p", root: "/p", name: "p" } as never,
        changedFiles: files,
        gate: { ...s.gate, phase: "reviewing", canSend: true, blockedReason: null, pendingCount: pending.length, externalPendingCount: pending.filter((f) => f.origin === "external").length } as GateState,
      } as ReviewState,
    });
  };

  beforeAll(async () => {
    initI18n("ko", "darwin");
    useStore = await loadStore();
  });
  afterAll(() => initI18n("en", "darwin"));
  beforeEach(() => {
    sent.length = 0;
    useStore.setState({ dialog: null, errorBanner: null });
    respond = () => OK;
  });

  it("Reject all: a new outside change while the confirm was open → nothing is reverted, the banner says why", async () => {
    snapshot([file("a.ts"), ext("ide/Mine.java")]);
    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    expect(useStore.getState().dialog).toEqual({ kind: "rejectExternal", paths: ["ide/Mine.java"], all: true });
    snapshot([file("a.ts"), ext("ide/Mine.java"), ext("ide/Other.java")]);
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);
  });

  it("the same list → the files the two dialogs showed", async () => {
    snapshot([file("a.ts"), ext("ide/Mine.java")]);
    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    snapshot([file("a.ts", { added: 2 }), ext("ide/Mine.java")]);
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([{ type: "reject", paths: ["a.ts", "ide/Mine.java"] }]);
    expect(useStore.getState().errorBanner).toBeNull();
  });

  it("an uncaptured outside file (never revertible, not on the list) does not count as a change", async () => {
    snapshot([file("a.ts"), ext("ide/Mine.java"), ext("logs/big.bin", { uncaptured: true })]);
    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    expect(useStore.getState().dialog).toEqual({ kind: "rejectExternal", paths: ["ide/Mine.java"], all: true });
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([{ type: "reject", paths: ["a.ts", "ide/Mine.java"] }]);
    expect(useStore.getState().errorBanner).toBeNull();
  });

  it("one outside file that Claude has since edited (no longer outside) is not reverted", async () => {
    snapshot([ext("ide/Mine.java")]);
    useStore.getState().reject("ide/Mine.java");
    await flush();
    expect(useStore.getState().dialog).toEqual({ kind: "rejectExternal", paths: ["ide/Mine.java"], all: false });
    snapshot([file("ide/Mine.java")]);
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);
  });

  // §31.2: files credited to a command by time alone are named in the Reject all dialog; it keeps the plan it opened with.
  const mine = file("src/Mine.java", { tools: ["Bash"], origin: "bash" });
  const opened = () => planRejectAll(useStore.getState().state.changedFiles, false);

  it.each([
    ["the named file became one of Claude's", [file("a.ts"), file("src/Mine.java", { tools: ["Bash", "Edit"] })]],
    ["a file of Claude's the user never saw", [file("a.ts"), mine, file("b.ts")]],
    ["another file of a command", [file("a.ts"), mine, file("gen.ts", { tools: ["Skill"], origin: "skill" })]],
    ["the named file left the review", [file("a.ts")]],
  ])("Reject all with files of commands: %s → neither button reverts anything", async (_what, files) => {
    for (const keepCommandFiles of [true, false]) {
      useStore.setState({ errorBanner: null });
      snapshot([file("a.ts"), mine]);
      const shown = opened();
      snapshot(files);
      useStore.getState().rejectAll(false, { shown, keepCommandFiles });
      await flush();
      expect(rejects()).toEqual([]);
      expect(useStore.getState().errorBanner?.message).toBe(CHANGED);
    }
  });

  it("the first file of a command arrives while a dialog without any is open → nothing is reverted", async () => {
    snapshot([file("a.ts")]);
    const shown = opened();
    snapshot([file("a.ts"), mine]);
    useStore.getState().rejectAll(false, { shown });
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);
  });

  it("the same files, or only a change outside the app more → sent as before", async () => {
    snapshot([file("a.ts"), mine]);
    const shown = opened();
    snapshot([mine, file("a.ts"), ext("ide.txt")]);
    useStore.getState().rejectAll(false, { shown, keepCommandFiles: true });
    useStore.getState().rejectAll(false, { shown });
    await flush();
    expect(rejects()).toEqual([{ type: "reject", paths: ["a.ts"] }, { type: "reject", paths: ["src/Mine.java", "a.ts"] }]);
  });

  it("“앱 밖 변경도 되돌리기” counts the files of commands in its second confirm, and needs them as shown", async () => {
    const gen = file("gen.ts", { tools: ["Skill"], origin: "skill" });
    snapshot([file("a.ts"), mine, ext("ide.txt")]);
    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    expect(useStore.getState().dialog).toEqual({ kind: "rejectExternal", paths: ["ide.txt"], all: true, commandFiles: 1 });
    snapshot([file("a.ts"), mine, gen, ext("ide.txt")]);
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);

    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    expect(useStore.getState().dialog).toMatchObject({ commandFiles: 2 });
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([{ type: "reject", paths: ["a.ts", "src/Mine.java", "gen.ts", "ide.txt"] }]);
  });

  it("§19.1: the forced retry of the others sends the same paths — never reject_all", async () => {
    respond = (c) => (c.type === "reject" && !c.force ? { ok: false, error: "file_changed_since_review:a.ts", code: "file_changed_since_review", paths: ["a.ts"] } : OK);
    snapshot([file("a.ts"), file("b.ts"), mine]);
    useStore.getState().rejectAll(false, { shown: opened(), keepCommandFiles: true });
    await flush();
    expect(useStore.getState().dialog?.kind).toBe("forceReject");
    useStore.getState().answerForceReject(true);
    await flush();
    expect(rejects()).toEqual([{ type: "reject", paths: ["a.ts", "b.ts"] }, { type: "reject", paths: ["a.ts", "b.ts"], force: true }]);
  });

  // The whole "Reject all" too: a save of the user's that joined the review while the force confirm was open is never in the retry.
  it.each([
    ["Reject all", false, ["a.ts", "b.ts"]],
    ["“앱 밖 변경도 되돌리기”", true, ["a.ts", "b.ts", "ide.txt"]],
  ])("§19.1: the forced retry of %s after a newer snapshot sends the paths the dialog showed", async (_what, outside, paths) => {
    respond = (c) => (c.type.startsWith("reject") && !("force" in c) ? { ok: false, error: "file_changed_since_review:a.ts", code: "file_changed_since_review", paths: ["a.ts"] } : OK);
    const files = [file("a.ts"), file("b.ts"), ext("ide.txt")];
    snapshot(files);
    useStore.getState().rejectAll(outside, { shown: opened() });
    await flush();
    if (outside) useStore.getState().answerRejectExternal(true);
    await flush();
    expect(useStore.getState().dialog?.kind).toBe("forceReject");
    snapshot([...files, mine, ext("Other.java")]); // the turn ended meanwhile
    useStore.getState().answerForceReject(true);
    await flush();
    expect(rejects()).toEqual([{ type: "reject", paths }, { type: "reject", paths, force: true }]);
  });

  it("one file alone is still “from Reject all”: the dialog's title, the changed-list check and the count of commands", async () => {
    snapshot([ext("ide.txt")]);
    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    expect(useStore.getState().dialog).toEqual({ kind: "rejectExternal", paths: ["ide.txt"], all: true });
    snapshot([ext("ide.txt"), file("a.ts")]);
    useStore.getState().answerRejectExternal(true);
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);

    respond = () => ({ ok: false, error: "file_changed_since_review:a.ts", code: "file_changed_since_review", paths: ["a.ts"] });
    snapshot([file("a.ts")]);
    useStore.getState().rejectAll(false, { shown: opened() });
    await flush();
    expect(useStore.getState().dialog).toEqual({ kind: "forceReject", paths: ["a.ts"], all: true });
  });

  it("without files of commands too: a list that changed while the dialog was open reverts nothing", async () => {
    snapshot([file("a.ts")]);
    const shown = opened();
    snapshot([file("a.ts"), file("b.ts")]);
    useStore.getState().rejectAll(false, { shown });
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);
  });

  it("nothing from outside can be reverted (not captured): nothing goes out without the second confirm", async () => {
    snapshot([file("a.ts"), ext("big.bin", { uncaptured: true })]);
    useStore.getState().rejectAll(true, { shown: opened() });
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.code).toBe("not_captured");
    // The outside change left the review while the dialog was open.
    snapshot([file("a.ts"), ext("ide.txt")]);
    const shown = opened();
    snapshot([file("a.ts")]);
    useStore.getState().rejectAll(true, { shown });
    await flush();
    expect(rejects()).toEqual([]);
    expect(useStore.getState().errorBanner?.message).toBe(CHANGED);
  });
});
