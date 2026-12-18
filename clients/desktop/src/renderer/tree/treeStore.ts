/**
 * §84 on Windows — the folder tree of the window's project: the requests (`list_dir`, one folder each, all at once on a
 * refresh), the open folders remembered per project (`ProjectUI.treeExpanded`), the column's visibility and width
 * remembered for the whole app (localStorage), and the file on screen selected and revealed. The rules are treeModel.ts's.
 *
 * A refresh asks the root and every open folder on screen again: when `state.files.treeVersion` differs from the last value
 * seen (it starts again after an engine restart), when the project or workbench changes, when the window gets the focus,
 * and from the column's ↻ (which sends `refresh` too). A listing read at another version than the state's is asked again once.
 */
import { create } from "zustand";
import type { DirEvent } from "@reviewgate/engine";
import { projectRootHash } from "../../shared/hash";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { t } from "../i18n";
import { currentFilePath, useNav } from "../nav/navStore";
import { useStore } from "../store";
import { showToast } from "../toast";
import {
  ROOT,
  applyListing,
  clampTreeWidth,
  cleanExpanded,
  collapseAll,
  dropFolder,
  emptyTree,
  foldersToLoad,
  isStaleListing,
  markFailed,
  markLoading,
  nextAutoHide,
  refusalEffect,
  reveal,
  setExpanded,
  startRefresh,
  toggleWith,
  versionChanged,
  type AutoHide,
  type TreeState,
} from "./treeModel";

export type FolderTreeState = {
  tree: TreeState;
  /** The project root the tree is of (null: none open). */
  root: string | null;
  /** The engine answered `list_dir` with `unknown_command`, or a project's state has no `files`: the column stays away. */
  unsupported: boolean;
  /** The user's choice (the menu, Ctrl+Shift+E, the button), for every window of the app. */
  visible: boolean;
  /** Stepped aside for the review (treeModel.ts `nextAutoHide`). */
  auto: AutoHide;
  width: number;
};

const VISIBLE_KEY = "rg.folderTree.visible";
const WIDTH_KEY = "rg.folderTree.width";

function readStored(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // blocked storage: the choice lasts until the window reloads
  }
}

export const useFolderTree = create<FolderTreeState>(() => ({
  tree: emptyTree(),
  root: null,
  unsupported: false,
  visible: readStored(VISIBLE_KEY) !== "0",
  auto: { hidden: false, kept: false },
  width: clampTreeWidth(Number(readStored(WIDTH_KEY) ?? NaN)),
}));

const get = useFolderTree.getState;
const set = useFolderTree.setState;
const setTree = (f: (tree: TreeState) => TreeState) => set((s) => ({ tree: f(s.tree) }));

/** The column is on screen (the user wants it, it has not stepped aside, the engine can list folders, a project is open). */
export const treeShown = (s: Pick<FolderTreeState, "visible" | "auto" | "unsupported">): boolean => s.visible && !s.auto.hidden && !s.unsupported;
/** The column is mounted (FolderTree.tsx): nothing is asked for a window that does not draw it. */
let mounted = 0;
const active = () => mounted > 0 && treeShown(get()) && get().root !== null;

/** FolderTree.tsx's mount: what it shows is read now (again, when it was read before), until the returned unmount. */
export function treeMounted(): () => void {
  mounted++;
  if (mounted === 1) {
    if (Object.keys(get().tree.dirs).length > 0) refreshTree();
    else loadMissing();
  }
  return () => {
    mounted = Math.max(0, mounted - 1);
  };
}

/** Each project (re)opened starts a generation: replies to an older one are dropped. */
let generation = 0;
/** `path@stateVersion` already asked again for a stale listing (once each); emptied when the version changes. */
const askedAgain = new Set<string>();
/**
 * Folders with a `list_dir` out now (a token per request, and when it went): a refresh (a new treeVersion, the window to the
 * front, ↻) does not send it twice — the reply is checked against the state's version when it lands and asked again then if
 * it is stale. A request out longer than IN_FLIGHT_LIMIT_MS is taken as lost (the engine ends each within its 15 s git limit,
 * §84.3): it no longer holds its folder back, and its late reply cannot clear the newer one's entry.
 */
const inFlight = new Map<string, { token: number; at: number }>();
export const IN_FLIGHT_LIMIT_MS = 20_000;
let requestToken = 0;
const isOut = (path: string, now: number): boolean => {
  const out = inFlight.get(path);
  return out !== undefined && now - out.at < IN_FLIGHT_LIMIT_MS;
};
/** This request's answer landed: its folder is free again (unless a newer request took it over). */
const settle = (path: string, token: number): void => {
  if (inFlight.get(path)?.token === token) inFlight.delete(path);
};
let lastVersion: number | null = null;

const stateVersion = (): number | null => useStore.getState().state.files?.treeVersion ?? null;

/** `list_dir` for each folder at once; each reply or refusal lands on its own folder. */
export function loadFolders(paths: readonly string[]): void {
  if (paths.length === 0 || get().root === null || mounted === 0) return;
  const now = Date.now();
  const ask = paths.filter((p) => !isOut(p, now));
  if (ask.length === 0) return;
  const gen = generation;
  setTree((tr) => markLoading(tr, ask));
  for (const path of ask) {
    const token = ++requestToken;
    inFlight.set(path, { token, at: now });
    engineRequest({ type: "list_dir", path })
      .then((reply: DirEvent) => {
        if (gen !== generation) return;
        settle(path, token);
        setTree((tr) => applyListing(tr, reply, path));
        const now = stateVersion();
        if (isStaleListing(reply.treeVersion, now) && !askedAgain.has(`${path}@${now}`)) {
          askedAgain.add(`${path}@${now}`);
          loadFolders([path]);
          return;
        }
        loadMissing();
      })
      .catch((e: unknown) => {
        if (gen !== generation) return;
        settle(path, token);
        const refusal = refusalOf(e);
        switch (refusalEffect(refusal.code)) {
          case "drop":
            setTree((tr) => dropFolder(tr, path));
            return;
          case "unsupported":
            set({ unsupported: true });
            return;
          default:
            setTree((tr) => markFailed(tr, path, refusalMessage(refusal)));
        }
      });
  }
}

