import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { GitCheckpoint } from "../src/git/checkpoint.js";
import type { EngineEvent, ReviewState } from "../src/protocol.js";
import { REVIEW_FILE } from "../src/review/persist.js";
import { BudgetState } from "../src/session/budget.js";
import type { ToolFileEntry } from "../src/session/events.js";
import { buildHooks, type HookContext } from "../src/session/hooks.js";
import { WINDOW_MARGIN_MS, type ToolWindow } from "../src/session/provenance.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §83.3–83.5: whose change a file saved in the app is. */
const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BODY = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n";

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-saves"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  for (const f of ["mine.txt", "claude.txt", "both.txt", "src/메모.txt"]) write(dir, f, BODY);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

async function opened(dir = makeRepo()): Promise<{ h: Harness; dir: string }> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}

const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");
/** The user's edit of `path` in the app: what is on disk, `change`d. */
async function save(h: Harness, path: string, change: (text: string) => string): Promise<void> {
  const { edit } = await h.engine.request({ type: "project_file", path, text: true });
  if (!edit || !("version" in edit)) throw new Error(`${path} cannot be edited`);
  await h.engine.request({ type: "save_file", path, text: change(edit.text!), version: edit.version });
}
async function refused(h: Harness, request: Promise<unknown>): Promise<Extract<EngineEvent, { type: "result" }>> {
  await expect(request).rejects.toThrow();
  return h.ofType("result").filter((r) => !r.ok).at(-1)!;
}
const mine = (s: string) => s.replace("11\n", "mine\n");
const file = (s: ReviewState, path: string) => s.changedFiles.find((f) => f.path === path);
const reviewing = (h: Harness) => h.waitFor((s) => s.gate.phase === "reviewing" || s.gate.phase === "idle", "the collection");

/** A turn whose Bash calls run through the session's real hooks; `end` reports what they attributed. */
async function turn(h: Harness, dir: string) {
  await h.engine.request({ type: "send", text: "go" });
  const session = h.session();
  const files = new Map<string, ToolFileEntry>();
  const note = (path: string, tool: string, id: string) => {
    const e = files.get(path) ?? { path, tools: [], count: 0, toolUseIds: [] };
    files.set(path, { ...e, tools: [...new Set([...e.tools, tool])], count: e.count + 1, toolUseIds: [...(e.toolUseIds ?? []), id] });
  };
  const ctx: HookContext = {
    budget: new BudgetState({ maxFiles: 50, maxLines: 5000 }), cwd: dir, root: dir, ignorePatterns: [], autoAllowTools: new Set(), toolWindows: new Map(), windowMarginMs: 0,
    checkpointTree: session.sends.at(-1)!.checkpointTree!,
    ...(session.opts.userSaves ? { userSaves: session.opts.userSaves } : {}),
    onBashFiles: (id, changed) => {
      for (const f of changed) note(f, "Bash", id);
      session.emit({ type: "tool_files", toolUseId: id, files: changed });
    },
    emit: () => undefined, log: () => undefined,
  };
  const hooks = buildHooks(ctx);
  const fire = async (event: "PreToolUse" | "PostToolUse", id: string, command: string) => {
    const matchers = hooks[event] ?? [];
    const m = matchers.find((x) => x.matcher !== undefined && new RegExp(`^(${x.matcher})$`).test("Bash"))!;
    const input = { hook_event_name: event, tool_name: "Bash", tool_input: { command }, tool_response: {}, session_id: "s", transcript_path: "", cwd: dir, tool_use_id: id };
    await m.hooks[0]!(input as unknown as HookInput, id, { signal: new AbortController().signal });
  };
  return {
    /** A command that runs while `during` happens. */
    bash: async (id: string, during: () => Promise<void> | void) => {
      await sleep(30);
      await fire("PreToolUse", id, "make");
      await sleep(30);
      await during();
      await fire("PostToolUse", id, "make");
    },
    /** A successful edit tool call. */
    edit: (path: string, content: string, id = "e1") => {
      write(dir, path, content);
      note(join(dir, path), "Edit", id);
      session.emit({ type: "tool_use", id, name: "Edit", input: { file_path: join(dir, path) }, file: join(dir, path) });
      session.emit({ type: "tool_result", toolUseId: id, isError: false, preview: "updated" });
    },
    end: async (windows: ToolWindow[] = []): Promise<ReviewState> => {
      session.turnActive = false;
      session.emit({
        type: "turn_end", stopReason: "end_turn", sessionId: "sess-1", toolFiles: [...files.values()], budget: { files: 0, lines: 0, denied: false }, changedOutside: [], planFiles: [],
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, cacheReadTokens: 0, cacheCreationTokens: 0, contextTokens: 1 }, toolWindows: windows,
      });
      session.emit({ type: "activity", kind: "idle" });
      return reviewing(h);
    },
  };
}

