/**
 * Flow mode of the screenshot harness (`npm run shots:flows`, docs/M11-WINDOWS.md "Flow mode"): the REAL engine
 * (engine/src, in this process as the app's main has it) behind the same quiet offscreen windows, on a throwaway git
 * repository, so a flow's steps change state for real — send → Claude edits files → review → accept / reject → commit →
 * push to a local bare remote → a refused pull → … — and the flow shoots each step it names.
 *
 * Claude is a scripted fake session (`ScriptedClaude`, the engine tests' `FakeClaudeSession` playing the flow's `claude`
 * turns: text, edits written to the fixture, Bash calls, a held tool call Stop can interrupt, permission requests); the CLI
 * the engine checks is run.mjs's fake `claude` that only answers `--version`. Nothing outside SHOTS_DIR and the fixture
 * folder is written: run.mjs gives this process a HOME, a Claude Code config dir, a ReviewGate data dir and a git global
 * config of its own, and the guard (./guard.ts) lets only `git` and that fake run.
 *
 * Flows are `scripts/shots/flows/*.json` — see `Flow` below.
 */
import { BrowserWindow, ipcMain, nativeTheme, session, type WebContents } from "electron";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createPlatform, ReviewEngine, type EngineCommand, type EngineEvent, type Platform } from "@reviewgate/engine";
import type { ClaudeSessionOptions } from "../../../../engine/src/session/claude.js";
import type { ToolFileEntry } from "../../../../engine/src/session/events.js";
import { FakeClaudeSession } from "../../../../engine/test/helpers/engine.js";
import { DEFAULTS, engineSettings } from "../../src/main/settings.js";
import { requestWithDetails } from "../../src/main/engineRequest.js";
import type { AppSettings } from "../../src/shared/ipc.js";
import { refusedPrograms } from "./guard.js";
import { layoutCheck, type LayoutFinding } from "./layoutCheck.js";
import type { Host } from "./main.js";

type Localized = string | { en: string; ko: string };
type Locale = "en" | "ko";

/** One thing Claude does in a turn. */
type Act =
  | { say: Localized }
  /** Edit (`replace` pairs, or `append`) or Write (`content`) of a fixture file (repo-relative), written to disk as the call runs. */
  | { edit: string; replace?: [string, string][]; append?: string; content?: string; why?: Localized }
  /** A command; `writes`: the files (repo-relative → text) that change while it runs — credited to it, as §31.1 does by time. */
  | { bash: string; output?: Localized; error?: boolean; ms?: number; writes?: Record<string, string> }
  /** A tool call that waits (a long Bash) until Stop interrupts it or a `{"claude": "release"}` step lets it end. */
  | { hold: string; output?: Localized }
  /** A permission request the user answers in the app; the call runs (or is refused) after. */
  | { ask: { tool: string; input: Record<string, unknown> } }
  /** The plan of a plan-mode turn (`ExitPlanMode`): the plan card. */
  | { plan: Localized }
  | { wait: number };

/** A turn of Claude's: the first unused one whose `when` (a regex on the prompt) matches, else the first unused without `when`. */
type Turn = { when?: string; acts: Act[] };

/** A flow step: the harness's page steps (main.ts `pageStep`), or one of these. */
type FlowStep =
  | { shot: string }
  | { claude: "release" }
  /** Waits until a JavaScript expression over the engine's state `s` is true. */
  | { until: string; timeoutMs?: number }
  /** Writes a file of the project on disk (as the user's editor would), `path` repo-relative. */
  | { disk: { path: string; content?: string; append?: string; repo?: "repo" | "repo2" } }
  /** Page JS that has to be `true`, or a step error. */
  | { assert: string; label?: string }
  /** The file on disk is exactly `content` (its bytes as UTF-8), or a step error. */
  | { onDisk: { path: string; content: string } }
  /**
   * The keyboard, through the page's own input pipeline (an editor that reads keys, not values): `typed` text; `compose`
   * the states of one IME syllable, the last one committed unless `open`; `press` a key with its modifiers.
   */
  | { typed: Localized }
  | { compose: string[]; open?: boolean }
  /** The window is about to close: main's question about unsaved text (§83.7); the page's answer goes into the log. */
  | { leaveEdit: true }
  | { press: string; code?: string; modifiers?: ("control" | "shift" | "alt" | "meta")[] }
  /** Runs git in the project (`repo`, default) or pushes a commit to the remote from another clone (`upstream`). */
  | { git: string[]; in?: "repo" | "repo2" }
  | { upstream: { files: Record<string, string>; message: string } }
  /** Closes the window and its engine, then opens both again on the same data folder and repository (an app restart). */
  | { restart: true; bridge?: Record<string, unknown> }
  /** Replaces bridge answers from now on (e.g. `updateStatus` after a restart). */
  | { bridge: Record<string, unknown> }
  | Record<string, unknown>;

