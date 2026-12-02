// Throwaway (never merged): drives the REAL in-app update of an installed ReviewGate started with
// --remote-debugging-port=<port>, against the real GitHub release. First it makes the app busy the way a user's app is:
// the language server (tsserver, from Go to Definition in a .ts file of the open project) and a terminal panel shell.
// Then `window.rg.installUpdate()` and the status until the app goes. Options:
//   --lsp            Go to Definition first (starts tsserver), and the engine's nav state is logged
//   --pty            a terminal panel shell (the app's own ConPTY) running `ping -t`
//   --swap <file>    once the download is checked ("ready"), the downloaded installer is replaced by <file>
//   --out <file>     the log also goes there
import { appendFileSync, copyFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const port = args[0] ?? "9333";
const lsp = args.includes("--lsp");
const pty = args.includes("--pty");
const swap = args.includes("--swap") ? args[args.indexOf("--swap") + 1] : null;
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
const log = (m) => {
  const l = `[${new Date().toISOString().slice(11, 23)}] ${m}`;
  console.log(l);
  if (out) appendFileSync(out, l + "\n");
};
log(`driver up: ${args.join(" ")}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets = [];
const isWorkbench = (t) => t.type === "page" && !/devtools/.test(t.url);
for (let i = 0; i < 90; i++) {
  try {
    targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
  } catch {
    targets = [];
  }
  if (targets.some(isWorkbench)) break;
  await sleep(1000);
}
log(`targets: ${JSON.stringify(targets.map((t) => ({ type: t.type, url: t.url, title: t.title })))}`);
const page = targets.find(isWorkbench);
if (!page) {
  log("no page target");
  process.exit(2);
}
log(`page ${page.url}`);
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
ws.onclose = () => {
  log("devtools socket closed (the app is gone)");
  process.exit(0);
};
await new Promise((r) => (ws.onopen = r));
const evaluate = (expression) =>
  new Promise((r) => {
    const n = ++id;
    pending.set(n, r);
    ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
const value = async (expr) => {
  const s = await evaluate(expr);
  return s.result?.result?.value ?? s.result?.exceptionDetails?.exception?.description ?? s.error ?? null;
};
for (let i = 0; i < 30 && !(await value("typeof window.rg === 'object'")); i++) await sleep(1000);
log(`version: ${await value("window.rg.updateStatus().then(s => s.current)")}`);

if (lsp) {
  // The open project's engine: Go to Definition of `greet` where src/b.ts calls it (line 3, column 13) — the §73 language server.
  for (let i = 0; i < 4; i++) {
    const r = await value(`window.rg.requestDetailed({ type: "find_definition", symbol: "greet", fromPath: "src/b.ts", line: 3, column: 13 }).then(r => JSON.stringify(r).slice(0, 600)).catch(e => "error " + e)`);
    log(`find_definition #${i + 1}: ${r}`);
    await sleep(3000);
  }
  log(`toolchain: ${JSON.stringify(await value("window.rg.toolchainInfo()")).slice(0, 800)}`);
}
if (pty) {
  log(`pty info: ${JSON.stringify(await value("window.rg.pty.info()"))}`);
  const opened = await value(`window.rg.pty.open({ kind: "shell", shell: "powershell", cols: 100, rows: 30 })`);
  log(`pty open: ${JSON.stringify(opened)}`);
  if (opened?.ok) {
    await sleep(4000);
    await value(`window.rg.pty.input(${JSON.stringify(opened.ptyId)}, "ping -t 127.0.0.1\\r")`);
    log("pty: ping -t started");
  }
}
let ready = false;
for (let i = 0; i < 90; i++) {
  const v = await value("window.rg.updateStatus()");
  log(`status: ${JSON.stringify({ current: v?.current, release: v?.release, install: v?.install, notice: v?.notice, lastCheck: v?.lastCheck, checking: v?.checking })}`);
  if (v?.release && !v.release.why) {
    ready = true;
    break;
  }
  if (i === 15 || i === 45) log(`checkUpdatesNow: ${JSON.stringify(await value("window.rg.checkUpdatesNow ? window.rg.checkUpdatesNow() : 'none'"))}`);
  await sleep(2000);
}
if (!ready) log("no installable release was found — installUpdate() anyway");
log("installUpdate()");
void evaluate("window.rg.installUpdate()");
let swapped = false;
let last = "";
for (;;) {
  await sleep(250);
  const s = await value("window.rg.updateStatus()");
  const install = s?.install ?? null;
  const line = JSON.stringify(install?.kind === "downloading" ? { kind: "downloading" } : { install, lastCheck: s?.lastCheck?.text, notice: s?.notice });
  if (line !== last) log(`install: ${line}`);
  last = line;
  if (swap && !swapped && install?.kind === "ready") {
    const root = join(process.env.APPDATA, "ReviewGate", "updates");
    for (const d of readdirSync(root)) {
      for (const f of readdirSync(join(root, d))) {
        if (/^ReviewGate-Setup-.*\.exe$/.test(f)) {
          const dst = join(root, d, f);
          copyFileSync(swap, dst);
          log(`swapped ${dst} (${statSync(dst).size} bytes) for ${swap}`);
          swapped = true;
        }
      }
    }
  }
}