describe("§83.3 a save in the app is the user's change", () => {
  it("a save during a long command is external, and \"Reject all\" leaves it; the command's own file goes back", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      write(dir, "claude.txt", "made\n");
      await save(h, "mine.txt", (s) => s.replace("2\n", "two\n"));
      await save(h, "src/메모.txt", (s) => `${s}끝\n`);
    });
    const s = await t.end();
    expect(file(s, "claude.txt")?.origin).toBe("bash");
    expect(file(s, "mine.txt")?.origin).toBe("external");
    expect(file(s, "src/메모.txt")?.origin).toBe("external");
    await h.engine.request({ type: "reject_all" });
    expect(read(dir, "claude.txt")).toBe(BODY);
    expect(read(dir, "mine.txt")).toBe(BODY.replace("2\n", "two\n"));
    expect(read(dir, "src/메모.txt")).toBe(`${BODY}끝\n`);
  });

  it("nor is it a later command's; saving twice changes nothing", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", () => save(h, "mine.txt", (s) => `${s}a\n`));
    await save(h, "mine.txt", (s) => `${s}b\n`);
    await t.bash("b2", () => save(h, "mine.txt", (s) => `${s}c\n`));
    await t.bash("b3", () => write(dir, "claude.txt", "made\n"));
    const s = await t.end();
    expect(file(s, "mine.txt")?.origin).toBe("external");
    expect(file(s, "claude.txt")?.origin).toBe("bash");
  });

  it("a file the command changed too is the command's, whichever wrote first", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      write(dir, "both.txt", `claude\n${BODY}`);
      await save(h, "both.txt", (s) => `${s}mine\n`);
      await save(h, "claude.txt", (s) => `${s}mine\n`);
      await sleep(20);
      write(dir, "claude.txt", `claude\n${read(dir, "claude.txt")}`);
    });
    const s = await t.end();
    expect(file(s, "both.txt")?.origin).toBe("bash");
    expect(file(s, "claude.txt")?.origin).toBe("bash");
  });

  it("nor an MCP call's or a skill's", async () => {
    const { h, dir } = await opened();
    await sleep(WINDOW_MARGIN_MS + 100); // the repository was just written: not inside the calls' margin
    const t = await turn(h, dir);
    const start = Date.now();
    write(dir, "claude.txt", "made\n");
    await save(h, "mine.txt", (s) => `${s}mine\n`);
    const s = await t.end([{ toolUseId: "m1", name: "mcp__acme__write", start, end: Date.now() }]);
    expect(file(s, "claude.txt")?.origin).toBe("tool");
    expect(file(s, "mine.txt")?.origin).toBe("external");
    const t2 = await turn(h, dir);
    const skill = Date.now();
    await save(h, "src/메모.txt", (x) => `${x}mine\n`);
    expect(file(await t2.end([{ toolUseId: "s1", name: "Skill", start: skill, end: Date.now() }]), "src/메모.txt")?.origin).toBe("external");
  });
});

