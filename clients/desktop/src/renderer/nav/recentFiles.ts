/**
 * §65.9 on Windows — Search Everywhere's Recent Files (IntelliJ's): the files opened lately in this project, newest first,
 * kept per project in localStorage (`rg.recentFiles.<projectRootHash>`), at most `RECENT_FILES_MAX`. Search Everywhere
 * lists them while its field is empty.
 */
export const RECENT_FILES_MAX = 20;

type KV = { getItem(key: string): string | null; setItem(key: string, value: string): void };

function defaultStorage(): KV | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const key = (hash: string) => `rg.recentFiles.${hash}`;

export function loadRecentFiles(hash: string | null, storage: KV | null = defaultStorage()): string[] {
  if (!hash || !storage) return [];
  try {
    const v: unknown = JSON.parse(storage.getItem(key(hash)) ?? "[]");
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === "string" && p.length > 0).slice(0, RECENT_FILES_MAX) : [];
  } catch {
    return [];
  }
}

/** `path` first, an older entry of it dropped, the list cut at `RECENT_FILES_MAX`. */
export function withRecentFile(recents: readonly string[], path: string): string[] {
  return [path, ...recents.filter((p) => p !== path)].slice(0, RECENT_FILES_MAX);
}

/** Takes `path` out of this project's list (opening it said the file is gone). */
export function forgetRecentFile(hash: string | null, path: string, storage: KV | null = defaultStorage()): void {
  if (!hash || !storage) return;
  try {
    const recents = loadRecentFiles(hash, storage);
    if (recents.includes(path)) storage.setItem(key(hash), JSON.stringify(recents.filter((p) => p !== path)));
  } catch {
    /* private mode / quota: recents are a convenience */
  }
}

/** Puts `path` first in this project's list. */
export function rememberRecentFile(hash: string | null, path: string, storage: KV | null = defaultStorage()): void {
  if (!hash || !storage || !path) return;
  try {
    storage.setItem(key(hash), JSON.stringify(withRecentFile(loadRecentFiles(hash, storage), path)));
  } catch {
    /* private mode / quota: recents are a convenience */
  }
}
