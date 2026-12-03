import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §75.3: the remote's default branch, `create_branch {fetch}` from a fresh remote base. */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

type Fixture = { dir: string; origin: string; seed: string; developTip: string };

/** A bare `origin` (main, develop) and a clone `acme` of it; origin's develop moves on after the clone (only a fetch brings it). */
function fixture(): Fixture {
  const base = realpathSync(makeTempDir("rg-fresh"));
  dirs.push(base);
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  sh(base, "init", "-q", "--bare", "-b", "main", origin);
  sh(origin, "config", "gc.auto", "0");
  sh(origin, "config", "receive.autogc", "false");
  sh(base, "clone", "-q", "--no-local", origin, seed);
  sh(seed, "config", "user.email", "t@example.com");
  sh(seed, "config", "user.name", "T");
  write(seed, "README.md", "readme\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-qm", "init");
  sh(seed, "push", "-q", "origin", "HEAD:main");
  sh(seed, "switch", "-q", "-c", "develop");
  write(seed, "dev.txt", "dev 1\n");
  sh(seed, "add", "-A");
  sh(seed, "commit", "-qm", "develop 1");
  sh(seed, "push", "-q", "origin", "develop");
  const dir = join(base, "acme");
  sh(base, "clone", "-q", "--no-local", origin, dir);
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  write(seed, "dev.txt", "dev 2\n");
  sh(seed, "commit", "-qam", "develop 2");
  sh(seed, "push", "-q", "origin", "develop");
  return { dir, origin, seed, developTip: sh(seed, "rev-parse", "HEAD").trim() };
}

async function open(dir: string): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello();
  await h.open(dir);
  await h.engine.request({ type: "branches" });
  return h;
}

describe("§75.3 state.branches.remoteDefault", () => {
  it("is origin/HEAD's target as a remote-tracking name; absent without a remote", async () => {
    const f = fixture();
    const h = await open(f.dir);
    expect(h.engine.state.branches.remoteDefault).toBe("origin/main");
    sh(f.dir, "remote", "set-head", "origin", "develop");
    await h.engine.request({ type: "branches" });
    expect(h.engine.state.branches.remoteDefault).toBe("origin/develop");

    const local = realpathSync(makeTempDir("rg-fresh-local"));
    dirs.push(local);
    sh(local, "init", "-q", "-b", "main");
    sh(local, "config", "user.email", "t@example.com");
    sh(local, "config", "user.name", "T");
    sh(local, "commit", "-q", "--allow-empty", "-m", "init");
    const l = await open(local);
    expect(l.engine.state.branches.defaultBranch).toBe("main");
    expect("remoteDefault" in l.engine.state.branches).toBe(false);
  });
});

describe("§75.3 create_branch {fetch}", () => {
  it("fetches a remote-tracking `from` first; a failed fetch goes on from the local ref, else it is refused fetch_failed", async () => {
    const f = fixture();
    const h = await open(f.dir);
    const oldDevelop = sh(f.dir, "rev-parse", "refs/remotes/origin/develop").trim();
    expect(oldDevelop).not.toBe(f.developTip);
    // Without `fetch`: the local remote-tracking ref as it is.
    await h.engine.request({ type: "create_branch", name: "feature/T-0", from: "origin/develop" });
    expect(sh(f.dir, "rev-parse", "HEAD").trim()).toBe(oldDevelop);
    sh(f.dir, "switch", "-q", "main");
    // With `fetch`: origin's develop 2.
    await h.engine.request({ type: "create_branch", name: "feature/T-1", from: "origin/develop", fetch: true });
    expect(sh(f.dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feature/T-1");
    expect(sh(f.dir, "rev-parse", "HEAD").trim()).toBe(f.developTip);
    expect(h.engine.state.project?.branch).toBe("feature/T-1");
    sh(f.dir, "switch", "-q", "main");
    // The remote is gone: the local origin/develop is used.
    sh(f.dir, "remote", "set-url", "origin", join(f.dir, "..", "no-such-origin.git"));
    await h.engine.request({ type: "create_branch", name: "feature/T-2", from: "origin/develop", fetch: true });
    expect(sh(f.dir, "rev-parse", "HEAD").trim()).toBe(f.developTip);
    sh(f.dir, "switch", "-q", "main");
    // No local ref either: refused, nothing created.
    await expect(h.engine.request({ type: "create_branch", name: "feature/T-3", from: "origin/nope", fetch: true })).rejects.toThrow(/^fetch_failed:/);
    expect(sh(f.dir, "branch", "--list", "feature/T-3").trim()).toBe("");
    await expect(h.engine.request({ type: "create_branch", name: "feature/T-4", from: "origin/-x", fetch: true })).rejects.toThrow("invalid_branch_name:origin/-x");
  });
});