describe("§83.3 a deleted file is dated by its folder, and a save in that folder is not its date (§31)", () => {
  const window = (id: string, start: number): ToolWindow => ({ toolUseId: id, name: "mcp__acme__write", start, end: Date.now() });

  it("a file an MCP call deleted stays the call's after the user saved others in the folder, once or more; Reject all brings it back", async () => {
    const { h, dir } = await opened();
    await sleep(WINDOW_MARGIN_MS + 100);
    const t = await turn(h, dir);
    const start = Date.now();
    rmSync(join(dir, "claude.txt"));
    const call = window("m1", start);
    await sleep(200); // past the window's slack
    await save(h, "mine.txt", (s) => `${s}mine\n`);
    await save(h, "both.txt", (s) => `${s}mine\n`);
    await save(h, "mine.txt", (s) => `${s}again\n`);
    const s = await t.end([call]);
    expect(s.changedFiles.map((f) => [f.path, f.status, f.origin])).toEqual([["both.txt", "M", "external"], ["claude.txt", "D", "tool"], ["mine.txt", "M", "external"]]);
    await h.engine.request({ type: "reject_all" });
    expect(read(dir, "claude.txt")).toBe(BODY);
    expect(read(dir, "mine.txt")).toBe(`${BODY}mine\nagain\n`);
  });

  it("a file a command deleted, and the user saved another one before it ended", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await t.bash("b1", async () => {
      rmSync(join(dir, "claude.txt"));
      await save(h, "mine.txt", mine);
    });
    expect((await t.end()).changedFiles.map((f) => [f.path, f.origin])).toEqual([["claude.txt", "bash"], ["mine.txt", "external"]]);
  });

  it("a file the user deleted before the call is not the call's because they saved another one while it ran", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    rmSync(join(dir, "claude.txt"));
    await sleep(WINDOW_MARGIN_MS + 100);
    const start = Date.now();
    await save(h, "mine.txt", mine);
    await save(h, "both.txt", mine);
    expect(file(await t.end([window("m1", start)]), "claude.txt")?.origin).toBe("external");
  });

  it("a deletion after the last save counts as of then", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await save(h, "mine.txt", mine);
    await sleep(WINDOW_MARGIN_MS + 100);
    const start = Date.now();
    rmSync(join(dir, "claude.txt"));
    expect(file(await t.end([window("m1", start)]), "claude.txt")?.origin).toBe("tool");
  });
});

/** A review of Claude's edits of both.txt (line 2) and claude.txt, standing. */
async function reviewed() {
  const o = await opened();
  const t = await turn(o.h, o.dir);
  t.edit("both.txt", BODY.replace("2\n", "claude\n"));
  t.edit("claude.txt", "made\n", "e2");
  await t.end();
  return o;
}
/** The client's window got the focus (§35.9): B takes in what is on disk. */
const focus = (h: Harness) => h.engine.request({ type: "refresh", scope: ["review"] });

