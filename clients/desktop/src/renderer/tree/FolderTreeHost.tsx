/**
 * §84 on Windows — what the window does for the folder tree beside the column itself: Ctrl+Shift+E and View › 폴더 트리
 * 보기/숨기기, a refresh when the window comes to the front, the column's divider, and stepping aside while it would crowd
 * the panes (at a 1000 px window with the review open: the chat keeps its 280 px, the review pane its own floor).
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { Divider } from "../components/Divider";
import { t } from "../i18n";
import { Icon } from "../icons";
import { registerMenuAction } from "../menuActions";
import { useStore } from "../store";
import { treeCrowds } from "./treeModel";
import { onWindowFocus, setCrowded, setTreeWidth, toggleFolderTree, treeShown, useFolderTree } from "./treeStore";
import "./tree.css";

/**
 * Ctrl+Shift+E (⌘⇧E): the physical key, so a Korean layout (ㄷ) and Caps Lock read the same — also while a syllable is being
 * composed (the key then arrives as "Process" / keyCode 229 with its code), as the window's other keys (keymap.ts).
 */
export const isTreeToggleKey = (e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean =>
  (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.code === "KeyE" || e.key.toLowerCase() === "e");

/** The window's keydown toggles the column: the key, once (no auto-repeat), not already taken by a field. */
export const togglesTree = (e: Parameters<typeof isTreeToggleKey>[0] & { repeat?: boolean; defaultPrevented?: boolean }): boolean =>
  isTreeToggleKey(e) && !e.repeat && !e.defaultPrevented;

/** The file list's width when shown: the remembered one (300 by default) — not as laid out, which the column itself squeezes. */
function sidebarWidthNow(): number {
  const s = useStore.getState();
  return s.sidebarVisible ? s.ui.sidebarWidth || 300 : 0;
}

/** `reviewOpen`: the review / diff panel takes its share of the panes now (App.tsx works it out for both layouts). */
export function useFolderTreeHost(reviewOpen: boolean): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!togglesTree(e)) return;
      e.preventDefault();
      toggleFolderTree();
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("focus", onWindowFocus);
    const offMenu = registerMenuAction("toggle_folder_tree", () => toggleFolderTree());
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", onWindowFocus);
      offMenu();
    };
  }, []);

  const sidebarVisible = useStore((s) => s.sidebarVisible);
  const sidebarWidth = useStore((s) => s.ui.sidebarWidth);
  const sideOpen = useStore((s) => s.sidePanelOpen);
  const hasProject = useStore((s) => s.state.project !== null);
  const width = useFolderTree((s) => s.width);
  useLayoutEffect(() => {
    const panel = sideOpen ? document.querySelector<HTMLElement>(".panes > .side-panel") : null;
    const check = () => {
      if (!hasProject) return setCrowded(false);
      // the side panel takes room beside the chat only where it is in the row (side.css: below 1520 px it floats over it)
      const side = panel && getComputedStyle(panel).position !== "absolute" ? panel.getBoundingClientRect().width : 0;
      setCrowded(treeCrowds({ window: window.innerWidth, tree: width, sidebar: sidebarWidthNow(), others: side, reviewOpen }));
    };
    check();
    window.addEventListener("resize", check);
    // its width changes without a window resize too (it shrinks as a flex item): ask again when it does
    const ro = panel && typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    if (panel) ro?.observe(panel);
    return () => {
      window.removeEventListener("resize", check);
      ro?.disconnect();
    };
  }, [reviewOpen, sidebarVisible, sidebarWidth, sideOpen, hasProject, width]);
}

/** The column's drag handle: from the width it shows at the press, written at the release (as App.tsx's PaneDivider). */
export function TreeDivider() {
  const start = useRef(0);
  return (
    <Divider
      testId="Folder tree divider"
      label={t("Drag to resize the folder tree")}
      onStart={() => {
        start.current = document.querySelector<HTMLElement>(".folder-tree")?.getBoundingClientRect().width || useFolderTree.getState().width;
      }}
      onDrag={(_dx, travel) => setTreeWidth(start.current + travel, false)}
      onEnd={() => setTreeWidth(useFolderTree.getState().width, true)}
    />
  );
}

/** The file list's button for the column (its tooltip names the key); pressed while the column is on screen. */
export function FolderTreeButton() {
  const shown = useFolderTree(treeShown);
  const unsupported = useFolderTree((s) => s.unsupported);
  if (unsupported) return null;
  const label = t("Show or hide the folder tree (⌘⇧E)"); // the Mac's words; its ⌃⌘E is Ctrl+Shift+E here
  return (
    <button type="button" className={`plain small icon ft-toggle${shown ? " on" : ""}`} aria-pressed={shown} aria-label={label} title={label} onClick={() => toggleFolderTree()} data-testid="Folder tree toggle">
      <Icon name="folderTree" size={15} />
    </button>
  );
}
