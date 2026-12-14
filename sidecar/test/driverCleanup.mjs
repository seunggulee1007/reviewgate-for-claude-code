// Cleanup the real-CLI drivers (scripts/verify-cli.sh) run after themselves: they delete ONLY what their own run made
// the CLI create under ~/.claude — the session folder of the scratch cwd and the plan file the engine reported. Every
// check that fails leaves the file alone and logs why; nothing here throws, so a cleanup never fails a passing driver.
// `home` is injectable (tests use a temporary fake home). docs/PROTOCOL.md §36.8.
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, isAbsolute } from "node:path";

/** The CLI's ~/.claude/projects key of a cwd (§30; < 200 chars here). */
export const projectKey = (cwd) => cwd.normalize("NFC").replace(/[^a-zA-Z0-9]/g, "-");

const noLog = () => {};
const isLink = (p) => lstatSync(p).isSymbolicLink();

/** Deletes ~/.claude/projects/<projectKey(cwd)> — that exact folder — when cwd is inside scratchDir. Returns true when deleted. */
export function removeProjectFolder({ cwd, scratchDir, home = homedir(), log = noLog }) {
  try {
    if (typeof cwd !== "string" || typeof scratchDir !== "string" || cwd === "" || scratchDir === "") return refuse(log, "project folder: no cwd or scratch dir");
    const rel = relative(realpathSync(scratchDir), realpathSync(cwd));
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return refuse(log, `project folder: ${cwd} is not inside the scratch dir ${scratchDir}`);
    const key = projectKey(realpathSync(cwd));
    if (key === "" || /[\\/]/.test(key) || key.includes("..")) return refuse(log, `project folder: refusing key ${JSON.stringify(key)}`);
    const projects = join(home, ".claude", "projects");
    const target = join(projects, key);
    if (dirname(target) !== projects) return refuse(log, `project folder: ${target} is not directly inside ${projects}`);
    const st = lstatSync(target, { throwIfNoEntry: false });
    if (!st) return refuse(log, `project folder: ${target} does not exist`);
    if (isLink(target) || !st.isDirectory()) return refuse(log, `project folder: ${target} is a symlink or not a folder`);
    rmSync(target, { recursive: true, force: true });
    log(`removed project folder ${target}`);
    return true;
  } catch (e) {
    return refuse(log, `project folder: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The file names in ~/.claude/plans now — take it before the run starts. */
export function listPlans({ home = homedir() } = {}) {
  try {
    return new Set(readdirSync(join(home, ".claude", "plans")));
  } catch {
    return new Set();
  }
}

/** Deletes planPath — the exact path plan_proposed reported — when it is a regular file directly inside ~/.claude/plans that is not in `before`. */
export function removePlanFile({ planPath, before, home = homedir(), log = noLog }) {
  try {
    if (typeof planPath !== "string" || planPath === "" || !(before instanceof Set)) return refuse(log, "plan file: no path or no before-snapshot");
    const plans = join(home, ".claude", "plans");
    if (dirname(planPath) !== plans) return refuse(log, `plan file: ${planPath} is not directly inside ${plans}`);
    const name = planPath.slice(plans.length + 1);
    if (name === "" || name === "." || name === ".." || before.has(name)) return refuse(log, `plan file: ${name} existed before the run`);
    const st = lstatSync(planPath, { throwIfNoEntry: false });
    if (!st) return refuse(log, `plan file: ${planPath} does not exist`);
    if (isLink(planPath) || !st.isFile()) return refuse(log, `plan file: ${planPath} is a symlink or not a regular file`);
    rmSync(planPath, { force: true });
    log(`removed plan file ${planPath}`);
    return true;
  } catch (e) {
    return refuse(log, `plan file: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function refuse(log, msg) {
  log(`cleanup left alone — ${msg}`);
  return false;
}