type Flow = {
  name: string;
  description?: string;
  /** Repository files (repo-relative → text), committed on `main` as "Initial commit"; `remote`: a local bare `origin`. */
  fixture: { files: Record<string, string>; remote?: boolean; second?: Record<string, string>; untracked?: Record<string, string> };
  settings?: Partial<AppSettings>;
  /** Recent projects (`$repo` / `$repo2` are the fixture's folders). */
  recent?: string[];
  bridge?: Record<string, unknown>;
  claude: { turns: Turn[]; steer?: Act[] };
  locales?: Locale[];
  themes?: ("dark" | "light")[];
  sizes?: string[];
  steps: FlowStep[];
};

export type FlowKit = {
  flowsDir: string;
  shotsDir: string;
  rendererDir: string;
  preloadPath: string;
  only: string[];
  hosts: Map<number, Host>;
  frame: { w: number; h: number };
  sizes: { name: string; window: [number, number] }[];
  pageStep: (step: Record<string, unknown>) => string;
  press: (wc: WebContents, what: unknown) => Promise<string | null>;
  varied: (bitmap: Buffer) => number;
  violation: (what: string) => void;
  violations: string[];
  defaults: (settings: AppSettings, recent: { path: string; exists: boolean }[], name: string, args: unknown[]) => unknown;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const loc = (v: Localized | undefined, l: Locale): string => (v === undefined ? "" : typeof v === "string" ? v : v[l]);

// ---------------------------------------------------------------- the fixture

type Fixture = { root: string; repo: string; repo2: string | null; origin: string | null; upstream: string | null; data: string; claudeConfig: string };

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });

function writeTree(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

function makeRepo(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  writeTree(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "Initial commit");
}

function makeFixture(flow: Flow, base: string): Fixture {
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });
  const repo = join(base, "acme-shop");
  makeRepo(repo, flow.fixture.files);
  let origin: string | null = null;
  let upstream: string | null = null;
  if (flow.fixture.remote) {
    origin = join(base, "remote", "acme-shop.git");
    mkdirSync(origin, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-q", "-u", "origin", "main");
    upstream = join(base, "teammate", "acme-shop");
    mkdirSync(dirname(upstream), { recursive: true });
    execFileSync("git", ["clone", "-q", origin, upstream]);
  }
  if (flow.fixture.untracked) writeTree(repo, flow.fixture.untracked);
  let repo2: string | null = null;
  if (flow.fixture.second) {
    repo2 = join(base, "acme-billing");
    makeRepo(repo2, flow.fixture.second);
  }
  const data = join(base, "reviewgate-data");
  const claudeConfig = join(base, "claude-config");
  mkdirSync(data, { recursive: true });
  mkdirSync(claudeConfig, { recursive: true });
  writeFileSync(join(claudeConfig, "settings.json"), "{}\n");
  // §36.8: the fake's version counts as verified (no "unverified CLI" banner), as scripts/screenshots.sh records it.
  writeFileSync(join(data, "verified-cli.json"), JSON.stringify({ version: 1, verified: [{ version: process.env.SHOTS_FAKE_CLAUDE_VERSION ?? "2.1.318", engine: null, at: new Date().toISOString(), drivers: ["shots-flows"] }] }));
  return { root: base, repo, repo2, origin, upstream, data, claudeConfig };
}

/** `$repo`, `$repo2`, `$origin` in any string of `v`, as the fixture's paths. */
function withPaths<T>(v: T, fx: Fixture): T {
  return JSON.parse(JSON.stringify(v ?? null), (_k, x) =>
    typeof x === "string" ? x.replace(/\$repo2\b/g, fx.repo2 ?? "").replace(/\$repo\b/g, fx.repo).replace(/\$origin\b/g, fx.origin ?? "") : x,
  ) as T;
}

// ---------------------------------------------------------------- Claude: a scripted session

type Script = { turns: Turn[]; used: Set<number>; steer: Act[]; locale: Locale; releases: (() => void)[]; log: string[] };

class ScriptedClaude extends FakeClaudeSession {
  private readonly script: Script;
  private readonly sid: string;
  private interrupted = false;
  private infoSent = false;
  private calls = 0;
  private wake: (() => void) | null = null;
  private pendingSteers: string[] = [];
  private permissionWaits = new Map<string, (allow: boolean) => void>();

  constructor(opts: ClaudeSessionOptions, script: Script) {
    super(opts);
    this.script = script;
    this.sid = opts.settings.resumeSessionId ?? opts.settings.sessionId ?? randomUUID();
  }

