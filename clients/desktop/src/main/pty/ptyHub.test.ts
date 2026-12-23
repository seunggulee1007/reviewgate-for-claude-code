import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineCommand, EngineEvent, ReviewState, TerminalSpecEvent } from "@reviewgate/engine";
import type { PtyExit, PtyOpenResult } from "../../shared/ipc.js";
import { BATCH_MAX, HIGH_WATER, KILL_GRACE_MS, LOW_WATER, MAX_BACKGROUND_CHATS, MAX_INPUT, PtyHub, RING_BYTES, type PtyHubDeps, type PtyProcess, type PtySpawnOptions } from "./ptyHub.js";
import type { Launch } from "./terminalLaunch.js";

class FakePty implements PtyProcess {
  static nextPid = 4000;
  readonly pid = FakePty.nextPid++;
  writes: string[] = [];
  resizes: [number, number][] = [];
  paused = false;
  kills = 0;
  /** A process that ignores the pseudoconsole closing (its tree has to be killed). */
  stubborn = false;
  private dataCb: ((d: string) => void) | null = null;
  private exitCb: ((e: { exitCode: number }) => void) | null = null;
  constructor(readonly file: string, readonly args: string | string[], readonly opts: PtySpawnOptions) {}
  onData(cb: (d: string) => void) {
    this.dataCb = cb;
    return { dispose: () => (this.dataCb = null) };
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCb = cb;
    return { dispose: () => (this.exitCb = null) };
  }
  write(d: string) {
    this.writes.push(d);
  }
  resize(c: number, r: number) {
    this.resizes.push([c, r]);
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  kill() {
    this.kills++;
    if (!this.stubborn) queueMicrotask(() => this.exit(1));
  }
  emit(d: string) {
    this.dataCb?.(d);
  }
  exit(code: number) {
    this.exitCb?.({ exitCode: code });
  }
}

const SID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";

/** §57.10: `terminals` are more terminal chats; `background` the ones the engine keeps in the background; `tabs` the open tabs. */
function state(o: { currentId?: string | null; kind?: "terminal" | undefined; project?: string | null; hooksSeen?: boolean; terminals?: string[]; background?: string[]; tabs?: string[]; session?: { sessionId: string; starting?: boolean; running: boolean } } = {}): ReviewState {
  const currentId = o.currentId === undefined ? SID : o.currentId;
  return {
    project: o.project === null ? null : { path: o.project ?? "/work/acme", root: o.project ?? "/work/acme" },
    session: {
      ...(o.session ? { sessionId: o.session.sessionId, starting: o.session.starting ?? false } : {}),
      terminal: { running: o.session?.running ?? false, hooksSeen: o.hooksSeen ?? false, promptId: null, waiting: null, interruptSuspected: false },
    },
    sessions: {
      currentId,
      list: [{ id: SID, kind: "kind" in o ? o.kind : "terminal" }, { id: OTHER }, ...(o.terminals ?? []).map((id) => ({ id, kind: "terminal" }))],
      ...(o.background ? { backgroundTerminals: o.background.map((chatId) => ({ chatId, running: true, hooksSeen: true, waiting: null })) } : {}),
      ...(o.tabs ? { openTabIds: o.tabs } : {}),
    },
  } as unknown as ReviewState;
}

class FakeEngine {
  state = state();
  commands: EngineCommand[] = [];
  requests: EngineCommand[] = [];
  specRefusal: { error: string; code: string } | null = null;
  private listeners = new Set<(ev: EngineEvent) => void>();
  on(l: (ev: EngineEvent) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  async handle(cmd: EngineCommand) {
    this.commands.push(cmd);
  }
  async request(cmd: EngineCommand): Promise<never> {
    this.requests.push(cmd);
    if (this.specRefusal) {
      const r = this.specRefusal;
      queueMicrotask(() => this.listeners.forEach((l) => l({ type: "result", ok: false, error: r.error, code: r.code } as EngineEvent)));
      await Promise.resolve();
      throw new Error(r.error);
    }
    const spec: TerminalSpecEvent = { type: "terminal_spec", sessionId: SID, argv: ["/usr/local/bin/claude", `--session-id=${SID}`], env: { RG_HOOK_TOKEN: "t".repeat(64) }, cwd: "/work/acme", resume: false };
    return spec as never;
  }
}

type Rig = { hub: PtyHub; engine: FakeEngine; ptys: FakePty[]; sent: unknown[][]; logs: string[]; ignore: boolean[]; killed: number[]; alive: Set<number>; order: string[] };

function rig(o: Partial<PtyHubDeps> = {}, ownerId = 7): Rig {
  const engine = new FakeEngine();
  const ptys: FakePty[] = [];
  const sent: unknown[][] = [];
  const logs: string[] = [];
  const ignore: boolean[] = [];
  const killed: number[] = [];
  const alive = new Set<number>();
  const order: string[] = [];
  const origHandle = engine.handle.bind(engine);
  engine.handle = async (cmd) => {
    order.push(cmd.type);
    return origHandle(cmd);
  };
  const origRequest = engine.request.bind(engine);
  engine.request = (cmd) => {
    order.push(cmd.type);
    return origRequest(cmd);
  };
  const launch = (file: string): Launch => ({ ok: true, file, args: ["--x"], env: { TERM: "xterm-256color" }, cwd: "/work/acme" });
  const hub = new PtyHub({
    ownerId,
    engine: engine as unknown as PtyHubDeps["engine"],
    spawn: (file, args, opts) => {
      order.push("spawn");
      const p = new FakePty(file, args, opts);
      ptys.push(p);
      alive.add(p.pid);
      return p;
    },
    unavailable: null,
    platform: "win32",
    send: (...a: unknown[]) => void sent.push(a),
    setIgnoreMenuShortcuts: (v) => void ignore.push(v),
    chatLaunch: (spec) => launch(spec.argv[0]!),
    shellLaunch: (shell) => launch(shell === "cmd" ? "C:\\Windows\\system32\\cmd.exe" : "pwsh.exe"),
    runLaunch: (command) => ({ ...launch("pwsh.exe"), args: `-NoLogo -Command "${command}"` }),
    runCommand: (runId) => (runId === "npm:dev" ? "npm run dev" : null),
    detectRuns: () => [{ id: "npm:dev", name: "npm: dev", command: "npm run dev", detected: true, confirmed: false }],
    projectPath: () => "/work/acme",
    isAlive: (pid) => alive.has(pid),
    killTree: async (pid) => {
      killed.push(pid);
      const p = ptys.find((x) => x.pid === pid);
      alive.delete(pid);
      queueMicrotask(() => p?.exit(1));
    },
    log: (_l, m) => void logs.push(m),
    ...o,
  });
  return { hub, engine, ptys, sent, logs, ignore, killed, alive, order };
}

const chat = (cols = 80, rows = 24) => ({ kind: "chat" as const, sessionId: SID, cols, rows });
const okId = (r: PtyOpenResult) => {
  expect(r.ok).toBe(true);
  return (r as { ptyId: string }).ptyId;
};
const exits = (r: Rig) => r.sent.filter((s) => s[0] === "rg:pty:exit").map((s) => s[1] as PtyExit);
const data = (r: Rig) => r.sent.filter((s) => s[0] === "rg:pty:data").map((s) => s[2] as string);

describe("PtyHub (§57.17)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("opens a chat: terminal_spec → spawn (ConPTY options) → terminal_started{pid}; never logs argv or env", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, chat(100, 30)));
    expect(r.order).toEqual(["terminal_spec", "spawn", "terminal_started"]);
    const p = r.ptys[0]!;
    expect(r.engine.commands.at(-1)).toEqual({ type: "terminal_started", sessionId: SID, pid: p.pid });
    expect(p.opts).toMatchObject({ name: "xterm-256color", cols: 100, rows: 30, cwd: "/work/acme", useConpty: true, useConptyDll: true, conptyInheritCursor: false, encoding: "utf8" });
    expect(r.logs.join("\n")).toContain(`chat PTY started pid=${p.pid} resume=false`);
    expect(r.logs.join("\n")).not.toContain("t".repeat(64));
    // Idempotent: a remount gets the running PTY.
    expect(await r.hub.open(7, chat())).toEqual({ ok: true, ptyId: id });
    expect(r.ptys).toHaveLength(1);
    expect(r.hub.list(7)).toEqual([{ ptyId: id, kind: "chat", sessionId: SID, running: true }]);
  });

