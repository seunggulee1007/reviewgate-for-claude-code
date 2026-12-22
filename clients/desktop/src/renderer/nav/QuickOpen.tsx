/**
 * §65.8 / §65.9 on Windows — the quick-open palettes, at the top of the window:
 * - Search Everywhere (Shift twice — IntelliJ's Double Shift; Ctrl+P opens its Files tab, Ctrl+Alt+Shift+C its Classes,
 *   Ctrl+Alt+Shift+N its Symbols). Tabs All / Classes / Files / Symbols (Tab / Shift+Tab switch):
 *   Files `list_files {query, filesOnly: true, limit: 50, includeIgnored}` per keystroke (50 ms; the newest reply wins),
 *   `path:42` opens at the line, "Include non-project files" searches git-ignored files too; Classes `workspace_symbols
 *   {query, limit: 100, kinds}`; Symbols `workspace_symbols {query, limit: 100}` ("Indexing… N / M files" while the index
 *   builds, the query sent again when it is ready); All the three groups, at most 8 each. An empty field lists the files
 *   opened lately in this project (Recent Files).
 * - Symbols in This File (Ctrl+F12): `document_symbols {path}` once, filtered here; indented by depth, container dimmed.
 * ↑ / ↓ pick, Enter or a click opens where §62 opens a result (Back returns), Ctrl+Enter opens it for editing (§83), Esc or
 * a click outside closes.
 */
import { useEffect, useRef, useState } from "react";
import type { DocumentSymbol, FileItem, WorkspaceSymbol } from "@reviewgate/engine";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { beginEdit } from "../fileEdit/editStore";
import { t } from "../i18n";
import { Icon } from "../icons";
import { useStore } from "../store";
import { projectRootHash } from "../../shared/hash";
import { splitPath } from "./navModel";
import { currentLocation, useNav } from "./navStore";
import {
  ALL_TAB_GROUP_MAX,
  boldParts,
  CLASS_KINDS,
  EVERYWHERE_TABS,
  fileRows,
  filterDocumentSymbols,
  indexLine,
  isClassKind,
  PALETTE_DEBOUNCE_MS,
  parseFileQuery,
  stepTab,
  type EverywhereTab,
} from "./quickOpenModel";
import { loadRecentFiles, rememberRecentFile } from "./recentFiles";

type Row = {
  key: string; name: string; marks: number[]; detail: string; kind?: string; depth?: number;
  path: string; line: number; column: number; symbol?: string; changed?: boolean; ignored?: boolean;
  /** The group title shown above this row (the All tab, Recent Files). */
  section?: string;
};

const TAB_LABEL: Record<EverywhereTab, string> = { all: "Everything", classes: "Classes", files: "Files", symbols: "Symbols" };
const TAB_KEYS: Record<EverywhereTab, string> = { all: "Shift Shift", classes: "Ctrl+Alt+Shift+C", files: "Ctrl+P", symbols: "Ctrl+Alt+Shift+N" };
const PLACEHOLDER: Record<EverywhereTab, string> = {
  all: "Classes, files and symbols — camel humps work: UsrSvc",
  classes: "Class name — camel humps work: UsrSvc, NPE",
  files: "File name — path:line opens at the line",
  symbols: "Symbol name — camel humps work: UsrSvc, Cart.tot",
};

const symbolRow = (s: (DocumentSymbol | WorkspaceSymbol) & { marks?: number[] }, withFolder: boolean): Row => {
  const folder = withFolder ? splitPath(s.path).folder || splitPath(s.path).name : "";
  return {
    key: `${s.path}:${s.line}:${s.column}:${s.name}`,
    name: s.name,
    marks: "matches" in s ? s.matches : (s.marks ?? []),
    detail: [s.container, folder].filter(Boolean).join(" · "),
    kind: s.kind,
    ...("depth" in s ? { depth: s.depth } : {}),
    path: s.path,
    line: s.line,
    column: s.column,
    symbol: s.name,
  };
};

