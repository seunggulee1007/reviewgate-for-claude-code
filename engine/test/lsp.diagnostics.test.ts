import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitFiles } from "../src/files/symbolIndex.js";
import { DiagnosticsQueue } from "../src/lsp/diagnostics.js";
import { findBundle, type LspBundle } from "../src/lsp/locate.js";
import { diagnosticsOf, LspService, type LspDiagnosticsAnswer, type LspServiceOptions } from "../src/lsp/service.js";
import type { DiagnosticsEvent } from "../src/protocol.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";
import { WAIT_MS } from "./helpers/wait.js";

/** docs/PROTOCOL.md §85.1: a JS / TS / Vue file's diagnostics from the language server. */

const bundle = findBundle();
const dirs: string[] = [];
const services: LspService[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) removeDir(d);
});

function project(files: Record<string, string>): string {
  const dir = makeTempDir("rg-diag");
  dirs.push(dir);
  sh(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  return dir;
}

function service(root: string, extra: Partial<LspServiceOptions> = {}): LspService {
  const s = new LspService({
    root, bundle: () => bundle, listFiles: () => gitFiles(root), onChange: () => undefined, ...extra,
    timing: { definitionMs: WAIT_MS, referencesMs: WAIT_MS, diagnosticsMs: WAIT_MS, ...extra.timing },
  });
  services.push(s);
  return s;
}

const TS_FILES: Record<string, string> = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true }, include: ["src"] }),
  "src/math.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
  "src/app.ts": "import { add } from './math';\n\nexport const three: number = add(1, 2);\n",
};

describe.skipIf(!bundle)("§85.1 diagnostics from the language server", () => {
  it("a clean file has none; the editor's unsaved text is what is checked (a type error, a syntax error)", async () => {
    const root = project(TS_FILES);
    const s = service(root);
    expect(await s.diagnostics("src/app.ts", null)).toEqual({ status: "ok", diagnostics: [], truncated: false });

    const edited = "import { add } from './math';\n\nexport const three: string = add(1, 2);\nconst x = ;\n";
    const d = await s.diagnostics("src/app.ts", edited);
    expect(d.status).toBe("ok");
    if (d.status !== "ok") return;
    const errors = d.diagnostics.filter((x) => x.severity === "error");
    expect(errors.map((x) => `${x.line}:${x.column}:${x.code}`)).toEqual(["3:14:2322", "4:11:1109"]);
    expect(errors[0]).toMatchObject({ endLine: 3, endColumn: 19, source: "ts", message: expect.stringContaining("not assignable to type 'string'") });

    // The disk still holds the clean text: a check without text reads it (and sends it to tsserver again).
    expect(await s.diagnostics("src/app.ts", null)).toMatchObject({ status: "ok", diagnostics: [] });
  });

  it("an unused local is a hint (info) after the errors", async () => {
    const root = project(TS_FILES);
    const s = service(root);
    const d = await s.diagnostics("src/app.ts", "import { add } from './math';\nfunction f() { const unused = 1; }\nexport const n: string = add(1, 2);\n");
    expect(d.status === "ok" && d.diagnostics.map((x) => `${x.severity}:${x.line}`)).toEqual(["error:3", "info:2", "info:2"]);
  });

  it("a .vue file: its script's type error", async () => {
    const root = project({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", jsx: "preserve" }, include: ["src/**/*.ts", "src/**/*.vue"] }),
      "src/Price.vue": "<script setup lang=\"ts\">\nconst n: number = 'x';\n</script>\n\n<template>\n  <span>{{ n }}</span>\n</template>\n",
    });
    const s = service(root);
    const d = await s.diagnostics("src/Price.vue", null);
    expect(d.status === "ok" && d.diagnostics.filter((x) => x.severity === "error").map((x) => `${x.line}:${x.code}`)).toEqual(["2:2322"]);
  });

  it("off: no answer from the server", async () => {
    const root = project(TS_FILES);
    const s = service(root);
    s.setEnabled(false);
    expect(await s.diagnostics("src/app.ts", null)).toMatchObject({ status: "unavailable" });
    expect(s.state).toBeUndefined();
  });
});

