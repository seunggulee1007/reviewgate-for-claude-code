#!/usr/bin/env node
// Engine-level E2E for wave 3's agent half (docs/PROTOCOL.md §36.1–§36.4) against the real `claude` CLI.
//
//   node sidecar/test/driver-agents.mjs [/path/to/scratch/repo] [/path/to/sidecar.mjs]
//   RG_MODEL=haiku (default) — two short Haiku turns, and one more for d (r2-peers).
//
// Since §52.2 every Agent call runs in the background (its call answered with the launch, its end a second result with
// agentEnded, a turn Claude runs after it); a–c expect that.
// a. two subagents in parallel (`sleep 60 && echo done` / `sleep 5` — the CLI refuses a bare `sleep 60`): both calls
//    answered with their launch, both cards isBackground and nothing waits on them (hud.waitingOnAgents null,
//    subagentDepth 0); stop_agent stops the slow one in the middle of its Bash call — stopped by the user (node, its end
//    result event), while the fast one finishes normally; the fast one's end result is the cleaned report (no hand-back
//    preamble) with agentUsage from the notification, its card carries model / reportPreview / tokens, and agent_report
//    returns the whole cleaned report with the call's prompt; the stopped one has none (no_report).
// b. SendMessage continues a finished subagent (after its hand-back): the SendMessage tool_use carries continues, the
//    card runs again (resumeCount 1, resumedBy), its result is cleaned too and agent_report on the SendMessage answers
//    with the continued run's report. When the model does not use SendMessage, b is reported as skipped (the unit tests
//    cover it).
// c. a second sidecar on the same repository: agent_report reads the reports back from the chat's transcript.
// The repository is created when missing (git init, main). Asserts no orphans at the end.
// d. (r2-peers, §52.2) an Agent call in the background — the default since §52.2 — ends with its hand-back, which the CLI
//    replays as a message "from" the subagent: it is the call's own result (agentEnded, the cleaned report), never "a
//    message from another session" (no peer_message event, nothing in state.session.peerInbox, no peer_message row in the
//    chat's record), nothing is handled as unprompted, and a turn Claude runs after it is a review turn (auto_turn). Its
//    own fresh repository `<repo>-handback` and sidecar, run first so the older steps never hide it; its conversations
//    under ~/.claude/projects are removed afterwards (RG_KEEP_SCRATCH=1 keeps the repository). One turn of ours.
//    RG_ONLY=handback runs d alone.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeProjectFolder } from "./driverCleanup.mjs";

const REPO = process.argv[2] ?? "/tmp/rg-agents";
const ONLY = process.env.RG_ONLY ?? ""; // MARK: r2-peers — "handback": step d alone
const HANDBACK_REPO = `${REPO}-handback`; // MARK: r2-peers
// The app-wide records (§36.8 cli-versions.json) go next to the scratch repository, never the user's ~/.reviewgate.
const RG_DATA = `${REPO}-rg-data`;
rmSync(RG_DATA, { recursive: true, force: true });
const sidecarEnv = { ...process.env, REVIEWGATE_DATA_DIR: process.env.REVIEWGATE_DATA_DIR || RG_DATA };
const SIDECAR = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "sidecar.mjs");
const CLAUDE = process.env.CLAUDE_PATH ?? `${process.env.HOME}/.local/bin/claude`;
const MODEL = process.env.RG_MODEL ?? "haiku";
const STEP_TIMEOUT_MS = 240_000;

const t0 = Date.now();
const log = (msg) => process.stderr.write(`[agents +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}\n`);
const assert = (cond, msg) => {
  if (!cond) {
    log(`ASSERTION FAILED: ${msg}`);
    process.exitCode = 1;
    throw new Error(msg);
  }
};
const git = (...args) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();

