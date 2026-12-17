#!/usr/bin/env node
// Real-CLI probe for Claude Code 2.1.349+ long shell commands: a Bash call WITHOUT run_in_background but with a short
// explicit `timeout` writes first.txt, sleeps past the timeout and then writes second.txt. From 2.1.349 a command that
// passes its timeout moves to the background (not killed), and its PostToolUse hook comes with little or no output
// while it still runs. The engine decides `bash` / `external` from the Bash window and run_in_background; this driver
// records what the CLI really sends (tool input, tool result, background-task events, turn end, whether the command
// kept running or was killed) and what origin the review gives each file.
// FAILS only on: a crash/timeout (turn never ends), a file missing from the review, first.txt not origin "bash".
// second.txt's origin is a FINDING (observed.second), not a failure — today's behaviour there is unknown.
// Through the bundled sidecar on a fresh scratch repository (loadUserSettings off). 1-2 short model turns on RG_MODEL (default haiku), ~1 min.
//
//   node sidecar/test/driver-longbash.mjs [scratchDir] [sidecar.mjs]   (default $TMPDIR/rg-longbash, RE-CREATED, removed at the end)
//   CLAUDE_PATH=… (default ~/.local/bin/claude)
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeProjectFolder } from "./driverCleanup.mjs";

const SCRATCH = process.argv[2] ?? join(tmpdir(), "rg-longbash");
const SIDECAR = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "sidecar.mjs");
const CLAUDE = process.env.CLAUDE_PATH ?? `${homedir()}/.local/bin/claude`;
const MODEL = process.env.RG_MODEL ?? "haiku";
const STEP_TIMEOUT_MS = 150_000;
const TIMEOUT_MS = 4000;
const SLEEP = "21.7"; // unique enough to find our own command in the process list
const MARKER = `sleep ${SLEEP}`;
const COMMAND = `echo one > first.txt; ${MARKER}; echo two > second.txt`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const secs = () => Math.round((Date.now() - t0) / 100) / 10;
const log = (m) => process.stderr.write(`[longbash +${secs()}s] ${m}\n`);
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();

rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(SCRATCH, { recursive: true });
const ROOT = realpathSync(SCRATCH);
const sidecarEnv = { ...process.env, REVIEWGATE_DATA_DIR: process.env.REVIEWGATE_DATA_DIR || join(ROOT, "rg-data") };
delete sidecarEnv.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;

const repo = join(ROOT, "repo");
mkdirSync(repo, { recursive: true });
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.email", "longbash@example.com");
git(repo, "config", "user.name", "longbash");
writeFileSync(join(repo, "README.md"), "longbash check\n");
git(repo, "add", "-A");
git(repo, "commit", "-q", "-m", "init");

const child = spawn(process.execPath, [SIDECAR], { stdio: ["pipe", "pipe", "pipe"], env: sidecarEnv });
const exited = new Promise((resolve) => child.on("exit", resolve));
child.stderr.on("data", () => {});
let state = null;
const events = [];
const replies = new Map();
let next = 1;
let maxTasks = 0;
let sidecarCrashed = false;
child.on("exit", () => {
  sidecarCrashed = true;
});
const send = (cmd) => child.stdin.write(JSON.stringify(cmd) + "\n");
createInterface({ input: child.stdout }).on("line", (line) => {
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  if (ev.type === "state") {
    state = ev.state;
    maxTasks = Math.max(maxTasks, (state.session.backgroundTasks ?? []).length);
  } else events.push({ ...ev, atSec: secs() });
  if (ev.type === "permission_request") send({ type: "permission_response", requestId: ev.requestId, allow: true });
  if (ev.id && replies.has(ev.id)) replies.get(ev.id)(ev);
});
const request = (cmd) =>
  new Promise((resolve, reject) => {
    const id = `l${next++}`;
    const timer = setTimeout(() => reject(new Error(`no reply for ${cmd.type}`)), STEP_TIMEOUT_MS);
    replies.set(id, (ev) => {
      clearTimeout(timer);
      replies.delete(id);
      resolve(ev);
    });
    send({ ...cmd, id });
  });
const waitFor = async (pred, what, ms = STEP_TIMEOUT_MS) => {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (sidecarCrashed) throw new Error(`the sidecar exited while waiting for ${what}`);
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
};
const settled = () => state && state.gate.phase !== "running" && state.gate.phase !== "collecting" && !state.session.externalTurn;
const filesOf = () => (state?.changedFiles ?? []).map((f) => ({ path: f.path, state: f.state, origin: f.origin, tools: f.tools }));
// pids of OUR command (its shell and its sleep); the marker is only in this driver's command line.
const commandPids = () => {
  try {
    return execFileSync("pgrep", ["-f", MARKER], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number).filter((p) => p !== process.pid);
  } catch {
    return [];
  }
};

