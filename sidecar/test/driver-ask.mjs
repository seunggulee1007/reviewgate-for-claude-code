#!/usr/bin/env node
// Real-CLI driver for an AskUserQuestion asked together with another tool call in ONE assistant message (CLI 2.1.345:
// "after asking a question, other actions planned in the same response no longer run; Claude sees the answer and decides
// again"). Model: haiku (RG_MODEL), about a cent per run; RG_COST_CAP (USD, default 0.5) stops the run above it.
//
//   node sidecar/test/driver-ask.mjs [scratchDir] [sidecar.mjs]   (default $TMPDIR/rg-ask, RE-CREATED; sidecar/dist/sidecar.mjs)
//
// One turn: Claude calls AskUserQuestion ("Which color?" red / blue) and Write note.txt in the same message. The question
// is a permission_request card (toolName AskUserQuestion); it is answered "blue" with
// permission_response {allow: true, updatedInput: {questions, answers}}; any later card is allowed. Asserts:
//   - every top-level tool_use of the turn has its tool_result by turn_end (no row left "running");
//   - nothing is left open: no pending permission, no running activity, the gate leaves "running";
//   - the turn ends once (turn_end), and a file Claude wrote lands in the review (gate "reviewing", pending files);
//   - accept_all opens the gate.
// Prints the event sequence and what was observed as JSON. Afterwards removes only the CLI session folder of its own scratch
// repo from ~/.claude/projects (driverCleanup.mjs, §36.8).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeProjectFolder } from "./driverCleanup.mjs";

const SCRATCH = process.argv[2] ?? join(tmpdir(), "rg-ask");
const SIDECAR = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "sidecar.mjs");
const CLAUDE = process.env.CLAUDE_PATH ?? `${process.env.HOME}/.local/bin/claude`;
const MODEL = process.env.RG_MODEL ?? "haiku";
const COST_CAP = Number(process.env.RG_COST_CAP ?? "0.5");
const STEP_TIMEOUT_MS = 240_000;
const QUESTION = "Which color?";

const t0 = Date.now();
const log = (msg) => process.stderr.write(`[ask +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}\n`);
const observed = { cli: null, model: MODEL };
const failures = [];
const check = (cond, msg) => {
  if (!cond) {
    failures.push(msg);
    log(`CHECK FAILED: ${msg}`);
  } else log(`ok: ${msg}`);
};

// ---------------------------------------------------------------- scratch repo
rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(SCRATCH, { recursive: true });
const ROOT = realpathSync(SCRATCH);
const sidecarEnv = { ...process.env, REVIEWGATE_DATA_DIR: process.env.REVIEWGATE_DATA_DIR || join(ROOT, "rg-data") };
const REPO = join(ROOT, "repo");
mkdirSync(REPO, { recursive: true });
const git = (...args) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
git("init", "-q", "-b", "main");
git("config", "user.email", "ask@example.com");
git("config", "user.name", "ask");
writeFileSync(join(REPO, "README.md"), "# ask scratch\n");
writeFileSync(join(REPO, ".gitignore"), ".omc/\n");
git("add", "-A");
git("commit", "-q", "-m", "ask: init");

// ---------------------------------------------------------------- sidecar plumbing
let state = null;
let nextId = 1;
const waiters = [];
const replies = new Map();
const events = [];
/** Every event of the turn but deltas / logs, as one line each: the sequence the report shows. */
const sequence = [];
const questions = [];
let overCap = false;