  override sendUser(text: string, checkpointTree?: string, images?: Parameters<FakeClaudeSession["sendUser"]>[2], opts?: Parameters<FakeClaudeSession["sendUser"]>[3]): void {
    super.sendUser(text, checkpointTree, images, opts);
    this.script.log.push(`send: ${text.slice(0, 200).replace(/\s+/g, " ")}${images?.length ? ` [images: ${images.length}]` : ""}`);
    void this.play(text).catch((e: unknown) => this.script.log.push(`play failed: ${String(e)}`));
  }

  override steerUser(text: string): string {
    const id = super.steerUser(text);
    this.script.log.push(`steer: ${text.slice(0, 200)}`);
    this.pendingSteers.push(id);
    return id;
  }

  /** §50.3 / §56.2: one Claude has not read yet comes back (it read the others after the call they waited behind). */
  override async takeBackSteer(uuid: string): Promise<"taken" | "read" | "kept"> {
    if (!this.pendingSteers.includes(uuid)) return "read";
    this.pendingSteers = this.pendingSteers.filter((id) => id !== uuid);
    this.script.log.push(`steer taken back: ${uuid}`);
    return super.takeBackSteer(uuid);
  }

  override async interrupt(): Promise<void> {
    await super.interrupt();
    this.interrupted = true;
    this.wake?.();
  }

  override respondPermission(requestId: string, allow: boolean, message?: string, updatedInput?: Record<string, unknown>, opts?: Parameters<FakeClaudeSession["respondPermission"]>[4]): void {
    super.respondPermission(requestId, allow, message, updatedInput, opts);
    this.permissionWaits.get(requestId)?.(allow);
    if (opts?.interrupt) void this.interrupt();
  }

  override async dispose(): Promise<void> {
    this.interrupted = true;
    this.wake?.();
    await super.dispose();
  }

  private pick(prompt: string): Turn {
    const { turns, used } = this.script;
    let i = turns.findIndex((t, n) => !used.has(n) && t.when !== undefined && new RegExp(t.when, "i").test(prompt));
    if (i < 0) i = turns.findIndex((t, n) => !used.has(n) && t.when === undefined);
    if (i < 0) return { acts: [{ say: { en: "Done.", ko: "끝났어요." } }] };
    used.add(i);
    return turns[i]!;
  }

  private abs(rel: string): string {
    return join(this.opts.cwd, rel);
  }

  private async play(prompt: string): Promise<void> {
    const turn = this.pick(prompt);
    this.interrupted = false;
    const files = new Map<string, ToolFileEntry>();
    const started = Date.now();
    if (!this.infoSent) {
      this.infoSent = true;
      this.emitSessionInfo({ sessionId: this.sid, model: "claude-sonnet-4-5", slashCommands: [], skills: [], plugins: [], mcpServers: [], cliVersion: process.env.SHOTS_FAKE_CLAUDE_VERSION ?? "2.1.318" });
    }
    this.emit({ type: "activity", kind: "thinking" });
    await sleep(150);
    for (const act of turn.acts) {
      if (this.interrupted || this.disposed) break;
      await this.act(act, files);
      await this.takeSteers(files);
    }
    if (this.disposed) return;
    this.emitTurnEnd({
      stopReason: this.interrupted ? "interrupted" : "success",
      sessionId: this.sid,
      toolFiles: [...files.values()],
      usage: { inputTokens: 1200, outputTokens: 340, costUsd: 0.0123, durationMs: Date.now() - started, contextTokens: 18000 },
    });
  }

  /** §50: a message put into the turn is read after the call that runs, and Claude answers it. */
  private async takeSteers(files: Map<string, ToolFileEntry>): Promise<void> {
    while (this.pendingSteers.length > 0 && !this.interrupted && !this.disposed) {
      const id = this.pendingSteers.shift()!;
      this.emit({ type: "steer_read", uuid: id });
      for (const act of this.script.steer) await this.act(act, files);
    }
  }

  private touch(files: Map<string, ToolFileEntry>, rel: string, tool: string, id: string): void {
    const path = this.abs(rel);
    const e = files.get(path) ?? { path, tools: [], count: 0, toolUseIds: [] };
    if (!e.tools.includes(tool)) e.tools.push(tool);
    e.count += 1;
    e.toolUseIds!.push(id);
    files.set(path, e);
  }

