import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolFileEntry } from "../src/session/events.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, read, removeDir, sh, write } from "./helpers/repo.js";

/**
 * "Reject all" goes out as `reject {paths}` of the files its dialog showed, the forced retry of §19.1 too (docs/PROTOCOL.md
 * §31.2): a save of the user's that joined the review while "Your own edits will be lost" was open stays on disk and
 * pending — `reject_all {force}` reverted it unseen. What follows a reject is the same as with `reject_all`.
 */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

const by = (dir: string, path: string, tool: string): ToolFileEntry => ({ path: join(dir, path), tools: [tool], count: 1, toolUseIds: [`${tool}-${path}`] });

async function turn(h: Harness, dir: string, text: string, files: [path: string, content: string, tool: string][]): Promise<void> {
  await h.engine.request({ type: "send", text });
  for (const [path, content] of files) write(dir, path, content);
  h.session().emitTurnEnd({ toolFiles: files.map(([path, , tool]) => by(dir, path, tool)) });
  await h.waitFor((s) => s.gate.phase === "reviewing" && files.every(([p]) => s.changedFiles.some((f) => f.path === p)), `the review of ${text}`);
}

async function opened(): Promise<{ h: Harness; dir: string }> {
  const dir = realpathSync(makeTempDir("rg-rshown"));
  dirs.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  for (const f of ["a.txt", "b.txt", "Mine.java"]) write(dir, f, `${f}\n`);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  return { h, dir };
}

describe("Reject all as the paths its dialog showed (§31.2)", () => {
  it("the user's saves that joined the review before the forced retry stay on disk and pending", async () => {
    const { h, dir } = await opened();
    await turn(h, dir, "first", [["a.txt", "claude a\n", "Edit"], ["b.txt", "claude b\n", "Edit"]]);
    const paths = h.engine.state.changedFiles.map((f) => f.path); // what the dialog showed
    write(dir, "a.txt", "claude a, then mine\n");
    await expect(h.engine.request({ type: "reject", paths })).rejects.toThrow("file_changed_since_review:a.txt");
    // "Your own edits will be lost" is open; a turn ends with saves of the user's that its command is credited with.
    await turn(h, dir, "second", [["Mine.java", "my own save\n", "Bash"], ["New.java", "my new file\n", "Bash"]]);
    await h.engine.request({ type: "reject", paths, force: true });
    expect([read(dir, "a.txt"), read(dir, "b.txt")]).toEqual(["a.txt\n", "b.txt\n"]);
    expect([read(dir, "Mine.java"), read(dir, "New.java")]).toEqual(["my own save\n", "my new file\n"]);
    expect(h.engine.state.changedFiles.map((f) => [f.path, f.state])).toEqual([["Mine.java", "pending"], ["New.java", "pending"]]);
  });

  it.each([1, 2])("%i file(s): undo, what Claude is told and the round's end are the same as with reject_all", async (count) => {
    const outcomes = [];
    for (const as of ["paths", "reject_all"] as const) {
      const { h, dir } = await opened();
      const files = (["a.txt", "b.txt"] as const).slice(0, count);
      await turn(h, dir, "work", [...files.map((f): [string, string, string] => [f, `claude ${f}\n`, "Edit"]), ["added.txt", "new\n", "Edit"]]);
      await h.engine.request({ type: "accept", paths: ["added.txt"] });
      await h.engine.request(as === "paths" ? { type: "reject", paths: [...files] } : { type: "reject_all" });
      const gate = h.engine.state.gate;
      const undo = gate.rejectUndo && { path: gate.rejectUndo.path, status: gate.rejectUndo.status, available: gate.rejectUndo.available };
      if (undo) await h.engine.request({ type: "reject_undo", path: undo.path });
      const back = undo ? read(dir, undo.path) : null;
      if (undo) await h.engine.request(as === "paths" ? { type: "reject", paths: [...files] } : { type: "reject_all" });
      const after = h.engine.state;
      await h.engine.request({ type: "send", text: "next" });
      outcomes.push({
        undo, back,
        gate: { phase: after.gate.phase, canSend: after.gate.canSend, pendingCount: after.gate.pendingCount, summary: after.gate.lastReviewSummary },
        files: after.changedFiles.map((f) => [f.path, f.state]),
        told: h.session().sends.at(-1)!.text,
        disk: [read(dir, "a.txt"), read(dir, "b.txt"), existsSync(join(dir, "added.txt"))],
      });
    }
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(outcomes[0]!.undo === undefined).toBe(count > 1); // one file can be undone, a batch cannot
    expect(outcomes[0]!.gate.summary).toContain(count > 1 ? "Rejected (reverted on disk, do not redo unless asked): a.txt, b.txt." : "a.txt.");
  });
});
