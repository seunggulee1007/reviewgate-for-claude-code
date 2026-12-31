/**
 * MARK: guide — the guide on screen (docs/PROTOCOL.md §79.7) as static markup from the store's state (the engine bridge
 * mocked; the §79 JSON shapes injected): the block rows over their code, the risk lines' ▲, "diff에 해설 보이기" off, the
 * known-language rule applied at once; the file header's line in the "Why it changed" slot and its menu. (Split: the
 * UnifiedDiff tests draw `above` full width.) In English (keys), so the words do not wait for ko.json.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, EngineCommand, FileDiff, GateState, GuideBlock, GuideFile, GuideRun, GuideState, ReviewState } from "@reviewgate/engine";
import { useGuide } from "./guideStore";

async function loadStore() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: {
      send: () => undefined,
      request: async () => ({}),
      requestDetailed: async (c: EngineCommand) => ({ ok: true, reply: { type: "result", ok: true, cmd: c.type } }),
      setSettings: async (patch: Record<string, unknown>) => patch,
      getSettings: async () => ({}),
      setUI: async () => undefined,
      notify: async () => true,
      onEvent: () => () => undefined,
      platform: "win32",
      sep: "\\",
    },
  };
  return (await import("./store")).useStore;
}
type UseStore = Awaited<ReturnType<typeof loadStore>>;

export const guideFile = (over: Partial<GuideFile> = {}): GuideFile => ({
  path: "app/sync.py",
  blob: "b1",
  language: "python",
  level: "risk",
  summary: "Retries the sync with a fixed delay.",
  blockCount: 2,
  riskCount: 1,
  syntaxCount: 1,
  guideId: "gd-0000000a",
  blocks: [
    { start: 11, end: 11, level: "risk", does: "Retries three times", risks: [{ line: 11, text: "No backoff between retries" }], syntax: [{ term: "for … else", text: "else runs when the loop did not break" }] },
    { start: 13, end: 13, level: "routine", does: "Logs the result" },
  ],
  ...over,
});

const headOf = (f: GuideFile) => {
  const { blocks: _b, ...head } = f;
  return head;
};

export const guideState = (files: GuideFile[], over: Partial<GuideState> = {}): GuideState => ({ run: null, queued: [], missing: [], overview: [], order: [], files: files.map(headOf), ...over });

const run = (over: Partial<GuideRun> = {}): GuideRun => ({ guideId: "gd-0000000c", status: "running", trigger: "auto", paths: ["app/sync.py"], endTree: "B1", startedAt: "2026-01-01T00:00:00Z", ...over });

const diff: FileDiff = {
  oldPath: "app/sync.py",
  newPath: "app/sync.py",
  isBinary: false,
  hunks: [
    {
      id: 0,
      header: "@@ -10,3 +10,4 @@",
      lines: [
        { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: "@@ -10,3 +10,4 @@" },
        { id: 1, kind: "context", oldNo: 10, newNo: 10, text: "def sync():" },
        { id: 2, kind: "del", oldNo: 11, newNo: null, text: "    run()" },
        { id: 3, kind: "add", oldNo: null, newNo: 11, text: "    for _ in range(3): run()" },
        { id: 4, kind: "add", oldNo: null, newNo: 12, text: "    else: pass" },
        { id: 5, kind: "context", oldNo: 12, newNo: 13, text: "    log()" },
      ],
    },
  ],
};

const file: ChangedFileState = { path: "app/sync.py", oldPath: null, status: "M", added: 2, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool", blob: "b1" } as ChangedFileState;

const gate = (p: Partial<GateState> = {}): GateState =>
  ({ phase: "reviewing", canSend: true, canRequestChanges: false, blockedReason: null, collectError: null, pendingCount: 1, changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: "A", turnEndTree: "B1", reviewEndTree: "B1", lastReviewSummary: null, changedOutside: [], ignoredTouched: [], filteredByPattern: [], restored: false, reviewSummary: { files: 1, added: 2, deleted: 1 }, externalPendingCount: 0, ...p }) as GateState;

let seq = 7000;
let useStore: UseStore;

beforeEach(async () => {
  useStore = await loadStore();
  const s = useStore.getState().state;
  useStore.setState({
    settings: { appearance: "system", budgetMaxFiles: 10, budgetMaxLines: 400 } as never,
    selectedPath: "app/sync.py",
    selectedDiff: { ...diff, truncated: false },
    diffLoading: false,
    diffSince: "review",
    state: { ...s, seq: ++seq, changedFiles: [file], reviewNotes: [], gate: gate({ guide: guideState([guideFile()]) }), project: { path: "/p", root: "/p", name: "p", branch: "main", remoteURL: null } } as ReviewState,
  });
  useGuide.setState({ files: { "app/sync.py": guideFile() }, showInDiff: true, hiddenCards: {} });
  (await import("./components/guide/GuideViews")).forgetGuideRowChoices();
});

/** The gate's guide as the engine would send it. */
const setGuide = (guide: GuideState | undefined) => {
  const s = useStore.getState().state;
  useStore.setState({ state: { ...s, seq: ++seq, gate: gate({ guide }) } as ReviewState });
};

