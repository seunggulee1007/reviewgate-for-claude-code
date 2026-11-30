import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md "Gate" / `request_changes` (flow sweep 3.1): the composer's typed text alone is a change request —
 * diff notes are optional. `gate.canRequestChangesWithText` says when such a request is taken; with no note every pending
 * file is asked about (`changesRequested`), accepted files keep their patch-hash rule. A request with no note and no text
 * is still refused `no_notes`, as before.
 */

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-requesttext"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, "Svc.java", "l1\nl2\nl3\n");
  write(dir, "Repo.java", "r1\nr2\nr3\n");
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

async function reviewOfTwo(): Promise<{ h: Harness; dir: string }> {
  const dir = makeRepo();
  dirs.push(dir);
  const h = makeHarness();
  harnesses.push(h);
  await h.hello({ budget: { maxFiles: 50, maxLines: 5000 } });
  await h.open(dir);
  await h.engine.request({ type: "send", text: "change both" });
  write(dir, "Svc.java", "l1\nl2 changed\nl3\n");
  write(dir, "Repo.java", "r1\nr2 changed\nr3\n");
  h.session().emitTurnEnd({ toolFiles: [
    { path: join(dir, "Svc.java"), tools: ["Edit"], count: 1, toolUseIds: ["e1"] },
    { path: join(dir, "Repo.java"), tools: ["Edit"], count: 1, toolUseIds: ["e2"] },
  ] });
  await h.waitFor((s) => s.gate.phase === "reviewing" && s.gate.turnEndTree !== null, "collected");
  return { h, dir };
}

async function refusal(h: Harness, cmd: Parameters<Harness["engine"]["request"]>[0]): Promise<string> {
  try {
    await h.engine.request(cmd);
  } catch (e) {
    return String((e as Error).message);
  }
  return "taken";
}

describe("request_changes with typed text alone (flow sweep 3.1)", () => {
  it("the gate says a text-only request is possible while files are pending; canRequestChanges keeps meaning notes", async () => {
    const { h } = await reviewOfTwo();
    const g = h.engine.state.gate;
    expect(g.canRequestChanges).toBe(false);
    expect(g.canRequestChangesWithText).toBe(true);
  });

  it("sends the text as the request: every pending file is asked about, an accepted one stays accepted", async () => {
    const { h } = await reviewOfTwo();
    await h.engine.request({ type: "accept", paths: ["Repo.java"] });
    await h.engine.request({ type: "request_changes", extra: "  use a constant for l2  " });
    const sent = h.session().sends.at(-1)!.text;
    expect(sent).toBe("[Review gate] Requested changes on this turn's diff. Keep the other changes as they are.\n\nuse a constant for l2");
    const s = h.engine.state;
    expect(s.gate.phase).toBe("running");
    expect(s.changedFiles.find((f) => f.path === "Svc.java")?.state).toBe("changesRequested");
    expect(s.changedFiles.find((f) => f.path === "Repo.java")?.state).toBe("accepted");
    expect(s.gate.canRequestChangesWithText).toBe(false); // a turn runs
  });

  it("no note and no text is still refused no_notes; text with nothing pending is refused no_review", async () => {
    const { h } = await reviewOfTwo();
    expect(await refusal(h, { type: "request_changes" })).toContain("request_changes_unavailable:no_notes");
    expect(await refusal(h, { type: "request_changes", extra: "   " })).toContain("request_changes_unavailable:no_notes");
    await h.engine.request({ type: "accept_all" });
    expect(h.engine.state.gate.canRequestChangesWithText).toBe(false);
    expect(await refusal(h, { type: "request_changes", extra: "one more thing" })).toContain("request_changes_unavailable:no_review");
  });

  it("with notes the text still goes after them, and the notes' message is unchanged", async () => {
    const { h } = await reviewOfTwo();
    await h.engine.request({ type: "add_note", path: "Svc.java", line: 2, side: "new", excerpt: "l2 changed", body: "keep l2 short" });
    await h.engine.request({ type: "request_changes", extra: "and add a test" });
    const sent = h.session().sends.at(-1)!.text;
    expect(sent.startsWith("[Review gate] Requested changes on this turn's diff. Keep the other changes as they are.\n- Svc.java:2 (new)")).toBe(true);
    expect(sent.endsWith("\n\nand add a test")).toBe(true);
    expect(h.engine.state.changedFiles.find((f) => f.path === "Repo.java")?.state).toBe("pending");
  });
});
