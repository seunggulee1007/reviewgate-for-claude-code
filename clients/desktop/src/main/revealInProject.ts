/**
 * §84 "탐색기에서 보기" from the folder tree: the renderer names a repo-relative path of the window's open project ("" the
 * project folder itself); main resolves it under that project's root and shows it in Explorer (`shell.showItemInFolder`).
 * The path must stay inside the root — lexically (ideOpen.ts `insideRoot`: no absolute path, no `..`, no backslash) and on
 * disk (its real path inside the root's real path: no symlink out) — and exist. No absolute path from the renderer reaches
 * the shell.
 */
import { realpathSync } from "node:fs";
import { insideRoot, pathApiFor } from "./ideOpen.js";
import type { RevealResult } from "../shared/ipc.js";
export type { RevealResult };

type Fs = { realpath(p: string): string };
const realFs: Fs = { realpath: (p) => realpathSync.native(p) };

/** The absolute path to show for `relPath`, or why not. */
export function revealTarget(root: string | null | undefined, relPath: unknown, fs: Fs = realFs): { path: string } | { refused: Exclude<RevealResult, "shown"> } {
  if (typeof relPath !== "string") return { refused: "bad_request" };
  if (!root) return { refused: "no_project" };
  const absolute = relPath === "" ? root : insideRoot(root, relPath);
  if (!absolute) return { refused: "outside_project" };
  try {
    const api = pathApiFor(root);
    const realRoot = fs.realpath(root);
    const real = fs.realpath(absolute);
    const rel = api.relative(realRoot, real);
    if (rel.startsWith("..") || api.isAbsolute(rel)) return { refused: "outside_project" };
  } catch {
    return { refused: "not_found" };
  }
  return { path: absolute };
}