// ---------------------------------------------------------------- repo prep (a–c; r2-peers: only when they run)
// Only a repository this run created gets its CLI session folder removed (never one that was handed in; driverCleanup.mjs, §36.8).
let createdRepo = false;
/** Runs once the sidecars and their CLI children have exited. */
const removeRepoSession = () => {
  if (createdRepo) removeProjectFolder({ cwd: REPO, scratchDir: dirname(REPO), log });
};
function prepRepo() {
  createdRepo = !existsSync(join(REPO, ".git"));
  if (createdRepo) {
    mkdirSync(REPO, { recursive: true });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "driver@example.com");
    git("config", "user.name", "driver-agents");
  }
  rmSync(join(REPO, ".git", "reviewgate.lock"), { force: true });
  for (const f of ["reviewgate-review.json", "reviewgate-session.json", "reviewgate-transcript.ndjson"]) rmSync(join(REPO, ".git", f), { force: true });
  rmSync(join(REPO, ".git", "reviewgate"), { recursive: true, force: true });
  for (const r of git("for-each-ref", "--format=%(refname)", "refs/reviewgate/").split("\n").filter(Boolean)) git("update-ref", "-d", r);
  writeFileSync(join(REPO, "README.md"), "# agents scratch\n");
  if (git("status", "--porcelain")) {
    git("add", "-A");
    git("commit", "-q", "-m", "driver-agents: clean start");
  }
}