  private async act(act: Act, files: Map<string, ToolFileEntry>): Promise<void> {
    const l = this.script.locale;
    if ("say" in act) {
      this.emit({ type: "text_delta", text: `${loc(act.say, l)}\n\n` });
      await sleep(120);
      return;
    }
    if ("wait" in act) {
      await sleep(act.wait);
      return;
    }
    if ("plan" in act) {
      this.emit({ type: "plan_exit", plan: loc(act.plan, l), planFiles: [] });
      await sleep(120);
      return;
    }
    const id = `toolu_flow_${randomUUID().slice(0, 8)}_${++this.calls}`;
    if ("edit" in act) {
      const path = this.abs(act.edit);
      const tool = act.content !== undefined ? "Write" : "Edit";
      let before = "";
      try {
        before = readFileSync(path, "utf8");
      } catch {
        before = "";
      }
      let after = before;
      if (act.content !== undefined) after = act.content;
      if (act.append !== undefined) after = before + act.append;
      for (const [from, to] of act.replace ?? []) {
        if (!after.includes(from)) this.script.log.push(`edit ${act.edit}: no ${JSON.stringify(from.slice(0, 40))}`);
        after = after.replace(from, to);
      }
      const input = tool === "Write" ? { file_path: path, content: after } : { file_path: path, old_string: act.replace?.[0]?.[0] ?? "", new_string: act.replace?.[0]?.[1] ?? act.append ?? "" };
      this.emit({ type: "activity", kind: "tool_start", toolName: tool, detail: act.edit });
      this.emit({ type: "tool_use", id, name: tool, input, file: path, ...(act.why ? { rationale: loc(act.why, l), rationaleSource: "same_message" as const, rationaleAge: 0 } : {}) });
      await sleep(200);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, after);
      this.touch(files, act.edit, tool, id);
      this.emit({ type: "tool_result", toolUseId: id, isError: false, preview: tool === "Write" ? `File created successfully at: ${path}` : `The file ${path} has been updated.` });
      this.emit({ type: "activity", kind: "tool_end", toolName: tool });
      await sleep(150);
      return;
    }
    if ("bash" in act) {
      this.emit({ type: "activity", kind: "tool_start", toolName: "Bash", detail: act.bash });
      this.emit({ type: "tool_use", id, name: "Bash", input: { command: act.bash, description: act.bash } });
      await sleep(act.ms ?? 300);
      writeTree(this.opts.cwd, act.writes ?? {});
      for (const rel of Object.keys(act.writes ?? {})) this.touch(files, rel, "Bash", id);
      this.emit({ type: "tool_result", toolUseId: id, isError: act.error === true, preview: loc(act.output, l) });
      this.emit({ type: "activity", kind: "tool_end", toolName: "Bash" });
      return;
    }
    if ("hold" in act) {
      this.emit({ type: "activity", kind: "tool_start", toolName: "Bash", detail: act.hold });
      this.emit({ type: "tool_use", id, name: "Bash", input: { command: act.hold, description: act.hold } });
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        this.script.releases.push(resolve);
      });
      this.wake = null;
      const stopped = this.interrupted;
      this.emit({ type: "tool_result", toolUseId: id, isError: stopped, preview: stopped ? "[Request interrupted by user for tool use]" : loc(act.output, l) });
      this.emit({ type: "activity", kind: "tool_end", toolName: "Bash" });
      return;
    }
    if ("ask" in act) {
      const requestId = `perm_${id}`;
      this.emit({ type: "tool_use", id, name: act.ask.tool, input: act.ask.input });
      const answer = new Promise<boolean>((resolve) => this.permissionWaits.set(requestId, resolve));
      this.emit({ type: "permission_request", requestId, toolName: act.ask.tool, input: act.ask.input, toolUseId: id });
      const allow = await Promise.race([answer, new Promise<boolean>((r) => { this.wake = () => r(false); })]);
      this.wake = null;
      this.emit({ type: "tool_result", toolUseId: id, isError: !allow, preview: allow ? "ok" : "The user doesn't want to proceed with this tool use." });
    }
  }
}

// ---------------------------------------------------------------- the engine host of one window

/** The engine's platform: macOS's, with nothing looked up through the user's login shell. */
function quietPlatform(fake: string): Platform {
  const real = createPlatform(process.platform);
  return {
    name: real.name,
    isWindows: real.isWindows,
    which: async (name) => (name === "claude" ? fake : name === "git" ? "/usr/bin/git" : null),
    loginPATH: async () => "/usr/bin:/bin:/usr/sbin:/sbin",
    openTerminal: async () => undefined,
    killTree: async () => undefined,
    ghConfigDir: () => join(homedir(), ".config", "gh"),
    tmpDir: () => tmpdir(),
  };
}

class FlowHost implements Host {
  readonly engine: ReviewEngine;
  bridge: Record<string, unknown>;
  private off: (() => void) | null = null;