/** The open folders on screen not read yet. */
export function loadMissing(): void {
  if (!active()) return;
  loadFolders(foldersToLoad(get().tree));
}

/** The root and every open folder on screen, again (§84.2). Nothing while the column is away: it reads when it shows. */
export function refreshTree(): void {
  if (!active()) return;
  const { state, paths } = startRefresh(get().tree);
  set({ tree: state });
  loadFolders(paths);
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
/** The open folders, for this project, a moment after the last change. */
function persistExpanded(): void {
  if (persistTimer) clearTimeout(persistTimer);
  const root = get().root;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (root === null || root !== get().root || useStore.getState().state.project?.root !== root) return;
    const treeExpanded = get().tree.expanded;
    const was = useStore.getState().ui.treeExpanded ?? [];
    if (was.length === treeExpanded.length && was.every((p, i) => p === treeExpanded[i])) return;
    useStore.getState().setUI({ treeExpanded });
  }, 300);
}

export function setFolderOpen(path: string, open: boolean): void {
  setTree((tr) => setExpanded(tr, path, open));
  persistExpanded();
  if (open) loadMissing();
}

export function toggleFolder(path: string): void {
  setFolderOpen(path, !get().tree.expanded.includes(path));
}

/** Collapses `path` and every folder in it (no path: the whole tree). */
export function collapseTree(path: string = ROOT): void {
  setTree((tr) => collapseAll(tr, path));
  persistExpanded();
}

export function selectRow(key: string | null): void {
  if (get().tree.selected !== key) setTree((tr) => ({ ...tr, selected: key }));
}

/** Asks a failed folder again (its row's "다시 시도"; the root's from the column's error state). */
export function retryFolder(path: string): void {
  setTree((tr) => {
    const status = { ...tr.status };
    delete status[path];
    return { ...tr, status };
  });
  if (path === ROOT && get().tree.dirs[ROOT]) refreshTree();
  else loadFolders([path]);
}

/** Opens the folders above `path` and selects it; they are read as needed. */
export function revealInTree(path: string): void {
  setTree((tr) => reveal(tr, path));
  persistExpanded();
  loadMissing();
}

/** The menu, Ctrl+Shift+E and the button: the column shown or hidden (and remembered). */
export function toggleFolderTree(): void {
  const s = get();
  if (s.unsupported) {
    showToast(t("This engine does not support it yet — update ReviewGate")); // the Mac menu item's reason (SessionToolsSupport.updateReason)
    return;
  }
  const next = toggleWith(s.visible, s.auto);
  set({ visible: next.visible, auto: next.auto });
  writeStored(VISIBLE_KEY, next.visible ? "1" : "0");
  if (!treeShown(get())) return;
  if (Object.keys(get().tree.dirs).length > 0) refreshTree();
  else loadMissing();
  requestAnimationFrame(() => document.querySelector<HTMLElement>(".folder-tree [role=tree]")?.focus({ preventScroll: true }));
}

/** The column's width while dragged (`persist` at the release). */
export function setTreeWidth(width: number, persist: boolean): void {
  const w = clampTreeWidth(width);
  if (w !== get().width) set({ width: w });
  if (persist) writeStored(WIDTH_KEY, String(w));
}

/** Whether the column crowds the panes now (App's fit check): it steps aside or comes back. */
export function setCrowded(crowded: boolean): void {
  const s = get();
  const auto = nextAutoHide(s.auto, crowded);
  if (auto === s.auto) return;
  const was = treeShown(s);
  set({ auto });
  if (!was && treeShown(get())) refreshTree();
}

// MARK: following the project, its treeVersion and the file on screen

function openProject(root: string | null): void {
  generation++;
  askedAgain.clear();
  inFlight.clear();
  lastVersion = null;
  lastFile = null;
  const ui = root ? useStore.getState().settings?.ui?.[projectRootHash(root)] : undefined;
  set({ root, tree: emptyTree(cleanExpanded(ui?.treeExpanded)), unsupported: false });
  if (root) loadMissing();
}

let lastFile: string | null = null;
/** The file on screen (the project file view, a past round's, the review's selected one): selected, its folders opened. */
function followCurrentFile(): void {
  const path = currentFilePath();
  if (path === lastFile) return;
  lastFile = path;
  if (path && get().root !== null) revealInTree(path);
}

useStore.subscribe((s) => {
  const root = s.state.project?.root ?? null;
  if (root !== get().root) openProject(root);
  // An engine before §84 sends no `files` with a project open.
  if (root !== null && s.state.files === undefined && !get().unsupported) set({ unsupported: true });
  const version = s.state.files?.treeVersion ?? null;
  if (versionChanged(lastVersion, version)) {
    askedAgain.clear(); // what was asked again was for the old version
    refreshTree();
  }
  if (version !== null) lastVersion = version;
  followCurrentFile();
});
useNav.subscribe(() => followCurrentFile());

/** The window came to the front: a listing older than 5 s is read again, and the counter goes up when it changed (§84.2). */
export function onWindowFocus(): void {
  refreshTree();
}