describe("§85.1 against a fake tsserver", () => {
  /** Answers the start and `updateOpen`; diagnostics after `delayMs` (each request's command in its text); `hang`: never. */
  function fakeBundle(mode: "answer" | "hang", delayMs = 0): LspBundle {
    const dir = makeTempDir("rg-diag-fake");
    dirs.push(dir);
    const script = join(dir, "tsserver.js");
    writeFileSync(script, [
      "const rl = require('readline').createInterface({ input: process.stdin });",
      "const send = (o) => { const s = JSON.stringify(o); process.stdout.write(`Content-Length: ${Buffer.byteLength(s)}\\r\\n\\r\\n${s}`); };",
      "rl.on('line', (l) => { const m = JSON.parse(l);",
      "  const ok = (body) => send({ seq: 0, type: 'response', request_seq: m.seq, command: m.command, success: true, body });",
      "  if (m.command.endsWith('DiagnosticsSync')) {",
      `    if (${JSON.stringify(mode)} === 'hang') return;`,
      "    const d = { start: { line: 1, offset: 1 }, end: { line: 1, offset: 2 }, text: m.command, code: 1, category: m.command.startsWith('sug') ? 'suggestion' : 'error' };",
      `    setTimeout(() => ok([d]), ${delayMs}); return; }`,
      "  ok(true); });",
    ].join("\n"));
    return { tsserver: script, pluginProbe: dir, typescriptVersion: "6.0.3" };
  }

  it("its three requests' answers, mapped", async () => {
    const root = project(TS_FILES);
    const fake = fakeBundle("answer");
    const s = service(root, { bundle: () => fake });
    const d = await s.diagnostics("src/app.ts", "x");
    expect(d.status === "ok" && d.diagnostics.map((x) => `${x.severity}:${x.message}`)).toEqual([
      "error:syntacticDiagnosticsSync", "error:semanticDiagnosticsSync", "info:suggestionDiagnosticsSync",
    ]);
  });

  it("a server that does not answer in time: `starting` while it started for this check, then `timeout`", async () => {
    const root = project(TS_FILES);
    const fake = fakeBundle("hang");
    const s = service(root, { bundle: () => fake, timing: { diagnosticsMs: 300 } });
    expect(await s.diagnostics("src/app.ts", "x")).toEqual({ status: "starting" });
    expect(await s.diagnostics("src/app.ts", "x")).toEqual({ status: "timeout" });
  });

  it("a click on the file between two steps (its disk text sent) never makes a step check the disk's text", async () => {
    // A server that keeps each file's last sent text and answers a diagnostics request with the text it had on arrival —
    // the syntactic one 300 ms later, so a definition (which sends the disk's text) runs while it is out.
    const dir = makeTempDir("rg-diag-fake");
    dirs.push(dir);
    const script = join(dir, "tsserver.js");
    writeFileSync(script, [
      "const rl = require('readline').createInterface({ input: process.stdin });",
      "const send = (o) => { const s = JSON.stringify(o); process.stdout.write(`Content-Length: ${Buffer.byteLength(s)}\\r\\n\\r\\n${s}`); };",
      "const texts = {};",
      "rl.on('line', (l) => { const m = JSON.parse(l);",
      "  const ok = (body) => send({ seq: 0, type: 'response', request_seq: m.seq, command: m.command, success: true, body });",
      "  if (m.command === 'updateOpen') { for (const f of m.arguments.openFiles) texts[f.file] = f.fileContent; return ok(true); }",
      "  if (m.command.endsWith('DiagnosticsSync')) {",
      "    const d = { start: { line: 1, offset: 1 }, end: { line: 1, offset: 2 }, text: texts[m.arguments.file].trim(), code: 1, category: 'error' };",
      "    return setTimeout(() => ok([d]), m.command.startsWith('syn') ? 300 : 0); }",
      "  if (m.command === 'definitionAndBoundSpan') return ok({ definitions: [] });",
      "  ok(true); });",
    ].join("\n"));
    const fake: LspBundle = { tsserver: script, pluginProbe: dir, typescriptVersion: "6.0.3" };
    const root = project({ ...TS_FILES, "src/app.ts": "export const add = 1; // DISK\n" });
    const s = service(root, { bundle: () => fake });
    s.warm("src/app.ts");
    await until(() => s.state?.status === "ready");
    const check = s.diagnostics("src/app.ts", "export const add = 2; // EDITED\n");
    await new Promise((r) => setTimeout(r, 100));
    expect(await s.definition({ symbol: "add", fromPath: "src/app.ts", line: 1 })).toEqual({ ok: false, fallback: "no_result" });
    const d = await check;
    expect(d.status === "ok" && d.diagnostics.map((x) => x.message)).toEqual(["export const add = 2; // EDITED"]);
  });

  it("no bundle: `unavailable`", async () => {
    const root = project(TS_FILES);
    const s = service(root, { bundle: () => null });
    expect(await s.diagnostics("src/app.ts", null)).toMatchObject({ status: "unavailable" });
  });
});

