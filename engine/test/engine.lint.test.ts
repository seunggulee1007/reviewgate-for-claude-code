import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPlatform } from "../src/platform/index.js";
import type { DiagnosticsEvent } from "../src/protocol.js";
import { fakePlatform, makeHarness, type Harness } from "./helpers/engine.js";
import { eslintProject, loggedPid, untilGone } from "./helpers/fakeEslint.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md §85.9 through the engine: `state.lint`, `lint_consent`, `file_diagnostics` answered by the project's
 * own ESLint (a fake `node_modules/eslint`) as a `diagnostics` event of its own, `source: "eslint"`.
 */

const TEST_ENV = { CLAUDE_CONFIG_DIR: "/nonexistent/reviewgate-test-claude-config" };
/** Windows: the engine stops ESLint as it would there — the real tree kill (the fake platform's kills nothing). */
const PLATFORM = process.platform === "win32" ? { platform: { ...fakePlatform, name: "win32" as const, isWindows: true, killTree: (pid: number) => createPlatform("win32").killTree(pid) } } : {};
const harnesses: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

function temp(prefix: string): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function repo(withEslint = true): string {
  const dir = temp("rg-elint");
  sh(dir, "init", "-q");
  sh(dir, "config", "user.email", "dev@example.com");
  sh(dir, "config", "user.name", "Dev");
  write(dir, ".gitignore", "node_modules/\n.lint-log.json\n");
  write(dir, "src/app.js", "let ok = 1;\n");
  write(dir, "src/Main.java", "class Main {}\n");
  if (withEslint) eslintProject(dir);
  sh(dir, "add", ".");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

async function opened(settings = {}, withEslint = true): Promise<{ h: Harness; dir: string; dataDir: string }> {
  const dir = repo(withEslint);
  const dataDir = temp("rg-elint-data");
  const h = makeHarness({ ...PLATFORM, dataDir, env: TEST_ENV, lintTiming: { debounceMs: 20 } });
  harnesses.push(h);
  await h.hello(settings);
  await h.open(dir);
  return { h, dir, dataDir };
}

const linted = (h: Harness): DiagnosticsEvent[] => h.ofType("diagnostics").filter((e) => e.source === "eslint");

describe("§85.9 ESLint through the engine", () => {
  it("state.lint; nothing runs before the consent; then an answer of its own, source eslint, the rule id as code", async () => {
    const { h, dir, dataDir } = await opened();
    const s = await h.waitFor((st) => st.lint !== undefined, "lint state");
    expect(s.lint).toEqual({ config: "eslint.config.mjs", version: "9.9.0", allowed: false, ts: true, vue: true });

    await h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "v1", text: "// LOG\nvar x = 1;\n" });
    await new Promise((r) => setTimeout(r, 300));
    expect(linted(h)).toEqual([]);
    expect(() => readFileSync(join(dir, ".lint-log.json"))).toThrow(); // ESLint never ran

    await expect(h.engine.request({ type: "lint_consent", allow: "yes" } as never)).rejects.toThrow(/^invalid_consent/);
    await h.engine.request({ type: "lint_consent", allow: true });
    await h.waitFor((st) => st.lint?.allowed === true, "allowed");
    const record = JSON.parse(readFileSync(join(dataDir, "lint-check.json"), "utf8")) as { allowed: Record<string, string> };
    expect(Object.keys(record.allowed)).toEqual([realpathSync(dir)]);
    expect(h.engine.state.buildCheck).toBeUndefined(); // the build's consent is another one

    const r = await h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "v2", text: "var x = 1;\n" });
    expect(r).toMatchObject({ type: "result", ok: true });
    await h.waitFor(() => linted(h).length > 0, "eslint answer");
    expect(linted(h)).toEqual([{
      type: "diagnostics", path: "src/app.js", version: "v2", source: "eslint", status: "ok",
      diagnostics: [{ line: 1, column: 1, endLine: 1, endColumn: 4, severity: "error", message: "Unexpected var, use let or const instead.", code: "no-var", source: "eslint" }],
    }]);

    await expect(h.engine.request({ type: "file_diagnostics", path: "src/Main.java", version: "1" })).rejects.toThrow(/^diagnostics_unsupported/);
  });

  it("the language server setting off: refused while ESLint is not allowed; allowed, only ESLint answers", async () => {
    const { h } = await opened({ languageServer: false });
    await h.waitFor((st) => st.lint !== undefined, "lint state");
    await expect(h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "1" })).rejects.toThrow(/^diagnostics_off/);
    await h.engine.request({ type: "lint_consent", allow: true });
    await h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "2", text: "debugger;\n" });
    await h.waitFor(() => linted(h).length > 0, "eslint answer");
    expect(linted(h)[0]).toMatchObject({ version: "2", status: "ok", diagnostics: [{ severity: "warning", code: "no-debugger" }] });
    await new Promise((r) => setTimeout(r, 400));
    expect(h.ofType("diagnostics").filter((e) => e.source === "ts")).toEqual([]);

    await h.engine.request({ type: "lint_consent", allow: false });
    await h.waitFor((st) => st.lint?.allowed === false, "revoked");
    await expect(h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "3" })).rejects.toThrow(/^diagnostics_off/);
  });

  it("a project switch or close kills a run: what was asked is never answered", async () => {
    const { h, dir } = await opened({ languageServer: false });
    await h.waitFor((st) => st.lint !== undefined, "lint state");
    await h.engine.request({ type: "lint_consent", allow: true });
    await h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "1", text: "// LOG\nSLEEP" });
    const pid = await loggedPid(dir); // running
    await h.engine.request({ type: "close_project" });
    await h.settle();
    expect(h.states.at(-1)?.lint).toBeUndefined();
    await untilGone(pid); // killed: it lets go of the project folder
    await new Promise((r) => setTimeout(r, 600));
    expect(linted(h)).toEqual([]);
  });

  it("no ESLint config at the root: no state.lint, lint_consent still remembered", async () => {
    const { h } = await opened({ languageServer: false }, false);
    await h.settle();
    expect(h.engine.state.lint).toBeUndefined();
    await h.engine.request({ type: "lint_consent", allow: true });
    await expect(h.engine.request({ type: "file_diagnostics", path: "src/app.js", version: "1" })).rejects.toThrow(/^diagnostics_off/);
  });
});
