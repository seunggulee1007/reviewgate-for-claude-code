import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectEslint, eslintCovers, eslintError, Lint, parseEslintJson } from "../src/lint/eslint.js";
import { createPlatform } from "../src/platform/index.js";
import type { DiagnosticsEvent } from "../src/protocol.js";
import { eslintProject, loggedPid, untilGone } from "./helpers/fakeEslint.js";
import { makeTempDir, removeDir, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md §85.9: the project's own ESLint — a fake `node_modules/eslint` in a temp project (a Node script that
 * reads stdin and prints ESLint's JSON), never a real ESLint.
 */

const dirs: string[] = [];
const lints: Lint[] = [];
afterEach(() => {
  for (const l of lints.splice(0)) l.reset();
  for (const d of dirs.splice(0)) removeDir(d);
});

function temp(prefix: string): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

describe("§85.9 detectEslint", () => {
  it("a config at the root and node_modules/eslint's bin; none: null; not installed: unavailable", () => {
    const root = temp("rg-lint");
    expect(detectEslint(root)).toBeNull();
    write(root, "node_modules/eslint/package.json", JSON.stringify({ name: "eslint", version: "9.9.0", bin: { eslint: "./bin/eslint.js" } }));
    write(root, "node_modules/eslint/bin/eslint.js", "");
    expect(detectEslint(root)).toBeNull(); // ESLint without a config: never a default one
    write(root, "package.json", JSON.stringify({ name: "acme", eslintConfig: { rules: {} } }));
    expect(detectEslint(root)).toMatchObject({ config: "package.json", flat: false, version: "9.9.0", bin: join(root, "node_modules", "eslint", "bin", "eslint.js") });
    write(root, ".eslintrc.json", "{}");
    expect(detectEslint(root)).toMatchObject({ config: ".eslintrc.json", flat: false });
    write(root, "eslint.config.ts", "export default [];");
    expect(detectEslint(root)).toMatchObject({ config: "eslint.config.ts", flat: true });
    write(root, "eslint.config.js", "export default [];");
    expect(detectEslint(root)).toMatchObject({ config: "eslint.config.js", flat: true });
    expect(detectEslint(root)?.unavailable).toBeUndefined();

    const bare = temp("rg-lint");
    write(bare, ".eslintrc", "{}");
    expect(detectEslint(bare)).toMatchObject({ config: ".eslintrc", bin: null, version: null, unavailable: expect.stringContaining("not installed") });
    write(bare, "package.json", JSON.stringify({ eslintConfig: "nope" }));
    write(bare, "node_modules/eslint/package.json", JSON.stringify({ version: "8.57.0", bin: "../../../evil.js" }));
    expect(detectEslint(bare)).toMatchObject({ version: "8.57.0", bin: null, unavailable: expect.stringContaining("no eslint program") });
  });
});

describe("§85.9 TypeScript and Vue files under a legacy config", () => {
  it("linted only when the config names a TypeScript / Vue parser or config; a flat config lints both", () => {
    const root = temp("rg-lint");
    eslintProject(root, { config: ".eslintrc.json" });
    write(root, ".eslintrc.json", JSON.stringify({ extends: "eslint:recommended" }));
    expect(detectEslint(root)).toMatchObject({ ts: false, vue: false });
    expect(eslintCovers(detectEslint(root)!, "src/a.ts")).toBe(false);
    expect(eslintCovers(detectEslint(root)!, "src/A.vue")).toBe(false);
    expect(eslintCovers(detectEslint(root)!, "src/a.mjs")).toBe(true);
    write(root, ".eslintrc.json", JSON.stringify({ parser: "@typescript-eslint/parser" }));
    expect(detectEslint(root)).toMatchObject({ ts: true, vue: false });
    rmSync(join(root, ".eslintrc.json"));
    write(root, "package.json", JSON.stringify({ eslintConfig: { extends: ["plugin:vue/recommended"] } }));
    expect(detectEslint(root)).toMatchObject({ config: "package.json", ts: false, vue: true });
    write(root, "eslint.config.mjs", "export default [];\n");
    expect(detectEslint(root)).toMatchObject({ flat: true, ts: true, vue: true });
  });

  it("Lint.active with a path: a skipped kind is not active", () => {
    const root = temp("rg-lint");
    eslintProject(root, { config: ".eslintrc.js" });
    const l = new Lint({
      root: () => root, env: () => ({}), isWindows: false, killTree: async () => undefined,
      dataDir: temp("rg-lint-data"), emit: () => undefined, onChange: () => undefined,
    });
    lints.push(l);
    l.setConsent(true);
    expect(l.active(root)).toBe(true);
    expect(l.active(root, "a.js")).toBe(true);
    expect(l.active(root, "a.tsx")).toBe(false);
    expect(l.stateFor(root)).toEqual({ config: ".eslintrc.js", version: "9.9.0", allowed: true }); // no ts / vue: skipped
    write(root, ".eslintrc.js", "module.exports = { parser: '@typescript-eslint/parser' };\n");
    l.invalidate();
    expect(l.stateFor(root)).toMatchObject({ ts: true });
    expect(l.stateFor(root)?.vue).toBeUndefined();
  });
});

describe("§85.9 parseEslintJson", () => {
  it("errors then warnings in line order; a fatal parse error; no end: an empty range; ignored: nothing; not JSON: null", () => {
    const read = parseEslintJson(JSON.stringify([{
      messages: [
        { ruleId: "no-debugger", severity: 1, message: "Unexpected 'debugger' statement.", line: 1, column: 1, endLine: 1, endColumn: 10 },
        { ruleId: "semi", severity: 2, message: "Missing semicolon.", line: 3, column: 12 },
        { ruleId: null, fatal: true, severity: 2, message: "Parsing error: Unexpected token )", line: 2, column: 5 },
        { ruleId: null, severity: 1, message: "File ignored because of a matching ignore pattern." },
        { ruleId: "eqeqeq", severity: 2, message: "Expected '===' and instead saw '=='.", line: 4, column: 7, endLine: 5, endColumn: 2 },
        { ruleId: "off", severity: 0, message: "never", line: 1, column: 1 },
      ],
    }]));
    expect(read).toEqual({
      truncated: false,
      diagnostics: [
        { line: 2, column: 5, endLine: 2, endColumn: 5, severity: "error", message: "Parsing error: Unexpected token )", source: "eslint" },
        { line: 3, column: 12, endLine: 3, endColumn: 12, severity: "error", message: "Missing semicolon.", code: "semi", source: "eslint" },
        { line: 4, column: 7, endLine: 5, endColumn: 2, severity: "error", message: "Expected '===' and instead saw '=='.", code: "eqeqeq", source: "eslint" },
        { line: 1, column: 1, endLine: 1, endColumn: 10, severity: "warning", message: "Unexpected 'debugger' statement.", code: "no-debugger", source: "eslint" },
      ],
    });
    const many = parseEslintJson(JSON.stringify([{ messages: Array.from({ length: 250 }, (_, i) => ({ ruleId: "x", severity: 1, message: "m".repeat(3000), line: i + 1, column: 1 })) }]));
    expect(many?.diagnostics).toHaveLength(200);
    expect(many?.truncated).toBe(true);
    expect(many?.diagnostics[0]?.message).toHaveLength(2000);
    expect(parseEslintJson("[]")).toEqual({ diagnostics: [], truncated: false });
    // A plugin's console.log on stdout around ESLint's JSON (one line: the json formatter's JSON.stringify).
    const noisy = `loading acme rules\n${JSON.stringify([{ messages: [{ ruleId: "semi", severity: 2, message: "Missing semicolon.", line: 1, column: 2 }] }])}\n[done]\n`;
    expect(parseEslintJson(noisy)?.diagnostics.map((d) => d.code)).toEqual(["semi"]);
    expect(parseEslintJson("[1, 2]\nnot json")).toBeNull();
    expect(parseEslintJson("Oops")).toBeNull();
    expect(parseEslintJson("{}")).toBeNull();
  });

  it("an error's words: no colours, no Oops header, no stack", () => {
    expect(eslintError("\n\x1b[31mOops! Something went wrong! :(\x1b[39m\n\nESLint: 9.9.0\n\nError: Cannot find module 'eslint-plugin-acme'\n    at resolve (x.js:1:1)\n", "")).toBe("ESLint: 9.9.0\nError: Cannot find module 'eslint-plugin-acme'");
    expect(eslintError("", "")).toBe("ESLint failed");
    expect(eslintError("x".repeat(5000), "")).toHaveLength(1000);
  });
});

describe("§85.9 Lint", () => {
  function lint(root: string, o: { timeoutMs?: number; graceMs?: number; root?: () => string } = {}): { l: Lint; events: DiagnosticsEvent[]; dataDir: string; killed: number[] } {
    const events: DiagnosticsEvent[] = [];
    const killed: number[] = [];
    const dataDir = temp("rg-lint-data");
    const l = new Lint({
      root: o.root ?? (() => root), env: () => ({ ...process.env }), isWindows: process.platform === "win32",
      killTree: (pid) => {
        killed.push(pid);
        return createPlatform(process.platform).killTree(pid);
      },
      dataDir, emit: (ev) => events.push(ev), onChange: () => undefined, debounceMs: 20, ...o,
    });
    lints.push(l);
    return { l, events, dataDir, killed };
  }
  const until = async (ok: () => boolean, what: string, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it("state and consent; the editor's text on stdin; the answer is source eslint with the path and version", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    write(root, "src/app.js", "let ok = 1;\n");
    const { l, events, dataDir } = lint(root);
    expect(l.stateFor(root)).toEqual({ config: "eslint.config.mjs", version: "9.9.0", allowed: false, ts: true, vue: true });
    expect(l.active(root)).toBe(false);
    l.setConsent(true);
    expect(l.stateFor(root)?.allowed).toBe(true);
    expect(l.active(root)).toBe(true);
    expect(Object.keys((JSON.parse(readFileSync(join(dataDir, "lint-check.json"), "utf8")) as { allowed: object }).allowed)).toEqual([root]);
    expect(existsSync(join(dataDir, "build-check.json"))).toBe(false);

    l.request("src/app.js", "src/app.js", "v1", "// LOG\nvar x = 1;\ndebugger;\n");
    await until(() => events.length === 1, "an answer");
    expect(events[0]).toEqual({
      type: "diagnostics", path: "src/app.js", version: "v1", source: "eslint", status: "ok",
      diagnostics: [
        { line: 2, column: 1, endLine: 2, endColumn: 4, severity: "error", message: "Unexpected var, use let or const instead.", code: "no-var", source: "eslint" },
        { line: 3, column: 1, endLine: 3, endColumn: 1, severity: "warning", message: "Unexpected 'debugger' statement.", code: "no-debugger", source: "eslint" },
      ],
    });
    const log = JSON.parse(readFileSync(join(root, ".lint-log.json"), "utf8")) as { args: string[]; flat?: string; text: string };
    expect(log.args).toEqual(["--stdin", "--stdin-filename", join(root, "src/app.js"), "--format", "json"]);
    expect(log.flat).toBeUndefined();
    expect(readFileSync(join(root, "src/app.js"), "utf8")).toBe("let ok = 1;\n"); // the unsaved text never reaches the disk

    l.request("src/app.js", "src/app.js", "v2", null); // the disk's text
    await until(() => events.length === 2, "the disk's answer");
    expect(events[1]).toMatchObject({ version: "v2", status: "ok", diagnostics: [] });
  });

  it("an ignored file: ok without marks; a crash: failed with ESLint's words; a legacy config: ESLINT_USE_FLAT_CONFIG=false", async () => {
    const root = temp("rg-lint");
    eslintProject(root, { config: ".eslintrc.json" });
    const { l, events } = lint(root);
    l.setConsent(true);
    l.request("a.js", "a.js", "1", "// IGNORED LOG\n");
    await until(() => events.length === 1, "ignored");
    expect(events[0]).toMatchObject({ source: "eslint", status: "ok", diagnostics: [] });
    expect((JSON.parse(readFileSync(join(root, ".lint-log.json"), "utf8")) as { flat: string }).flat).toBe("false");
    l.request("a.js", "a.js", "2", "CRASH");
    await until(() => events.length === 2, "crash");
    expect(events[1]).toMatchObject({ status: "failed", diagnostics: [], error: "ESLint: 9.9.0\nTypeError: Key \"rules\": bad rule" });
  });

  it("a newer text of a path while one runs: only the newer is answered; a run past the timeout is killed", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    const { l, events } = lint(root, { timeoutMs: 600 });
    l.setConsent(true);
    l.request("a.js", "a.js", "1", "SLEEP");
    await new Promise((r) => setTimeout(r, 150)); // running
    l.request("a.js", "a.js", "2", "var a;\n");
    await until(() => events.length === 1, "the newer answer");
    expect(events[0]).toMatchObject({ version: "2", status: "ok", diagnostics: [{ code: "no-var" }] });

    l.request("b.js", "b.js", "1", "SLEEP");
    await until(() => events.length === 2, "timeout");
    expect(events[1]).toMatchObject({ path: "b.js", status: "timeout", diagnostics: [] });
  });

  it("a revoked consent or a reset: what was asked is never answered, a run is killed", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    const { l, events } = lint(root);
    l.setConsent(true);
    l.request("a.js", "a.js", "1", "// LOG\nSLEEP");
    const pid = await loggedPid(root); // running
    const started = Date.now();
    l.setConsent(false);
    expect(l.active(root)).toBe(false);
    l.setConsent(true);
    l.request("b.js", "b.js", "1", "var b;\n"); // the next waits for the killed one only
    await until(() => events.length === 1, "b");
    expect(events[0]).toMatchObject({ path: "b.js", status: "ok" });
    expect(Date.now() - started).toBeLessThan(5_000);
    await untilGone(pid);

    l.request("c.js", "c.js", "1", "var c;\n");
    l.reset();
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toHaveLength(1);
  });

  it("a finished run is never killed later: a reset, a revoke after it kill no pid (it may be another process's now)", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    const { l, events, killed } = lint(root);
    l.setConsent(true);
    l.request("a.js", "a.js", "1", "var a;\n");
    await until(() => events.length === 1, "an answer");
    const kill = vi.spyOn(process, "kill");
    try {
      l.setConsent(false);
      l.reset();
      expect(killed).toEqual([]);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it("a revoke while the file is read: ESLint never starts", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    write(root, "a.js", "// LOG\nvar a;\n");
    let revokeOnCheck = false;
    const { l, events } = lint(root, {
      root: () => {
        if (revokeOnCheck) {
          revokeOnCheck = false;
          queueMicrotask(() => l.setConsent(false)); // after the check's consent test, before its read ends
        }
        return root;
      },
    });
    l.setConsent(true);
    revokeOnCheck = true;
    l.request("a.js", "a.js", "1", null);
    await until(() => !revokeOnCheck && !l.active(root), "revoked");
    await new Promise((r) => setTimeout(r, 1_000));
    expect(existsSync(join(root, ".lint-log.json"))).toBe(false);
    expect(events).toEqual([]);
  });

  it("a file on disk over 4 MB is not linted: failed, as tsserver's", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    write(root, "big.js", `// LOG\n${"x".repeat(4 * 1024 * 1024)}\n`);
    const { l, events } = lint(root);
    l.setConsent(true);
    l.request("big.js", "big.js", "1", null);
    await until(() => events.length === 1, "an answer");
    expect(events[0]).toMatchObject({ status: "failed", diagnostics: [], error: "the file is larger than 4 MB" });
    expect(existsSync(join(root, ".lint-log.json"))).toBe(false);
  });

  it("an ESLint that leaves a process holding its output still answers: its exit, then a grace period", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    const { l, events } = lint(root, { graceMs: 200 });
    l.setConsent(true);
    const started = Date.now();
    l.request("a.js", "a.js", "1", "// ORPHAN\nvar a;\n");
    await until(() => events.length === 1, "an answer");
    expect(events[0]).toMatchObject({ status: "ok", diagnostics: [{ code: "no-var" }] });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("a revoke whose file cannot be written still stops ESLint: refused lint_consent_failed, the run killed", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    const { l, events, dataDir, killed } = lint(root);
    l.setConsent(true);
    l.request("a.js", "a.js", "1", "// LOG\nSLEEP");
    const pid = await loggedPid(root); // running
    rmSync(join(dataDir, "lint-check.json"));
    write(dataDir, "lint-check.json/blocker", ""); // a folder where the file goes: the rename fails
    expect(() => l.setConsent(false)).toThrow(/^lint_consent_failed/);
    expect(killed).toHaveLength(1);
    await untilGone(pid);
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toEqual([]);
  });

  it("a timeout during the grace after ESLint exited leaves its answer ok (no timeout, no backoff)", async () => {
    const root = temp("rg-lint");
    eslintProject(root);
    const { l, events, killed } = lint(root, { timeoutMs: 800, graceMs: 2_000 }); // the timeout falls inside the grace
    l.setConsent(true);
    l.request("a.js", "a.js", "1", "// ORPHAN\nvar a;\n");
    await until(() => events.length === 1, "an answer");
    expect(events[0]).toMatchObject({ status: "ok", diagnostics: [{ code: "no-var" }] });
    expect(killed).toEqual([]);
  });

  it("not installed: unavailable state, never active", () => {
    const root = temp("rg-lint");
    eslintProject(root, { installed: false });
    const { l } = lint(root);
    l.setConsent(true);
    expect(l.stateFor(root)).toMatchObject({ config: "eslint.config.mjs", allowed: true, unavailable: expect.stringContaining("not installed") });
    expect(l.active(root)).toBe(false);
  });
});