/** Server rendering reads zustand's initial state: copy the current ones into it (test-only). */
const renderEl = (component: unknown, props: Record<string, unknown> = {}) => {
  Object.assign(useStore.getInitialState(), useStore.getState());
  Object.assign(useGuide.getInitialState(), useGuide.getState());
  return renderToStaticMarkup(createElement(component as FunctionComponent, props as never));
};

describe("the guide in the diff (§79.7)", () => {
  const render = async (props: Record<string, unknown> = {}) => {
    const { UnifiedView } = await import("./components/diff/UnifiedView");
    return renderEl(UnifiedView, { diff, notes: [], composer: null, onOpenComposer: () => undefined, onCloseComposer: () => undefined, onAddNote: () => undefined, onRemoveNote: () => undefined, path: "app/sync.py", ...props });
  };
  const rowsAndLines = (html: string) => [...html.matchAll(/data-testid="Guide row (\d+)"|<div class="line[^"]*" data-id="(\d+)"/g)].map((m) => (m[1] ? `guide ${m[1]}` : m[2]));

  it("puts each block's row above its first shown line — moved above the removed line — with its level, text and chips", async () => {
    const html = await render();
    expect(rowsAndLines(html)).toEqual(["0", "1", "guide 11", "2", "3", "4", "guide 13", "5"]);
    expect(html).toContain('aria-label="Risk" role="img">▲</span><span class="guide-does">Retries three times</span>');
    expect(html).toContain(">Risks 1</span>");
    expect(html).toContain(">Syntax 1</span>");
    // a risk block opens by itself: its risks and syntax notes are there without a click
    expect(html).toMatch(/<button type="button" class="guide-row-main" aria-expanded="true" title="Retries three times\nClick to fold"/);
    expect(html).toContain('data-testid="Guide row detail 11"');
    // the risk's line number leads its text (▲ 11 text), so a long risk never leaves it alone on a line
    expect(html).toContain('aria-hidden="true">▲</span> <span class="faint mono guide-risk-num">11</span> <span class="guide-text">No backoff between retries</span>');
    expect(html).toContain('<span class="mono bold">for … else</span> — <span class="guide-text">else runs when the loop did not break</span>');
    // a routine block: a faint dot, nothing to open
    expect(html).toContain('<div class="guide-row-main static" title="Logs the result"><span class="guide-level faint" title="Nothing notable" aria-label="Nothing notable" role="img">·</span>');
    // the row's "⋯" has a name; a risk's line has its ▲ with the text as the tooltip
    expect(html).toContain('aria-label="Guide actions"');
    expect(html).toMatch(/<div class="line add guide-risk-line" data-id="3"[^>]*><span class="sr-only">[^<]*<\/span><span class="guide-line-mark" title="No backoff between retries"/);
  });

  it("a note naming another shown line of its block sits right above that line, and folds with its block", async () => {
    const whole: GuideBlock = {
      start: 10,
      end: 13,
      level: "risk",
      does: "Retries the sync",
      risks: [{ line: 11, text: "No backoff between retries" }, { text: "Never gives up" }],
      syntax: [{ line: 12, term: "for … else", text: "else runs when the loop did not break" }, { line: 10, term: "def", text: "defines a function" }],
    };
    useGuide.setState({ files: { "app/sync.py": guideFile({ blocks: [whole] }) } });
    const html = await render();
    const order = [...html.matchAll(/data-testid="Guide (row|notes) (\d+)"|<div class="line[^"]*" data-id="(\d+)"/g)].map((m) => (m[3] ?? `${m[1]} ${m[2]}`));
    // 11's risk above the removed line before +11; 12's note right above +12; the rest in the block's row over 10
    expect(order).toEqual(["0", "row 10", "1", "notes 11", "2", "3", "notes 12", "4", "5"]);
    // the block's chips count every note; its row keeps the notes that did not move
    expect(html).toContain(">Risks 2</span>");
    expect(html).toContain(">Syntax 2</span>");
    const detail = html.slice(html.indexOf('data-testid="Guide row detail 10"'), html.indexOf('data-testid="Guide notes 11"'));
    expect(detail).toContain("Never gives up");
    expect(detail).toContain('<span class="mono bold">def</span>');
    expect(detail).not.toContain("No backoff");
    expect(html).toMatch(/data-testid="Guide notes 11"><div class="guide-detail"><button type="button" class="guide-risk link"[^>]*title="Go to line 11"/);
    // the block closed: its notes at their lines go with it
    const { setGuideRowOpen } = await import("./components/guide/GuideViews");
    setGuideRowOpen("app/sync.py", whole, false);
    expect(await render()).not.toContain("Guide notes");
  });

  it("the whitespace-ignoring view (§41.3) has them too, over the same new-side lines", async () => {
    const { WhitespaceRows } = await import("./components/diff/WhitespaceDiff");
    const html = renderEl(WhitespaceRows, { path: "app/sync.py", diff, truncated: false });
    expect(rowsAndLines(html)).toEqual(["0", "1", "guide 11", "2", "3", "4", "guide 13", "5"]);
    expect(html).toMatch(/<div class="line add guide-risk-line" data-id="3"[^>]*><span class="sr-only">[^<]*<\/span><span class="guide-line-mark" title="No backoff between retries"/);
    useGuide.setState({ showInDiff: false });
    expect(renderEl(WhitespaceRows, { path: "app/sync.py", diff, truncated: false })).not.toContain("Guide row");
  });

  it("a row opens by itself unless it is routine with no risk (nor, in a language the user does not know, a syntax note); a click's choice is kept for the session, close or open", async () => {
    const { GuideBlockRow, guideRowOpensByDefault, setGuideRowOpen } = await import("./components/guide/GuideViews");
    // a known language's file unless said: its routine row with syntax notes starts closed
    const row = (block: GuideBlock) => renderEl(GuideBlockRow, { path: "app/sync.py", block, head: null, known: true });
    const opened = (html: string) => /aria-expanded="true"/.test(html) && html.includes("Guide row detail");
    const syntax = [{ term: "with", text: "closes the file when the block ends" }];
    const risky: GuideBlock = { start: 11, end: 11, level: "risk", does: "Retries", risks: [{ line: 11, text: "No backoff" }] };
    const check: GuideBlock = { start: 20, end: 22, level: "check", does: "Reads the file", syntax };
    const routineWithRisk: GuideBlock = { start: 30, end: 30, level: "routine", does: "Logs", risks: [{ text: "Logs the token" }] };
    const routine: GuideBlock = { start: 40, end: 41, level: "routine", does: "Opens the file", syntax };
    expect([risky, check, routineWithRisk, routine].map((b) => guideRowOpensByDefault(b, true))).toEqual([true, true, true, false]);
    // 0.6.8: a Java reader of a Python change never saw its syntax notes — in a language the user does not know, a
    // routine row with them starts open; with nothing but `does` it stays one quiet line
    expect(guideRowOpensByDefault(routine, false)).toBe(true);
    expect(guideRowOpensByDefault({ level: "routine" }, false)).toBe(false);
    expect(opened(renderEl(GuideBlockRow, { path: "app/sync.py", block: routine, head: null }))).toBe(true);
    expect(opened(row(risky))).toBe(true);
    expect(opened(row(check))).toBe(true);
    expect(opened(row(routineWithRisk))).toBe(true);
    expect(row(routine)).toMatch(/aria-expanded="false" title="Opens the file\nClick to show the risks and syntax notes"/);
    expect(row(routine)).not.toContain("Guide row detail");
    // folded, `does` wraps to two lines at most (the whole text in the tooltip); open, all of it
    expect(row(routine)).toContain('<span class="guide-does guide-clamp2">Opens the file</span>');
    expect(row(check)).toContain('<span class="guide-does">Reads the file</span>');
    // closed by the user: drawn again (a re-render, the diff remounted) it stays closed; opened, a routine one stays open
    setGuideRowOpen("app/sync.py", risky, false);
    setGuideRowOpen("app/sync.py", routine, true);
    expect(row(risky)).toMatch(/aria-expanded="false" title="Retries\nClick to show the risks and syntax notes"/);
    expect(row(risky)).not.toContain("Guide row detail");
    expect(row(risky)).toContain('<span class="guide-does guide-clamp2">Retries</span>');
    expect(opened(row(routine))).toBe(true);
    expect(row(routine)).toContain('<span class="guide-does">Opens the file</span>');
    // per file and range: the same lines of another file, or another range, keep their own default
    expect(opened(renderEl(GuideBlockRow, { path: "app/other.py", block: risky, head: null }))).toBe(true);
    expect(opened(row({ ...risky, end: 12 }))).toBe(true);
  });

  it("'show the guide in the diff' off: no rows, no marks", async () => {
    useGuide.setState({ showInDiff: false });
    const html = await render();
    expect(html).not.toContain("Guide row");
    expect(html).not.toContain("guide-line-mark");
  });

  it("a known language: the rows keep only the risks; with 'no guide' nothing shows", async () => {
    useStore.setState({ settings: { appearance: "system", guideKnownLanguages: ["python"] } as never });
    let html = await render();
    expect(rowsAndLines(html)).toEqual(["0", "1", "guide 11", "2", "3", "4", "5"]);
    expect(html).toContain('<span class="guide-does">No backoff between retries</span>');
    expect(html).not.toContain("Syntax 1");
    useStore.setState({ settings: { appearance: "system", guideKnownLanguages: ["python"], guideKnownDetail: "off" } as never });
    html = await render();
    expect(html).not.toContain("Guide row");
    expect(html).not.toContain("guide-line-mark");
  });

  it("a stale cache (another run wrote the state's head) shows nothing until the new guide comes", async () => {
    setGuide(guideState([guideFile({ guideId: "gd-0000000b" })]));
    expect(await render()).not.toContain("Guide row");
  });
});

describe("the file header's guide (§79.7)", () => {
  const cause = async (over: Partial<ChangedFileState> = {}) => {
    const { ChangeCause } = await import("./components/diff/ChangeCause");
    return renderEl(ChangeCause, { file: { ...file, ...over } });
  };
  /** The header menu's items as the header builds them: label, and its reason when it is off. */
  const headerItems = async () => {
    const { useGuideHeaderItems } = await import("./components/guide/GuideViews");
    const Probe = () => createElement("pre", null, JSON.stringify(useGuideHeaderItems("app/sync.py").map((it) => (it.kind === "item" ? (it.disabled ? `${it.label} (off: ${it.title})` : it.label) : it.kind))));
    return JSON.parse(renderEl(Probe).replace(/^<pre>|<\/pre>$/g, "").replace(/&quot;/g, '"')) as string[];
  };

  it("with no recorded cause and no why, the summary takes the section's place — up to two lines, the whole text as the tooltip", async () => {
    const html = await cause();
    expect(html).toContain('data-testid="Guide summary"');
    expect(html).toContain('title="Retries the sync with a fixed delay."><span class="guide-level red" title="Risk" aria-label="Risk" role="img">▲</span><span class="guide-summary-text guide-clamp2">Retries the sync with a fixed delay.</span>');
    expect(html).not.toContain('data-testid="Cause none"');
    // an outside change still says so, under the summary
    const outside = await cause({ origin: "external" } as Partial<ChangedFileState>);
    expect(outside.indexOf('data-testid="Guide summary"')).toBeLessThan(outside.indexOf('data-testid="Cause external"'));
  });

  it("with recorded tool calls, it is the section's first line — one block, the fold after it", async () => {
    const html = await cause({ toolUseIds: ["toolu_1"] });
    expect(html.indexOf('data-testid="Guide summary"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-testid="Guide summary"')).toBeLessThan(html.indexOf('class="cause-head plain"'));
    expect(html.match(/data-testid="Change cause"/g)).toHaveLength(1);
  });

  it("a file being written says so quietly in the slot; a failed one offers 다시 (a stale one in its own words); one nothing writes says so quietly", async () => {
    setGuide(guideState([], { run: run(), missing: ["app/sync.py"] }));
    let html = await cause();
    expect(html).toBe('<div class="change-cause none" data-testid="Change cause"><div class="guide-summary quiet" data-testid="Guide summary writing">Writing the guide…</div></div>');
    setGuide(guideState([], { run: run({ status: "failed", error: "side_limit" }), missing: ["app/sync.py"] }));
    html = await cause();
    expect(html).toContain("<span>Couldn&#x27;t write the guide</span>");
    expect(html).toContain('<button type="button" class="guide-link" title="Write this file&#x27;s guide again — Three side questions are already running — wait for one to finish." data-testid="Guide retry">Retry</button>');
    // §79.2: a run that wrote none of its files because the code changed under it has its own words, and still 다시
    setGuide(guideState([], { run: run({ status: "failed", error: "stale", endTree: "B0" }), missing: ["app/sync.py"] }));
    html = await cause();
    expect(html).toContain("<span>The code changed while it was writing, so no guide was written</span>");
    expect(html).toContain('title="Write this file&#x27;s guide again — The files changed while it was writing" data-testid="Guide retry">Retry</button>');
    // superseded by a newer B: not this round's failure — a quiet "해설 없음 · 쓰기" (0.6.8 said nothing), the "no recorded
    // cause" line stays under it
    setGuide(guideState([], { run: run({ status: "failed", endTree: "B0" }), missing: ["app/sync.py"] }));
    html = await cause();
    expect(html).not.toContain("Guide summary failed");
    expect(html).toContain('<span title="Guides are written by themselves only when a turn ends — not for a review restored after a restart, files that came in outside a turn, or with automatic guides off">No guide</span>');
    expect(html).toContain('title="Write this file&#x27;s guide — beside your work, read-only" aria-label="Write the file&#x27;s guide" data-testid="Guide write unwritten">Write</button>');
    expect(html.indexOf('data-testid="Guide summary unwritten"')).toBeLessThan(html.indexOf('data-testid="Cause none"'));
    // while a run is live for other files: nothing in the slot (its ⋯ has 해설 쓰기, off)
    setGuide(guideState([], { run: run({ paths: ["app/other.py"] }), missing: ["app/sync.py"] }));
    expect(await cause()).not.toContain("Guide summary");
  });

  it("the header menu: the quick actions of a guided file, 해설 쓰기 for a missing one, nothing without a guide", async () => {
    expect(await headerItems()).toEqual(["I know this language", "Rewrite the guide", "Hide the guide"]);
    // a known language: not offered again — the menu says it is known and offers the way back
    useStore.setState({ settings: { appearance: "system", guideKnownLanguages: ["python"] } as never });
    expect(await headerItems()).toEqual(["head", "Explain this language too", "Rewrite the guide", "Hide the guide"]);
    // hidden in the diff: the way back instead of 숨기기
    useGuide.setState({ showInDiff: false });
    expect(await headerItems()).toEqual(["head", "Explain this language too", "Rewrite the guide", "Show the guide in the diff"]);
    // "해설 안 함": no guide at all for it, yet the way back is in the header's menu (the language by its extension)
    useStore.setState({ settings: { appearance: "system", guideKnownLanguages: ["python"], guideKnownDetail: "off" } as never });
    setGuide(guideState([]));
    expect(await headerItems()).toEqual(["head", "Explain this language too"]);
    useStore.setState({ settings: { appearance: "system" } as never });
    // a missing file, no run: 해설 쓰기; while a run runs (another file's), off with its reason
    setGuide(guideState([], { missing: ["app/sync.py"] }));
    expect(await headerItems()).toEqual(["Write the guide"]);
    setGuide(guideState([], { run: run({ paths: ["app/other.py"] }), missing: ["app/sync.py"] }));
    expect(await headerItems()).toEqual(["Write the guide (off: The guide is being written)"]);
    // being written / failed: the header line says it, the menu has nothing to add
    setGuide(guideState([], { run: run(), missing: ["app/sync.py"] }));
    expect(await headerItems()).toEqual([]);
    // an older engine, or a file the guide does not write: no menu
    setGuide(undefined);
    expect(await headerItems()).toEqual([]);
    setGuide(guideState([]));
    expect(await headerItems()).toEqual([]);
  });

  it("the diff header's ⋯ carries the guide items (its tooltip names the guide), as on the Mac — no menu of their own", async () => {
    const { DiffHeader } = await import("./components/diff/DiffHeader");
    const props = { file, noteCount: 0, absolutePath: "/p/app/sync.py", editorLine: 1, showFullFile: false, onToggleFullFile: () => undefined, sideBySide: false, onToggleSideBySide: () => undefined, collapseUnchanged: false, onToggleCollapseUnchanged: () => undefined, reviewLocked: false, onAccept: () => undefined, onReject: () => undefined };
    let html = renderEl(DiffHeader, props);
    expect(html).not.toContain("Guide header menu");
    expect(html).toMatch(/title="More: Ignore whitespace, Wrap lines, Find in diff, Full file, the guide, Open in Editor" aria-label="More diff options"[^>]*data-testid="Diff header more">⋯/);
    expect(html.indexOf('data-testid="Summarize change"')).toBeLessThan(html.indexOf('data-testid="Diff header more"'));
    setGuide(undefined);
    html = renderEl(DiffHeader, props);
    expect(html).toMatch(/title="More: Ignore whitespace, Wrap lines, Find in diff, Full file, Open in Editor" aria-label="More diff options"/);
  });
});

describe("the guide in the lists (§79.7)", () => {
  const other: ChangedFileState = { ...file, path: "app/util.py", blob: "b2" };
  const withTwo = (over: Partial<GuideState> = {}) => {
    const s = useStore.getState().state;
    const routine = guideFile({ path: "app/util.py", blob: "b2", level: "routine", summary: "Renames a helper." });
    useStore.setState({ state: { ...s, seq: ++seq, changedFiles: [file, other], gate: gate({ pendingCount: 2, guide: guideState([guideFile(), routine], { overview: ["Sync now retries.", "A helper is renamed."], ...over }) }) } as ReviewState });
  };
  /** The Changes header's guide items: label, and its reason when it is off. */
  const listItems = async () => {
    const { useGuideListItems } = await import("./components/guide/GuideViews");
    const Probe = () => createElement("pre", null, JSON.stringify(useGuideListItems().map((it) => (it.kind === "item" ? (it.disabled ? `${it.label} (off: ${it.title})` : it.label) : it.kind))));
    return JSON.parse(renderEl(Probe).replace(/^<pre>|<\/pre>$/g, "").replace(/&quot;/g, '"')) as string[];
  };
  const rowOf = (html: string, testId: string) => {
    const at = html.indexOf(`data-testid="${testId}"`);
    return html.slice(at, html.indexOf("</li>", at));
  };

  it("the sidebar: a mark before a risky file's name with its summary; a routine one keeps the room; the overview's first line above the list", async () => {
    withTwo();
    const { ChangedFiles } = await import("./components/ChangedFiles");
    const html = renderEl(ChangedFiles);
    expect(rowOf(html, "File app/sync.py")).toMatch(/<div class="path"><span class="guide-level red" title="Retries the sync with a fixed delay." aria-label="Risk" role="img">▲<\/span><span class="path-text"><span class="dir">app\/<\/span><span class="name">sync.py</);
    expect(rowOf(html, "File app/util.py")).toMatch(/<div class="path"><span class="guide-level" aria-hidden="true"><\/span><span class="path-text"><span class="dir">app\/<\/span><span class="name">util.py</);
    const overview = html.indexOf('data-testid="Guide overview"');
    expect(overview).toBeGreaterThan(-1);
    expect(overview).toBeLessThan(html.indexOf('data-testid="Changed files"'));
    expect(html).toContain('title="Sync now retries.\nA helper is renamed."><span class="guide-overview-label">Guide</span><span class="guide-overview-text">Sync now retries.</span><span class="faint num">+1</span>');
  });

  it("the Changes header's ⋯ names the guide's items in its tooltip too (§79.7)", async () => {
    withTwo();
    const { ChangedFiles } = await import("./components/ChangedFiles");
    expect(renderEl(ChangedFiles)).toMatch(/title="More: Continue leaving the rest pending, Accept all, Reject all, Finish review, Write or stop the guide" aria-label="More review actions"[^>]*data-testid="Changes header more"/);
  });

  it("no guide this round (an older engine, or none written): no marks, no room kept, no overview", async () => {
    setGuide(undefined);
    const { ChangedFiles } = await import("./components/ChangedFiles");
    let html = renderEl(ChangedFiles);
    expect(html).not.toContain("guide-level");
    expect(html).not.toContain("Guide overview");
    setGuide(guideState([]));
    html = renderEl(ChangedFiles);
    expect(html).not.toContain("guide-level");
  });

  it("the drawer: the same marks before the names, the overview above its list", async () => {
    withTwo();
    const { TerminalReviewFiles } = await import("./components/terminal/TerminalReviewFiles");
    const html = renderEl(TerminalReviewFiles);
    expect(html).toMatch(/data-testid="Review drawer file app\/sync.py">.*?<\/span><span class="guide-level red" title="Retries the sync with a fixed delay." aria-label="Risk" role="img">▲<\/span><span class="path"><span class="path-text"><span class="dir">app\/<\/span><span class="name">sync.py</);
    expect(html.indexOf('data-testid="Guide overview"')).toBeLessThan(html.indexOf('data-testid="Review drawer file list"'));
  });

  it("files without a guide while no run is live: one quiet line under the overview, the sidebar's and the drawer's; 모두 쓰기 off with its reason", async () => {
    // 0.6.8: a review restored after a restart got no automatic guide and nothing on screen said so
    withTwo({ files: [], missing: ["app/sync.py", "app/util.py"] });
    const { ChangedFiles } = await import("./components/ChangedFiles");
    const { TerminalReviewFiles } = await import("./components/terminal/TerminalReviewFiles");
    const why = "Guides are written by themselves only when a turn ends — not for a review restored after a restart, files that came in outside a turn, or with automatic guides off";
    for (const [html, list] of [[renderEl(ChangedFiles), "Changed files"], [renderEl(TerminalReviewFiles), "Review drawer file list"]] as const) {
      const line = html.indexOf('data-testid="Guide unwritten files"');
      expect(line).toBeGreaterThan(html.indexOf('data-testid="Guide overview"'));
      expect(line).toBeLessThan(html.indexOf(`data-testid="${list}"`));
      expect(html).toContain(`<span class="guide-overview-label" title="${why}">2 files without a guide</span><span aria-hidden="true">·</span><button type="button" class="guide-link" title="Write a guide for the files that have none — beside your work, read-only" data-testid="Guide write all unwritten">Write all</button>`);
    }
    // a run is live: nothing (the rows say 해설 쓰는 중…); every file has one: nothing
    withTwo({ files: [], run: run({ paths: ["app/sync.py"] }), missing: ["app/sync.py", "app/util.py"] });
    expect(renderEl(ChangedFiles)).not.toContain("Guide unwritten files");
    withTwo();
    expect(renderEl(ChangedFiles)).not.toContain("Guide unwritten files");
  });

  it("the code browser: a review file offers its guide in the review's diff, or 해설 없음 · 쓰기; another file nothing", async () => {
    withTwo();
    const { GuideBrowserLink } = await import("./components/guide/GuideViews");
    expect(renderEl(GuideBrowserLink, { path: "app/sync.py" })).toBe(
      '<button type="button" class="guide-link guide-browser-link" title="This file is in the review — its guide (what each change does, its risks and syntax notes) is read in the review&#x27;s diff" data-testid="Guide in review diff">See the guide in the review diff</button>',
    );
    expect(renderEl(GuideBrowserLink, { path: "README.md" })).toBe("");
    withTwo({ files: [], missing: ["app/sync.py", "app/util.py"] });
    expect(renderEl(GuideBrowserLink, { path: "app/sync.py" })).toContain('data-testid="Guide write unwritten">Write</button>');
  });

  it("§81.3: opened, the lines sit beside the fold button — a file name of one review file is a link to its first change", async () => {
    withTwo();
    const { GuideOverviewOpen } = await import("./components/guide/GuideViews");
    const html = renderEl(GuideOverviewOpen, { lines: ["sync.py now retries; app/util.py renames a helper.", "Nothing else changed."], onFold: () => undefined });
    expect(html).toContain('<button type="button" class="guide-overview-main open" aria-expanded="true" title="Click to fold"><span class="guide-overview-label">Guide</span></button><div class="guide-overview-lines">');
    expect(html).toContain(
      '<span><button type="button" class="guide-overview-link" title="app/sync.py\nOpens at its first change" data-testid="Guide overview link app/sync.py">sync.py</button> now retries; ' +
        '<button type="button" class="guide-overview-link" title="app/util.py\nOpens at its first change" data-testid="Guide overview link app/util.py">app/util.py</button> renames a helper.</span>' +
        "<span>Nothing else changed.</span>",
    );
  });

  it("the header's ⋯: 해설 쓰기 off with each reason, 해설 멈추기 while a run runs", async () => {
    withTwo({ missing: ["app/sync.py"] });
    expect(await listItems()).toEqual(["Write the guide"]);
    withTwo({ missing: [] });
    expect(await listItems()).toEqual(["Write the guide (off: Every file has a guide)"]);
    withTwo({ missing: ["app/sync.py"], run: run() });
    expect(await listItems()).toEqual(["Write the guide (off: The guide is being written)", "Stop the guide"]);
    setGuide(undefined);
    expect(await listItems()).toEqual(["Write the guide (off: Update ReviewGate to write a guide)"]);
    const s = useStore.getState().state;
    useStore.setState({ state: { ...s, changedFiles: [], gate: gate({ guide: guideState([]) }) } as ReviewState });
    expect(await listItems()).toEqual(["Write the guide (off: There are no files to review)"]);
  });
});

describe("Settings › Review › Guide (§79.7)", () => {
  const section = async (over: Record<string, unknown> = {}) => {
    const { GuideSettingsSection } = await import("./components/settings/GuideSettings");
    return renderEl(GuideSettingsSection, { settings: { appearance: "system", ...over } });
  };

  /** The languages the add list offers. */
  const offered = (html: string) => {
    const list = html.slice(html.indexOf('data-testid="Guide known add"'), html.indexOf("</select>", html.indexOf('data-testid="Guide known add"')));
    return [...list.matchAll(/<option value="([a-z]+)">/g)].map((m) => m[1]);
  };

  it("by default: the automatic guide on, no language known (what they get waits for one), the rows shown", async () => {
    const html = await section();
    expect(html).toContain('<input type="checkbox" data-testid="Guide auto" aria-label="Write a guide after each turn" checked=""/>');
    expect(html).not.toContain("guide-lang-x");
    expect(offered(html)).toHaveLength(33);
    expect(html).toMatch(/<select disabled="" aria-label="For languages I know:" title="Add a language you know first" data-testid="Guide known detail">/);
    expect(html).toContain('<input type="checkbox" data-testid="Guide show in diff setting" aria-label="Show the guide in the diff" checked=""/>');
  });

  it("the languages I know as chips, each with its named ×; the list offers the rest; off and 'no guide' as saved", async () => {
    useGuide.setState({ showInDiff: false });
    const html = await section({ guideAuto: false, guideKnownLanguages: ["python", "go", "klingon"], guideKnownDetail: "off" });
    expect(html).toContain('<input type="checkbox" data-testid="Guide auto" aria-label="Write a guide after each turn"/>');
    expect(html).toContain('<span class="pill gray guide-lang">Python<button type="button" class="guide-lang-x" aria-label="Remove Python" title="Remove Python from the languages you know" data-testid="Guide known remove python">×</button></span><span class="pill gray guide-lang">Go<button');
    expect(html).not.toContain("klingon");
    expect(offered(html)).toHaveLength(31);
    expect(offered(html)).not.toContain("python");
    expect(html).toContain('<option value="off" selected="">No guide</option>');
    expect(html).toMatch(/<select aria-label="For languages I know:" title="What a file in a language you know gets" data-testid="Guide known detail">/);
    expect(html).toContain('<input type="checkbox" data-testid="Guide show in diff setting" aria-label="Show the guide in the diff"/>');
  });

  it("the search finds each row, and each row is where the search jumps", async () => {
    const { SETTINGS_INDEX, searchSettings } = await import("./settingsIndex");
    const ids = ["guideAuto", "guideKnownLanguages", "guideKnownDetail", "guideShowInDiff"];
    expect(SETTINGS_INDEX.filter((e) => e.section === "Guide").map((e) => [e.id, e.tab])).toEqual(ids.map((id) => [id, "review"]));
    expect(searchSettings("languages I know").map((e) => e.id)).toContain("guideKnownLanguages");
    const html = await section();
    for (const id of ids) expect(html).toContain(`data-setting="${id}"`);
  });
});