const fileRow = (items: readonly FileItem[], query: string, line: number | undefined): Row[] =>
  fileRows(items, query).map((f) => ({ key: `file:${f.path}`, name: f.name, marks: f.marks, detail: f.folder, path: f.path, line: line ?? 1, column: 1, changed: f.changed, ignored: f.ignored }));

/** Titles the first row of each group. */
const titled = (rows: Row[], section: string): Row[] => rows.map((r, i) => (i === 0 ? { ...r, section } : r));

export function QuickOpen() {
  const palette = useNav((s) => s.palette)!;
  const { mode } = palette;
  const tab: EverywhereTab | null = mode === "everywhere" ? palette.tab : null;
  const includeIgnored = useNav((s) => s.includeIgnored);
  const index = useStore((s) => s.state.nav?.index);
  const root = useStore((s) => s.state.project?.root ?? null);
  const changedFiles = useStore((s) => s.state.changedFiles);
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [docSymbols, setDocSymbols] = useState<DocumentSymbol[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const close = () => useNav.getState().closePalette();

  useEffect(() => {
    inputRef.current?.focus();
  }, [palette.seq]);

  // Symbols in This File: the file's outline once.
  useEffect(() => {
    if (mode !== "fileSymbols" || !palette.path) return;
    const my = ++seq.current;
    setLoading(true);
    engineRequest({ type: "document_symbols", path: palette.path })
      .then((r) => {
        if (my !== seq.current) return;
        setDocSymbols(r.symbols);
        setTruncated(r.truncated);
        setError(null);
      })
      .catch((e: unknown) => my === seq.current && setError(refusalMessage(refusalOf(e))))
      .finally(() => my === seq.current && setLoading(false));
  }, [mode, palette.path, palette.seq]);

  // The query, the tab, the checkbox (and, for symbols, the index becoming ready) ask again.
  const ready = index?.status === "ready";
  useEffect(() => {
    if (tab === null) {
      setRows(docSymbols ? filterDocumentSymbols(docSymbols, query).map((s) => symbolRow(s, false)) : []);
      setSelected(0);
      return;
    }
    const parsed = parseFileQuery(query);
    const fileQuery = parsed.query;
    const symbolQuery = parsed.line !== undefined ? parsed.query : query.trim();
    const my = ++seq.current;
    // §65.9: an empty field lists Recent Files (Files: then the engine's empty list — the review's files first).
    if (!fileQuery) {
      const changed = new Set(changedFiles.filter((f) => f.status !== "D").map((f) => f.path));
      const recent = fileRow(loadRecentFiles(root ? projectRootHash(root) : null).map((path): FileItem => ({ path, kind: "file", ...(changed.has(path) ? { changed: true as const } : {}) })), "", undefined);
      setRows(titled(recent, t("Recent Files")));
      setSelected(0);
      setError(null);
      setTruncated(false);
      setLoading(false);
      if (tab !== "files") return;
      engineRequest({ type: "list_files", query: "", filesOnly: true, limit: 50 })
        .then((r) => {
          if (my !== seq.current) return;
          const seen = new Set(recent.map((x) => x.path));
          setRows([...titled(recent, t("Recent Files")), ...fileRow(r.items.filter((i) => !seen.has(i.path)), "", undefined)]);
        })
        .catch(() => undefined);
      return;
    }
    const files = () => engineRequest({ type: "list_files", query: fileQuery, filesOnly: true, limit: 50, includeIgnored }).then((r) => fileRow(r.items, fileQuery, parsed.line));
    // Classes: `kinds` (§65.9) — and filtered here for an older engine that ignores it.
    const symbols = (classesOnly = false) =>
      engineRequest({ type: "workspace_symbols", query: symbolQuery, limit: 100, ...(classesOnly ? { kinds: [...CLASS_KINDS] } : {}) }).then((r) => ({
        rows: r.symbols.filter((s) => !classesOnly || isClassKind(s.kind)).map((s) => symbolRow(s, true)),
        truncated: r.truncated,
      }));
    const timer = window.setTimeout(() => {
      setLoading(true);
      const ask: Promise<{ rows: Row[]; truncated: boolean }> =
        tab === "files"
          ? files().then((rows) => ({ rows, truncated: false }))
          : tab === "classes"
            ? symbols(true)
            : tab === "symbols"
              ? symbols()
              : // 전체: each group stands alone (as on the Mac) — a failed symbol search still shows the files, and the other way round.
                Promise.allSettled([files(), symbols()]).then(([f, s]) => {
                  if (f.status === "rejected" && s.status === "rejected") throw f.reason;
                  const found = s.status === "fulfilled" ? s.value.rows : [];
                  const classes = found.filter((r) => isClassKind(r.kind ?? "")).slice(0, ALL_TAB_GROUP_MAX);
                  const others = found.filter((r) => !isClassKind(r.kind ?? "")).slice(0, ALL_TAB_GROUP_MAX);
                  const fileRows = f.status === "fulfilled" ? f.value.slice(0, ALL_TAB_GROUP_MAX) : [];
                  return { rows: [...titled(classes, t("Classes")), ...titled(fileRows, t("Files")), ...titled(others, t("Symbols"))], truncated: false };
                });
      ask
        .then((r) => {
          if (my !== seq.current) return;
          setRows(r.rows);
          setTruncated(r.truncated);
          setSelected(0);
          setError(null);
        })
        .catch((e: unknown) => my === seq.current && setError(refusalMessage(refusalOf(e))))
        .finally(() => my === seq.current && setLoading(false));
    }, PALETTE_DEBOUNCE_MS[tab]);
    return () => window.clearTimeout(timer);
  }, [tab, query, docSymbols, includeIgnored, tab !== "files" && ready]);

  useEffect(() => {
    listRef.current?.querySelector(".nav-palette-row.selected")?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const open = (row: Row | undefined, edit = false) => {
    if (!row) return;
    close();
    if (edit) {
      // §83: Ctrl+Enter — the file for editing, at the row's line (a changed file in the review's diff, any other on its own).
      if (root && !row.ignored) rememberRecentFile(projectRootHash(root), row.path);
      const changed = changedFiles.some((f) => f.path === row.path && f.status !== "D");
      beginEdit({ path: row.path, line: row.line, origin: changed ? "review" : "file" });
      return;
    }
    useNav.getState().openTarget({ path: row.path, line: row.line, column: row.column, ...(row.symbol ? { symbol: row.symbol } : {}), ...(row.ignored ? { ignored: true } : {}) }, currentLocation());
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab" && tab !== null && !e.nativeEvent.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      useNav.getState().setPaletteTab(stepTab(tab, e.shiftKey ? -1 : 1));
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length > 0) setSelected((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      open(rows[selected], e.ctrlKey || e.metaKey);
    }
  };

  const status = tab !== null && tab !== "files" ? indexLine(index, t) : null;
  const title = tab === null ? t("Symbols in This File") : t("Search Everywhere");
  const empty = !loading && !error && rows.length === 0;
  const emptyText = tab !== null && !parseFileQuery(query).query ? t("No recent files yet — type a name to search") : t("Nothing found");
  return (
    <div className="nav-palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()} data-testid="Palette backdrop">
      <div className="nav-palette" role="dialog" aria-label={title} data-testid={tab === null ? `Palette ${mode}` : `Palette everywhere ${tab}`}>
        <div className="nav-palette-head">
          <span className="bold">{title}</span>
          {mode === "fileSymbols" && palette.path && <span className="folder truncate" title={palette.path}>{palette.path}</span>}
          {tab !== null && (
            <span className="nav-palette-tabs" role="tablist" aria-label={title}>
              {EVERYWHERE_TABS.map((x) => (
                <button
                  key={x}
                  type="button"
                  role="tab"
                  aria-selected={x === tab}
                  className={`plain small${x === tab ? " on" : ""}`}
                  title={`${t(TAB_LABEL[x])} (${TAB_KEYS[x]}) — ${t("Tab / Shift+Tab switch the tabs")}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => useNav.getState().setPaletteTab(x)}
                  data-testid={`Palette tab ${x}`}
                >
                  {t(TAB_LABEL[x])}
                </button>
              ))}
            </span>
          )}
          <span className="grow" />
          {loading && <span className="spinner" aria-hidden="true" />}
          {(tab === "files" || tab === "all") && (
            <label className="tiny nav-palette-check" title={t("Also search the files git ignores (build output, .env, …) — they open read-only like the others")}>
              <input type="checkbox" checked={includeIgnored} onChange={(e) => useNav.getState().setIncludeIgnored(e.target.checked)} data-testid="Palette include ignored" />
              {t("Include non-project files")}
            </label>
          )}
          <span className="tiny faint">{tab === null ? "↑↓ ↩ Esc" : "Tab ↑↓ ↩ Ctrl+↩ Esc"}</span>
        </div>
        <input
          ref={inputRef}
          className="nav-palette-input"
          value={query}
          placeholder={tab === null ? t("Filter the symbols of this file") : t(PLACEHOLDER[tab])}
          aria-label={title}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
          data-testid="Palette query"
        />
        {status && (
          <div className={`nav-palette-status caption ${status.failed ? "red" : "muted"}`} role="status" data-testid="Palette index status">
            <span className="grow truncate">{status.text}</span>
            {status.failed && (
              <button type="button" className="small" onClick={() => void engineRequest({ type: "nav_index_build" }).catch(() => undefined)} data-testid="Palette index retry">
                {t("Try Again")}
              </button>
            )}
          </div>
        )}
        <div ref={listRef} className="nav-palette-list" role="listbox" aria-label={title}>
          {error && <div className="caption red nav-palette-note" role="alert">{error}</div>}
          {empty && <div className="caption muted nav-palette-note">{emptyText}</div>}
          {rows.map((r, i) => (
            <div key={r.key} role="presentation">
              {r.section && <div className="nav-palette-section tiny faint" role="presentation">{r.section}</div>}
              <button
                type="button"
                role="option"
                aria-selected={i === selected}
                className={`nav-palette-row${i === selected ? " selected" : ""}`}
                style={r.depth ? { paddingLeft: 10 + Math.min(r.depth, 8) * 14 } : undefined}
                onMouseMove={() => i !== selected && setSelected(i)}
                onClick={(e) => open(r, e.ctrlKey || e.metaKey)}
                title={`${r.path}:${r.line}`}
                data-testid={`Palette row ${r.path}:${r.line}`}
              >
                {r.kind ? <span className="nav-kind">{r.kind}</span> : tab !== null && <span className="nav-kind" aria-hidden="true"><Icon name="file" size={12} /></span>}
                <span className="name">{boldParts(r.name, r.marks).map((p, k) => (p.bold ? <b key={k}>{p.text}</b> : <span key={k}>{p.text}</span>))}</span>
                {r.changed && <span className="pill gray" title={t("Changed in this review")}>{t("changed")}</span>}
                {r.ignored && <span className="pill gray" title={t("Git ignores this file — found with Include non-project files")}>{t("ignored")}</span>}
                <span className="detail truncate">{r.detail}</span>
                {r.kind && <span className="tiny faint">:{r.line}</span>}
              </button>
            </div>
          ))}
        </div>
        {(truncated || (tab !== null && tab !== "files" && index?.truncated)) && (
          <div className="nav-palette-foot caption muted">
            {truncated && <span>{tab === null ? t("The file has more symbols than shown") : t("Showing the first 100")}</span>}
            {tab !== null && tab !== "files" && index?.truncated && <span>{t("The project is larger than the index — some symbols are missing")}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