describe("§85.1 the mapping", () => {
  it("drops duplicates, orders errors / warnings / info by line, caps the count", () => {
    const at = (line: number, category: string, text = `m${line}`) => ({ start: { line, offset: 2 }, end: { line, offset: 5 }, text, code: 7, category });
    const { diagnostics, truncated } = diagnosticsOf([[at(9, "error"), at(2, "suggestion")], [at(5, "warning"), at(1, "error"), at(9, "error")], null]);
    expect(diagnostics.map((d) => `${d.severity}:${d.line}`)).toEqual(["error:1", "error:9", "warning:5", "info:2"]);
    expect(diagnostics[0]).toEqual({ line: 1, column: 2, endLine: 1, endColumn: 5, severity: "error", message: "m1", code: "7", source: "ts" });
    expect(truncated).toBe(false);
    const many = diagnosticsOf([Array.from({ length: 5 }, (_, i) => at(i + 1, "error"))], 3);
    expect(many.diagnostics).toHaveLength(3);
    expect(many.truncated).toBe(true);
    expect(diagnosticsOf([[at(1, "message", "x".repeat(5000))]]).diagnostics[0]!.message).toHaveLength(2000);
  });
});

describe("§85.1 the queue", () => {
  const ok = (n: number): LspDiagnosticsAnswer => ({ status: "ok", diagnostics: [{ line: n, column: 1, endLine: n, endColumn: 2, severity: "error", message: "e", source: "ts" }], truncated: false });

  it("a burst of edits is checked once, with the last text; a newer text during a check drops the older answer", async () => {
    const checks: (string | null)[] = [];
    const events: DiagnosticsEvent[] = [];
    let release: (() => void) | null = null;
    const q = new DiagnosticsQueue({
      debounceMs: 20,
      check: async (_rel, text) => {
        checks.push(text);
        if (text === "v3") await new Promise<void>((r) => (release = r));
        return ok(checks.length);
      },
      emit: (ev) => events.push(ev),
    });
    q.request("a.ts", "./a.ts", "1", "v1");
    q.request("a.ts", "./a.ts", "2", "v2");
    q.request("a.ts", "./a.ts", "3", "v3");
    await until(() => release !== null);
    expect(checks).toEqual(["v3"]);
    q.request("a.ts", "./a.ts", "4", "v4"); // while v3 is checked
    await new Promise((r) => setTimeout(r, 60));
    release!();
    await until(() => events.length > 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(checks).toEqual(["v3", "v4"]);
    expect(events.map((e) => `${e.path}@${e.version}:${e.status}`)).toEqual(["./a.ts@4:ok"]); // v3's answer never went out
  });

  it("one check at a time across paths; clear() drops what was asked", async () => {
    let inFlight = 0;
    let most = 0;
    const events: DiagnosticsEvent[] = [];
    const q = new DiagnosticsQueue({
      debounceMs: 5,
      check: async () => {
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight -= 1;
        return { status: "timeout" };
      },
      emit: (ev) => events.push(ev),
    });
    q.request("a.ts", "a.ts", "1", null);
    q.request("b.ts", "b.ts", "1", null);
    await until(() => events.length === 2);
    expect(most).toBe(1);
    expect(events[0]).toEqual({ type: "diagnostics", path: "a.ts", version: "1", source: "ts", status: "timeout", diagnostics: [] });
    q.request("c.ts", "c.ts", "1", null);
    q.clear();
    await new Promise((r) => setTimeout(r, 40));
    expect(events).toHaveLength(2);
  });
});

describe("§85.1 the queue after a clear or a failure", () => {
  it("a check dropped by clear() still holds the next one back (one at a time); a check that throws answers `failed`", async () => {
    let inFlight = 0;
    let most = 0;
    let release: (() => void) | null = null;
    const events: DiagnosticsEvent[] = [];
    const q = new DiagnosticsQueue({
      debounceMs: 5,
      check: async (rel) => {
        most = Math.max(most, ++inFlight);
        try {
          if (rel === "a.ts") await new Promise<void>((r) => (release = r));
          if (rel === "c.ts") throw new Error("tsserver went away");
          return { status: "ok", diagnostics: [], truncated: false };
        } finally {
          inFlight -= 1;
        }
      },
      emit: (ev) => events.push(ev),
    });
    q.request("a.ts", "a.ts", "1", null);
    await until(() => release !== null);
    q.clear();
    q.request("b.ts", "b.ts", "1", null);
    await new Promise((r) => setTimeout(r, 40));
    expect(inFlight).toBe(1); // b waits for a, dropped or not
    release!();
    await until(() => events.length === 1);
    expect(events[0]).toMatchObject({ path: "b.ts", status: "ok" }); // a's answer was dropped
    expect(most).toBe(1);
    q.request("c.ts", "c.ts", "1", null);
    await until(() => events.length === 2);
    expect(events[1]).toEqual({ type: "diagnostics", path: "c.ts", version: "1", source: "ts", status: "failed", diagnostics: [], error: "tsserver went away" });
  });
});

describe("§85.1 after a timeout", () => {
  it("the path's next check waits the back-off after the timeout, doubled for another timeout, reset by an answer", async () => {
    const at: number[] = [];
    let answer: LspDiagnosticsAnswer = { status: "timeout" };
    const events: DiagnosticsEvent[] = [];
    const q = new DiagnosticsQueue({
      debounceMs: 5,
      backoffMs: 300,
      check: async () => {
        at.push(Date.now());
        return answer;
      },
      emit: (ev) => events.push(ev),
    });
    q.request("a.ts", "a.ts", "1", null);
    await until(() => events.length === 1);
    const timedOut = Date.now();
    q.request("a.ts", "a.ts", "2", null); // an edit right away: held back
    q.request("b.ts", "b.ts", "1", null); // another file is not
    await until(() => events.length === 3);
    expect(events.map((e) => `${e.path}@${e.version}`)).toEqual(["a.ts@1", "b.ts@1", "a.ts@2"]);
    expect(at[2]! - timedOut).toBeGreaterThanOrEqual(280);
    const second = Date.now();
    answer = { status: "ok", diagnostics: [], truncated: false };
    q.request("a.ts", "a.ts", "3", null);
    await until(() => events.length === 4);
    expect(at[3]! - second).toBeGreaterThanOrEqual(560); // 600 ms after the second timeout
    q.request("a.ts", "a.ts", "4", null);
    const third = Date.now();
    await until(() => events.length === 5);
    expect(at[4]! - third).toBeLessThan(200); // the answer ended the back-off
  });
});

async function until(pred: () => boolean, ms = WAIT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}
