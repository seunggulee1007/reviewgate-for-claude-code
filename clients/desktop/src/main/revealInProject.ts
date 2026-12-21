/**
 * §84 "탐색기에서 보기" from the folder tree: the renderer names a repo-relative path of the window's open project ("" the
 * project folder itself); main resolves it under that project's root and shows it in Explorer (`shell.showItemInFolder`).
 * The path must stay inside the root — lexically (ideOpen.ts `insideRoot`: no absolute path, no `..`, no backslash) and on
 * disk (its real path inside the root's real path: no symlink out) — and exist. The shell gets that real path, the one
 * checked; no absolute path from the renderer reaches it.
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import type { ReviewState } from "@reviewgate/engine";
import { insideRoot, leavesRoot, pathApiFor } from "./ideOpen.js";
import type { RevealResult } from "../shared/ipc.js";
export type { RevealResult };

type Fs = { realpath(p: string): string };
const realFs: Fs = { realpath: (p) => realpathOf(p) };

/**
 * The real path of `p`: the system's (`realpathSync.native`, the disk's own case), else Node's own walk — the system call
 * fails on some RAM and virtual drives (EISDIR, EINVAL, …) where the folder is there. A missing path is missing for both.
 */
export function realpathOf(p: string, impl: { native(p: string): string; js(p: string): string } = { native: realpathSync.native, js: realpathSync }): string {
  try {
    return impl.native(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw e;
    return impl.js(p);
  }
}

/** The absolute path to show for `relPath`, or why not. */
export function revealTarget(root: string | null | undefined, relPath: unknown, fs: Fs = realFs): { path: string } | { refused: Exclude<RevealResult, "shown"> } {
  if (typeof relPath !== "string") return { refused: "bad_request" };
  if (!root) return { refused: "no_project" };
  const absolute = relPath === "" ? root : insideRoot(root, relPath);
  if (!absolute) return { refused: "outside_project" };
  let real: string;
  try {
    const api = pathApiFor(root);
    const realRoot = fs.realpath(root);
    real = fs.realpath(absolute);
    if (leavesRoot(api.relative(realRoot, real), api)) return { refused: "outside_project" };
  } catch {
    return { refused: "not_found" };
  }
  return { path: real };
}

/**
 * `rg:showItemInFolder`: an absolute path the renderer names (the project folder from the sidebar, a waiting permission's
 * file, the file that defines an MCP server, a mod's folder). Main shows it only when it is inside one of `roots` (the
 * window's project, its workbenches, its `/add-dir` folders, the app's own data folders) or is one of `files` (what this
 * window's engine named) — first by the path alone, so a path to another machine (`\\host\share`) outside them is never
 * touched, then by real paths (no symlink out). A `\\?\` / `\\.\` path, a drive- or root-relative one, a `.` / `..` part, a
 * `:` past the drive or a control character is refused outright.
 */
export type ShowAllowed = { roots: readonly string[]; files: readonly string[] };

/** What `showTarget` allows for a window: built in main from its engine's state, the app's folders and the CLI's config. */
export function showAllowed(
  state: Pick<ReviewState, "project" | "gitInit" | "workbenches" | "session"> | null | undefined,
  appDirs: readonly string[],
  env: Record<string, string | undefined>,
  home: string,
): ShowAllowed {
  const roots = [...appDirs];
  const files: string[] = [];
  const project = state?.project ?? null;
  if (project) roots.push(project.root, project.path);
  if (state?.gitInit) roots.push(state.gitInit.path);
  for (const wb of state?.workbenches?.list ?? []) roots.push(wb.path);
  roots.push(...(state?.session?.addedDirs ?? []));
  for (const p of state?.session?.pendingPermissions ?? []) if (p.file) files.push(p.file);
  for (const m of state?.session?.extensions?.mods ?? []) files.push(m.path);
  // the MCP config files (§42.3): a `.mcp.json` of the project or a folder above it, the CLI's `.claude.json`
  if (project?.root) {
    const api = pathApiFor(project.root);
    for (let dir = project.root, up = api.dirname(dir); ; dir = up, up = api.dirname(up)) {
      files.push(api.join(dir, ".mcp.json"));
      if (up === dir) break;
    }
  }
  const configDir = env.CLAUDE_CONFIG_DIR?.trim();
  files.push(pathApiFor(home).join(home, ".claude.json"), ...(configDir ? [path.join(path.resolve(configDir), ".claude.json")] : []));
  return { roots: roots.filter(Boolean), files };
}

/** An absolute path as a user's folder is named: a drive (`C:\`) or a share (`\\host\share`) on Windows, `/` elsewhere. */
function plainAbsolute(p: string, platform: NodeJS.Platform): boolean {
  if (!p || p.length > 4096 || /[\0-\x1f]/.test(p)) return false;
  if (platform === "win32") {
    if (!/^[A-Za-z]:[\\/]/.test(p) && !/^[\\/]{2}[^\\/?.]/.test(p)) return false;
    if (p.indexOf(":", 2) !== -1) return false;
    return !p.split(/[\\/]/).some((part) => part === "." || part === "..");
  }
  return p.startsWith("/") && !p.split("/").some((part) => part === "." || part === "..");
}

/** The real path to show for the absolute `target`, or why not (see `ShowAllowed`). */
export function showTarget(allowed: ShowAllowed, target: unknown, platform: NodeJS.Platform = process.platform, fs: Fs = realFs): { path: string } | { refused: Exclude<RevealResult, "shown" | "no_project"> } {
  if (typeof target !== "string") return { refused: "bad_request" };
  if (!plainAbsolute(target, platform)) return { refused: "outside_project" };
  const api = platform === "win32" ? path.win32 : path.posix;
  /** `p` inside `base` ("" = the same path), else null. */
  const under = (base: string, p: string): string | null => {
    const rel = api.relative(base, p);
    return leavesRoot(rel, api) ? null : rel;
  };
  const bases = [
    ...allowed.roots.filter((r) => plainAbsolute(r, platform) && under(r, target) !== null).map((base) => ({ base, exact: false })),
    ...allowed.files.filter((f) => plainAbsolute(f, platform) && under(f, target) === "").map((base) => ({ base, exact: true })),
  ];
  if (bases.length === 0) return { refused: "outside_project" };
  let real: string;
  try {
    real = fs.realpath(target);
  } catch {
    return { refused: "not_found" };
  }
  for (const { base, exact } of bases) {
    let realBase: string;
    try {
      realBase = fs.realpath(base);
    } catch {
      continue;
    }
    if (exact ? real === realBase : realInside(realBase, real, api.sep)) return { path: real };
  }
  return { refused: "outside_project" };
}

/**
 * `real` is `realBase` or below it, compared as written: real paths have the disk's own case, and `path.win32.relative` folds
 * case with JS rules (the Kelvin sign U+212A matches `k`), which the file system does not.
 */
function realInside(realBase: string, real: string, sep: string): boolean {
  return real === realBase || real.startsWith(realBase.endsWith(sep) ? realBase : realBase + sep);
}
