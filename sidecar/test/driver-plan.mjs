#!/usr/bin/env node
// Real-CLI driver for the plan proposal flow (docs/PROTOCOL.md §11, docs/M20-MODES.md): plan mode → Claude plans and calls
// ExitPlanMode → the engine turns it into plan_proposed (never a card, a tool_use or a tool_result of its own) → plan_response
// approve → the follow-up turn makes the change and it is reviewed. Model: haiku (RG_MODEL), about a cent per run;
// RG_COST_CAP (USD, default 0.5) stops the run above it. driver-v2's M20 block covers the same flow inside a long run on a
// prepared repo; this one fits scripts/verify-cli.sh.
//
//   node sidecar/test/driver-plan.mjs [scratchDir] [sidecar.mjs]   (default $TMPDIR/rg-plan, RE-CREATED; sidecar/dist/sidecar.mjs)
//
// Asserts: one plan_proposed with plan text, mirrored in state.session.pendingPlan; no ExitPlanMode card / tool_use /
// "Plan received" result; nothing written into the repo and no outside edit during planning; every tool_use of both turns
// has its tool_result (no row left running); approve → plan_approved, mode default, pendingPlan cleared; the implementation
// turn ends in a review with NOTES.md pending and its turn_summary maps a plan step to it; accept_all opens the gate.
// Prints the event sequence and what was observed as JSON. Afterwards removes only what its own run made the CLI
// create in ~/.claude: the session folder of the scratch repo and the plan file plan_proposed reported (driverCleanup.mjs, §36.8).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listPlans, removePlanFile, removeProjectFolder } from "./driverCleanup.mjs";

const SCRATCH = process.argv[2] ?? join(tmpdir(), "rg-plan");
const SIDECAR = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "sidecar.mjs");
const CLAUDE = process.env.CLAUDE_PATH ?? `${process.env.HOME}/.local/bin/claude`;
const MODEL = process.env.RG_MODEL ?? "haiku";
const COST_CAP = Number(process.env.RG_COST_CAP ?? "0.5");
const STEP_TIMEOUT_MS = 240_000;
const NOTES = "NOTES.md";

const t0 = Date.now();
const log = (msg) => process.stderr.write(`[plan +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}\n`);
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
const PLANS_BEFORE = listPlans();
mkdirSync(REPO, { recursive: true });
const git = (...args) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
git("init", "-q", "-b", "main");
git("config", "user.email", "plan@example.com");
git("config", "user.name", "plan");
writeFileSync(join(REPO, "README.md"), "# plan scratch\n");
writeFileSync(join(REPO, ".gitignore"), ".omc/\n");
git("add", "-A");
git("commit", "-q", "-m", "plan: init");