  constructor(
    private readonly kit: FlowKit,
    private readonly flow: Flow,
    private readonly locale: Locale,
    private readonly fx: Fixture,
    private settings: AppSettings,
    script: Script,
    bridge: Record<string, unknown>,
    log: (line: string) => void,
  ) {
    this.bridge = bridge;
    const fake = process.env.SHOTS_FAKE_CLAUDE!;
    this.engine = new ReviewEngine({
      platform: quietPlatform(fake),
      env: { ...(process.env as Record<string, string>), CLAUDE_CONFIG_DIR: fx.claudeConfig, REVIEWGATE_DATA_DIR: fx.data, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      log: (level, msg) => log(`${level} ${msg}`),
      dataDir: fx.data,
      cliVersionsDir: join(fx.root, "cli-versions"),
      sessionFactory: (o) => new ScriptedClaude(o, script),
      runClaude: async () => ({ status: 1, stdout: "", stderr: "shots: claude is not run" }),
      mcpPollMs: 0,
      pluginSyncMs: 0,
      extensionsAutoRetryMs: 0,
    });
  }

  start(wc: WebContents): void {
    this.off = this.engine.on((ev: EngineEvent) => {
      if (ev.type === "terminal_spec") return; // §57.17: never to the renderer
      if (!wc.isDestroyed()) wc.send("shots:evt", ev);
    });
    const settings = { ...engineSettings(this.settings, this.fx.repo), claudePath: process.env.SHOTS_FAKE_CLAUDE!, gitPath: "/usr/bin/git" };
    void this.engine.handle({ type: "hello", protocolVersion: 2, client: "windows", settings, capabilities: { terminalChat: false } } as EngineCommand);
  }

  boot() {
    return { locale: this.locale, initialProject: this.fx.repo, noStartScreen: true };
  }

  attach(): unknown[] {
    return [{ type: "state", state: this.engine.state }];
  }

  call(name: string, args: unknown[]): unknown {
    if (name in this.bridge) return this.bridge[name];
    if (name === "setSettings") {
      this.settings = { ...this.settings, ...(args[0] as Partial<AppSettings>) };
      void this.engine.handle({ type: "set_settings", settings: { ...engineSettings(this.settings, this.fx.repo), claudePath: process.env.SHOTS_FAKE_CLAUDE!, gitPath: "/usr/bin/git" } } as EngineCommand);
      return this.settings;
    }
    if (name === "getSettings") return this.settings;
    const recent = withPaths(this.flow.recent ?? ["$repo"], this.fx).filter(Boolean).map((path) => ({ path, exists: true }));
    if (name === "recentProjects") return recent;
    return this.kit.defaults(this.settings, recent, name, args);
  }

  request(cmd: Record<string, unknown>): unknown {
    return requestWithDetails(this.engine, cmd as EngineCommand);
  }

  send(cmd: Record<string, unknown>): unknown {
    return this.engine.handle(cmd as EngineCommand);
  }

  async dispose(): Promise<void> {
    this.off?.();
    await this.engine.dispose().catch(() => undefined);
  }
}

// ---------------------------------------------------------------- the run

type FlowShot = { flow: string; shot: string; file: string; variant: string; findings: LayoutFinding[]; errors: string[] };

function loadFlows(dir: string, only: string[]): Flow[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Flow)
    .filter((f) => only.length === 0 || only.includes(f.name));
}

const localize = (v: unknown, l: Locale): unknown =>
  JSON.parse(JSON.stringify(v), (_k, x) => (isPlainObject(x) && Object.keys(x).length === 2 && typeof x.en === "string" && typeof x.ko === "string" ? x[l] : x));