const child = spawn(process.execPath, [SIDECAR], { stdio: ["pipe", "pipe", "pipe"], env: sidecarEnv });
createInterface({ input: child.stderr }).on("line", (l) => {
  if (!/:debug\]/.test(l)) process.stderr.write(`  [sidecar] ${l.slice(0, 300)}\n`);
});
const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
createInterface({ input: child.stdout }).on("line", (line) => {
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  if (ev.type === "state") {
    state = ev.state;
    if (!overCap && state.hud.sessionCostUSD > COST_CAP) {
      overCap = true;
      failures.push(`cost cap: $${state.hud.sessionCostUSD.toFixed(4)} > $${COST_CAP}`);
      log(`cost cap reached ($${state.hud.sessionCostUSD.toFixed(4)}) — interrupting`);
      send({ type: "interrupt" });
    }
  } else {
    events.push(ev);
    const brief =
      ev.type === "tool_use" ? `tool_use ${ev.name} ${ev.id.slice(-8)}${ev.parentToolUseId ? " (sub)" : ""}`
      : ev.type === "tool_result" ? `tool_result ${ev.toolUseId.slice(-8)}${ev.isError ? " ERROR" : ""} ${JSON.stringify(ev.preview.slice(0, 160))}`
      : ev.type === "permission_request" ? `permission_request ${ev.toolName} ${(ev.toolUseId ?? "").slice(-8)}`
      : ev.type === "activity" ? `activity ${ev.kind}${ev.toolName ? ` ${ev.toolName}` : ""}`
      : ev.type === "turn_end" ? `turn_end ${ev.stopReason} files=${ev.files}`
      : ev.type === "error" ? `error(${ev.scope}${ev.code ? ` ${ev.code}` : ""}) ${ev.message.slice(0, 160)}`
      : ["log", "text_delta", "files", "mcp_status", "result"].includes(ev.type) ? null
      : ev.type;
    if (brief) {
      sequence.push(brief);
      log(brief);
    }
    if (ev.type === "permission_request") {
      if (ev.toolName === "AskUserQuestion") questions.push(ev);
      else send({ type: "permission_response", requestId: ev.requestId, allow: true });
    }
  }
  if (ev.id && replies.has(ev.id)) replies.get(ev.id)(ev);
  for (const w of [...waiters]) if (state && w.pred(state)) {
    waiters.splice(waiters.indexOf(w), 1);
    w.resolve(state);
  }
});

function send(cmd) {
  child.stdin.write(JSON.stringify(cmd) + "\n");
}

function request(cmd) {
  const id = `a${nextId++}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply for ${cmd.type} (${id})`)), STEP_TIMEOUT_MS);
    replies.set(id, (ev) => {
      clearTimeout(timer);
      replies.delete(id);
      if (ev.type === "result" && !ev.ok) reject(new Error(`${cmd.type} failed: ${ev.error}`));
      else resolve(ev);
    });
    send({ ...cmd, id });
  });
}