// ---------------------------------------------------------------- sidecar plumbing
let state = null;
let nextId = 1;
const waiters = [];
const replies = new Map();
const events = [];
/** Every event of the turn but deltas / logs, as one line each: the sequence the report shows. */
const sequence = [];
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
      : ev.type === "plan_proposed" ? `plan_proposed ${ev.path === null ? "(no file)" : "(plan file)"} ${ev.plan.length} chars`
      : ev.type === "plan_approved" ? `plan_approved ${ev.mode}`
      : ev.type === "error" ? `error(${ev.scope}${ev.code ? ` ${ev.code}` : ""}) ${ev.message.slice(0, 160)}`
      : ["log", "text_delta", "files", "mcp_status", "result"].includes(ev.type) ? null
      : ev.type;
    if (brief) {
      sequence.push(brief);
      log(brief);
    }
    if (ev.type === "permission_request") {
      send({ type: "permission_response", requestId: ev.requestId, allow: true });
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
  const id = `p${nextId++}`;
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

/** Top-level tool_use events since `mark` without a tool_result (a row the client would leave "running"). */
const unresolved = (mark) => {
  const results = new Set(events.slice(mark).filter((e) => e.type === "tool_result").map((e) => e.toolUseId));
  return events.slice(mark).filter((e) => e.type === "tool_use" && !results.has(e.id)).map((e) => e.name);
};
const since = (mark, type) => events.slice(mark).filter((e) => e.type === type);

try {
  observed.cli = execFileSync(CLAUDE, ["--version"], { encoding: "utf8" }).trim();
  await request({ type: "hello", protocolVersion: 2, client: "test", env: { PATH: process.env.PATH ?? "", CLAUDE_CODE_HARBOR_KITE: "0" }, settings });
  await request({ type: "open_project", path: REPO });
  await waitState((s) => s.session.open && !s.session.starting, "session open");
  log(`toolchain claude ${state.toolchain.claudeVersion}`);

  await request({ type: "set_permission_mode", mode: "plan" });
  let s = await waitState((x) => x.session.permissionMode === "plan", "plan mode");
  check(s.session.pendingPlan === null, "no plan pending before the planning turn");
  const outsideBefore = JSON.stringify(s.gate.changedOutside);
  let before = s.hud.turnCount;
  let mark = events.length;
  await request({
    type: "send",
    text:
      `Plan adding a new file ${NOTES} that contains the single line 'notes'. The plan must be a numbered list with exactly one step, ` +
      `and that step must name ${NOTES}. Do not write anything yet; present the plan for approval.`,
  });
  s = await waitState(turnDone(before), "planning turn");
  await sleep(500);
  const proposals = since(mark, "plan_proposed");
  observed.planning = {
    toolUses: since(mark, "tool_use").map((e) => e.name),
    cards: since(mark, "permission_request").map((e) => e.toolName),
    proposals: proposals.map((p) => ({ pathKind: p.path === null ? null : "plan file", chars: p.plan.length, steps: p.steps?.length ?? null })),
    pendingPlan: s.session.pendingPlan ? { chars: s.session.pendingPlan.plan.length, at: !!s.session.pendingPlan.at } : null,
    phase: s.gate.phase,
  };
  check(proposals.length === 1, `exactly one plan_proposed: ${proposals.length}`);
  const plan = proposals[0];
  check(!!plan && plan.plan.trim().length > 20, `plan text is non-empty: ${JSON.stringify(plan?.plan.slice(0, 80))}`);
  check(!!plan && (plan.path === null || plan.path.startsWith(`${process.env.HOME}/.claude/plans/`)), "the plan file lives in ~/.claude/plans (or none)");
  check(!!plan && s.session.pendingPlan?.plan === plan.plan && s.session.pendingPlan?.path === plan.path, "state.session.pendingPlan mirrors plan_proposed");
  check(!since(mark, "permission_request").some((p) => p.toolName === "ExitPlanMode"), "no ExitPlanMode card");
  check(!since(mark, "tool_use").some((t) => t.name === "ExitPlanMode"), "no ExitPlanMode tool_use row");
  check(!since(mark, "tool_result").some((r) => r.preview.includes("Plan received")), "no tool_result carrying ExitPlanMode's deny");
  check(unresolved(mark).length === 0, `planning: every tool_use has a tool_result: ${JSON.stringify(unresolved(mark))}`);
  check(!existsSync(join(REPO, NOTES)) && s.changedFiles.length === 0, `plan mode wrote nothing into the repo: ${JSON.stringify(s.changedFiles.map((f) => f.path))}`);
  check(JSON.stringify(s.gate.changedOutside) === outsideBefore, `no outside edit (the plan file is bookkeeping): ${JSON.stringify(s.gate.changedOutside)}`);
  check(s.gate.canSend && s.gate.phase === "idle", `the gate is open with the plan pending: ${s.gate.phase}`);

  if (plan) {
    before = state.hud.turnCount;
    mark = events.length;
    await request({ type: "plan_response", approve: true, mode: "default" });
    s = await waitState((x) => x.session.permissionMode === "default", "mode switched by the approval");
    check(s.session.pendingPlan === null, "pendingPlan cleared by the approval");
    check(since(mark, "plan_approved").length === 1 && since(mark, "plan_approved")[0].mode === "default", "plan_approved {mode: default}");
    s = await waitState(turnDone(before), "implementation turn");
    await sleep(500);
    const sums = since(mark, "turn_summary");
    observed.implementation = {
      toolUses: since(mark, "tool_use").map((e) => e.name),
      cards: since(mark, "permission_request").map((e) => e.toolName),
      review: { phase: s.gate.phase, files: s.changedFiles.map((f) => `${f.path}[${f.state}]`) },
      summaryPlan: sums[0]?.plan ? { steps: sums[0].plan.steps.map((st) => st.files), unplannedFiles: sums[0].plan.unplannedFiles } : null,
      notes: existsSync(join(REPO, NOTES)) ? readFileSync(join(REPO, NOTES), "utf8") : null,
    };
    check(since(mark, "turn_end").length === 1, "one turn_end for the implementation");
    check(unresolved(mark).length === 0, `implementation: every tool_use has a tool_result: ${JSON.stringify(unresolved(mark))}`);
    check(s.gate.phase === "reviewing" && s.changedFiles.some((f) => f.path === NOTES && f.state === "pending"), `${NOTES} is pending in the review: ${JSON.stringify(observed.implementation.review)}`);
    check(/notes/.test(observed.implementation.notes ?? ""), `${NOTES} written: ${JSON.stringify(observed.implementation.notes)}`);
    check(!!sums[0]?.plan?.steps.some((st) => st.files.includes(NOTES)), `the turn summary maps a plan step to ${NOTES}: ${JSON.stringify(observed.implementation.summaryPlan)}`);
    check(s.hud.activity?.kind === "idle" && (s.session.pendingPermissions ?? []).length === 0, "nothing left running or open");
    if (s.gate.pendingCount > 0) await request({ type: "accept_all" });
    const open = await waitState((x) => x.gate.canSend && x.gate.phase === "idle", "gate open after accept_all", 30_000).then(() => true, () => false);
    check(open, "accept_all opens the gate");
  }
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
  for (const e of events) if (e.type === "plan_proposed" && e.path) removePlanFile({ planPath: e.path, before: PLANS_BEFORE, log });
  observed.sessionCostUSD = state ? Number(state.hud.sessionCostUSD.toFixed(4)) : null;
  observed.sequence = sequence;
  observed.failures = failures;
  process.stdout.write(JSON.stringify(observed, null, 1) + "\n");
  log(failures.length > 0 ? "FAILED" : "OK");
  process.exitCode = failures.length > 0 ? 1 : 0;
}