describe("§83.4 a reject never drops what the user saved without asking", () => {
  it("a file Claude changed and the user saved: reject and reject_all warn, also after a refresh; force reverts it, reject_undo brings it back as it was", async () => {
    const { h, dir } = await reviewed();
    await save(h, "both.txt", mine);
    await focus(h);
    const both = read(dir, "both.txt");
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.savedInApp])).toEqual([["both.txt", true], ["claude.txt", undefined]]);
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["both.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    expect(await refused(h, h.engine.request({ type: "reject_all" }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    expect(read(dir, "both.txt")).toBe(both);
    expect(read(dir, "claude.txt")).toBe("made\n"); // nothing of the batch was reverted
    await h.engine.request({ type: "reject", paths: ["both.txt"], force: true });
    expect(read(dir, "both.txt")).toBe(BODY);
    await h.engine.request({ type: "reject_undo", path: "both.txt" });
    expect(read(dir, "both.txt")).toBe(both);
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["both.txt"] }))).toMatchObject({ code: "file_changed_since_review" });
    await h.engine.request({ type: "reject", paths: ["claude.txt"] }); // not the user's: no warning
    expect(read(dir, "claude.txt")).toBe(BODY);
  });

  it("the user saved during the turn, before or after Claude's edit", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    await save(h, "both.txt", mine);
    t.edit("both.txt", read(dir, "both.txt").replace("2\n", "claude\n"));
    t.edit("claude.txt", BODY.replace("2\n", "claude\n"), "e2");
    await save(h, "claude.txt", mine);
    const s = await t.end();
    expect([file(s, "both.txt")?.origin, file(s, "claude.txt")?.origin]).toEqual(["tool", "tool"]);
    expect(await refused(h, h.engine.request({ type: "reject_all" }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt", "claude.txt"] });
    expect(read(dir, "both.txt")).toContain("mine\n");
  });

  it("reject_hunks warns as well; force rejects the hunk and leaves the user's lines", async () => {
    const { h, dir } = await reviewed();
    await save(h, "both.txt", mine);
    await focus(h);
    const both = read(dir, "both.txt");
    expect(await refused(h, h.engine.request({ type: "reject_hunks", path: "both.txt", hunks: [0] }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    expect(await refused(h, h.engine.request({ type: "reject_hunks", path: "both.txt", hunks: [0, 1] }))).toMatchObject({ code: "file_changed_since_review" });
    expect(read(dir, "both.txt")).toBe(both);
    await h.engine.request({ type: "reject_hunks", path: "both.txt", hunks: [0], force: true });
    expect(read(dir, "both.txt")).toBe(mine(BODY));
    // Still the user's: the rest is not dropped unasked either. And force is no leave to overwrite what is on disk now.
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["both.txt"] }))).toMatchObject({ code: "file_changed_since_review" });
    write(dir, "both.txt", "another editor\n");
    expect(await refused(h, h.engine.request({ type: "reject_hunks", path: "both.txt", hunks: [0], force: true }))).toMatchObject({ code: "file_changed_since_review" });
    expect(read(dir, "both.txt")).toBe("another editor\n");
  });

  it("§66 a reject back to the accepted version keeps what was accepted of the user's; what they saved later warns", async () => {
    const { h, dir } = await reviewed();
    await save(h, "both.txt", mine);
    await focus(h);
    await h.engine.request({ type: "accept", paths: ["both.txt"] });
    const accepted = read(dir, "both.txt");
    const again = async (n: string) => {
      const t = await turn(h, dir); // claude.txt still pends: the review stands
      t.edit("both.txt", read(dir, "both.txt").replace("5\n", `${n}\n`), n);
      const f = file(await t.end(), "both.txt");
      expect([f?.state, f?.acceptedBase !== undefined]).toEqual(["pending", true]);
    };
    await again("later");
    await h.engine.request({ type: "reject", paths: ["both.txt"] });
    expect(read(dir, "both.txt")).toBe(accepted);
    await save(h, "both.txt", (s) => `${s}more\n`);
    await again("later2");
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["both.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    expect(read(dir, "both.txt")).toContain("more\n");
    await h.engine.request({ type: "reject", paths: ["both.txt"], force: true });
    expect(read(dir, "both.txt")).toBe(accepted);
  });

  it("the next turn starts from the user's text: rejecting it goes back to that, without a warning", async () => {
    const { h, dir } = await reviewed();
    await save(h, "both.txt", mine);
    await focus(h);
    await h.engine.request({ type: "accept_all" });
    const both = read(dir, "both.txt");
    const t = await turn(h, dir);
    t.edit("both.txt", "rewritten\n");
    await t.end();
    await h.engine.request({ type: "reject_all" });
    expect(read(dir, "both.txt")).toBe(both);
  });

  it("commit: an accepted file is committed with the user's text, and what Claude changes next is rejected back to it", async () => {
    const { h, dir } = await reviewed();
    await save(h, "both.txt", mine);
    await focus(h);
    await h.engine.request({ type: "accept", paths: ["both.txt"] });
    const both = read(dir, "both.txt");
    await h.engine.request({ type: "commit", message: "both", paths: ["both.txt"] });
    expect(sh(dir, "show", "HEAD:both.txt")).toBe(both);
    const t = await turn(h, dir); // claude.txt still pends: the review stands
    t.edit("both.txt", "rewritten\n");
    await t.end();
    await h.engine.request({ type: "reject", paths: ["both.txt"] });
    expect(read(dir, "both.txt")).toBe(both);
  });

  it("a reject while a turn runs (§34.2) warns at once; forced, it is done at the turn's end — unless the user saved again since", async () => {
    const { h, dir } = await reviewed();
    const t = await turn(h, dir);
    await save(h, "both.txt", mine);
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["both.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    await t.end();
    const t2 = await turn(h, dir);
    await h.engine.request({ type: "reject", paths: ["both.txt"], force: true });
    await t2.end();
    await h.waitFor((s) => !file(s, "both.txt"), "the scheduled reject");
    expect(read(dir, "both.txt")).toBe(BODY);
    const t3 = await turn(h, dir);
    await h.engine.request({ type: "reject", paths: ["claude.txt"] });
    await save(h, "claude.txt", (s) => `${s}mine\n`);
    const s = await t3.end();
    expect(file(s, "claude.txt")?.state).toBe("pending");
    expect(read(dir, "claude.txt")).toBe("made\nmine\n");
    expect(await refused(h, h.engine.request({ type: "reject_all" }))).toMatchObject({ code: "file_changed_since_review", paths: ["claude.txt"] });
  });

  it.each(["in the middle of a turn", "between turns"])("holds after the engine stopped %s", async (when) => {
    const { h, dir } = when === "between turns" ? await reviewed() : await opened();
    if (when !== "between turns") {
      const t = await turn(h, dir);
      t.edit("both.txt", BODY.replace("2\n", "claude\n"));
      t.edit("claude.txt", "made\n", "e2");
    }
    await save(h, "both.txt", mine);
    await save(h, "mine.txt", mine);
    // A crash right after the reply: what is saved by then is all there is.
    const review = join(dir, ".git", REVIEW_FILE);
    const atCrash = readFileSync(review, "utf8");
    await h.engine.dispose();
    writeFileSync(review, atCrash);
    const b = (await opened(dir)).h;
    expect(b.engine.state.changedFiles.map((f) => [f.path, f.origin])).toEqual([["both.txt", "tool"], ["claude.txt", "tool"], ["mine.txt", "external"]]);
    await focus(b);
    expect(await refused(b, b.engine.request({ type: "reject_all" }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    await b.engine.request({ type: "reject_all", force: true });
    expect([read(dir, "both.txt"), read(dir, "claude.txt"), read(dir, "mine.txt")]).toEqual([BODY, BODY, mine(BODY)]);
  });
});

describe("§83.4 a file rewind (§26)", () => {
  it("warns for a file the user saved since that turn; a later turn starts from their text", async () => {
    const { h, dir } = await opened();
    const first = await turn(h, dir);
    first.edit("both.txt", BODY.replace("2\n", "claude\n"));
    await first.end();
    await save(h, "both.txt", mine);
    const both = read(dir, "both.txt");
    const second = await turn(h, dir);
    second.edit("both.txt", read(dir, "both.txt").replace("5\n", "later\n"));
    await second.end();
    const turns = h.engine.state.session.checkpoints!.map((c) => c.turn);
    expect(await refused(h, h.engine.request({ type: "rewind", toTurn: turns[0]!, mode: "files" }))).toMatchObject({ code: "file_changed_since_review", paths: ["both.txt"] });
    expect(read(dir, "both.txt")).toContain("later\n");
    await h.engine.request({ type: "rewind", toTurn: turns[1]!, mode: "files" });
    expect(read(dir, "both.txt")).toBe(both);
    await h.engine.request({ type: "rewind", toTurn: turns[0]!, mode: "files", force: true });
    expect(read(dir, "both.txt")).toBe(BODY);
  });
});

describe("§83.5 the review follows a save by itself", () => {
  const row = (h: Harness, path: string) => h.engine.state.changedFiles.find((f) => f.path === path);

  it("between turns: the file's lines, a file of the user's own, one saved back to how it was — and no other file's edit is taken in", async () => {
    const { h, dir } = await reviewed();
    expect(row(h, "both.txt")).toMatchObject({ added: 1, deleted: 1 });
    write(dir, "claude.txt", "edited in an IDE\n");
    await save(h, "both.txt", mine);
    expect(row(h, "both.txt")).toMatchObject({ added: 2, deleted: 2, origin: "tool", savedInApp: true });
    await save(h, "mine.txt", mine);
    expect(row(h, "mine.txt")).toMatchObject({ added: 1, deleted: 1, origin: "external", state: "pending", savedInApp: true });
    await save(h, "mine.txt", () => BODY);
    expect(row(h, "mine.txt")).toBeUndefined();
    const { diff } = await h.engine.request({ type: "select_file", path: "both.txt" });
    expect(JSON.stringify(diff)).toContain("mine");
    // The IDE's edit of another file is still "since the review" (§19.1).
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["claude.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["claude.txt"] });
  });

  it("an accepted file stays accepted, and with nothing left to review the user's own files are none", async () => {
    const { h } = await reviewed();
    await h.engine.request({ type: "accept_all" });
    await save(h, "both.txt", mine);
    await save(h, "mine.txt", mine);
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.state, f.added])).toEqual([["both.txt", "accepted", 2], ["claude.txt", "accepted", 1]]);
    expect(h.engine.state.gate.phase).toBe("idle");
  });

  it("a file git ignores, or the app's ignore patterns, does not enter the list", async () => {
    const { h, dir } = await reviewed();
    write(dir, ".gitignore", "*.log\n");
    write(dir, "x.log", "a\n");
    await save(h, "x.log", () => "b\n");
    await h.engine.handle({ type: "set_settings", settings: { ignorePatterns: ["mine.txt"] } });
    await save(h, "mine.txt", mine);
    expect(h.engine.state.changedFiles.map((f) => f.path)).toEqual(["both.txt", "claude.txt"]);
  });

  it("a file of the mods group (§32), also one git ignores: only it is taken in, as a snapshot would have it", async () => {
    const { h, dir } = await reviewed();
    write(dir, ".gitignore", ".claude/\n");
    write(dir, "CLAUDE.md", "a\n");
    write(dir, ".claude/commands/acme.md", "a\n");
    await focus(h);
    write(dir, "claude.txt", "edited in an IDE\n");
    write(dir, ".claude/commands/other.md", "outside\n");
    for (const [i, path] of ["CLAUDE.md", ".claude/commands/acme.md"].entries()) {
      await save(h, path, (s) => `${s}mine\n`);
      expect(row(h, path)).toMatchObject({ added: 2, origin: "external", savedInApp: true, group: "mods" });
      expect(row(h, ".claude/commands/other.md"), `${i}`).toBeUndefined();
    }
    expect(await refused(h, h.engine.request({ type: "reject", paths: ["claude.txt"] }))).toMatchObject({ code: "file_changed_since_review", paths: ["claude.txt"] });
    const own = h.engine.state.gate.turnEndTree!;
    const cp = new GitCheckpoint(dir);
    const full = await cp.snapshot();
    for (const path of ["CLAUDE.md", ".claude/commands/acme.md"]) expect(await cp.blobId(own, path)).toBe(await cp.blobId(full, path));
  });

  it("while a turn runs: live_changes holds it at once, though the last live tree could be reused", async () => {
    const { h, dir } = await opened();
    const t = await turn(h, dir);
    t.edit("claude.txt", "made\n");
    const live = async () => (await h.engine.request({ type: "live_changes" })).files.map((f) => f.path);
    expect(await live()).toEqual(["claude.txt"]);
    await save(h, "mine.txt", mine);
    expect(await live()).toEqual(["claude.txt", "mine.txt"]);
    expect((await t.end()).changedFiles.map((f) => [f.path, f.origin])).toEqual([["claude.txt", "tool"], ["mine.txt", "external"]]);
  });
});