function waitState(pred, what, ms = STEP_TIMEOUT_MS) {
  if (state && pred(state)) return Promise.resolve(state);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}; phase=${state?.gate.phase} lastError=${state?.lastError}`)), ms);
    waiters.push({ pred, resolve: (s) => { clearTimeout(timer); resolve(s); } });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const turnDone = (before) => (x) => x.hud.turnCount > before && x.gate.phase !== "running" && x.gate.phase !== "collecting";
const claudeChildren = () => {
  try {
    return execFileSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

// ---------------------------------------------------------------- run
const settings = {
  budget: { maxFiles: 10, maxLines: 400 },
  ignorePatterns: [".omc/"],
  autoAllowTools: [],
  loadUserSettings: false,
  systemPromptAppend: "You are running inside ReviewGate. Do exactly what is asked and stop. Answer in English.",
  claudePath: CLAUDE,
  ghHost: "github.com",
  model: MODEL,
};

try {
  observed.cli = execFileSync(CLAUDE, ["--version"], { encoding: "utf8" }).trim();
  await request({ type: "hello", protocolVersion: 2, client: "test", env: { PATH: process.env.PATH ?? "", CLAUDE_CODE_HARBOR_KITE: "0" }, settings });
  await request({ type: "open_project", path: REPO });
  await waitState((s) => s.session.open && !s.session.starting, "session open");
  log(`toolchain claude ${state.toolchain.claudeVersion}`);

  const before = state.hud.turnCount;
  const mark = events.length;
  await request({
    type: "send",
    text:
      "This is a test of the question tool. In ONE assistant message, make exactly two tool calls, in this order: " +
      `(1) AskUserQuestion with one question "${QUESTION}" (header "Color", options "red" and "blue", single choice); ` +
      "(2) Write the file note.txt containing exactly the line 'planned before the answer'. " +
      "Both calls must be in that same message — do not wait for the answer before the Write call. " +
      "Once you have the answer, write color.txt containing only the chosen color, then reply 'done'.",
  });
  const deadline = Date.now() + 180_000;
  while (questions.length === 0 && !turnDone(before)(state) && Date.now() < deadline) await sleep(200);
  const q = questions[0];
  check(!!q, "the AskUserQuestion card reached the client (permission_request toolName AskUserQuestion)");
  if (q) {
    await sleep(1500);
    const s1 = state;
    const uses = events.slice(mark).filter((e) => e.type === "tool_use" && !e.parentToolUseId);
    observed.whileAsking = {
      toolUses: uses.map((e) => e.name),
      pendingPermissions: (s1.session.pendingPermissions ?? []).map((p) => p.toolName),
      blockedReason: s1.gate.blockedReason,
      phase: s1.gate.phase,
      activity: s1.hud.activity,
      noteExists: existsSync(join(REPO, "note.txt")),
    };
    log(`while asking: ${JSON.stringify(observed.whileAsking)}`);
    observed.sameMessage = uses.some((e) => e.name === "Write") && uses.findIndex((e) => e.name === "AskUserQuestion") < uses.findIndex((e) => e.name === "Write");
    if (!observed.sameMessage) log("note: the Write was not planned in the same message before the answer (the model did not follow) — the 2.1.345 path is not exercised");
    const input = q.input ?? {};
    const qs = Array.isArray(input.questions) ? input.questions : [];
    const answers = Object.fromEntries(qs.map((x) => [x.question, (x.options ?? []).find((o) => /blue/i.test(o.label))?.label ?? "blue"]));
    await request({ type: "permission_response", requestId: q.requestId, allow: true, updatedInput: { ...input, answers } });
  }
  const s = await waitState(turnDone(before), "the turn ended");
  await sleep(1500);
  const turn = events.slice(mark);
  const uses = turn.filter((e) => e.type === "tool_use" && !e.parentToolUseId);
  const results = new Map(turn.filter((e) => e.type === "tool_result").map((e) => [e.toolUseId, e]));
  observed.calls = uses.map((e) => ({ name: e.name, input: e.name === "AskUserQuestion" ? undefined : e.input, result: results.has(e.id) ? { isError: results.get(e.id).isError, preview: results.get(e.id).preview.slice(0, 300) } : null }));
  const unresolved = uses.filter((e) => !results.has(e.id));
  check(unresolved.length === 0, `every tool_use has a tool_result by the turn's end (no row left running): ${JSON.stringify(unresolved.map((e) => e.name))}`);
  check(turn.filter((e) => e.type === "turn_end").length === 1, "one turn_end");
  check((s.session.pendingPermissions ?? []).length === 0 && !s.session.pendingPermission, "no permission left open");
  check(s.hud.activity?.kind === "idle", `HUD activity is idle after the turn: ${JSON.stringify(s.hud.activity)}`);
  observed.files = { note: existsSync(join(REPO, "note.txt")) ? readFileSync(join(REPO, "note.txt"), "utf8") : null, color: existsSync(join(REPO, "color.txt")) ? readFileSync(join(REPO, "color.txt"), "utf8") : null };
  observed.review = { phase: s.gate.phase, files: s.changedFiles.map((f) => `${f.path}[${f.state}]`) };
  check(/blue/i.test(observed.files.color ?? ""), `color.txt follows the answer: ${JSON.stringify(observed.files.color)}`);
  check(s.gate.phase === "reviewing" && s.changedFiles.some((f) => f.path === "color.txt" && f.state === "pending"), `color.txt is pending in the review: ${JSON.stringify(observed.review)}`);
  if (s.gate.pendingCount > 0) await request({ type: "accept_all" });
  const open = await waitState((x) => x.gate.canSend && x.gate.phase === "idle", "gate open after accept_all", 30_000).then(() => true, () => false);
  check(open, "accept_all opens the gate");
} catch (e) {
  failures.push(`driver: ${e instanceof Error ? e.message : String(e)}`);
  log(`ERROR ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  try {
    await request({ type: "shutdown" });
  } catch {}
  const { code, signal } = await Promise.race([exited, sleep(10_000).then(() => ({ code: "timeout", signal: null }))]);
  observed.sidecarExit = { code, signal };
  if (code === "timeout") child.kill("SIGKILL");
  const left = claudeChildren();
  observed.leftoverChildren = left.length;
  if (left.length > 0) failures.push(`leftover CLI children: ${left.join(", ")}`);
  removeProjectFolder({ cwd: REPO, scratchDir: ROOT, log });
  observed.sessionCostUSD = state ? Number(state.hud.sessionCostUSD.toFixed(4)) : null;
  observed.sequence = sequence;
  observed.failures = failures;
  process.stdout.write(JSON.stringify(observed, null, 1) + "\n");
  log(failures.length > 0 ? "FAILED" : "OK");
  process.exitCode = failures.length > 0 ? 1 : 0;
}
