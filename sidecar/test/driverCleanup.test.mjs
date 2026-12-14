// driverCleanup.mjs against a temporary fake home: it deletes its own folder/file and nothing else.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { listPlans, projectKey, removePlanFile, removeProjectFolder } from "./driverCleanup.mjs";

let base, home, scratch, cwd, projects, plans, logs;
const log = (m) => logs.push(m);
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "rg-cleanup-test-")));
  home = join(base, "home");
  scratch = join(base, "scratch");
  cwd = join(scratch, "repo");
  projects = join(home, ".claude", "projects");
  plans = join(home, ".claude", "plans");
  for (const d of [cwd, projects, plans]) mkdirSync(d, { recursive: true });
  logs = [];
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const mk = (p) => {
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, "s.jsonl"), "{}\n");
};

test("project folder: deletes exactly the key of the scratch cwd, siblings stay", () => {
  const key = projectKey(cwd);
  mk(join(projects, key));
  mk(join(projects, `${key}-2`));
  mk(join(projects, key.slice(0, -1)));
  mk(join(projects, "other"));
  assert.equal(removeProjectFolder({ cwd, scratchDir: scratch, home, log }), true);
  assert.ok(!existsSync(join(projects, key)));
  for (const s of [`${key}-2`, key.slice(0, -1), "other"]) assert.ok(existsSync(join(projects, s)), s);
});

test("project folder: a cwd outside the scratch dir is left alone", () => {
  const outside = join(base, "elsewhere");
  mkdirSync(outside);
  mk(join(projects, projectKey(outside)));
  assert.equal(removeProjectFolder({ cwd: outside, scratchDir: scratch, home, log }), false);
  assert.equal(removeProjectFolder({ cwd: scratch, scratchDir: scratch, home, log }), false);
  assert.ok(existsSync(join(projects, projectKey(outside))));
  assert.ok(logs.length === 2);
});

test("project folder: a symlinked target is left alone, so is its destination", () => {
  const dest = join(base, "dest");
  mk(dest);
  symlinkSync(dest, join(projects, projectKey(cwd)));
  assert.equal(removeProjectFolder({ cwd, scratchDir: scratch, home, log }), false);
  assert.ok(existsSync(join(dest, "s.jsonl")));
});

test("project folder: missing folder, empty or missing arguments never throw", () => {
  assert.equal(removeProjectFolder({ cwd, scratchDir: scratch, home, log }), false);
  assert.equal(removeProjectFolder({ cwd: "", scratchDir: scratch, home, log }), false);
  assert.equal(removeProjectFolder({ cwd: undefined, scratchDir: undefined, home }), false);
  assert.equal(removeProjectFolder({ cwd: join(scratch, "nope"), scratchDir: scratch, home, log }), false);
});

test("plan file: deletes only the reported new regular file", () => {
  const old = join(plans, "old.md");
  writeFileSync(old, "old");
  const before = listPlans({ home });
  const mine = join(plans, "mine.md");
  const sibling = join(plans, "mine.md.bak");
  writeFileSync(mine, "x");
  writeFileSync(sibling, "x");
  assert.equal(removePlanFile({ planPath: mine, before, home, log }), true);
  assert.ok(!existsSync(mine) && existsSync(sibling) && existsSync(old));
});

test("plan file: pre-existing, nested, outside, symlink, directory and bad input stay", () => {
  const old = join(plans, "old.md");
  writeFileSync(old, "old");
  const before = listPlans({ home });
  const outside = join(base, "outside.md");
  writeFileSync(outside, "x");
  mkdirSync(join(plans, "sub"));
  writeFileSync(join(plans, "sub", "n.md"), "x");
  mkdirSync(join(plans, "dir.md"));
  symlinkSync(outside, join(plans, "link.md"));
  for (const planPath of [old, outside, join(plans, "sub", "n.md"), join(plans, "dir.md"), join(plans, "link.md"), join(plans, "gone.md"), join(plans, "..", "x.md"), "", null, undefined]) {
    assert.equal(removePlanFile({ planPath, before, home, log }), false, String(planPath));
  }
  assert.equal(removePlanFile({ planPath: join(plans, "link.md"), before: undefined, home, log }), false);
  for (const p of [old, outside, join(plans, "sub", "n.md"), join(plans, "link.md")]) assert.ok(existsSync(p), p);
});

test("listPlans: a missing plans folder is an empty set", () => {
  assert.equal(listPlans({ home: join(base, "nohome") }).size, 0);
});