  it("two opens racing get one PTY", async () => {
    const r = rig();
    const [a, b] = await Promise.all([r.hub.open(7, chat()), r.hub.open(7, chat())]);
    expect(a).toEqual(b);
    expect(r.ptys).toHaveLength(1);
  });

  it("refuses: not the current terminal chat, an engine refusal passes its code through, invalid requests, closing, no node-pty", async () => {
    const r = rig();
    r.engine.state = state({ currentId: OTHER });
    expect(await r.hub.open(7, chat())).toMatchObject({ ok: false, code: "not_current" });
    r.engine.state = state({ kind: undefined });
    expect(await r.hub.open(7, chat())).toMatchObject({ ok: false, code: "not_current" });
    r.engine.state = state();
    r.engine.specRefusal = { error: "terminal_cli_too_old:2.1.200", code: "terminal_cli_too_old" };
    expect(await r.hub.open(7, chat())).toEqual({ ok: false, code: "terminal_cli_too_old", error: "terminal_cli_too_old:2.1.200" });
    expect(r.ptys).toHaveLength(0);
    for (const bad of [null, "x", { kind: "chat", cols: 80, rows: 24 }, { kind: "shell", shell: "bash", cols: 80, rows: 24 }, { kind: "chat", sessionId: SID, cols: "80", rows: 24 }]) {
      expect(await r.hub.open(7, bad)).toMatchObject({ ok: false, code: "invalid_request" });
    }
    const launchRefused = rig({ chatLaunch: () => ({ ok: false, code: "terminal_needs_native_claude", error: "needs claude.exe" }) });
    expect(await launchRefused.hub.open(7, chat())).toEqual({ ok: false, code: "terminal_needs_native_claude", error: "needs claude.exe" });
    const throws = rig({
      spawn: () => {
        throw new Error("File not found: C:\\x\\claude.exe");
      },
    });
    expect(await throws.hub.open(7, chat())).toMatchObject({ ok: false, code: "spawn_failed" });
    expect(throws.engine.commands.some((c) => c.type === "terminal_started")).toBe(false);
    const none = rig({ spawn: null, unavailable: "Terminal chat needs Windows 10 1903 or later" });
    expect(await none.hub.open(7, chat())).toEqual({ ok: false, code: "pty_unavailable", error: "Terminal chat needs Windows 10 1903 or later" });
    await r.hub.killAll();
    r.engine.specRefusal = null;
    expect(await r.hub.open(7, chat())).toMatchObject({ ok: false, code: "pty_unavailable" });
  });