export async function runFlows(kit: FlowKit): Promise<number> {
  const flows = loadFlows(kit.flowsDir, kit.only);
  if (flows.length === 0) throw new Error(`shots: no flow matches SHOTS_SCENES=${kit.only.join(",")}`);
  const fixturesRoot = process.env.SHOTS_FIXTURES || join(tmpdir(), "rg-flows");
  const results: FlowShot[] = [];
  const logs: Record<string, string[]> = {};
  let index = 0;
  // SHOTS_SIZES / SHOTS_LOCALES (comma-separated, e.g. "1000x637" / "ko"): only those variants, while chasing one.
  const pick = (env: string | undefined) => (env ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const sizesOnly = pick(process.env.SHOTS_SIZES);
  const localesOnly = pick(process.env.SHOTS_LOCALES);
  for (const flow of flows) {
    for (const size of kit.sizes.filter((s) => (!flow.sizes || flow.sizes.includes(s.name)) && (sizesOnly.length === 0 || sizesOnly.includes(s.name)))) {
      for (const theme of flow.themes ?? (["dark"] as const)) {
        for (const locale of (flow.locales ?? (["ko", "en"] as const)).filter((l) => localesOnly.length === 0 || localesOnly.includes(l))) {
          const tag = `${size.name}-${theme}-${locale}`;
          const log: string[] = [];
          logs[`${flow.name} ${tag}`] = log;
          const shots = await playFlow(kit, flow, { size, theme, locale, tag }, join(fixturesRoot, `${flow.name}-${tag}`), index, log);
          index += 100;
          results.push(...shots);
          for (const r of shots) {
            const marks = [...r.findings.map((f) => `${f.kind} ${f.what}`), ...r.errors];
            process.stdout.write(`${marks.length === 0 ? "ok  " : "MARK"} ${flow.name} ${r.shot} ${tag}${marks.length ? `\n       ${marks.join("\n       ")}` : ""}\n`);
          }
        }
      }
    }
  }
  const marked = results.filter((r) => r.findings.length > 0 || r.errors.length > 0);
  writeFileSync(join(kit.shotsDir, "report.json"), JSON.stringify({ results, violations: kit.violations, refused: [...refusedPrograms], logs }, null, 2));
  if (refusedPrograms.size) process.stdout.write(`note: refused programs: ${[...refusedPrograms].join(", ")}\n`);
  process.stdout.write(`shots: ${results.length} PNGs in ${join(kit.shotsDir, "shots")}; ${marked.length} marked; ${kit.violations.length} visibility violations\n`);
  return marked.length > 0 || kit.violations.length > 0 ? 1 : 0;
}

type V = { size: { name: string; window: [number, number] }; theme: "dark" | "light"; locale: Locale; tag: string };

async function openWindow(kit: FlowKit, host: FlowHost, v: V, partition: string, flowName: string): Promise<BrowserWindow> {
  const [ww, wh] = v.size.window;
  nativeTheme.themeSource = v.theme;
  const win = new BrowserWindow({
    width: ww - kit.frame.w,
    height: wh - kit.frame.h,
    useContentSize: true,
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: v.theme === "dark" ? "#1e1e1e" : "#ffffff",
    webPreferences: { preload: kit.preloadPath, offscreen: true, partition, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, spellcheck: false },
  });
  win.on("show", () => kit.violation(`${flowName} ${v.tag}: window shown`));
  win.on("focus", () => kit.violation(`${flowName} ${v.tag}: window focused`));
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => e.preventDefault());
  kit.hosts.set(wc.id, host);
  host.start(wc);
  await win.loadFile(join(kit.rendererDir, "index.html"));
  const ready = await wc.executeJavaScript(`new Promise((r) => { const t0 = Date.now(); const tick = () => document.querySelector('[data-testid="App"]') ? r(true) : Date.now() - t0 > 8000 ? r(false) : setTimeout(tick, 50); tick(); })`);
  if (!ready) throw new Error("the app never rendered");
  return win;
}

const MODIFIER_BITS = { alt: 1, control: 2, meta: 4, shift: 8 } as const;
const KEY_CODES: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Home: 36, End: 35, ArrowUp: 38, ArrowDown: 40 };

/** Keys as DevTools sends them: the page gets trusted events and compositions; the window is never shown or focused. */
async function keyboard(wc: WebContents, step: { typed?: string; compose?: string[]; open?: boolean; press?: string; code?: string; modifiers?: (keyof typeof MODIFIER_BITS)[] }): Promise<void> {
  if (!wc.debugger.isAttached()) {
    wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  }
  const send = (method: string, params: object) => wc.debugger.sendCommand(method, params);
  if (step.typed !== undefined) return void (await send("Input.insertText", { text: step.typed }));
  if (step.compose) {
    for (const text of step.compose) await send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    if (!step.open) await send("Input.insertText", { text: step.compose.at(-1) ?? "" });
    return;
  }
  const key = step.press!;
  const modifiers = (step.modifiers ?? []).reduce((n, m) => n | MODIFIER_BITS[m], 0);
  const code = step.code ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key);
  const windowsVirtualKeyCode = KEY_CODES[key] ?? (/^Key([A-Z])$/.exec(code)?.[1] ?? key.toUpperCase()).charCodeAt(0);
  const text = modifiers & (MODIFIER_BITS.control | MODIFIER_BITS.alt | MODIFIER_BITS.meta) ? undefined : key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode, modifiers, ...(text ? { text } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers });
}

