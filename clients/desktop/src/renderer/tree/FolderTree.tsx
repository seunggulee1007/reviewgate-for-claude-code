/**
 * §84 on Windows — the folder tree: a column at the window's far left, left of the file list (VS Code's Explorer). Its
 * title is "파일"; ↻ asks every open folder again, the square folds every folder. A click on a file opens it as Go to File
 * does (the review's diff for a changed file, else the project file view); a folder opens and closes. The keys are the
 * WAI-ARIA tree's (treeModel.ts `treeKeyAction`); Ctrl+E edits the selected file, Shift+F10 / the menu key open its menu.
 * Changed files carry the review list's letter (A / M / D / R), their folders a dot; a file saved in the app's editor reads
 * "직접 수정". The words are the Mac's (Core `FileTreeText` and `FileTreeColumn`) wherever both apps show the same thing.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { statusWord } from "../a11yText";
import { copyWithToast } from "../components/common/CopyButton";
import { firstEnabled, menuKeyTarget } from "../components/menuKeys";
import { beginEdit } from "../fileEdit/editStore";
import { isComposing } from "../ime";
import { t } from "../i18n";
import { Icon } from "../icons";
import { currentLocation, useNav } from "../nav/navStore";
import { revealInFolderLabel } from "../platformWords";
import { externalHelp, externalLabel } from "../reviewGate";
import { useStore } from "../store";
import { showToast } from "../toast";
import { ROOT, absolutePathOf, changeMarks, isUnder, relativePathOf, treeKeyAction, visibleRows, type ChangeMark, type TreeRow } from "./treeModel";
import { collapseTree, refreshTree, retryFolder, selectRow, setFolderOpen, toggleFolder, treeMounted, useFolderTree } from "./treeStore";
import "./tree.css";

/** px per level (the indent guides are drawn at this step). */
const INDENT = 12;

/** The review list's colours (components/ChangedFiles.tsx `statusColor`). */
const MARK_COLOR: Record<ChangeMark["status"], string> = { A: "green", M: "orange", D: "red", R: "blue", X: "muted" };

/** What a file's mark says (its letter's tooltip and its spoken name). */
export function markTitle(mark: ChangeMark): string {
  if (mark.savedInApp) return `${externalLabel(mark)} — ${externalHelp(mark)}`;
  return statusWord(mark.status);
}

/** One row of the tree — drawn from its props only (tree.test.ts renders it). */
export function TreeRowView(props: {
  row: TreeRow;
  id: string;
  selected: boolean;
  onPress?: (e: ReactMouseEvent) => void;
  onMenu?: (e: ReactMouseEvent) => void;
  onRetry?: () => void;
}) {
  const { row } = props;
  const style = { "--depth": row.depth, paddingLeft: 6 + row.depth * INDENT } as CSSProperties;
  const common = {
    id: props.id,
    role: "treeitem" as const,
    "aria-level": row.depth + 1,
    "aria-selected": props.selected,
    className: `ft-row ft-${row.kind}${props.selected ? " selected" : ""}`,
    style,
    onClick: props.onPress,
    onContextMenu: props.onMenu,
  };
  if (row.kind === "dir") {
    return (
      <div {...common} aria-expanded={row.expanded} title={row.dot > 0 ? t("{0} — {1} changed files inside", row.path, row.dot) : row.path} data-testid={`Tree folder ${row.path}`}>
        <span className={`ft-chevron${row.expanded ? " open" : ""}`} aria-hidden="true"><Icon name="chevronDown" size={12} /></span>
        <span className="ft-icon folder" aria-hidden="true"><Icon name={row.expanded ? "folderOpen" : "folder"} size={15} /></span>
        <span className="ft-name truncate">{row.name}</span>
        {row.load?.kind === "loading" && <span className="spinner ft-spin" aria-hidden="true" />}
        {row.dot > 0 && <span className="ft-dot" title={t("{0} changed files inside", row.dot)} aria-label={t("{0} changed files inside", row.dot)} />}
      </div>
    );
  }
  if (row.kind === "file") {
    const mark = row.mark;
    const letter = mark?.status ?? null;
    const tone = letter ? MARK_COLOR[letter] : "";
    return (
      <div {...common} title={row.deleted ? t("{0} — deleted in the review", row.path) : row.path} data-testid={`Tree file ${row.path}`}>
        <span className="ft-chevron none" aria-hidden="true" />
        <span className="ft-icon file" aria-hidden="true"><Icon name="file" size={15} /></span>
        <span className={`ft-name truncate${tone ? ` ${tone}` : ""}${row.deleted ? " deleted" : ""}`}>{row.name}</span>
        {mark && letter && (
          <span className={`ft-mark ${tone}${mark.savedInApp ? " edited pill gray external" : ""}`} title={markTitle(mark)} aria-label={markTitle(mark)} data-testid={`Tree mark ${row.path}`}>
            {letter}
          </span>
        )}
      </div>
    );
  }
  if (row.kind === "more") {
    return (
      <div {...common} className={`${common.className} faint`} title={t("This folder has more files than the tree shows — find them with Go to File (⌘P)")} data-testid={`Tree more ${row.path}`}>
        <span className="ft-chevron none" aria-hidden="true" />
        <span className="truncate">{t("{0} more — use Go to File (⌘P)", row.count.toLocaleString())}</span>
      </div>
    );
  }
  return (
    <div {...common} className={`${common.className} ${row.load.kind === "failed" ? "failed" : "faint"}`} title={row.load.kind === "failed" ? `${row.load.message} — ${t("Click to try again")}` : undefined} data-testid={`Tree status ${row.path}`}>
      <span className="ft-chevron none" aria-hidden="true" />
      {row.load.kind === "loading" ? (
        <span className="truncate">{t("Loading…")}</span>
      ) : (
        <>
          <span className="truncate grow red">{row.load.message}</span>
          <button type="button" className="plain small" tabIndex={-1} onClick={(e) => { e.stopPropagation(); props.onRetry?.(); }} title={t("Ask for this folder again")} data-testid={`Tree retry ${row.path}`}>
            {t("Retry")}
          </button>
        </>
      )}
    </div>
  );
}