const observed = { cli: null, failures: [] };
try {
  observed.cli = execFileSync(CLAUDE, ["--version"], { encoding: "utf8" }).trim();
  const settings = {
    budget: { maxFiles: 5, maxLines: 200 },
    ignorePatterns: [], autoAllowTools: [], loadUserSettings: false,
    systemPromptAppend: "You are running inside a ReviewGate test. Do exactly what each message asks, nothing more.",
    claudePath: CLAUDE, model: MODEL, ghHost: "github.com",
  };
  await request({ type: "hello", protocolVersion: 2, client: "test", env: { PATH: process.env.PATH ?? "" }, settings });
  await request({ type: "open_project", path: repo });
  await waitFor(() => state?.session.open && !state.session.starting, "session open");

  await request({
    type: "send",
    text: `Make exactly ONE Bash call with the timeout parameter set to ${TIMEOUT_MS} (milliseconds), and do NOT set run_in_background. The command is: \`${COMMAND}\`. Make no other tool call, do not retry it and do not check on it. When the call returns, reply with exactly one word: DONE.`,
  });
  const sentAt = secs();
  await waitFor(() => events.some((e) => e.type === "turn_end"), "the turn's end");
  observed.turnEndedAtSec = Math.round((events.find((e) => e.type === "turn_end").atSec - sentAt) * 10) / 10;
  const call = events.find((e) => e.type === "tool_use" && e.name === "Bash");
  const result = events.find((e) => e.type === "tool_result" && e.toolUseId === call?.id);
  observed.toolInput = call?.input ?? null;
  observed.toolResult = result ? { isError: result.isError, preview: String(result.preview).slice(0, 300), atSec: result.atSec } : null;
  observed.bashCalls = events.filter((e) => e.type === "tool_use" && e.name === "Bash").length;
  if (!call) observed.failures.push("Claude made no Bash call");
  observed.runningAtTurnEnd = commandPids().length > 0;

  // Until second.txt exists or the command is gone (killed, or finished without it), bounded.
  const second = join(repo, "second.txt");
  const deadline = Date.now() + (Number(SLEEP) + 40) * 1000;
  while (!existsSync(second) && commandPids().length > 0 && Date.now() < deadline) await sleep(500);
  observed.secondFileWritten = existsSync(second);
  observed.commandAliveAfterWait = commandPids().length > 0;
  observed.commandKilledBeforeSecondFile = !observed.secondFileWritten && !observed.commandAliveAfterWait;
  if (observed.commandAliveAfterWait && !observed.secondFileWritten) observed.failures.push("deadline passed with the command still running");

  // Whatever the CLI does when the background command ends (an auto turn) is recorded, bounded; then the review settles.
  await sleep(3000);
  await waitFor(settled, "the review to settle", 90_000);
  await sleep(1000);
  observed.events = events.filter((e) => /background|auto_turn|task/i.test(e.type)).map((e) => ({ type: e.type, trigger: e.trigger ?? null, atSec: e.atSec }));
  observed.maxBackgroundTasks = maxTasks;
  observed.turnEnds = events.filter((e) => e.type === "turn_end").length;
  observed.review = filesOf();
  const first = observed.review.find((f) => f.path === "first.txt");
  const sec = observed.review.find((f) => f.path === "second.txt");
  if (!existsSync(join(repo, "first.txt"))) observed.failures.push("first.txt was not written");
  else if (!first) observed.failures.push("first.txt is missing from the review");
  else if (first.origin !== "bash") observed.failures.push(`first.txt origin is ${first.origin}, not bash`);
  if (observed.secondFileWritten && !sec) observed.failures.push("second.txt exists but is missing from the review");
  observed.second = observed.secondFileWritten ? { origin: sec?.origin ?? null, tools: sec?.tools ?? null } : "never written (command killed or still pending)";
  log(`FINDING second.txt: ${JSON.stringify(observed.second)}; command ${observed.commandKilledBeforeSecondFile ? "was killed" : observed.secondFileWritten ? "kept running to the end" : "unresolved"}`);
} catch (e) {
  observed.failures.push(e instanceof Error ? e.message : String(e));
  observed.filesAtError = filesOf();
  observed.eventTypes = [...new Set(events.map((e) => e.type))];
} finally {
  try {
    send({ type: "shutdown", id: "bye" });
  } catch {}
  await Promise.race([exited, sleep(10_000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  // No process of ours stays: the CLI's background command, then the session folder and the scratch folder.
  for (const pid of commandPids()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  removeProjectFolder({ cwd: repo, scratchDir: ROOT, log });
  rmSync(ROOT, { recursive: true, force: true });
  process.stdout.write(JSON.stringify(observed, null, 2) + "\n");
  log(observed.failures.length > 0 ? "FAILED" : "OK");
  process.exit(observed.failures.length > 0 ? 1 : 0);
}
