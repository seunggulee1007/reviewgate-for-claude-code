import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadReview, REVIEW_FILE } from "../src/review/persist.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, read, removeDir, sh, write } from "./helpers/repo.js";
import { WAIT_MS } from "./helpers/wait.js";

// Sweep2 f.1: an engine that stops while Claude's turn runs (an app restart, an update) brings that turn's edits back as
// Claude's — reviewable, and reverted by Reject all — instead of "changed outside the app".

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-midturn"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, "README.md", "# acme\n");
  write(dir, "src/pricing.ts", "export const TAX = 8;\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  return dir;
}

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

function harness(): Harness {
  const h = makeHarness();
  harnesses.push(h);
  return h;
}

async function waitUntil(pred: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Claude edits `rel` through an Edit call in the running turn (written to disk as the tool would). */
function claudeEdits(h: Harness, dir: string, rel: string, content: string, id: string): void {
  write(dir, rel, content);
  h.session().emit({ type: "tool_use", id, name: "Edit", input: { file_path: join(dir, rel) }, file: join(dir, rel) });
  h.session().emit({ type: "tool_result", toolUseId: id, isError: false, preview: "updated" });
}

describe("a restart in the middle of a turn (sweep2 f.1)", () => {
  it("a fresh turn's edits come back as Claude's, and Reject all reverts them", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const a = harness();
    await a.hello();
    await a.open(dir);
    await a.engine.handle({ type: "send", text: "document the build" });
    claudeEdits(a, dir, "README.md", "# acme\n\nBuild with npm.\n", "toolu_mid_1");
    await waitUntil(async () => (await loadReview(join(dir, ".git")))?.runningTurn?.toolFiles.length === 1, "running turn saved");
    // The app stops while the turn still runs (its tool call never ended).
    await a.engine.dispose();
    expect(existsSync(join(dir, ".git", REVIEW_FILE))).toBe(true);

    const b = harness();
    await b.hello();
    const restored = await b.open(dir);
    expect(restored.changedFiles.map((f) => [f.path, f.state, f.tools, f.origin])).toEqual([["README.md", "pending", ["Edit"], "tool"]]);
    expect(restored.gate.externalPendingCount ?? 0).toBe(0);
    await b.engine.request({ type: "reject_all" });
    await b.waitFor((s) => s.changedFiles.length === 0, "rejected");
    expect(read(dir, "README.md")).toBe("# acme\n");
  });

  it("a file a command changed after a failed edit of it comes back as the command's", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const a = harness();
    await a.hello();
    await a.open(dir);
    await a.engine.handle({ type: "send", text: "document the build" });
    const s = a.session();
    const file = join(dir, "README.md");
    s.emit({ type: "tool_use", id: "toolu_mid_1", name: "Edit", input: { file_path: file }, file });
    s.emit({ type: "tool_result", toolUseId: "toolu_mid_1", isError: true, preview: "String to replace not found" });
    s.emit({ type: "tool_use", id: "toolu_mid_2", name: "Bash", input: { command: "make" } });
    write(dir, "README.md", "# acme\n\nBuild with npm.\n");
    s.emit({ type: "tool_files", toolUseId: "toolu_mid_2", files: [file] });
    await waitUntil(async () => (await loadReview(join(dir, ".git")))?.runningTurn?.toolFiles[0]?.toolUseIds[0] === "toolu_mid_2", "running turn saved");
    await a.engine.dispose();

    const b = harness();
    await b.hello();
    const restored = await b.open(dir);
    expect(restored.changedFiles.map((f) => [f.path, f.origin, f.tools, f.toolUseIds])).toEqual([["README.md", "bash", ["Bash"], ["toolu_mid_2"]]]);
  });

  it("a command that changed many files: the review is saved once for the call, with all of them", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const a = harness();
    await a.hello();
    await a.open(dir);
    await a.engine.handle({ type: "send", text: "generate" });
    const engine = a.engine as unknown as { persistChain: Promise<void>; gate: { persisted: () => unknown } };
    const saves = vi.spyOn(engine.gate, "persisted");
    const files = Array.from({ length: 50 }, (_, i) => join(dir, `f${i}.txt`));
    a.session().emit({ type: "tool_use", id: "toolu_mid_1", name: "Bash", input: { command: "make" } });
    a.session().emit({ type: "tool_files", toolUseId: "toolu_mid_1", files });
    await engine.persistChain;
    expect(saves).toHaveBeenCalledTimes(1);
    expect((await loadReview(join(dir, ".git")))?.runningTurn?.toolFiles.map((f) => f.path)).toEqual(files);
    a.session().emit({ type: "tool_files", toolUseId: "toolu_mid_1", files: files.slice(0, 2) });
    expect(saves).toHaveBeenCalledTimes(1); // nothing new
  });

  it.each(["failed", "still waits on its card"])("a crash while the turn runs, an edit of it %s: the file the user saved is not the turn's, and Reject all leaves it", async (how) => {
    const dir = makeRepo();
    dirs.push(dir);
    const a = harness();
    await a.hello();
    await a.open(dir);
    await a.engine.handle({ type: "send", text: "document the build" });
    const review = join(dir, ".git", REVIEW_FILE);
    const saves = () => (a.engine as unknown as { persistChain: Promise<void> }).persistChain;
    claudeEdits(a, dir, "README.md", "# acme\n\nBuild with npm.\n", "toolu_mid_1");
    const file = join(dir, "src/pricing.ts");
    a.session().emit({ type: "tool_use", id: "toolu_mid_2", name: "Edit", input: { file_path: file }, file });
    await saves();
    if (how === "failed") a.session().emit({ type: "tool_result", toolUseId: "toolu_mid_2", isError: true, preview: "String to replace not found" });
    write(dir, "src/pricing.ts", "export const TAX = 10;\n");
    // The crash: what is on disk once the saves under way ended; nothing the engine writes while it stops counts.
    await saves();
    const atCrash = readFileSync(review, "utf8");
    await a.engine.dispose();
    writeFileSync(review, atCrash);

    const b = harness();
    await b.hello();
    const restored = await b.open(dir);
    expect(restored.changedFiles.map((f) => [f.path, f.origin, f.toolUseIds])).toEqual([["README.md", "tool", ["toolu_mid_1"]], ["src/pricing.ts", "external", []]]);
    await b.engine.request({ type: "reject_all" });
    await b.waitFor((s) => s.changedFiles.every((f) => f.path !== "README.md"), "rejected");
    expect(read(dir, "README.md")).toBe("# acme\n");
    expect(read(dir, "src/pricing.ts")).toBe("export const TAX = 10;\n");
  });

  it("an answer turn over a standing review: the interrupted turn's file is Claude's, a hand edit meanwhile stays outside", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const a = harness();
    await a.hello();
    await a.open(dir);
    await a.engine.handle({ type: "send", text: "add currency" });
    write(dir, "src/pricing.ts", "export const TAX = 8;\nexport const CURRENCY = \"USD\";\n");
    a.session().emitTurnEnd({ toolFiles: [{ path: join(dir, "src/pricing.ts"), tools: ["Edit"], count: 1, toolUseIds: ["toolu_t1"] }] });
    await a.waitFor((s) => s.gate.phase === "reviewing", "first review");
    // A question while the file waits (the review stands), and Claude edits the README in it; the user edits a file by hand.
    await a.engine.handle({ type: "send", text: "document the build" });
    claudeEdits(a, dir, "README.md", "# acme\n\nBuild with npm.\n", "toolu_mid_2");
    await waitUntil(async () => (await loadReview(join(dir, ".git")))?.runningTurn !== undefined, "running turn saved");
    write(dir, "notes.txt", "mine\n");
    await a.engine.dispose();

    const b = harness();
    await b.hello();
    const restored = await b.open(dir);
    expect(restored.changedFiles.map((f) => [f.path, f.origin])).toEqual([["README.md", "tool"], ["notes.txt", "external"], ["src/pricing.ts", "tool"]]);
    // Restored and saved again: nothing runs now, so the next save has no `runningTurn`.
    await b.engine.request({ type: "accept", paths: ["README.md"] });
    await waitUntil(() => (JSON.parse(readFileSync(join(dir, ".git", REVIEW_FILE), "utf8")) as { runningTurn?: unknown }).runningTurn === undefined, "saved without runningTurn");
  });
});