  it("a PTY belongs to one webContents: another sender is ignored and logged", async () => {
    const a = rig({}, 7);
    const b = rig({}, 8);
    const id = okId(await a.hub.open(7, chat()));
    expect(await a.hub.open(8, chat())).toMatchObject({ ok: false });
    a.hub.input(8, id, "x");
    a.hub.resize(8, id, 90, 20);
    expect(a.hub.attach(8, id)).toBeNull();
    expect(a.hub.list(8)).toEqual([]);
    a.hub.focus(8, true);
    // Another window's hub does not know the id.
    b.hub.input(8, id, "y");
    await b.hub.kill(8, id);
    expect(a.ptys[0]!.writes).toEqual([]);
    expect(a.ptys[0]!.resizes).toEqual([]);
    expect(a.ptys[0]!.kills).toBe(0);
    expect(a.ignore).toEqual([]);
    expect(a.logs.filter((l) => l.includes("ignored")).length).toBeGreaterThanOrEqual(5);
    expect(b.logs.some((l) => l.includes("unknown pty"))).toBe(true);
  });

  it("input and resize are validated and clamped", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, chat()));
    const p = r.ptys[0]!;
    r.hub.input(7, id, "한글\r");
    r.hub.input(7, id, "");
    r.hub.input(7, id, 42);
    r.hub.input(7, id, "x".repeat(MAX_INPUT + 1));
    r.hub.input(7, id, "x".repeat(MAX_INPUT));
    expect(p.writes.map((w) => w.length)).toEqual([3, MAX_INPUT]);
    r.hub.resize(7, id, 100.4, 30);
    r.hub.resize(7, id, 1, 0);
    r.hub.resize(7, id, 5000, 9999);
    r.hub.resize(7, id, 5000, 9999); // the same size again: nothing
    r.hub.resize(7, id, Number.NaN, 10);
    r.hub.resize(7, id, "80", 10);
    expect(p.resizes).toEqual([[100, 30], [2, 1], [1000, 500]]);
  });

  it("batches output (5 ms / 64 KiB), keeps a bounded replay ring, pauses over 100,000 unacked and resumes below 5,000", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, chat()));
    const p = r.ptys[0]!;
    p.emit("a");
    p.emit("b");
    expect(data(r)).toEqual([]);
    vi.advanceTimersByTime(5);
    expect(data(r)).toEqual(["ab"]);
    p.emit("x".repeat(BATCH_MAX)); // a full batch goes at once
    expect(data(r)).toHaveLength(2);
    expect(p.paused).toBe(false);
    p.emit("y".repeat(HIGH_WATER - BATCH_MAX)); // unacked now > 100,000
    vi.advanceTimersByTime(5);
    expect(p.paused).toBe(true);
    r.hub.ack(7, id, 50_000);
    expect(p.paused).toBe(true);
    r.hub.ack(7, id, HIGH_WATER - 50_000 - LOW_WATER + 100);
    expect(p.paused).toBe(false);
    r.hub.ack(7, id, -5);
    r.hub.ack(7, id, "lots");

    for (let i = 0; i < 12; i++) p.emit(String(i % 10).repeat(BATCH_MAX));
    const att = r.hub.attach(7, id)!;
    expect(att.replay.length).toBe(RING_BYTES);
    expect(att.replay.endsWith("1".repeat(BATCH_MAX))).toBe(true);
    expect(att).toMatchObject({ running: true, exit: null });
    expect(p.paused).toBe(false); // a reloaded page starts its flow control afresh
  });

  it("exit → batch flushed, terminal_exited, rg:pty:exit with quickNoHooks", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, chat()));
    const p = r.ptys[0]!;
    p.emit("bye");
    vi.advanceTimersByTime(2_000);
    p.exit(1);
    expect(data(r)).toEqual(["bye"]);
    expect(r.engine.commands.at(-1)).toEqual({ type: "terminal_exited", sessionId: SID, exitCode: 1 });
    expect(exits(r)).toEqual([{ ptyId: id, exitCode: 1, quickNoHooks: true, reason: "exited" }]);
    expect(r.hub.attach(7, id)).toMatchObject({ running: false, exit: { exitCode: 1 } });

    // Hooks seen, or a long run: not a quick exit.
    const s = rig();
    okId(await s.hub.open(7, chat()));
    s.engine.state = state({ hooksSeen: true });
    s.ptys[0]!.exit(0);
    expect(exits(s)[0]!.quickNoHooks).toBe(false);
    const t = rig();
    okId(await t.hub.open(7, chat()));
    vi.advanceTimersByTime(10_001);
    t.ptys[0]!.exit(0);
    expect(exits(t)[0]!.quickNoHooks).toBe(false);
  });

  it("a state with another current chat, or the project closing, ends the chat PTY (switched); a project change ends the shells", async () => {
    const r = rig();
    r.hub.onEngineState(state());
    const id = okId(await r.hub.open(7, chat()));
    const shellId = okId(await r.hub.open(7, { kind: "shell", shell: "cmd", cols: 80, rows: 24 }));
    r.hub.onEngineState(state()); // nothing changed
    expect(r.ptys.map((p) => p.kills)).toEqual([0, 0]);
    r.hub.onEngineState(state({ currentId: OTHER }));
    r.hub.onEngineState(state({ currentId: OTHER })); // once
    await vi.advanceTimersByTimeAsync(0);
    expect(r.ptys[0]!.kills).toBe(1);
    expect(exits(r)).toEqual([{ ptyId: id, exitCode: 1, quickNoHooks: false, reason: "switched" }]);
    expect(r.engine.commands.at(-1)).toEqual({ type: "terminal_exited", sessionId: SID, exitCode: 1 });
    expect(r.ptys[1]!.kills).toBe(0); // the shell stays: same project
    r.hub.onEngineState(state({ currentId: OTHER, project: "/work/acme-2" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.ptys[1]!.kills).toBe(1);
    expect(exits(r).at(-1)).toMatchObject({ ptyId: shellId, reason: "closed" });

    const c = rig();
    c.hub.onEngineState(state());
    okId(await c.hub.open(7, chat()));
    c.hub.onEngineState(state({ project: null, currentId: null }));
    await vi.advanceTimersByTimeAsync(0);
    expect(exits(c)[0]!.reason).toBe("switched");
  });

  describe("§57.10 background terminals", () => {
    /** The engine's state moves to `st` (main hears it before the renderer). */
    const to = (r: Rig, st: ReviewState) => {
      r.engine.state = st;
      r.hub.onEngineState(st);
    };
    const T = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

    it("a switch keeps the chat's PTY while the engine keeps it in the background; back, the same PTY — no new spec", async () => {
      const r = rig();
      to(r, state());
      const id = okId(await r.hub.open(7, chat()));
      to(r, state({ currentId: OTHER, background: [SID] }));
      await vi.advanceTimersByTimeAsync(0);
      expect(r.ptys[0]!.kills).toBe(0);
      expect(r.hub.list(7)).toEqual([{ ptyId: id, kind: "chat", sessionId: SID, running: true }]);
      expect(r.logs.filter((l) => l.includes("keeps running in the background"))).toHaveLength(1);
      to(r, state({ currentId: OTHER, background: [SID] })); // logged once per stay
      expect(r.logs.filter((l) => l.includes("keeps running in the background"))).toHaveLength(1);
      // Its output still flows (the renderer's terminal keeps it); back as the live chat the open returns it.
      r.ptys[0]!.emit("still here");
      vi.advanceTimersByTime(5);
      expect(data(r)).toEqual(["still here"]);
      to(r, state());
      r.order.length = 0;
      expect(await r.hub.open(7, chat())).toEqual({ ok: true, ptyId: id });
      expect(r.order).toEqual([]);
      expect(r.ptys).toHaveLength(1);
    });

    it("it ends (switched, terminal_exited) once the engine drops it, its tab closes, or the project closes or changes", async () => {
      const r = rig();
      to(r, state());
      const id = okId(await r.hub.open(7, chat()));
      to(r, state({ currentId: OTHER, background: [SID], tabs: [SID, OTHER] }));
      to(r, state({ currentId: OTHER, background: [SID] })); // no tab list: kept (as the Mac)
      await vi.advanceTimersByTimeAsync(0);
      expect(r.ptys[0]!.kills).toBe(0);
      to(r, state({ currentId: OTHER, background: [SID], tabs: [OTHER] })); // its tab closed
      await vi.advanceTimersByTimeAsync(0);
      expect(r.ptys[0]!.kills).toBe(1);
      expect(exits(r)).toEqual([{ ptyId: id, exitCode: 1, quickNoHooks: false, reason: "switched" }]);
      expect(r.engine.commands.at(-1)).toEqual({ type: "terminal_exited", sessionId: SID, exitCode: 1 });

      for (const next of [state({ currentId: OTHER }), state({ currentId: OTHER, background: [SID], project: "/work/acme-2" }), state({ currentId: null, background: [SID], project: null })]) {
        const s = rig();
        to(s, state());
        okId(await s.hub.open(7, chat()));
        to(s, state({ currentId: OTHER, background: [SID] }));
        to(s, next);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.ptys[0]!.kills).toBe(1);
        expect(exits(s)[0]!.reason).toBe("switched");
      }
    });

    it("back from the background, a terminal the engine no longer runs ends (its token is retired); one it runs stays", async () => {
      const r = rig();
      to(r, state());
      okId(await r.hub.open(7, chat()));
      to(r, state({ currentId: OTHER, background: [SID] }));
      // Back: still starting, then the engine runs it again — kept.
      to(r, state({ session: { sessionId: SID, starting: true, running: false } }));
      to(r, state({ session: { sessionId: SID, running: true } }));
      to(r, state({ session: { sessionId: SID, running: false } })); // checked once per return: a later exit is the PTY's own
      await vi.advanceTimersByTimeAsync(0);
      expect(r.ptys[0]!.kills).toBe(0);

      // The engine dropped it while away (the chat became a record): back as the live chat, the PTY ends.
      const s = rig();
      to(s, state());
      const id = okId(await s.hub.open(7, chat()));
      to(s, state({ currentId: OTHER, background: [SID] }));
      to(s, state({ session: { sessionId: OTHER, running: false } })); // the old session's snapshot: not yet
      await vi.advanceTimersByTimeAsync(0);
      expect(s.ptys[0]!.kills).toBe(0);
      to(s, state({ session: { sessionId: SID, running: false } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(s.ptys[0]!.kills).toBe(1);
      expect(exits(s)).toEqual([{ ptyId: id, exitCode: 1, quickNoHooks: false, reason: "switched" }]);
      expect(s.logs.some((l) => l.includes("no longer runs its terminal"))).toBe(true);

      // A PTY that never went to the background is not checked.
      const t = rig();
      to(t, state());
      okId(await t.hub.open(7, chat()));
      to(t, state({ session: { sessionId: SID, running: false } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(t.ptys[0]!.kills).toBe(0);
    });

    it("another terminal chat opens beside the one in the background; an exited one is forgotten", async () => {
      const r = rig();
      to(r, state({ terminals: [T(1)] }));
      const first = okId(await r.hub.open(7, chat()));
      to(r, state({ currentId: T(1), terminals: [T(1)], background: [SID] }));
      const second = okId(await r.hub.open(7, { kind: "chat", sessionId: T(1), cols: 80, rows: 24 }));
      expect(second).not.toBe(first);
      expect(r.ptys.map((p) => p.kills)).toEqual([0, 0]);
      expect(r.hub.list(7).map((e) => [e.sessionId, e.running])).toEqual([[SID, true], [T(1), true]]);
      // The background one exits by itself: the engine hears it; the next open forgets it.
      r.ptys[0]!.exit(0);
      expect(r.engine.commands.at(-1)).toEqual({ type: "terminal_exited", sessionId: SID, exitCode: 0 });
      to(r, state({ currentId: SID, terminals: [T(1)], background: [T(1)] }));
      okId(await r.hub.open(7, chat()));
      expect(r.hub.list(7).map((e) => [e.sessionId, e.running])).toEqual([[T(1), true], [SID, true]]);
    });

    it(`past ${MAX_BACKGROUND_CHATS} in the background the least recently shown ends`, async () => {
      const ids = [SID, T(1), T(2), T(3), T(4), T(5)];
      const r = rig();
      const ptyOf: Record<string, string> = {};
      const open = async (i: number) => {
        ptyOf[ids[i]!] = okId(await r.hub.open(7, { kind: "chat", sessionId: ids[i]!, cols: 80, rows: 24 }));
        vi.advanceTimersByTime(10);
      };
      // Five terminal chats, one after another: four in the background, nothing ends.
      for (let i = 0; i < 5; i++) {
        to(r, state({ currentId: ids[i]!, terminals: ids.slice(1), background: ids.slice(0, i) }));
        await open(i);
      }
      // SID is shown again: T(1) is now the least recently shown.
      to(r, state({ currentId: SID, terminals: ids.slice(1), background: ids.slice(1, 5) }));
      vi.advanceTimersByTime(10);
      await vi.advanceTimersByTimeAsync(0);
      expect(r.ptys.every((p) => p.kills === 0)).toBe(true);
      // A sixth: five would run in the background — T(1) ends.
      to(r, state({ currentId: T(5), terminals: ids.slice(1), background: ids.slice(0, 5) }));
      await vi.advanceTimersByTimeAsync(0);
      await open(5);
      expect(r.ptys.map((p) => p.kills)).toEqual([0, 1, 0, 0, 0, 0]);
      expect(exits(r)).toEqual([{ ptyId: ptyOf[T(1)], exitCode: 1, quickNoHooks: false, reason: "switched" }]);
      expect(r.engine.commands.filter((c) => c.type === "terminal_exited")).toEqual([{ type: "terminal_exited", sessionId: T(1), exitCode: 1 }]);
      expect(r.logs.some((l) => l.includes(`more than ${MAX_BACKGROUND_CHATS} in the background`))).toBe(true);
    });

    it("closing the window or quitting ends the background PTYs with the rest", async () => {
      const r = rig();
      to(r, state({ terminals: [T(1)] }));
      okId(await r.hub.open(7, chat()));
      to(r, state({ currentId: T(1), terminals: [T(1)], background: [SID] }));
      okId(await r.hub.open(7, { kind: "chat", sessionId: T(1), cols: 80, rows: 24 }));
      for (const p of r.ptys) p.stubborn = true;
      const all = r.hub.killAll();
      await vi.advanceTimersByTimeAsync(KILL_GRACE_MS);
      await all;
      expect(r.killed.sort()).toEqual(r.ptys.map((p) => p.pid).sort());
      expect(exits(r).map((e) => e.reason)).toEqual(["closed", "closed"]);

      const s = rig();
      to(s, state({ terminals: [T(1)] }));
      okId(await s.hub.open(7, chat()));
      to(s, state({ currentId: T(1), terminals: [T(1)], background: [SID] }));
      okId(await s.hub.open(7, { kind: "chat", sessionId: T(1), cols: 80, rows: 24 }));
      for (const p of s.ptys) p.stubborn = true;
      s.hub.killAllSync();
      expect(s.ptys.map((p) => p.kills)).toEqual([1, 1]);
    });
  });

  it("§57.17 every PTY is tracked while it runs; one that survives its kill stays tracked", async () => {
    const tracked: string[] = [];
    let taskkillWorks = true;
    const r = rig({
      track: { spawned: (pid) => void tracked.push(`+${pid}`), exited: (pid) => void tracked.push(`-${pid}`) },
      killTree: async (pid) => {
        if (!taskkillWorks) return;
        r.alive.delete(pid);
        queueMicrotask(() => r.ptys.find((p) => p.pid === pid)?.exit(1));
      },
    });
    const id = okId(await r.hub.open(7, chat()));
    const shell = okId(await r.hub.open(7, { kind: "shell", shell: "cmd", cols: 80, rows: 24 }));
    const [a, b] = r.ptys;
    expect(tracked).toEqual([`+${a!.pid}`, `+${b!.pid}`]);
    await r.hub.kill(7, shell);
    await vi.advanceTimersByTimeAsync(0);
    expect(tracked.at(-1)).toBe(`-${b!.pid}`);
    // Neither the pseudoconsole nor taskkill ended it: its window hears it ended, but the ledger keeps it.
    a!.stubborn = true;
    taskkillWorks = false;
    const k = r.hub.kill(7, id);
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS * 2 + 10);
    await k;
    expect(exits(r).at(-1)).toMatchObject({ ptyId: id, reason: "killed" });
    expect(tracked).not.toContain(`-${a!.pid}`);
  });

  it("restart: kill, wait for the exit, terminal_exited, then a new spec and spawn", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, chat()));
    r.order.length = 0;
    const p = r.hub.restart(7, id);
    await vi.advanceTimersByTimeAsync(0);
    const id2 = okId(await p);
    expect(id2).not.toBe(id);
    expect(r.order).toEqual(["terminal_exited", "terminal_spec", "spawn", "terminal_started"]);
    expect(exits(r)).toEqual([{ ptyId: id, exitCode: 1, quickNoHooks: false, reason: "killed" }]);
    expect(r.hub.list(7).map((e) => e.ptyId)).toEqual([id2]);
    const shell = okId(await r.hub.open(7, { kind: "shell", shell: "powershell", cols: 80, rows: 24 }));
    expect(await r.hub.restart(7, shell)).toMatchObject({ ok: false, code: "invalid_request" });
  });

  it("a process that outlives its pseudoconsole has its tree killed after 3 s", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, chat()));
    r.ptys[0]!.stubborn = true;
    const k = r.hub.kill(7, id);
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS - 1);
    expect(r.killed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await k;
    expect(r.killed).toEqual([r.ptys[0]!.pid]);
    expect(exits(r)).toEqual([{ ptyId: id, exitCode: 1, quickNoHooks: false, reason: "killed" }]);
    expect(r.hub.list(7)).toEqual([]); // the renderer's × forgets it
  });

  it("killAll ends every PTY in parallel and nothing opens after; killAllSync is the exit hook's", async () => {
    const r = rig();
    okId(await r.hub.open(7, chat()));
    okId(await r.hub.open(7, { kind: "shell", shell: "cmd", cols: 80, rows: 24 }));
    okId(await r.hub.open(7, { kind: "shell", shell: "powershell", cols: 80, rows: 24 }));
    for (const p of r.ptys) p.stubborn = true;
    const all = r.hub.killAll();
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS);
    await all;
    expect(r.killed.sort()).toEqual(r.ptys.map((p) => p.pid).sort()); // all three at 3 s, not 9 s
    expect(exits(r).map((e) => e.reason)).toEqual(["closed", "closed", "closed"]);
    expect(r.hub.isClosing).toBe(true);
    expect(await r.hub.open(7, { kind: "shell", shell: "cmd", cols: 80, rows: 24 })).toMatchObject({ ok: false, code: "pty_unavailable" });

    const s = rig();
    okId(await s.hub.open(7, chat()));
    s.ptys[0]!.stubborn = true;
    s.hub.killAllSync();
    expect(s.ptys[0]!.kills).toBe(1);
  });

  it("a shell tab opens in the window's project with the chosen shell; none without a project", async () => {
    const r = rig();
    okId(await r.hub.open(7, { kind: "shell", shell: "cmd", cols: 80, rows: 24 }));
    expect(r.ptys[0]!.file).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(r.engine.requests).toEqual([]); // no terminal_spec for a shell
    const none = rig({ projectPath: () => null });
    expect(await none.hub.open(7, { kind: "shell", shell: "cmd", cols: 80, rows: 24 })).toMatchObject({ ok: false, code: "no_project" });
  });

  // MARK: c-panel — §57.18
  it("a Run tab command opens by its kept id — main reads the command; unknown or unconfirmed ids are refused", async () => {
    const r = rig();
    const id = okId(await r.hub.open(7, { kind: "run", runId: "npm:dev", cols: 80, rows: 24 }));
    expect(r.ptys[0]!.args).toBe('-NoLogo -Command "npm run dev"');
    expect(r.hub.list(7)).toEqual([{ ptyId: id, kind: "run", runId: "npm:dev", running: true }]);
    expect(r.logs.some((l) => l.includes("npm run dev"))).toBe(false); // only the id is logged
    expect(await r.hub.open(7, { kind: "run", runId: "npm:test", cols: 80, rows: 24 })).toMatchObject({ ok: false, code: "not_confirmed" });
    expect(await r.hub.open(7, { kind: "run", runId: "", cols: 80, rows: 24 })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await r.hub.open(7, { kind: "run", command: "calc.exe", cols: 80, rows: 24 } as never)).toMatchObject({ ok: false, code: "invalid_request" });
    const none = rig({ projectPath: () => null });
    expect(await none.hub.open(7, { kind: "run", runId: "npm:dev", cols: 80, rows: 24 })).toMatchObject({ ok: false, code: "no_project" });
  });

  it("running a command again ends its previous PTY first; a project change ends the runs", async () => {
    const r = rig();
    r.hub.onEngineState(state());
    okId(await r.hub.open(7, { kind: "run", runId: "npm:dev", cols: 80, rows: 24 }));
    const second = okId(await r.hub.open(7, { kind: "run", runId: "npm:dev", cols: 80, rows: 24 }));
    expect(r.ptys[0]!.kills).toBe(1);
    expect(exits(r).map((e) => e.reason)).toEqual(["killed"]);
    expect(r.hub.list(7).map((e) => e.ptyId)).toEqual([second]);
    r.hub.onEngineState(state({ project: "/work/acme-2" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.ptys[1]!.kills).toBe(1);
    expect(exits(r).at(-1)).toMatchObject({ ptyId: second, reason: "closed" });
  });

  it("run detection reads the owner window's project folder only", () => {
    const r = rig();
    expect(r.hub.detectRuns(7).map((c) => c.command)).toEqual(["npm run dev"]);
    expect(r.hub.detectRuns(8)).toEqual([]);
    expect(rig({ projectPath: () => null }).hub.detectRuns(7)).toEqual([]);
  });

  it("focus → setIgnoreMenuShortcuts", () => {
    const r = rig();
    r.hub.focus(7, true);
    r.hub.focus(7, false);
    r.hub.focus(7, "yes");
    expect(r.ignore).toEqual([true, false, false]);
  });
});
