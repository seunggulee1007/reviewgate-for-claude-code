import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ResultEvent } from "../src/protocol.js";
import { makeHarness, type Harness } from "./helpers/engine.js";
import { makeTempDir, removeDir, sh, write } from "./helpers/repo.js";

/** docs/PROTOCOL.md §75.3: an existing task workbench, an existing branch, removing a workbench with its branch. */

const dirs: string[] = [];
const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.engine.dispose();
  for (const d of dirs.splice(0)) removeDir(d);
});

type Fixture = { base: string; dir: string; origin: string; managed: string };

/** A bare `origin` (main) and a clone `acme` of it with a git identity. */
function fixture(): Fixture {
  const base = realpathSync(makeTempDir("rg-taskwb"));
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
  const dir = join(base, "acme");
  sh(base, "clone", "-q", "--no-local", origin, dir);
  sh(dir, "config", "user.email", "t@example.com");
  sh(dir, "config", "user.name", "T");
  return { base, dir, origin, managed: join(base, "managed") };
}

async function open(f: Fixture): Promise<Harness> {
  const h = makeHarness();
  harnesses.push(h);
  await h.hello({ worktreeRoot: f.managed });
  await h.open(f.dir);
  return h;
}

/** The `result` a command with `id` got. */
async function resultOf(h: Harness, cmd: Parameters<Harness["engine"]["handle"]>[0] & { id: string }): Promise<ResultEvent> {
  await h.engine.handle(cmd);
  const ev = h.events.find((e): e is ResultEvent => e.type === "result" && e.id === cmd.id);
  if (!ev) throw new Error(`no result for ${cmd.id}`);
  return ev;
}

describe("§75.3 workbench_create: already started", () => {
  it("a branch with a worktree is refused branch_in_use:<path> with the path in `paths`; a branch without one is checked out (existingBranch)", async () => {
    const f = fixture();
    const h = await open(f);
    const first = await resultOf(h, { type: "workbench_create", id: "c1", branch: "feature/acme/7", setup: false });
    expect(first).toEqual({ type: "result", id: "c1", ok: true });
    const wt = h.engine.state.workbenches.list.find((w) => w.branch === "feature/acme/7")!.path;
    const again = await resultOf(h, { type: "workbench_create", id: "c2", branch: "feature/acme/7", setup: false });
    expect(again).toMatchObject({ ok: false, error: `branch_in_use:${wt}`, code: "branch_in_use", paths: [wt] });

    // A branch that exists without a worktree: checked out as it is, no new branch.
    sh(f.dir, "branch", "feature/acme/8");
    const tip = sh(f.dir, "rev-parse", "feature/acme/8").trim();
    const reused = await resultOf(h, { type: "workbench_create", id: "c3", branch: "feature/acme/8", from: "origin/main", setup: false });
    expect(reused).toEqual({ type: "result", id: "c3", ok: true, existingBranch: true });
    const wt8 = h.engine.state.workbenches.list.find((w) => w.branch === "feature/acme/8")!.path;
    expect(existsSync(wt8)).toBe(true);
    expect(sh(wt8, "rev-parse", "HEAD").trim()).toBe(tip);
  });
});