// ---------------------------------------------------------------- sidecar plumbing (as driver-why)
function startSidecar(tag) {
  const sc = { state: null, nextId: 1, waiters: [], replies: new Map(), events: [], states: [] };
  sc.child = spawn(process.execPath, [SIDECAR], { stdio: ["pipe", "pipe", "pipe"], env: sidecarEnv });
  createInterface({ input: sc.child.stderr }).on("line", (l) => {
    if (!/:debug\]/.test(l)) process.stderr.write(`  [${tag}] ${l}\n`);
  });
  sc.exited = new Promise((resolve) => sc.child.on("exit", (code, signal) => resolve({ code, signal })));
  sc.send = (cmd) => sc.child.stdin.write(JSON.stringify(cmd) + "\n");
  createInterface({ input: sc.child.stdout }).on("line", (line) => {
    const ev = JSON.parse(line);
    if (ev.type === "state") {
      sc.state = ev.state;
      sc.states.push({ at: Date.now(), hud: ev.state.hud });
    } else {
      sc.events.push(ev);
      if (ev.type === "permission_request") {
        log(`permission_request ${ev.toolName} ${JSON.stringify(ev.input).slice(0, 80)} → allow`);
        sc.send({ type: "permission_response", requestId: ev.requestId, allow: true });
      } else if (ev.type === "tool_use") {
        log(`tool_use ${ev.name}${ev.parentToolUseId ? ` (in ${ev.parentToolUseId.slice(-6)})` : ""} ${JSON.stringify(ev.input).slice(0, 90)}${ev.continues ? ` continues=${JSON.stringify(ev.continues)}` : ""}`);
      } else if (ev.type === "tool_result" && !ev.parentToolUseId) {
        log(`tool_result ${ev.toolUseId.slice(-6)} error=${ev.isError}${ev.stoppedBy ? ` stoppedBy=${ev.stoppedBy}` : ""} ${JSON.stringify(ev.preview.slice(0, 70))}`);
      } else if (ev.type === "error") log(`error(${ev.scope}): ${ev.message}`);
    }
    if (ev.id && sc.replies.has(ev.id)) sc.replies.get(ev.id)(ev);
    for (const w of [...sc.waiters]) if (sc.state && w.pred(sc.state)) {
      sc.waiters.splice(sc.waiters.indexOf(w), 1);
      w.resolve(sc.state);
    }
  });
  sc.request = (cmd) => {
    const id = `${tag}${sc.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply for ${cmd.type} within ${STEP_TIMEOUT_MS}ms`)), STEP_TIMEOUT_MS);
      sc.replies.set(id, (ev) => {
        clearTimeout(timer);
        sc.replies.delete(id);
        if (ev.type === "result" && !ev.ok) reject(Object.assign(new Error(`${cmd.type} failed: ${ev.error}`), { code: ev.code }));
        else resolve(ev);
      });
      sc.send({ ...cmd, id });
    });
  };
  sc.refused = async (cmd) => {
    try {
      await sc.request(cmd);
    } catch (e) {
      return e.code ?? String(e.message);
    }
    assert(false, `${cmd.type} must be refused`);
  };
  sc.waitState = (pred, what) => {
    if (sc.state && pred(sc.state)) return Promise.resolve(sc.state);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}; phase=${sc.state?.gate.phase}`)), STEP_TIMEOUT_MS);
      sc.waiters.push({ pred, resolve: (s) => { clearTimeout(timer); resolve(s); } });
    });
  };
  sc.waitEvent = async (pred, what) => {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    for (;;) {
      const ev = sc.events.find(pred);
      if (ev) return ev;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  sc.hello = () => sc.request({
    type: "hello",
    protocolVersion: 2,
    client: "test",
    env: { PATH: process.env.PATH ?? "" },
    settings: {
      ignorePatterns: [".omc/", ".claude/settings.local.json"],
      autoAllowTools: [],
      loadUserSettings: false,
      systemPromptAppend: "You are running inside ReviewGate. Do exactly what is asked and stop. Never run git commands.",
      claudePath: CLAUDE,
      model: MODEL,
    },
  });
  return sc;
}

/** The sidecar and every process under it (the `claude` CLI and its children), by pid — only ours, never another run's. */
function ourProcesses(sc) {
  const out = execFileSync("ps", ["-eo", "pid,ppid,command"], { encoding: "utf8" });
  const kids = new Map();
  for (const l of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    if (!m) continue;
    const list = kids.get(Number(m[2])) ?? [];
    list.push({ pid: Number(m[1]), line: l });
    kids.set(Number(m[2]), list);
  }
  const found = [];
  const walk = (pid) => {
    for (const k of kids.get(pid) ?? []) {
      found.push(k);
      walk(k.pid);
    }
  };
  walk(sc.child.pid);
  return [{ pid: sc.child.pid, line: `sidecar ${sc.child.pid}` }, ...found];
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function shutdown(sc) {
  const ours = ourProcesses(sc);
  await sc.request({ type: "shutdown" });
  const { code, signal } = await sc.exited;
  assert(code === 0 && signal === null, `sidecar exit ${code} ${signal}`);
  await new Promise((r) => setTimeout(r, 1500));
  const orphans = ours.filter((p) => alive(p.pid));
  // A stopped agent's own `sleep 60` is the CLI's business (it may outlive the stop by design): noted, then ended here.
  const sleeps = orphans.filter((p) => /\bsleep \d+\s*$/.test(p.line) || /sleep 60 && echo done/.test(p.line));
  for (const p of sleeps) process.kill(p.pid, "SIGTERM");
  if (sleeps.length > 0) (observed.lingeringSleeps ??= []).push(...sleeps.map((p) => p.line.trim()));
  const rest = orphans.filter((p) => !sleeps.includes(p));
  assert(rest.length === 0, `orphaned processes:\n${rest.map((p) => p.line).join("\n")}`);
}

const turnDone = (before) => (x) => x.hud.turnCount > before && x.gate.phase !== "running" && x.gate.phase !== "collecting";
const LIVE_AGENT = ["pending", "running", "paused"];
/** §52.2: no turn and no live agent, twice 2.5 s apart (a turn Claude runs after an agent's end starts within that). */
async function quietAgain(sc, what) {
  const quiet = (x) => x.gate.phase !== "running" && x.gate.phase !== "collecting" && !x.session.externalTurn && !(x.hud.agents ?? []).some((a) => LIVE_AGENT.includes(a.status));
  await sc.waitState(quiet, `quiet ${what}`);
  await new Promise((r) => setTimeout(r, 2500));
  return sc.waitState(quiet, `quiet again ${what}`);
}
/** The card of that call: in hud.agents, or in hud.agentHistory once a later turn moved it there (§39.3, no prompt). */
const agentNode = (s, toolUseId) => [...(s.hud.agents ?? []), ...(s.hud.agentHistory ?? [])].find((a) => a.toolUseId === toolUseId);
const isCleaned = (text) => !text.startsWith("[Subagent hand-back]") && !/^agentId:/m.test(text) && !/<usage>/.test(text) && !text.startsWith('{"success"');
const observed = {};
let main = null;

// ---------------------------------------------------------------- d. (r2-peers) a background agent's hand-back
/** d's scratch: its conversation folder under ~/.claude/projects (the exact key of its own repository) and, unless kept, the repository. */
function removeHandbackScratch() {
  if (!existsSync(HANDBACK_REPO)) return;
  removeProjectFolder({ cwd: HANDBACK_REPO, scratchDir: dirname(HANDBACK_REPO), log });
  if (process.env.RG_KEEP_SCRATCH !== "1") rmSync(HANDBACK_REPO, { recursive: true, force: true });
}

/**
 * MARK: r2-peers — d (§52.2): an Agent call in the background ends with its hand-back, and that is the call's own result —
 * never "a message from another session" (the user's records held a peer_message from general-purpose with the hand-back
 * frame, and a card offering to send the report again as a request). Returns what the final line reports.
 */
async function handback() {
  rmSync(HANDBACK_REPO, { recursive: true, force: true });
  mkdirSync(HANDBACK_REPO, { recursive: true });
  const repo = realpathSync(HANDBACK_REPO);
  const g = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.email", "driver@example.com");
  g("config", "user.name", "driver-agents");
  writeFileSync(join(repo, "README.md"), "# hand-back scratch\n");
  g("add", "-A");
  g("commit", "-q", "-m", "driver-agents: hand-back start");

  const sc = startSidecar("s0");
  main = sc;
  await sc.hello(); // the default settings: an Agent call goes to the background (§52.2)
  await sc.request({ type: "open_project", path: repo });
  let s = await sc.waitState((x) => x.session.open && !x.session.starting && x.project !== null, "session open (d)");
  const chat = s.sessions?.currentId ?? null;
  const before = s.hud.turnCount;
  const mark = sc.events.length;
  await sc.request({
    type: "send",
    text:
      "Use the Agent tool (subagent_type general-purpose, model haiku, description 'helper') to start exactly ONE subagent with this task: " +
      "'Reply with exactly the word ready and nothing else. Use no tools.' Do not wait for it. After starting it, reply with exactly one word: STARTED.",
  });
  s = await sc.waitState(turnDone(before), "the turn that starts the agent (d)");
  const call = sc.events.find((e, i) => i >= mark && e.type === "tool_use" && (e.name === "Agent" || e.name === "Task") && !e.parentToolUseId);
  assert(call, "d: Claude started a subagent");
  const ended = await sc.waitEvent((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === call.id && e.agentEnded === true, "the agent's end (its hand-back)");
  // The turn Claude runs after the hand-back, if any, settles too.
  const settled = (x) => x.gate.phase !== "running" && x.gate.phase !== "collecting" && !x.session.externalTurn;
  await sc.waitState(settled, "settled after the agent (d)");
  await new Promise((r) => setTimeout(r, 2500));
  s = await sc.waitState(settled, "settled after its turn (d)");
  const mine = sc.events.slice(mark);
  let rows = [];
  try {
    rows = readFileSync(join(repo, ".git", "reviewgate", "sessions", `${chat}.ndjson`), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {}
  const node = [...(s.hud.agents ?? []), ...(s.hud.agentHistory ?? [])].find((a) => a.toolUseId === call.id);
  const preview = String(ended.preview ?? "");
  const d = {
    launched: mine.some((e) => e.type === "tool_result" && e.toolUseId === call.id && e.agentLaunched === true),
    ended: { isError: ended.isError, preview: preview.slice(0, 80) },
    node: node ? { status: node.status, reportPreview: String(node.reportPreview ?? "").slice(0, 80) } : null,
    autoTurns: mine.filter((e) => e.type === "auto_turn").map((e) => ({ trigger: e.trigger, kind: e.task?.kind ?? null })),
    peerEvents: mine.filter((e) => e.type === "peer_message").length,
    peerInbox: (s.session.peerInbox ?? []).length,
    recordRows: rows.length,
    peerRows: rows.filter((r) => r.kind === "peer_message").length,
    unprompted: mine.filter((e) => (e.type === "error" && e.code === "unprompted_blocked") || (e.type === "text_delta" && e.unprompted === true)).length,
  };
  observed.handback = d;
  log(`d hand-back: ${JSON.stringify(d)}`);
  assert(d.launched, "d: the call's first answer is the launch — the agent went to the background");
  assert(ended.isError === false && preview.trim().length > 0 && isCleaned(preview), `d: the agent's end is the call's own result with its cleaned report: ${JSON.stringify(preview)}`);
  assert(d.recordRows > 0, "d: the chat's record was read");
  assert(d.peerEvents === 0 && d.peerInbox === 0 && d.peerRows === 0, `d: the hand-back is no "message from another session": ${JSON.stringify(d)}`);
  assert(d.unprompted === 0, `d: nothing was handled as unprompted (${d.unprompted})`);
  if (d.autoTurns.length === 0) log("d note: Claude ran no turn of its own after the hand-back");
  const result = { claudeVersion: sc.state.toolchain.claudeVersion, sessionCostUSD: Number(sc.state.hud.sessionCostUSD.toFixed(4)) };
  await shutdown(sc);
  main = null;
  removeHandbackScratch();
  return result;
}

async function run() {
  // MARK: r2-peers — d first: its own repository and sidecar, so neither the older steps' state nor a failure in them hides it.
  const d = await handback();
  if (ONLY === "handback") {
    log("PASS");
    console.log(JSON.stringify({ ok: true, totalMs: Date.now() - t0, model: MODEL, ...d, observed }, null, 2));
    return;
  }
  prepRepo();
  main = startSidecar("s1");
  const ready = await main.hello();
  assert(ready.type === "ready", "hello → ready");
  await main.request({ type: "open_project", path: REPO });
  let s = await main.waitState((x) => x.session.open && !x.session.starting && x.project !== null, "session open");

  // ============ a. two agents in parallel, in the background (§52.2); stop the slow one; the cleaned report of the other
  let fastId;
  {
    const before = s.hud.turnCount;
    const mark = main.events.length;
    await main.request({
      type: "send",
      text:
        "In ONE message call the Agent tool twice in parallel (subagent_type general-purpose, model haiku). " +
        "Agent with description 'slow sleeper': run the Bash command `sleep 60 && echo done` then reply 'slow done'. " +
        "Agent with description 'fast colors': run the Bash command `sleep 5` then reply with a markdown list of exactly three colors, one per line. " +
        "Do not wait for them: after starting both, reply with one short line. Do nothing else.",
    });
    const agents = await main.waitState((x) => x.hud.agents.filter((a) => a.id !== a.toolUseId).length >= 2, "two agents with task ids");
    const slow = agents.hud.agents.find((a) => /slow/i.test(a.description) || /sleep 60/.test(a.prompt ?? ""));
    const fast = agents.hud.agents.find((a) => a !== slow);
    assert(slow && fast, `slow / fast agents: ${JSON.stringify(agents.hud.agents.map((a) => [a.description, a.prompt?.slice(0, 40)]))}`);
    fastId = fast.toolUseId;
    await main.waitEvent((e, i) => i >= mark && e.type === "tool_use" && e.name === "Bash" && e.parentToolUseId === slow.toolUseId, "the slow agent's Bash call");
    await new Promise((r) => setTimeout(r, 1500));
    // §52.2: both calls were answered with their launch; both agents work in the background — nothing waits on them.
    const launches = [slow, fast].map((a) => main.events.some((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === a.toolUseId && e.agentLaunched === true));
    assert(launches.every(Boolean), `both calls answered with their launch: ${JSON.stringify(launches)}`);
    const live = main.state.hud.agents.filter((a) => a.toolUseId === slow.toolUseId || a.toolUseId === fast.toolUseId);
    assert(live.length === 2 && live.every((a) => a.isBackground === true), `both agents in the background: ${JSON.stringify(live.map((a) => [a.description, a.status, a.isBackground]))}`);
    assert(!main.state.hud.waitingOnAgents && main.state.hud.subagentDepth === 0, `nothing waits on them: ${JSON.stringify([main.state.hud.waitingOnAgents, main.state.hud.subagentDepth])}`);
    const tStop = Date.now();
    const stopReply = await main.request({ type: "stop_agent", toolUseId: slow.toolUseId });
    const stopMs = Date.now() - tStop;
    assert(stopReply.type === "result" && stopReply.ok === true, `stop_agent → ok: ${JSON.stringify(stopReply)}`);
    const afterStop = main.state.hud.agents.find((a) => a.toolUseId === slow.toolUseId);
    assert(afterStop?.status === "stopped" && afterStop.stoppedBy === "user", `slow node stopped by the user: ${JSON.stringify(afterStop)}`);
    // Its end is the call's own second result (agentEnded), not the launch.
    const slowResult = await main.waitEvent((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === slow.toolUseId && e.agentEnded === true, "the slow agent's end");
    assert(slowResult.isError === true && slowResult.stoppedBy === "user", `slow end carries stoppedBy: ${JSON.stringify(slowResult)}`);
    assert(await main.refused({ type: "stop_agent", toolUseId: slow.toolUseId }) === "not_running", "a second stop_agent is not_running");
    const fastResult = await main.waitEvent((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === fast.toolUseId && e.agentEnded === true, "the fast agent's end");
    assert(fastResult.isError === false, `fast agent completed: ${JSON.stringify(fastResult)}`);
    assert(isCleaned(fastResult.preview), `the preview is the cleaned report: ${JSON.stringify(fastResult.preview)}`);
    assert(fastResult.agentUsage && fastResult.agentUsage.tokens > 0 && fastResult.agentUsage.durationMs > 0 && fastResult.agentUsage.toolUses >= 1, `agentUsage parsed: ${JSON.stringify(fastResult.agentUsage)}`);
    // The main turn, and the turns Claude runs after the agents ended, are over.
    await main.waitState(turnDone(before), "the turn ends");
    s = await quietAgain(main, "after the agents (a)");
    const call = main.events.find((e) => e.type === "tool_use" && e.id === fast.toolUseId);
    // A turn Claude ran after an agent's end moved the finished cards into hud.agentHistory (which keeps no prompt).
    const node = agentNode(s, fast.toolUseId);
    assert(node && node.status === "completed" && typeof node.reportPreview === "string" && node.reportPreview.length > 0, `fast node: ${JSON.stringify(node)}`);
    assert((node.prompt === undefined || node.prompt === call.input.prompt.slice(0, 8000)) && node.model === (call.input.model ?? null), `prompt / model on the node: ${JSON.stringify([node.prompt?.slice(0, 60), node.model])}`);
    assert(node.tokens === fastResult.agentUsage.tokens, `the notification's numbers are the node's final ones: ${node.tokens} vs ${fastResult.agentUsage.tokens}`);
    const report = await main.request({ type: "agent_report", toolUseId: fast.toolUseId });
    assert(report.type === "agent_report" && isCleaned(report.text) && report.text.startsWith(fastResult.preview.slice(0, 50)), `agent_report text: ${JSON.stringify(report.text)}`);
    const lines = report.text.split("\n").filter((l) => l.trim());
    assert(!lines.every((l) => l.startsWith("  ")), `the harness indentation is gone: ${JSON.stringify(report.text)}`);
    assert(report.prompt === call.input.prompt && report.model === (call.input.model ?? null) && JSON.stringify(report.usage) === JSON.stringify(fastResult.agentUsage) && report.truncated === false, `agent_report fields: ${JSON.stringify({ ...report, text: undefined })}`);
    assert(await main.refused({ type: "agent_report", toolUseId: slow.toolUseId }) === "no_report", "the stopped agent has no report");
    assert(await main.refused({ type: "agent_report", toolUseId: "toolu_nope" }) === "unknown_agent", "unknown_agent");
    assert(s.hud.waitingOnAgents === null, `waitingOnAgents null between turns: ${JSON.stringify(s.hud.waitingOnAgents)}`);
    const slowNode = agentNode(s, slow.toolUseId);
    assert(slowNode?.status === "stopped" && slowNode.stoppedBy === "user", `slow stays stopped by the user: ${JSON.stringify(slowNode)}`);
    observed.stop = {
      stopMs,
      slowResult: { isError: slowResult.isError, stoppedBy: slowResult.stoppedBy, preview: slowResult.preview },
      fastPreview: fastResult.preview.slice(0, 120),
      agentUsage: fastResult.agentUsage,
      model: node.model,
      reportChars: report.text.length,
      turns: s.hud.turnCount - before,
    };
    log(`a stop + report OK: ${JSON.stringify(observed.stop)}`);
  }

  // ============ b. SendMessage continues a finished agent
  let sendId = null;
  {
    const before = s.hud.turnCount;
    const mark = main.events.length;
    const statesMark = main.states.length;
    await main.request({
      type: "send",
      text:
        "Step 1: call the Agent tool once (subagent_type general-purpose, model haiku, description 'helper') telling it: 'Reply with the word ready. Use no tools.' " +
        "It works in the background: end your turn and wait until its report reached you. " +
        "Step 2: once its report reached you, use the SendMessage tool to send that same agent (to: the agentId from its launch result) the message: 'Now reply with the word again. Use no tools.' " +
        "Step 3: then reply 'ok' and stop.",
    });
    // §52.2: the agent's hand-back comes in a turn Claude runs itself, SendMessage in that turn or a later one; the
    // continued run reports back the same way. Wait until all of that is over.
    s = await main.waitState(turnDone(before), "the turn that starts the agent (b)");
    const agentCall = main.events.find((e, i) => i >= mark && e.type === "tool_use" && (e.name === "Agent" || e.name === "Task") && !e.parentToolUseId);
    const launched = agentCall && main.events.some((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === agentCall.id && e.agentLaunched === true);
    if (launched) await main.waitEvent((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === agentCall.id && e.agentEnded === true, "the agent's end (b)");
    s = await quietAgain(main, "after the agent (b)");
    const sm = main.events.find((e, i) => i >= mark && e.type === "tool_use" && e.name === "SendMessage" && !e.parentToolUseId);
    if (agentCall && sm) {
      // The continued run's end: SendMessage's own result when it waited for the agent, else the agent's end (agentEnded).
      const continued = (x) => {
        const n = agentNode(x, agentCall.id);
        return n && n.resumeCount === 1 && n.status !== "running" && n.status !== "pending";
      };
      // A SendMessage that reached the agent while it still ran continues nothing: the assertions below say so.
      s = await main.waitState(continued, "the continued run ends").catch(() => main.state);
      s = await quietAgain(main, "after the continuation (b)");
    }
    if (!agentCall || !sm) {
      observed.continuation = `skipped: the model made no ${!agentCall ? "Agent" : "SendMessage"} call (session.agentDetails.test.ts covers §36.3)`;
      log(`b ${observed.continuation}`);
    } else {
      sendId = sm.id;
      assert(sm.continues && sm.continues.agentToolUseId === agentCall.id && sm.continues.agentType === "general-purpose", `SendMessage continues: ${JSON.stringify(sm.continues)} (to ${sm.input.to})`);
      const resumed = main.states.slice(statesMark).map((x) => x.hud.agents.find((a) => a.toolUseId === agentCall.id)).filter((a) => a && a.resumeCount === 1 && a.status === "running");
      assert(resumed.length > 0, "the card ran again with resumeCount 1");
      assert(resumed.every((a) => a.resumedBy === sm.id), `resumedBy: ${JSON.stringify(resumed[0])}`);
      const smResult = main.events.find((e, i) => i >= mark && e.type === "tool_result" && e.toolUseId === sm.id);
      assert(smResult && smResult.isError === false && isCleaned(smResult.preview) && !smResult.preview.includes("[Subagent hand-back]"), `the SendMessage result is cleaned: ${JSON.stringify(smResult?.preview)}`);
      const final = agentNode(s, agentCall.id);
      assert(final && final.status === "completed" && final.resumeCount === 1, `the card after the continuation: ${JSON.stringify(final)}`);
      const rep = await main.request({ type: "agent_report", toolUseId: sm.id });
      assert(rep.text.length > 0 && isCleaned(rep.text) && rep.prompt === sm.input.message, `agent_report on the SendMessage: ${JSON.stringify(rep)}`);
      observed.continuation = {
        to: sm.input.to,
        continues: sm.continues,
        resumedStates: resumed.length,
        foregroundWhileBlocking: resumed.some((a) => a.isBackground === false),
        smPreview: smResult.preview.slice(0, 80),
        agentUsage: smResult.agentUsage ?? null,
        report: rep.text.slice(0, 80),
      };
      log(`b continuation OK: ${JSON.stringify(observed.continuation)}`);
    }
  }
  const costUSD = Number(main.state.hud.sessionCostUSD.toFixed(4));
  const claudeVersion = main.state.toolchain.claudeVersion;
  await shutdown(main);

  // ============ c. a new sidecar reads the reports back from the transcript
  {
    const again = startSidecar("s2");
    main = again;
    await again.hello();
    await again.request({ type: "open_project", path: REPO });
    await again.waitState((x) => x.project !== null && !x.session.starting, "project open again");
    const restored = again.events.find((e) => e.type === "transcript_restore");
    assert(restored && restored.items.every((r) => !("report" in r)), "transcript_restore carries no report");
    const rep = await again.request({ type: "agent_report", toolUseId: fastId });
    assert(isCleaned(rep.text) && rep.text.length > 0 && rep.usage && rep.usage.tokens > 0, `agent_report from the transcript: ${JSON.stringify(rep)}`);
    if (sendId) {
      const cont = await again.request({ type: "agent_report", toolUseId: sendId });
      assert(cont.text.length > 0, `the continuation's report from the transcript: ${JSON.stringify(cont)}`);
    }
    observed.transcript = { fastChars: rep.text.length, restoredRows: restored.items.length };
    log(`c transcript OK: ${JSON.stringify(observed.transcript)}`);
    await shutdown(again);
  }
  removeRepoSession();
  log("PASS");
  console.log(JSON.stringify({ ok: true, totalMs: Date.now() - t0, model: MODEL, claudeVersion, sessionCostUSD: costUSD, observed }, null, 2));
}

run().catch(async (e) => {
  log(`FAIL: ${e.message}`);
  console.log(JSON.stringify({ ok: false, error: e.message, observed }, null, 2));
  process.exitCode = 1;
  try {
    main?.send({ type: "shutdown" });
  } catch {}
  if (main) await Promise.race([main.exited, new Promise((r) => setTimeout(r, 5000))]);
  if (main && main.child.exitCode === null) main.child.kill("SIGKILL");
  removeRepoSession();
  removeHandbackScratch(); // MARK: r2-peers
  process.exit(1);
});