type MenuAt = { x: number; y: number; row: Extract<TreeRow, { kind: "dir" | "file" }> };
type MenuEntry = { label: string; title: string; reason?: string | null; keys?: string; run: () => void; testId: string } | "sep";

const editKeys = () => (window.rg?.platform === "darwin" ? "⌘E" : "Ctrl+E");

/** Opens a file the way Go to File does: a changed file in the review's diff, any other in the project file view. */
function openFile(path: string): void {
  useNav.getState().openTarget({ path, line: 1, column: 1 }, currentLocation());
}

function editFile(path: string): void {
  const changed = useStore.getState().state.changedFiles.some((f) => f.path === path && f.status !== "D");
  beginEdit({ path, line: 1, origin: changed ? "review" : "file" });
}

function showInExplorer(path: string): void {
  const reveal = window.rg.revealInProject;
  if (!reveal) return;
  void reveal(path).then((r) => {
    if (r === "not_found") showToast(t("It is not on disk any more"));
    else if (r !== "shown") showToast(t("This path is outside the project"));
  });
}

function menuEntries(row: MenuAt["row"], tree: { expanded: string[] }): MenuEntry[] {
  const platform = window.rg?.platform ?? "win32";
  const root = useStore.getState().state.project?.root ?? "";
  const gone = row.kind === "file" && row.deleted ? t("The file was deleted — there is nothing to edit") : null;
  const copies: MenuEntry[] = [
    { label: t("Copy Path"), title: t("Copy the full path"), run: () => void copyWithToast(absolutePathOf(root, row.path, platform)), testId: "Tree copy path" },
    { label: t("Copy Relative Path"), title: t("Copy the path from the project's folder"), run: () => void copyWithToast(relativePathOf(row.path, platform)), testId: "Tree copy relative path" },
  ];
  const reveal: MenuEntry = {
    label: revealInFolderLabel(platform),
    title: platform === "darwin" ? t("Show it in a Finder window") : t("Show it in an Explorer window"),
    reason: (row.kind === "file" && row.deleted ? t("It is not on disk any more") : null) ?? (window.rg?.revealInProject ? null : t("This version can't do that — update ReviewGate")),
    run: () => showInExplorer(row.path),
    testId: "Tree reveal",
  };
  if (row.kind === "file") {
    return [
      { label: t("Edit"), title: t("Edit this file here in the app (⌘E)"), reason: gone, keys: editKeys(), run: () => editFile(row.path), testId: "Tree edit" },
      reveal,
      "sep",
      ...copies,
    ];
  }
  const anyOpen = tree.expanded.some((p) => isUnder(p, row.path));
  return [
    reveal,
    "sep",
    ...copies,
    "sep",
    { label: t("Collapse All"), title: t("Close this folder and every folder open inside it"), reason: anyOpen ? null : t("No folder is open here"), run: () => collapseTree(row.path), testId: "Tree collapse all" },
  ];
}

