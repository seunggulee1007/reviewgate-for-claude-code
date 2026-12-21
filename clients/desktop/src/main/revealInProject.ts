/**
 * §84 "탐색기에서 보기" from the folder tree: the renderer names a repo-relative path of the window's open project ("" the
 * project folder itself); main resolves it under that project's root and shows it in Explorer (`shell.showItemInFolder`).
 * The path must stay inside the root — lexically (ideOpen.ts `insideRoot`: no absolute path, no `..`, no backslash) and on
 * disk (its real path inside the root's real path: no symlink out) — and exist. The shell gets that real path, the one
 * checked; no absolute path from the renderer reaches it.
 */
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import type { EngineEvent, ReviewState } from "@reviewgate/engine";
import { insideRoot, pathApiFor } from "./ideOpen.js";
import type { RevealResult } from "../shared/ipc.js";
export type { RevealResult };

/**
 * `readlink`: what a symbolic link (or junction) at `p` points to, null when `p` is no link or not there. `fallback`: `realpath`
 * has turned to Node's own walk (`realpathResolver`).
 */
type Fs = { realpath(p: string): string; readlink?(p: string): string | null; fallback?(): boolean };
/** The disk, for one check: a new resolver each time (`realpathResolver`). */
const realFs = (): Fs => ({
  ...realpathResolver(),
  readlink: (p) => {
    try {
      return lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null;
    } catch {
      return null;
    }
  },
});

/**
 * Real paths for one check: the system's (`realpathSync.native`, the disk's own case) — until that call fails where the path
 * is there, as it does on some RAM and virtual drives (EISDIR, EINVAL, …); from then on Node's own walk (which keeps the case
 * as written) for that path and every later one, so the target and the folders it is compared with come from one resolver.
 * A missing path is missing for both.
 */
