// docs/PROTOCOL.md §83: editing a project file in the app — what can be edited, and the version a save is checked against.
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { EditBlock, ProjectFileEdit } from "../protocol.js";
import { nestedRepoRoot } from "../session/reviewScope.js";
import type { ProjectBytes, ProjectFile } from "./browse.js";

const BOM = "\uFEFF";

/** The version token of a file's bytes. */
export function fileVersion(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** `project_file.edit`: the version (and, with `withText`, the text) of the file just read, or why it is read-only here. */
export function projectFileEdit(root: string, rel: string, read: ProjectBytes, file: Pick<ProjectFile, "truncated">, withText: boolean): ProjectFileEdit {
  const place = blockedPlace(root, rel, read.path);
  if (place) return { blocked: place };
  if (file.truncated) return { blocked: read.bytes.includes(0) ? "binary" : "too_large" };
  const content = editableText(read.bytes);
  if (typeof content !== "string") return content;
  if (!writable(join(root, read.path))) return { blocked: "read_only" };
  return { version: fileVersion(read.bytes), ...(withText ? { text: content.startsWith(BOM) ? content.slice(1) : content } : {}) };
}

/** Where the file is: named through a symlink (a folder's too), or in a repository of its own — the review does not see it there. */
function blockedPlace(root: string, rel: string, path: string): EditBlock | null {
  if (throughSymlink(root, rel)) return "symlink";
  return nestedRepoRoot(join(root, path), root) !== null ? "nested_repository" : null;
}

/** True when a component of `rel` below `root`, the file itself included, is a symlink. */
function throughSymlink(root: string, rel: string): boolean {
  let at = root;
  for (const part of relative(root, resolve(root, rel.trim())).split(sep)) {
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return true;
    } catch {
      return false; // nothing there: the read says so
    }
  }
  return false;
}

/** The bytes as text (its byte order mark kept), or why they are none. */
function editableText(bytes: Buffer): string | { blocked: EditBlock } {
  if (bytes.includes(0)) return { blocked: "binary" };
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { blocked: "not_utf8" };
  }
}

/** The user may write the file and replace it in its folder (a save is a rename). */
function writable(abs: string): boolean {
  try {
    accessSync(abs, constants.W_OK);
    accessSync(dirname(abs), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