/** The right-click menu of a row (and Shift+F10): its items reach the keys as the app's menus do (components/menuKeys.ts). */
function TreeMenu({ at, onClose }: { at: MenuAt; onClose: (refocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  const expanded = useFolderTree((s) => s.tree.expanded);
  const entries = useMemo(() => menuEntries(at.row, { expanded }), [at.row, expanded]);
  const items = entries.filter((e): e is Exclude<MenuEntry, "sep"> => e !== "sep");

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(at.x, window.innerWidth - r.width - 4)), top: Math.max(4, Math.min(at.y, window.innerHeight - r.height - 4)) });
    const nav = items.map((it) => ({ text: it.label, disabled: !!it.reason }));
    el.querySelectorAll<HTMLElement>("[role=menuitem]")[firstEnabled(nav)]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at.x, at.y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose(false);
    };
    const away = () => onClose(false);
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
    };
  }, [onClose]);

  const choose = (it: (typeof items)[number]) => {
    if (it.reason) {
      showToast(it.reason);
      return;
    }
    onClose(false);
    it.run();
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (isComposing(e)) return;
    const els = Array.from(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
    const current = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
      onClose(true);
    } else if ((e.key === "Enter" || e.key === " ") && current >= 0) {
      e.preventDefault();
      choose(items[current]!);
    } else {
      const next = menuKeyTarget(e.key, current, items.map((it) => ({ text: it.label, disabled: !!it.reason })));
      if (next === null) return;
      e.preventDefault();
      els[next]?.focus();
    }
  };

  let i = -1;
  return (
    <div ref={ref} className="menu rg-menu ft-menu" role="menu" aria-label={at.row.name} style={{ position: "fixed", left: pos.left, top: pos.top }} onKeyDown={onKey} data-testid="Tree menu">
      {entries.map((it, n) => {
        if (it === "sep") return <div key={`sep${n}`} className="sep" role="separator" />;
        i++;
        return (
          <div
            key={it.testId}
            role="menuitem"
            tabIndex={-1}
            aria-disabled={it.reason ? true : undefined}
            className={`item${it.reason ? " disabled" : ""}`}
            title={it.reason ?? it.title}
            onClick={() => choose(it)}
            data-testid={it.testId}
            data-index={i}
          >
            <span className="truncate">{it.label}</span>
            {it.keys && <span className="tiny faint ft-keys">{it.keys}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** Ctrl+E / ⌘E without Shift or Alt (the physical key: a Korean layout reads ㄷ). */
const isEditKey = (e: ReactKeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === "KeyE" || e.key.toLowerCase() === "e");

export function FolderTree() {
  const tree = useFolderTree((s) => s.tree);
  const width = useFolderTree((s) => s.width);
  const hasProject = useStore((s) => s.state.project !== null);
  const projectName = useStore((s) => s.state.project?.name ?? null);
  const changed = useStore((s) => s.state.changedFiles);
  const marks = useMemo(() => changeMarks(changed), [changed]);
  const rows = useMemo(() => visibleRows(tree, marks), [tree, marks]);
  const index = tree.selected === null ? -1 : rows.findIndex((r) => r.key === tree.selected);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const rowId = (i: number) => `ft-row-${i}`;
  useEffect(() => treeMounted(), []);

  // The selected row stays in view (a reveal, the keys).
  useEffect(() => {
    if (index < 0) return;
    treeRef.current?.querySelector(`#${rowId(index)}`)?.scrollIntoView({ block: "nearest" });
  }, [index, tree.selected]);

  const act = (row: TreeRow) => {
    selectRow(row.key);
    if (row.kind === "dir") toggleFolder(row.path);
    else if (row.kind === "file") {
      // a deleted file is only in the review: its diff shows what went
      if (row.deleted) useNav.getState().openReview(row.path, "first", currentLocation());
      else openFile(row.path);
    } else if (row.kind === "more") useNav.getState().openPalette("files");
    else if (row.load.kind === "failed") retryFolder(row.path);
  };

  const openMenuAt = (row: TreeRow, x: number, y: number) => {
    if (row.kind !== "dir" && row.kind !== "file") return;
    selectRow(row.key);
    setMenu({ x, y, row });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposing(e) || e.target !== e.currentTarget) return;
    const row = index >= 0 ? rows[index] : undefined;
    if (isEditKey(e)) {
      // the tree's selected file, never the file on screen (fileEdit/EditButton.tsx skips a key already taken)
      e.preventDefault();
      if (row?.kind === "file" && !row.deleted) editFile(row.path);
      else showToast(t("Select a file to edit"));
      return;
    }
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      if (!row) return;
      e.preventDefault();
      const r = treeRef.current?.querySelector(`#${rowId(index)}`)?.getBoundingClientRect();
      openMenuAt(row, (r?.left ?? 0) + 24, (r?.bottom ?? 0) - 2);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const action = treeKeyAction(rows, index, e.key);
    if (!action) return;
    e.preventDefault();
    switch (action.kind) {
      case "select":
        selectRow(action.key);
        break;
      case "expand":
        setFolderOpen(action.path, true);
        break;
      case "collapse":
        setFolderOpen(action.path, false);
        break;
      case "toggle":
        toggleFolder(action.path);
        break;
      case "open":
        openFile(action.path);
        break;
      case "more":
        useNav.getState().openPalette("files");
        break;
      case "retry":
        retryFolder(action.path);
        break;
    }
  };

  const rootLoad = tree.status[ROOT];
  const rootListing = tree.dirs[ROOT];
  let body;
  if (!hasProject) {
    body = <TreeEmpty title={t("Open a project to see its files")} />;
  } else if (!rootListing && rootLoad?.kind === "failed") {
    body = (
      <TreeEmpty title={rootLoad.message} tone="red">
        <button type="button" className="small" onClick={() => retryFolder(ROOT)} title={t("Ask for the project's folders again")} data-testid="Tree retry root">{t("Retry")}</button>
      </TreeEmpty>
    );
  } else if (!rootListing) {
    body = (
      <div className="ft-loading" role="status" data-testid="Tree loading">
        <span className="spinner" aria-hidden="true" />
        <span>{t("Loading…")}</span>
      </div>
    );
  } else if (rows.length === 0) {
    body = <TreeEmpty title={t("No files git does not ignore")} />;
  } else {
    body = (
      <div
        ref={treeRef}
        className="ft-tree"
        role="tree"
        tabIndex={0}
        aria-label={t("Folder tree")}
        aria-activedescendant={index >= 0 ? rowId(index) : undefined}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (index < 0 && rows.length > 0) selectRow(rows[0]!.key);
        }}
        data-testid="Folder tree"
      >
        {rootLoad?.kind === "failed" && (
          <div className="ft-row ft-status failed" title={rootLoad.message} data-testid="Tree status root">
            <span className="truncate grow red">{rootLoad.message}</span>
            <button type="button" className="plain small" tabIndex={-1} onClick={() => retryFolder(ROOT)} title={t("Ask for the project's folders again")}>{t("Retry")}</button>
          </div>
        )}
        {rows.map((row, i) => (
          <TreeRowView
            key={row.key}
            row={row}
            id={rowId(i)}
            selected={i === index}
            onPress={(e) => {
              e.preventDefault();
              treeRef.current?.focus({ preventScroll: true });
              act(row);
            }}
            onMenu={(e) => {
              e.preventDefault();
              treeRef.current?.focus({ preventScroll: true });
              openMenuAt(row, e.clientX, e.clientY);
            }}
            onRetry={() => row.kind === "status" && retryFolder(row.path)}
          />
        ))}
      </div>
    );
  }

  const anyOpen = tree.expanded.length > 0;
  return (
    <aside className="folder-tree" style={{ width }} aria-label={t("Files")} data-testid="Folder tree column">
      <div className="ft-header">
        <span className="ft-title" title={projectName ? t("The files of {0}, as git sees them — ignored ones are left out", projectName) : undefined}>{t("Files")}</span>
        <span className="spacer" />
        <button type="button" className="plain small icon" onClick={() => {
            if (!hasProject) return;
            // §84.2: the user's refresh also sends `refresh` — what changed outside the app (a terminal, another editor) is found
            void useStore.getState().refresh();
            refreshTree();
          }} aria-disabled={!hasProject || undefined}
          title={hasProject ? t("Read the folders again — the tree also does when files change and when the window comes to the front") : t("Open a project first")}
          aria-label={t("Refresh the folder tree")} data-testid="Tree refresh">
          <Icon name="refresh" size={14} />
        </button>
        <button
          type="button"
          className="plain small icon"
          onClick={() => anyOpen && collapseTree()}
          aria-disabled={!anyOpen || undefined}
          title={anyOpen ? t("Collapse All") : t("No folder is open")}
          aria-label={t("Collapse All")}
          data-testid="Tree collapse"
        >
          <Icon name="collapseAll" size={14} />
        </button>
      </div>
      {body}
      {menu && (
        <TreeMenu
          at={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) treeRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </aside>
  );
}

function TreeEmpty(props: { title: string; detail?: string; tone?: "red"; children?: ReactNode }) {
  return (
    <div className="ft-empty" role={props.tone ? "alert" : undefined} data-testid="Tree empty">
      <div className={`ft-empty-title${props.tone ? ` ${props.tone}` : ""}`}>{props.title}</div>
      {props.detail && <div className="caption muted">{props.detail}</div>}
      {props.children}
    </div>
  );
}
