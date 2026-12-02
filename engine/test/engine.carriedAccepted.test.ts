import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

// Sweep2 b.7: files accepted in a round that ended without a commit ("Accept all & Continue", then the next turn) stay the
// commit's default — `commit.acceptedPaths`, not "other changes" — until committed, changed again or edited by hand.

function makeRepo(): string {
  const dir = realpathSync(makeTempDir("rg-carried"));
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  sh(dir, "config", "core.autocrlf", "false");
  write(dir, "README.md", "line1\n");
  write(dir, "src/cart.ts", "export const cart = 1;\n");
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

async function setup(): Promise<{ h: Harness; repo: string }> {
  const repo = makeRepo();
  dirs.push(repo);
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(repo);
  return { h, repo };
}

/** Ends the running fake turn after `mutate()` and waits for its collection and the refresh after it. */
async function endTurn(h: Harness, mutate: () => void = () => {}): Promise<void> {
  mutate();
  h.session().emitTurnEnd();
  await h.waitFor((s) => s.gate.turnEndTree !== null && s.gate.phase !== "collecting", "turn collection");
  await h.waitFor((s) => s.branches.list.length > 0, "refresh after turn");
}

/** Turn 1 edits cart.ts and creates a test; "Accept all & Continue" (`send {acceptPending}`) starts turn 2. */
async function acceptAllAndContinue(h: Harness, repo: string, turn2: () => void = () => {}): Promise<void> {
  await h.engine.handle({ type: "send", text: "add codes" });
  await endTurn(h, () => {
    write(repo, "src/cart.ts", "export const cart = 2;\n");
    write(repo, "test/cart.test.ts", "test\n");
  });
  expect(h.engine.state.changedFiles.map((f) => f.path)).toEqual(["src/cart.ts", "test/cart.test.ts"]);
  await h.engine.request({ type: "send", text: "Continue.", acceptPending: true });
  await endTurn(h, turn2);
}

describe("accepted files of an ended round (sweep2 b.7)", () => {
  it("stay commit.acceptedPaths after Accept all & Continue, are no other changes, and commit by default", async () => {
    const { h, repo } = await setup();
    await acceptAllAndContinue(h, repo);
    const s = h.engine.state;
    expect(s.changedFiles).toEqual([]); // the new turn changed nothing: the round is over
    expect(s.commit.acceptedPaths).toEqual(["src/cart.ts", "test/cart.test.ts"]);
    expect(s.commit.canCommit).toBe(true);
    expect(s.commit.otherChanges?.tracked).toBe(0); // (`untracked` counts git's one entry for the new folder test/, as for a review file)
    const others = await h.engine.request({ type: "commit_others" });
    expect(others.type === "commit_others" && others.files).toEqual([]);
    // Sweep 2 a.6: the suggested message names the carried files and what their round asked — never "Continue.".
    expect(s.commit.suggestedMessage).toBe("Update cart.ts and cart.test.ts\n\nRequested:\n- add codes\n\nFiles:\n- src/cart.ts\n- test/cart.test.ts");

    await h.engine.request({ type: "commit", message: "Add codes" });
    expect(sh(repo, "show", "--name-status", "--format=", "HEAD").trim().split("\n").sort()).toEqual(["A\ttest/cart.test.ts", "M\tsrc/cart.ts"]);
    expect(sh(repo, "status", "--porcelain").trim()).toBe("");
    expect(h.engine.state.commit.acceptedPaths).toEqual([]);
    expect(h.engine.state.commit.canCommit).toBe(false);
  });

  it("a later turn that changes one puts it back in the review; the other stays carried", async () => {
    const { h, repo } = await setup();
    await acceptAllAndContinue(h, repo, () => write(repo, "src/cart.ts", "export const cart = 3;\n"));
    const s = h.engine.state;
    expect(s.changedFiles.map((f) => [f.path, f.state])).toEqual([["src/cart.ts", "pending"]]);
    expect(s.commit.acceptedPaths).toEqual(["test/cart.test.ts"]);
    // Sweep 2 a.6: the carried file is named with its status, the ended round's instruction is kept; "Continue." is none.
    expect(s.commit.suggestedMessage).toBe("Add cart.test.ts\n\nRequested:\n- add codes\n\nFiles:\n- test/cart.test.ts");
    // The commit sheet's split view lists the carried file too (§53).
    const hunks = await h.engine.request({ type: "commit_hunks" });
    expect(hunks.type === "commit_hunks" && hunks.files.map((f) => [f.path, f.status])).toEqual([["test/cart.test.ts", "A"]]);
  });

  it("leaves the carried set when edited by hand or committed outside the app", async () => {
    const { h, repo } = await setup();
    await acceptAllAndContinue(h, repo);
    write(repo, "src/cart.ts", "export const cart = 99; // by hand\n");
    sh(repo, "add", "test/cart.test.ts");
    sh(repo, "commit", "-qm", "test by hand");
    await h.engine.request({ type: "commit_others" }); // re-checks the set and puts what it found into the state
    const s = h.engine.state;
    expect(s.commit.acceptedPaths).toEqual([]);
    await expect(h.engine.request({ type: "commit", message: "x", paths: ["src/cart.ts"] })).rejects.toThrow("nothing_to_commit");
    const others = await h.engine.request({ type: "commit_others" });
    expect(others.type === "commit_others" && others.files.map((f) => f.path)).toEqual(["src/cart.ts"]);
  });

  it("a commit_others that finds a hand edit says so in the state at once — no refresh needed", async () => {
    const { h, repo } = await setup();
    await acceptAllAndContinue(h, repo);
    await h.engine.request({ type: "branches" }); // every refresh after the turn is over: nothing else touches the state
    expect(h.engine.state.commit.acceptedPaths).toEqual(["src/cart.ts", "test/cart.test.ts"]);
    write(repo, "src/cart.ts", "export const cart = 99; // by hand\n");
    await h.engine.request({ type: "commit_others" });
    expect(h.engine.state.commit.acceptedPaths).toEqual(["test/cart.test.ts"]);
  });

  it("finish_review keeps the accepted files committable", async () => {
    const { h, repo } = await setup();
    await h.engine.handle({ type: "send", text: "add codes" });
    await endTurn(h, () => {
      write(repo, "src/cart.ts", "export const cart = 2;\n");
      write(repo, "README.md", "line1\nline2\n");
    });
    await h.engine.request({ type: "accept", paths: ["src/cart.ts"] });
    await h.engine.request({ type: "finish_review" });
    expect(h.engine.state.changedFiles).toEqual([]);
    expect(h.engine.state.commit.acceptedPaths).toEqual(["src/cart.ts"]);
  });
});