export function realpathResolver(impl: { native(p: string): string; js(p: string): string } = { native: realpathSync.native, js: realpathSync }): Required<Pick<Fs, "realpath" | "fallback">> {
  let js = false;
  return {
    realpath: (p) => {
      if (js) return impl.js(p);
      try {
        return impl.native(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") throw e;
        js = true;
        return impl.js(p);
      }
    },
    fallback: () => js,
  };
}

/** The absolute path to show for `relPath`, or why not. */
export function revealTarget(root: string | null | undefined, relPath: unknown, fs: Fs = realFs()): { path: string } | { refused: Exclude<RevealResult, "shown"> } {
  if (typeof relPath !== "string") return { refused: "bad_request" };
  if (!root) return { refused: "no_project" };
  const absolute = relPath === "" ? root : insideRoot(root, relPath);
  if (!absolute) return { refused: "outside_project" };
  // Windows: a link inside the project that leads off this machine is refused before the real path would follow it.
  const win = pathApiFor(root) === path.win32;
  if (win && fs.readlink && !linksStayLocal(segments(root, true).length, absolute, fs.readlink, isUnc(root) ? [root] : [])) return { refused: "outside_project" };
  let real: string;
  try {
    real = fs.realpath(absolute); // first: a fallback it needs is the root's too (`realpathResolver`)
    const realRoot = fs.realpath(root);
    if (partsBelow(realRoot, real, win) === null) return { refused: "outside_project" };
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

/**
 * What a window's engine named this session that `showAllowed` takes beyond its state: the file of every permission request
 * (live, or a row of a restored or paged transcript) — a card already answered still shows its file; the last `max` kept. And
 * the file that defines each MCP server of its last list (`origin.file`, §42.3) — a worktree outside the main checkout
 * inherits a `.mcp.json` from above that checkout, which no walk up from the project finds.
 */
export class EngineNamed {
  private readonly permissionFiles = new Set<string>();
  private mcpFiles: string[] = [];
  constructor(private readonly max = 500) {}

  note(ev: EngineEvent): void {
    if (ev.type === "permission_request") this.remember(ev.file);
    else if (ev.type === "mcp_status") this.mcpFiles = ev.servers.flatMap((s) => (s.origin?.file ? [s.origin.file] : []));
    else if (ev.type === "transcript_restore" || ev.type === "transcript_page") for (const it of ev.items) if (it.kind === "permission") this.remember(it.file);
  }

  files(): string[] {
    return [...this.permissionFiles, ...this.mcpFiles];
  }

  private remember(file: string | undefined): void {
    if (!file) return;
    this.permissionFiles.delete(file); // the newest last: the oldest goes first
    this.permissionFiles.add(file);
    if (this.permissionFiles.size > this.max) this.permissionFiles.delete(this.permissionFiles.values().next().value as string);
  }
}

/** What `showTarget` allows for a window: built in main from its engine's state, the app's folders and the CLI's config. */
export function showAllowed(
  state: Pick<ReviewState, "project" | "gitInit" | "workbenches" | "session"> | null | undefined,
  appDirs: readonly string[],
  env: Record<string, string | undefined>,
  home: string,
  named: readonly string[] = [],
): ShowAllowed {
  const roots = [...appDirs];
  const files: string[] = [];
  const project = state?.project ?? null;
  if (project) roots.push(project.root, project.path);
  if (state?.gitInit) roots.push(state.gitInit.path);
  for (const wb of state?.workbenches?.list ?? []) roots.push(wb.path);
  roots.push(...(state?.session?.addedDirs ?? []));
  for (const p of state?.session?.pendingPermissions ?? []) if (p.file) files.push(p.file);
  files.push(...named);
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
export function showTarget(allowed: ShowAllowed, target: unknown, platform: NodeJS.Platform = process.platform, fs: Fs = realFs()): { path: string } | { refused: Exclude<RevealResult, "shown" | "no_project"> } {
  if (typeof target !== "string") return { refused: "bad_request" };
  if (!plainAbsolute(target, platform)) return { refused: "outside_project" };
  const api = platform === "win32" ? path.win32 : path.posix;
  const win = platform === "win32";
  /** `p` is `base` or below it, by the path alone (`partsBelow`). */
  const under = (base: string, p: string): boolean => partsBelow(base, p, win) !== null;
  // A share (`\\host\share\…`) only under a root on one — by its folders, and a named file only on the share of such a root.
  const unc = platform === "win32" && isUnc(target);
  const uncRoots = allowed.roots.filter((r) => platform === "win32" && isUnc(r) && plainAbsolute(r, platform));
  const bases = [
    ...allowed.roots.filter((r) => plainAbsolute(r, platform) && under(r, target)).map((base) => ({ base, exact: false })),
    ...allowed.files
      .filter((f) => plainAbsolute(f, platform) && partsBelow(f, target, win)?.length === 0 && (!unc || uncRoots.some((r) => under(shareOf(r), target))))
      .map((base) => ({ base, exact: true })),
  ];
  if (bases.length === 0) return { refused: "outside_project" };
  // Windows: a link on the way that leads off this machine would have the real path follow it. Read from the deepest allowed
  // folder the path is in (above it is the window's own folder), or from the drive for a named file (`linksStayLocal`).
  const folders = bases.filter((b) => !b.exact).map((b) => b.base);
  const files = bases.filter((b) => b.exact).map((b) => b.base);
  /** How many of the target's parts are the deepest allowed folder (1: its drive, for a named file). */
  const own = Math.max(1, ...folders.map((f) => segments(f, win).length));
  /** Above the window's own folder its links may lead to a share; below it every link must stay on this machine. */
  const linksOk = (to: string): boolean => !win || !fs.readlink || linksStayLocal(own, to, fs.readlink, uncRoots);
  const realOf = (p: string): string | null => {
    try {
      return fs.realpath(p);
    } catch {
      return null;
    }
  };
  /** Real paths compare as written — unless on Windows one came from Node's walk, which keeps the case as written: then A–Z fold. */
  const fold = (p: string): string => (platform === "win32" && fs.fallback?.() ? p.replace(/[A-Z]+/g, (c) => c.toLowerCase()) : p);
  const same = (a: string, b: string | null): boolean => b !== null && fold(a) === fold(b);
  const inFolders = (real: string): boolean =>
    folders.some((base) => {
      const realBase = realOf(base);
      return realBase !== null && realInside(fold(realBase), fold(real), api.sep);
    });
  const parent = api.dirname(target);
  if (files.length > 0 && fs.readlink) {
    if (!linksOk(parent)) return { refused: "outside_project" };
    if (fs.readlink(target) !== null) {
      // A named file that is itself a link (a dotfile kept elsewhere: `~/.claude.json`): the link in its folder, never followed —
      // the folder by its real path, the name as the engine wrote it (on Windows in any A–Z case, not other letters).
      const realParent = realOf(parent);
      if (realParent === null) return { refused: "not_found" };
      const nameKey = (p: string): string => (platform === "win32" ? api.basename(p).replace(/[A-Z]+/g, (c) => c.toLowerCase()) : api.basename(p));
      const namedAs = files.find((f) => nameKey(f) === nameKey(target) && same(realParent, realOf(api.dirname(f))));
      return namedAs !== undefined ? { path: api.join(realParent, api.basename(namedAs)) } : { refused: "outside_project" };
    }
  }
  if (!linksOk(target)) return { refused: "outside_project" };
  const real = realOf(target);
  if (real !== null) return inFolders(real) || files.some((f) => same(real, realOf(f))) ? { path: real } : { refused: "outside_project" };
  // Not on disk (a Write permission's file not written yet, or one removed since): the nearest folder above it that is, by its
  // real path, when that is inside an allowed folder — a named file's own folder is no more allowed than any other.
  let dir = parent;
  while (folders.some((base) => under(base, dir))) {
    const realDir = realOf(dir);
    if (realDir !== null) return inFolders(realDir) ? { path: realDir } : { refused: "outside_project" };
    const up = api.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { refused: "not_found" };
}

/** `\\host\share\…` (or with `/`) — a path to another machine; `plainAbsolute` has already refused `\\?\` and `\\.\`. */
const isUnc = (p: string): boolean => /^[\\/]{2}/.test(p);
/** The `\\host\share` a UNC path is on. */
const shareOf = (p: string): string => /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.exec(p)?.[0] ?? p;
/**
 * Where a link at `at` leads when that is on this machine: its target is relative (no drive, no leading slash, no `:`), a
 * drive path (`X:\…`) or the same behind `\\?\` — or a share under an allowed root on one (`\\host\share\…`,
 * `\\?\UNC\host\share\…`; `"any"`: every share). Anything else (`\\?\GLOBALROOT\…`, `\\.\…`, `\??\…`, a root- or
 * drive-relative path) is null: an allow-list, not a list of the ways to name another machine.
 */
function linkTo(at: string, text: string, uncRoots: readonly string[] | "any"): string | null {
  const w = path.win32;
  if (/[\0-\x1f]/.test(text)) return null;
  let to: string;
  if (/^[A-Za-z]:[\\/]/.test(text)) to = text;
  else if (/^[\\/]{2}\?[\\/][A-Za-z]:[\\/]/.test(text)) to = text.slice(4);
  else if (/^[\\/]{2}\?[\\/]UNC[\\/]/i.test(text)) to = `\\\\${text.slice(8)}`;
  else if (/^[\\/]{2}[^\\/?.]/.test(text)) to = text;
  else if (!/^[\\/]/.test(text) && !text.includes(":")) to = w.join(w.dirname(at), text);
  else return null;
  if (to.indexOf(":", 2) !== -1) return null;
  to = w.normalize(to);
  if (isUnc(to) && uncRoots !== "any" && !uncRoots.some((r) => partsBelow(r, to, true) !== null)) return null;
  return to;
}

/**
 * Every link on the way to `target` stays on this machine (`linkTo`), checked as Windows follows them: the target's own parts
 * one by one, each link replaced by where it leads — itself resolved the same way — and the parts after it going on from
 * there, so a relative target is read from the folder the link really is in. The first `own` parts are the window's own
 * folder: their links may lead to a share (not a device path); below them a share only under `uncRoots` (or under that
 * folder, resolved). At most 40 links.
 */
function linksStayLocal(own: number, target: string, readlink: (p: string) => string | null, uncRoots: readonly string[]): boolean {
  const w = path.win32;
  let budget = 40;
  /** `start` followed by `rest` with every link on the way resolved; null when one leads off this machine. */
  const resolve = (start: string, rest: readonly string[], shares: readonly string[] | "any"): string | null => {
    let p = start;
    for (const part of rest) {
      p = w.join(p, part);
      const text = readlink(p);
      if (text === null) continue;
      const next = --budget < 0 ? null : linkTo(p, text, shares);
      if (next === null) return null;
      const [root, ...parts] = segments(next, true);
      const resolved = resolve(`${root}\\`, parts, shares);
      if (resolved === null) return null;
      p = resolved;
    }
    return p;
  };
  const [root, ...parts] = segments(target, true);
  const base = resolve(`${root}\\`, parts.slice(0, own - 1), "any");
  if (base === null) return false;
  return resolve(base, parts.slice(own - 1), isUnc(base) ? [...uncRoots, base] : uncRoots) !== null;
}

/**
 * The parts of an absolute path: its root (`C:`, `\\host\share`; `/` elsewhere), then each name. On Windows either slash
 * divides it, and empty parts go.
 */
function segments(p: string, win: boolean): string[] {
  if (!win) return ["/", ...p.split("/").filter(Boolean)];
  const share = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(p);
  const root = share ? `\\\\${share[1]}\\${share[2]}` : p.slice(0, 2);
  return [root, ...p.slice(share ? share[0].length : 2).split(/[\\/]/).filter(Boolean)];
}

/**
 * `p`'s own parts below `base` ([] = the same path), or null when it is not `base` or below it — part by part, never by
 * `path.win32.relative`, which folds case with JS rules (the Kelvin sign U+212A is `k` to it). On Windows only A–Z fold: NTFS
 * folds by its own table, which is not JS's, so a name that differs in another letter (`É` / `é`) is not matched — a refusal,
 * never a wrong folder. Elsewhere parts compare as written.
 */
export function partsBelow(base: string, p: string, win: boolean): string[] | null {
  const key = (s: string): string => (win ? s.replace(/[A-Z]+/g, (c) => c.toLowerCase()) : s);
  const b = segments(base, win);
  const t = segments(p, win);
  if (t.length < b.length || b.some((part, i) => key(part) !== key(t[i]))) return null;
  return t.slice(b.length);
}

/**
 * `real` is `realBase` or below it, compared as written: real paths have the disk's own case, and `path.win32.relative` folds
 * case with JS rules (the Kelvin sign U+212A matches `k`), which the file system does not.
 */
function realInside(realBase: string, real: string, sep: string): boolean {
  return real === realBase || real.startsWith(realBase.endsWith(sep) ? realBase : realBase + sep);
}
