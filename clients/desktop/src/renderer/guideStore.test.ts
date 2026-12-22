// §79.7 the guide's client state: the detail cache from `guide` events and `file_diff.guide` (through the store), the two
// commands and their refusals in words, "diff에 해설 보이기" and the cards taken off the diff.
import { describe, expect, it } from "vitest";
import type { ChangedFileState, EngineCommand, GateState, GuideFile, GuideRun, ReviewState } from "@reviewgate/engine";
import { applyGuideEvent, cancelGuide, startGuide, useGuide } from "./guideStore";
import { useToast } from "./toast";

const guideRun: GuideRun = { guideId: "gd-0000000a", status: "running", trigger: "user", paths: ["a.py"], endTree: "B1", startedAt: "2026-12-07T00:00:00Z" };
const guideFile = (path: string, guideId = "gd-0000000a"): GuideFile => ({ path, blob: "b1", level: "check", summary: "s", blockCount: 1, riskCount: 0, syntaxCount: 0, guideId, blocks: [{ start: 1, end: 2, level: "check", does: "d" }] });

type Detailed = { ok: true; reply: unknown } | { ok: false; error: string; code?: string };
const bridge = (answer: (cmd: EngineCommand) => Detailed, sent: EngineCommand[] = []) => ({
  request: async () => ({}) as never,
  requestDetailed: async (cmd: EngineCommand) => {
    sent.push(cmd);
    return answer(cmd) as never;
  },
});

describe("the guide's store (§79.7)", () => {
  it("a guide event puts its file into the detail cache; other events are not its", () => {
    expect(applyGuideEvent({ type: "guide", run: guideRun })).toBe(true);
    expect(useGuide.getState().files["a.py"]).toBeUndefined();
    expect(applyGuideEvent({ type: "guide", run: guideRun, file: guideFile("a.py") })).toBe(true);
    expect(useGuide.getState().files["a.py"]?.guideId).toBe("gd-0000000a");
    expect(applyGuideEvent({ type: "result", ok: true } as never)).toBe(false);
  });

  it("starts and stops the guide; a refusal comes back in words and as a toast", async () => {
    const sent: EngineCommand[] = [];
    expect(await startGuide({}, bridge(() => ({ ok: true, reply: { type: "guide", run: guideRun } }), sent))).toBeNull();
    expect(await startGuide({ paths: ["a.py"] }, bridge(() => ({ ok: true, reply: { type: "guide", run: guideRun } }), sent))).toBeNull();
    expect(await cancelGuide("gd-0000000a", bridge(() => ({ ok: true, reply: { type: "result", ok: true } }), sent))).toBeNull();
    expect(sent).toEqual([{ type: "guide_start" }, { type: "guide_start", paths: ["a.py"] }, { type: "guide_cancel", guideId: "gd-0000000a" }]);
    // In flight: the guide counts as busy; a second click sends nothing (and says nothing); off again once it answered.
    let answer: (r: Detailed) => void = () => {};
    const slow = { ...bridge(() => ({ ok: true, reply: {} })), requestDetailed: (cmd: EngineCommand) => (sent.push(cmd), new Promise<never>((r) => (answer = r as never))) };
    const first = startGuide({}, slow);
    expect(useGuide.getState().starting).toBe(true);
    expect(await startGuide({}, slow)).toBeNull();
    answer({ ok: true, reply: { type: "guide", run: guideRun } });
    expect(await first).toBeNull();
    expect(useGuide.getState().starting).toBe(false);
    expect(sent.filter((c) => c.type === "guide_start")).toHaveLength(3);
    expect(await startGuide({}, bridge(() => ({ ok: false, error: "guide_running", code: "guide_running" })))).toBe("The guide is being written");
    expect(useToast.getState().text).toBe("The guide is being written");
    expect(await startGuide({}, bridge(() => ({ ok: false, error: "guide_nothing" })))).toBe("Every file has a guide");
    expect(await startGuide({}, bridge(() => ({ ok: false, error: "unknown_command: guide_start" })))).toBe("Update ReviewGate to write a guide");
    // The side queries stopped as it started (a chat switch): words, not the wire's code.
    expect(await startGuide({}, bridge(() => ({ ok: false, error: "interrupted", code: "interrupted" })))).toBe("The project or chat changed as it started, so it stopped");
    // A stop of a run that ended (or was replaced) meanwhile is no refusal: nothing to say.
    const before = useToast.getState().seq;
    expect(await cancelGuide("gd-0000000a", bridge(() => ({ ok: false, error: "not_running", code: "not_running" })))).toBeNull();
    expect(await cancelGuide("gd-0000000a", bridge(() => ({ ok: false, error: "unknown_guide:gd-0000000a", code: "unknown_guide" })))).toBeNull();
    expect(useToast.getState().seq).toBe(before);
  });

  it("remembers 'show the guide in the diff' and the cards taken off the diff", () => {
    expect(useGuide.getState().showInDiff).toBe(true);
    useGuide.getState().setShowInDiff(false);
    expect(useGuide.getState().showInDiff).toBe(false);
    useGuide.getState().setShowInDiff(true);
    useGuide.getState().hideCard("t1");
    expect(useGuide.getState().hiddenCards).toEqual({ t1: true });
  });
});

describe("the guide through the store (§79.7)", () => {
  const sent: EngineCommand[] = [];
  let answer: (cmd: EngineCommand) => Detailed = () => ({ ok: true, reply: { type: "result", ok: true } });
  async function loadStore() {
    (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
    (globalThis as unknown as { window: unknown }).window = {
      matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
      rg: {
        send: (c: EngineCommand) => sent.push(c),
        request: async () => ({}),
        requestDetailed: async (c: EngineCommand) => {
          sent.push(c);
          return answer(c);
        },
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
  const flush = async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const gate = (p: Partial<GateState>): GateState =>
    ({ phase: "reviewing", canSend: true, canRequestChanges: false, blockedReason: null, collectError: null, pendingCount: 1, changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: "A", turnEndTree: "B1", reviewEndTree: "B1", lastReviewSummary: null, changedOutside: [], ignoredTouched: [], filteredByPattern: [], restored: false, reviewSummary: { files: 1, added: 1, deleted: 0 }, externalPendingCount: 0, ...p }) as GateState;
  const file: ChangedFileState = { path: "b.py", oldPath: null, status: "M", added: 1, deleted: 0, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool", blob: "b1" } as ChangedFileState;

  it("a guide event from the engine and a file_diff's guide fill the cache", async () => {
    const useStore = await loadStore();
    useStore.getState().handleEvent({ type: "guide", run: guideRun, file: guideFile("c.py", "gd-0000000c") });
    expect(useGuide.getState().files["c.py"]?.guideId).toBe("gd-0000000c");

    answer = (cmd) =>
      cmd.type === "select_file"
        ? { ok: true, reply: { type: "file_diff", scope: "turn", path: cmd.path, diff: { oldPath: cmd.path, newPath: cmd.path, isBinary: false, hunks: [] }, truncated: false, endTree: "B1", guide: guideFile(cmd.path, "gd-0000000b") } }
        : { ok: true, reply: { type: "result", ok: true } };
    const s = useStore.getState().state;
    useStore.setState({ diffCache: {}, selectedPath: null, state: { ...s, seq: 9001, changedFiles: [file], gate: gate({}), project: { path: "/p", root: "/p", name: "p", branch: "main", remoteURL: null } } as ReviewState });
    useStore.getState().selectFile("b.py");
    await flush();
    expect(sent.some((c) => c.type === "select_file")).toBe(true);
    expect(useGuide.getState().files["b.py"]?.guideId).toBe("gd-0000000b");
  });
});