async function playFlow(kit: FlowKit, flow: Flow, v: V, base: string, index: number, log: string[]): Promise<FlowShot[]> {
  const fx = makeFixture(flow, base);
  const script: Script = { turns: localize(flow.claude.turns, v.locale) as Turn[], used: new Set(), steer: (localize(flow.claude.steer ?? [{ say: { en: "Noted — I'll take that into account.", ko: "알겠어요. 반영할게요." } }], v.locale) as Act[]), locale: v.locale, releases: [], log };
  const settings: AppSettings = { ...DEFAULTS, ...withPaths(flow.settings ?? {}, fx), appearance: v.theme } as AppSettings;
  let bridge = withPaths(flow.bridge ?? {}, fx);
  const engineLog = (line: string) => {
    if (/\b(warn|error)\b/.test(line.slice(0, 8))) log.push(`engine: ${line.slice(0, 400)}`);
    appendFileSync(join(kit.shotsDir, "engine.log"), `[${flow.name} ${v.tag}] ${line}\n`);
  };
  let host = new FlowHost(kit, flow, v.locale, fx, settings, script, bridge, engineLog);
  let errors: string[] = [];
  // One in-memory partition for the run: a restart keeps localStorage, as the app keeps it.
  const partition = () => `flows-${index}`;
  let win = await openWindow(kit, host, v, partition(), flow.name);
  const attach = (w: BrowserWindow) =>
    w.webContents.on("console-message", (details) => {
      if (details.level === "error") errors.push(`console: ${details.message.slice(0, 300)}`);
    });
  attach(win);
  const out: FlowShot[] = [];
  let n = 0;
  const steps = withPaths(flow.steps, fx);
  try {
    await sleep(400);
    for (const raw of steps) {
      const step = localize(raw, v.locale) as Record<string, unknown>;
      if (typeof step.shot === "string") {
        n += 1;
        out.push(await shoot(kit, win.webContents, flow.name, `${String(n).padStart(2, "0")}-${step.shot}`, v.tag, errors));
        errors = [];
        continue;
      }
      if (step.claude === "release") {
        for (const r of script.releases.splice(0)) r();
        await sleep(300);
        continue;
      }
      if (typeof step.until === "string") {
        const pred = new Function("s", `return (${step.until});`) as (s: unknown) => boolean;
        const deadline = Date.now() + (typeof step.timeoutMs === "number" ? step.timeoutMs : 30_000); // a busy machine takes its time; a wait that comes true ends at once
        let ok = false;
        while (Date.now() < deadline) {
          try {
            if (pred(host.engine.state)) {
              ok = true;
              break;
            }
          } catch {
            // not there yet
          }
          await sleep(60);
        }
        if (!ok) errors.push(`step: never true: ${step.until} (phase ${host.engine.state.gate.phase}, error ${host.engine.state.lastError ?? "none"})`);
        await sleep(250);
        continue;
      }
      if (isPlainObject(step.disk)) {
        const d = step.disk as { path: string; content?: string; append?: string; repo?: "repo" | "repo2" };
        const file = join(d.repo === "repo2" ? fx.repo2! : fx.repo, d.path);
        const before = (() => {
          try {
            return readFileSync(file, "utf8");
          } catch {
            return "";
          }
        })();
        writeFileSync(file, d.content ?? before + (d.append ?? ""));
        await sleep(300);
        continue;
      }
      if (isPlainObject(step.onDisk)) {
        const d = step.onDisk as { path: string; content: string };
        const got = readFileSync(join(fx.repo, d.path), "utf8");
        if (got !== d.content) errors.push(`step: ${d.path} on disk is ${JSON.stringify(got.slice(0, 400))}, not ${JSON.stringify(d.content.slice(0, 400))}`);
        else log.push(`onDisk ${d.path}: ${JSON.stringify(got.slice(0, 200))}`);
        continue;
      }
      if (typeof step.typed === "string" || Array.isArray(step.compose) || typeof step.press === "string") {
        await keyboard(win.webContents, step as Parameters<typeof keyboard>[1]);
        await sleep(150);
        continue;
      }
      if (step.leaveEdit === true) {
        ipcMain.removeAllListeners("shots:leaveEditAnswer");
        ipcMain.once("shots:leaveEditAnswer", (_e, ok: unknown) => log.push(`leaveEdit: ${ok === true ? "the window may close" : "the window stays"}`));
        win.webContents.send("shots:leaveEdit", true);
        await sleep(300);
        continue;
      }
      if (Array.isArray(step.git)) {
        try {
          git(step.in === "repo2" ? fx.repo2! : fx.repo, ...(step.git as string[]));
        } catch (e) {
          errors.push(`step: git ${(step.git as string[]).join(" ")} failed: ${String(e).slice(0, 200)}`);
        }
        continue;
      }
      if (isPlainObject(step.upstream)) {
        const u = step.upstream as { files: Record<string, string>; message: string };
        git(fx.upstream!, "pull", "-q", "--ff-only");
        writeTree(fx.upstream!, u.files);
        git(fx.upstream!, "add", "-A");
        git(fx.upstream!, "-c", "user.name=Teammate", "-c", "user.email=teammate@example.com", "commit", "-qm", u.message);
        git(fx.upstream!, "push", "-q");
        continue;
      }
      if (step.restart === true) {
        kit.hosts.delete(win.webContents.id);
        win.destroy();
        await host.dispose();
        if (isPlainObject(step.bridge)) bridge = { ...bridge, ...(step.bridge as Record<string, unknown>) };
        host = new FlowHost(kit, flow, v.locale, fx, settings, script, bridge, engineLog);
        win = await openWindow(kit, host, v, partition(), flow.name);
        attach(win);
        await sleep(600);
        continue;
      }
      if (isPlainObject(step.bridge)) {
        bridge = { ...bridge, ...(step.bridge as Record<string, unknown>) };
        host.bridge = bridge;
        continue;
      }
      if (isPlainObject(step.updateStatus)) {
        bridge = { ...bridge, updateStatus: step.updateStatus };
        host.bridge = bridge;
        win.webContents.send("shots:update", step.updateStatus);
        await sleep(300);
        continue;
      }
      if (typeof step.assert === "string") {
        const value = await win.webContents.executeJavaScript(step.assert).catch((e: unknown) => `error: ${String(e)}`);
        if (value !== true) errors.push(`step: not true: ${String(step.label ?? step.assert).slice(0, 120)} (${JSON.stringify(value)?.slice(0, 200)})`);
        continue;
      }
      if (typeof step.probe === "string") {
        // A page expression whose value goes to report.json's log (what a tooltip says, whether a button is off, …).
        const value = await win.webContents.executeJavaScript(step.probe).catch((e: unknown) => `error: ${String(e)}`);
        log.push(`probe ${String(step.label ?? step.probe).slice(0, 80)}: ${JSON.stringify(value).slice(0, 1500)}`);
        continue;
      }
      if (typeof step.wait === "number") {
        await sleep(step.wait);
        continue;
      }
      if (step.press !== undefined) {
        const miss = await kit.press(win.webContents, step.press);
        if (miss) errors.push(`step: ${miss}`);
        continue;
      }
      if (isPlainObject(step.menu)) {
        win.webContents.send("shots:menu", step.menu);
        await sleep(200);
        continue;
      }
      if (step.click !== undefined) {
        // A synthetic click reaches a control under an open modal dialog, which a user's click never would: such a step
        // is a mistake of the flow (the dialog was not answered), so it is reported, not played.
        const t = step.click as string | { testid?: string; selector?: string };
        const sel = typeof t === "string" ? `[data-testid="${t}"]` : t.testid ? `[data-testid="${t.testid}"]` : (t.selector ?? "");
        const behind = (await win.webContents.executeJavaScript(
          `(() => { const m = [...document.querySelectorAll('[role=dialog][aria-modal=true]')].pop(); if (!m) return null; const el = ${JSON.stringify(sel)} ? document.querySelector(${JSON.stringify(sel)}) : null; return el && !m.contains(el) ? (m.getAttribute('aria-label') || m.textContent.trim().slice(0, 60)) : null; })()`,
        )) as string | null;
        if (behind) {
          errors.push(`step: click ${JSON.stringify(step.click)} is behind the open dialog "${behind}" — not played`);
          continue;
        }
      }
      const err = (await win.webContents.executeJavaScript(kit.pageStep(step))) as string | null;
      if (err) errors.push(`step: ${err}`);
      await sleep(150);
    }
  } catch (e) {
    errors.push(`flow: ${e instanceof Error ? e.message : String(e)}`);
    out.push({ flow: flow.name, shot: "aborted", file: "", variant: v.tag, findings: [], errors });
  } finally {
    kit.hosts.delete(win.webContents.id);
    win.destroy();
    await host.dispose();
    await session.fromPartition(`flows-${index}`).clearStorageData().catch(() => undefined);
  }
  if (errors.length > 0 && out.length > 0) out[out.length - 1]!.errors.push(...errors.map((e) => `after: ${e}`));
  return out;
}

async function shoot(kit: FlowKit, wc: WebContents, flow: string, shot: string, tag: string, errors: string[]): Promise<FlowShot> {
  await wc.executeJavaScript(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))`);
  await sleep(350);
  if (process.env.SHOTS_PROBE) process.stdout.write(`probe ${flow} ${shot} ${tag}: ${JSON.stringify(await wc.executeJavaScript(process.env.SHOTS_PROBE).catch((e: unknown) => String(e)))}\n`);
  // The user's real home (run.mjs gives this process another HOME): its path in any text is a HOME finding.
  const findings = (await wc.executeJavaScript(`(${layoutCheck.toString()})(${JSON.stringify({ home: process.env.SHOTS_REAL_HOME ?? homedir() })})`)) as LayoutFinding[];
  const image = await wc.capturePage();
  if (image.isEmpty() || kit.varied(image.toBitmap()) < 0.01) findings.push({ kind: "BLANK", what: "the shot is one colour", rect: null });
  const file = join(kit.shotsDir, "shots", `${flow}--${shot}--${tag}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, image.toPNG());
  return { flow, shot, file, variant: tag, findings, errors: [...errors] };
}
