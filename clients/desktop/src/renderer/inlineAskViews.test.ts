/**
 * MARK: guide — ask at the code on screen (docs/PROTOCOL.md §80) as static markup from the store's state (the engine bridge
 * mocked): the answer cards under their line, their hunk's header or the file's header (oldest first; an earlier version
 * folded; × hidden; a thread not asked inline: no card), the composer under its spot, the ways to open it, and the field's
 * keys. In English (keys), so the words do not wait for ko.json.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, EngineCommand, FileDiff, GateState, GuideFile, GuideState, ReviewState, SideThread } from "@reviewgate/engine";
import { useGuide } from "./guideStore";
import { useInlineAsk, type AskSpot } from "./inlineAsk";

vi.mock("./components/chat/Markdown", () => ({ Markdown: ({ text }: { text: string }) => createElement("div", { className: "markdown" }, text) }));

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

const path = "app/sync.py";

const guideFile = (): GuideFile => ({
  path,
  blob: "b1",
  language: "python",
  level: "risk",
  summary: "Retries the sync with a fixed delay.",
  blockCount: 2,
  riskCount: 1,
  syntaxCount: 0,
  guideId: "gd-0000000a",
  blocks: [
    { start: 11, end: 11, level: "risk", does: "Retries three times", risks: [{ line: 11, text: "No backoff between retries" }] },
    { start: 13, end: 13, level: "routine", does: "Logs the result" },
  ],
});
const guideState = (files: GuideFile[]): GuideState => ({ run: null, queued: [], missing: [], overview: [], order: [], files: files.map(({ blocks: _b, ...head }) => head) });

const diff: FileDiff = {
  oldPath: path,
  newPath: path,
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

const file: ChangedFileState = { path, oldPath: null, status: "M", added: 2, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool", blob: "b1" } as ChangedFileState;

const gate = (p: Partial<GateState> = {}): GateState =>
  ({ phase: "reviewing", canSend: true, canRequestChanges: false, blockedReason: null, collectError: null, pendingCount: 1, changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: "A", turnEndTree: "B1", reviewEndTree: "B1", lastReviewSummary: null, changedOutside: [], ignoredTouched: [], filteredByPattern: [], restored: false, reviewSummary: { files: 1, added: 2, deleted: 1 }, externalPendingCount: 0, ...p }) as GateState;

let minute = 0;
const thread = (id: string, anchor: SideThread["anchor"], over: Partial<SideThread> = {}): SideThread => {
  const at = `2026-01-01T00:${String(++minute).padStart(2, "0")}:00Z`;
  return {
    id,
    mainSessionId: "s1",
    anchor,
    createdAt: at,
    updatedAt: at,
    title: `Question ${id}`,
    messages: [
      { role: "user", text: `Question ${id}\n\nbody`, at },
      { role: "assistant", text: `Answer ${id}`, at },
    ],
    status: "idle",
    error: null,
    sessionId: null,
    fork: null,
    costUSD: 0,
    ...over,
  };
};

let seq = 9000;
let useStore: UseStore;

const setThreads = (threads: SideThread[], live: Record<string, { text: string }> = {}) =>
  useStore.setState({ side: { mainSessionId: "s1", threads: Object.fromEntries(threads.map((th) => [th.id, th])), live: Object.fromEntries(Object.entries(live).map(([k, v]) => [k, { ...v, toolCalls: [] }])) } });

beforeEach(async () => {
  useStore = await loadStore();
  const s = useStore.getState().state;
  useStore.setState({
    settings: { appearance: "system", budgetMaxFiles: 10, budgetMaxLines: 400 } as never,
    selectedPath: path,
    selectedDiff: { ...diff, truncated: false },
    diffLoading: false,
    diffSince: "review",
    state: { ...s, seq: ++seq, changedFiles: [file], reviewNotes: [], gate: gate({ guide: guideState([guideFile()]) }), project: { path: "/p", root: "/p", name: "p", branch: "main", remoteURL: null } } as ReviewState,
  });
  useGuide.setState({ files: { [path]: guideFile() }, showInDiff: true, hiddenCards: {} });
  useInlineAsk.setState({ spot: null });
  setThreads([]);
});

/** Server rendering reads zustand's initial state: copy the current ones into it (test-only). */
const renderEl = (component: unknown, props: Record<string, unknown> = {}) => {
  Object.assign(useStore.getInitialState(), useStore.getState());
  Object.assign(useGuide.getInitialState(), useGuide.getState());
  Object.assign(useInlineAsk.getInitialState(), useInlineAsk.getState());
  return renderToStaticMarkup(createElement(component as FunctionComponent, props as never));
};

const renderView = async (props: Record<string, unknown> = {}) => {
  const { UnifiedView } = await import("./components/diff/UnifiedView");
  return renderEl(UnifiedView, { diff, notes: [], composer: null, onOpenComposer: () => undefined, onCloseComposer: () => undefined, onAddNote: () => undefined, onRemoveNote: () => undefined, path, ...props });
};

/** The rows in order: line ids, guide rows, cards, the composer. */
const order = (html: string) =>
  [...html.matchAll(/data-testid="Guide row (\d+)"|<div class="line[^"]*" data-id="(\d+)"|data-testid="Inline card (t-[\w-]+)"|data-testid="(Inline ask)"/g)].map((m) =>
    m[1] ? `guide ${m[1]}` : m[2] ? m[2] : m[3] ? `card ${m[3]}` : "composer",
  );

/** One card's markup. */
const cardOf = (html: string, id: string) => {
  const own = html.indexOf(`data-testid="Inline card ${id}"`);
  const next = html.indexOf('data-testid="Inline card t-', own + 10);
  return html.slice(html.lastIndexOf('<div class="inline-card', own), next < 0 ? undefined : html.lastIndexOf('<div class="inline-card', next));
};

describe("the answer cards (§80.2)", () => {
  it("sit under their line, their hunk's header or the file's header — oldest first; other threads have none", async () => {
    setThreads([
      thread("t-line", { path, line: 11, side: "new", inline: true, blob: "b1" }),
      thread("t-file", { path, inline: true, blob: "b1" }),
      thread("t-hunk", { path, hunkId: 0, inline: true, blob: "b1" }),
      thread("t-line2", { path, line: 11, side: "new", inline: true }),
      thread("t-panel", { path, line: 12, side: "new" }), // asked in the side panel: no card
      thread("t-other", { path: "app/other.py", line: 11, side: "new", inline: true }),
      thread("t-tool", { path, line: 12, side: "new", inline: true, entryId: "e1" }),
    ]);
    const html = await renderView();
    expect(order(html)).toEqual(["card t-file", "0", "card t-hunk", "1", "guide 11", "2", "3", "card t-line", "card t-line2", "4", "guide 13", "5"]);
  });

  it("a card: the question on one line, the answer, its actions with names and tooltips", async () => {
    setThreads([thread("t-line", { path, line: 11, side: "new", inline: true, blob: "b1" })]);
    const card = cardOf(await renderView(), "t-line");
    expect(card).toContain('class="inline-card"');
    expect(card).toContain('role="group" aria-label="Answer: Question t-line"');
    expect(card).toMatch(/<button type="button" class="inline-card-title" aria-expanded="true" title="Question t-line\nClick to fold" data-testid="Inline card fold">/);
    expect(card).toContain('<div class="markdown">Answer t-line</div>');
    expect(card).not.toContain("Inline card stop");
    expect(card).toContain('title="Ask a follow-up in this card" data-testid="Inline card more">Ask more</button>');
    expect(card).toContain('title="Opens this thread in the side question panel" data-testid="Inline card open">Open in panel</button>');
    expect(card).toContain('title="Hides this card from the diff — the thread stays in the side question panel" aria-label="Hide" data-testid="Inline card hide">×</button>');
  });

  it("while it answers: the streamed text (or Thinking…), a stop, and 'Ask more' waits with its reason; a failure says so", async () => {
    const running = (id: string) => thread(id, { path, line: 11, side: "new", inline: true, blob: "b1" }, { status: "running", messages: [{ role: "user", text: `Question ${id}`, at: "2026-01-01T00:00:00Z" }] });
    setThreads([running("t-a"), running("t-b"), thread("t-err", { path, line: 13, side: "new", inline: true, blob: "b1" }, { status: "error", error: "side_failed: the CLI exited" })], { "t-a": { text: "Partial **answer**" } });
    const html = await renderView();
    const a = cardOf(html, "t-a");
    expect(a).toContain('<div class="markdown">Partial **answer**</div>');
    expect(a).toContain('title="Stop answering" aria-label="Stop" data-testid="Inline card stop">■</button>');
    expect(a).toMatch(/<button type="button" class="plain small" disabled="" title="Wait for the answer first." data-testid="Inline card more">/);
    expect(cardOf(html, "t-b")).toContain("Thinking…");
    const err = cardOf(html, "t-err");
    expect(err).toContain("The side question failed");
    expect(err).toContain("side_failed: the CLI exited");
  });

  it("about an earlier version: folded, says so — under the file header when it named a hunk; × hides a card", async () => {
    setThreads([
      thread("t-old", { path, line: 11, side: "new", inline: true, blob: "b0" }),
      thread("t-oldhunk", { path, hunkId: 0, inline: true, blob: "b0" }),
      thread("t-gone", { path, line: 13, side: "new", inline: true, blob: "b1" }),
    ]);
    useGuide.setState({ hiddenCards: { "t-gone": true } });
    const html = await renderView();
    expect(order(html)).toEqual(["card t-oldhunk", "0", "1", "guide 11", "2", "3", "card t-old", "4", "guide 13", "5"]);
    const old = cardOf(html, "t-old");
    expect(old).toContain('class="inline-card folded earlier"');
    expect(old).toContain('aria-expanded="false"');
    expect(old).toContain('<span class="inline-card-a">— Answer t-old</span>');
    expect(old).toContain('title="The file changed since — the answer may not match the code you see">Asked about an earlier version</span>');
    expect(old).not.toContain("Inline card body");
  });

  it("nothing disappears: a folded generated file opens for a hunk's card; a hunk drawn without its header row sends its cards to the file header", async () => {
    setThreads([thread("t-hunk", { path, hunkId: 0, inline: true, blob: "b1" })]);
    const generated = await renderView({ generated: "lockfile" });
    expect(generated).not.toContain('data-testid="Generated fold"');
    expect(order(generated).slice(0, 2)).toEqual(["0", "card t-hunk"]);
    expect(generated).toContain('data-testid="Ask here hunk 0"');
    const headless: FileDiff = { ...diff, hunks: [{ ...diff.hunks[0]!, lines: diff.hunks[0]!.lines.slice(1) }] };
    const html = await renderView({ diff: headless });
    expect(order(html).slice(0, 2)).toEqual(["card t-hunk", "1"]);
    expect(html).not.toContain("Ask here hunk");
  });

  it("in another range (§34.1): an old-side line's card and a hunk's go under the file header", async () => {
    setThreads([thread("t-oldside", { path, line: 11, side: "old", inline: true, blob: "b1" }), thread("t-hunk", { path, hunkId: 0, inline: true, blob: "b1" }), thread("t-new", { path, line: 11, side: "new", inline: true, blob: "b1" })]);
    const html = await renderView({ wholeReview: false });
    expect(order(html)).toEqual(["card t-oldside", "card t-hunk", "0", "1", "guide 11", "2", "3", "card t-new", "4", "guide 13", "5"]);
  });
});

describe("the composer (§80.1)", () => {
  it("opens right under a line: the four chips, the field (Enter sends, Shift+Enter a new line), Close — each named", async () => {
    useInlineAsk.setState({ spot: { kind: "line", path, side: "new", line: 12, lineText: "    else: pass" } });
    const html = await renderView();
    expect(order(html)).toEqual(["0", "1", "guide 11", "2", "3", "4", "composer", "guide 13", "5"]);
    expect(html).toContain('role="group" aria-label="Ask here: sync.py:12" data-testid="Inline ask"');
    const chips = [...html.matchAll(/data-testid="Inline ask (does|why|risky|syntax)">([^<]+)</g)].map((m) => `${m[1]}: ${m[2]}`);
    expect(chips).toEqual(["does: What does this do?", "why: Why this change?", "risky: Anything risky?", "syntax: Explain the syntax"]);
    expect(html).toContain('title="Ask it now — the answer opens here"');
    expect(html).toMatch(/<textarea autofocus="" rows="1" placeholder="Ask about sync.py:12… \(Enter sends, Shift\+Enter a new line\)" aria-label="Your question about sync.py:12" data-testid="Inline ask field"/);
    expect(html).toMatch(/<button type="button" class="primary small" disabled="" title="Type a question first" data-testid="Inline ask send">Ask<\/button>/);
    expect(html).toContain('title="Close (Esc)" aria-label="Close" data-testid="Inline ask close">×</button>');
  });

  it("under a hunk's header, under a guide row, and names a selection's lines; another file's composer is not drawn", async () => {
    useInlineAsk.setState({ spot: { kind: "hunk", path, hunkId: 0 } });
    expect(order(await renderView())).toEqual(["0", "composer", "1", "guide 11", "2", "3", "4", "guide 13", "5"]);
    useInlineAsk.setState({ spot: { kind: "block", path, start: 11, end: 11 } });
    expect(order(await renderView())).toEqual(["0", "1", "guide 11", "composer", "2", "3", "4", "guide 13", "5"]);
    useInlineAsk.setState({ spot: { kind: "line", path, side: "new", line: 11, last: 13, code: "a\nb" } });
    const html = await renderView();
    expect(order(html)).toEqual(["0", "1", "guide 11", "2", "3", "composer", "4", "guide 13", "5"]);
    expect(html).toContain('aria-label="Ask here: sync.py:11–13"');
    useInlineAsk.setState({ spot: { kind: "line", path: "app/other.py", side: "new", line: 11 } });
    expect(await renderView()).not.toContain("Inline ask");
  });

  it("the field's keys: Enter sends, Shift+Enter and the IME's Enter do not, Esc closes — both kept from the window", async () => {
    const { fieldKeys } = await import("./components/guide/InlineAsk");
    const calls: string[] = [];
    const onKey = fieldKeys(() => calls.push("send"), () => calls.push("close"));
    const key = (k: string, over: Record<string, unknown> = {}) => {
      const e = { key: k, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, preventDefault: () => calls.push("prevent"), stopPropagation: () => calls.push("stop"), ...over };
      onKey(e);
    };
    key("Enter");
    expect(calls.splice(0)).toEqual(["prevent", "stop", "send"]);
    key("Enter", { shiftKey: true });
    key("Enter", { nativeEvent: { isComposing: true } });
    key("Enter", { keyCode: 229 });
    key("a");
    expect(calls.splice(0)).toEqual([]);
    key("Escape");
    expect(calls.splice(0)).toEqual(["prevent", "stop", "close"]);
  });

  it("Esc on a chip or a button of the composer closes it — kept from the terminal drawer around it and the window", async () => {
    const { groupEscape } = await import("./components/guide/InlineAsk");
    const calls: string[] = [];
    const onKey = groupEscape(() => calls.push("close"));
    const key = (k: string, over: Record<string, unknown> = {}) => onKey({ key: k, preventDefault: () => calls.push("prevent"), stopPropagation: () => calls.push("stop"), ...over });
    key("Escape");
    expect(calls.splice(0)).toEqual(["prevent", "stop", "close"]);
    key("Escape", { nativeEvent: { isComposing: true } });
    key("Enter");
    key("Tab");
    expect(calls).toEqual([]);
  });
});

describe("the ways to ask here (§80.1)", () => {
  type Probe = ReturnType<typeof import("./components/guide/useInlineDiff").useInlineDiff>;
  const probe = async (wholeReview = true): Promise<Probe> => {
    const { useInlineDiff } = await import("./components/guide/useInlineDiff");
    let got: Probe | null = null;
    const Probe = () => {
      got = useInlineDiff({ path, diff, wholeReview });
      return null;
    };
    renderEl(Probe);
    return got!;
  };
  const lines = diff.hunks[0]!.lines;

  it("a line's menu opens the composer at the line (its side); a hunk header's button at the hunk; a guide row's ⋯ at its block", async () => {
    const p = await probe();
    const [item] = p.lineItems(lines[3]!, "");
    expect(item).toMatchObject({ label: "Ask here", title: "Ask about this line — the answer opens right below", testId: "Ask here" });
    item!.onClick();
    expect(useInlineAsk.getState().spot).toEqual({ kind: "line", path, side: "new", line: 11, lineText: "    for _ in range(3): run()" });
    p.lineItems(lines[2]!, "")[0]!.onClick();
    expect(useInlineAsk.getState().spot).toMatchObject({ kind: "line", side: "old", line: 11 });
    expect(p.lineItems(lines[0]!, "")).toEqual([]); // a hunk header: its own button
    const head = renderToStaticMarkup(createElement("div", null, p.hunkButton!(diff.hunks[0]!)));
    expect(head).toContain('title="Ask about this part — the answer opens right below" aria-label="Ask here" data-testid="Ask here hunk 0"');
    expect(head).toContain('<span class="side-ask-label">Ask here</span>');
    const block = guideFile().blocks[0]!;
    const [ask] = p.guide.askItems!(block);
    expect(ask).toMatchObject({ kind: "item", label: "Ask here", title: "Ask about this part — the answer opens right below", testId: "Guide ask 11" });
    if (ask?.kind === "item") ask.onClick?.({} as never);
    expect(useInlineAsk.getState().spot).toEqual<AskSpot>({ kind: "block", path, start: 11, end: 11, code: "    for _ in range(3): run()" });
  });

  it("another range (§34.1): new-side lines only, no hunk button", async () => {
    const p = await probe(false);
    expect(p.lineItems(lines[2]!, "")).toEqual([]);
    expect(p.lineItems(lines[3]!, "")).toHaveLength(1);
    expect(p.hunkButton).toBeUndefined();
  });

  /** A selection from the row `start` to the row `end` (rows: `{dataset}`), with its text (the DOM's shapes, test-only). */
  const row = (side: string, line: string) => ({ dataset: { side, line } });
  const node = (r: unknown) => ({ nodeType: 1, closest: (q: string) => (q.includes(".line") ? r : null) });
  const both = "    for _ in range(3): run()\n    else: pass";
  const select = (start: unknown, end: unknown, text = both) => {
    (globalThis as unknown as { Node: unknown }).Node = { ELEMENT_NODE: 1 };
    const anchorNode = node(start);
    (window as unknown as { getSelection: unknown }).getSelection = () => ({ isCollapsed: false, rangeCount: 1, anchorNode, toString: () => text, getRangeAt: () => ({ startContainer: anchorNode, endContainer: node(end) }) });
  };
  const unselect = () => {
    delete (globalThis as unknown as { Node?: unknown }).Node;
    delete (window as unknown as { getSelection?: unknown }).getSelection;
  };

  it("a selection asks at its first line, through its last on that side, with its text", async () => {
    const { selectionSpot } = await import("./inlineAsk");
    try {
      select(row("new", "11"), row("new", "12"));
      expect(selectionSpot(path, true)).toEqual({ kind: "line", path, side: "new", line: 11, last: 12, code: both });
      select(row("old", "11"), row("new", "12"), "run()");
      expect(selectionSpot(path, true)).toEqual({ kind: "line", path, side: "old", line: 11, code: "run()" });
      expect(selectionSpot(path, false)).toBeNull(); // §34.1
      select(null, null);
      expect(selectionSpot(path, true)).toBeNull();
    } finally {
      unselect();
    }
  });

  it("with a selection the line's item asks about the selected lines and shows the key that does the same", async () => {
    try {
      select(row("new", "11"), row("new", "12"));
      const p = await probe();
      const [item] = p.lineItems(lines[4]!, both);
      expect(item).toMatchObject({ title: "Ask about the selected lines — the answer opens under the first one", keys: "Ctrl+Alt+/" });
      item!.onClick();
      expect(useInlineAsk.getState().spot).toEqual({ kind: "line", path, side: "new", line: 11, last: 12, code: both });
    } finally {
      unselect();
    }
  });

  it("Ctrl+Alt+/ opens it at the selection when the focus is in the review diff — else the side panel asks, as before", async () => {
    const { reviewSelectionSpot } = await import("./shortcuts");
    const { useIgnoreWhitespace } = await import("./reviewLeftovers");
    const doc = document as unknown as { activeElement: unknown };
    const diffEl = { contains: () => true };
    const focusIn = (where: string | null) => {
      doc.activeElement = { closest: (q: string) => (where !== null && q === where ? diffEl : null) };
    };
    try {
      select(row("new", "11"), row("new", "12"));
      focusIn('[data-testid="Diff pane"] .unified');
      expect(reviewSelectionSpot()).toEqual({ kind: "line", path, side: "new", line: 11, last: 12, code: both });
      focusIn(null); // the focus elsewhere (the chat, a history diff)
      expect(reviewSelectionSpot()).toBeNull();
      focusIn('[data-testid="Diff pane"] .unified');
      useIgnoreWhitespace.setState({ ignore: true });
      expect(reviewSelectionSpot()).toBeNull();
      useIgnoreWhitespace.setState({ ignore: false });
      diffEl.contains = () => false; // the selection is not in that diff
      expect(reviewSelectionSpot()).toBeNull();
    } finally {
      unselect();
      doc.activeElement = undefined;
    }
  });
});

describe("§77 answers at the code (§80.2)", () => {
  let sent: EngineCommand[] = [];
  /** The bridge answers `side_ask` with a running thread about the anchor (or refuses with `refuse`). */
  const bridge = (refuse?: string) => {
    sent = [];
    (window as unknown as { rg: { requestDetailed: unknown } }).rg.requestDetailed = async (c: EngineCommand) => {
      sent.push(c);
      if (refuse) return { ok: false, error: refuse, code: refuse };
      return { ok: true, reply: { type: "side_thread", thread: thread("t-new", c.type === "side_ask" ? (c.anchor ?? null) : null, { status: "running" }) } };
    };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("문법 설명 on a hunk and 변경 요약 ask inline with the file's blob; the side panel stays closed; the card shows", async () => {
    const { askAtCode } = await import("./components/guide/InlineAsk");
    const { askSummary } = await import("./components/diff/DiffHeader");
    const { summaryQuestion, syntaxQuestion } = await import("./explainQuestions");
    useStore.setState({ sidePanelOpen: false });
    bridge();
    await askAtCode({ path, hunkId: 0 }, syntaxQuestion(path, null, null));
    expect(sent).toEqual([{ type: "side_ask", question: syntaxQuestion(path, null, null), anchor: { path, hunkId: 0, inline: true, blob: "b1" } }]);
    bridge();
    askSummary(path, true);
    await settle();
    expect(sent).toEqual([{ type: "side_ask", question: summaryQuestion(path), anchor: { path, inline: true, blob: "b1" } }]);
    expect(useStore.getState().sidePanelOpen).toBe(false);
    expect(order(await renderView())[0]).toBe("card t-new");
  });

  it("where the view shows no cards (full file, whitespace ignored) 변경 요약 opens the side panel as before — still asked inline", async () => {
    const { askSummary } = await import("./components/diff/DiffHeader");
    useStore.setState({ sidePanelOpen: false });
    bridge();
    askSummary(path, false);
    await settle();
    expect(useStore.getState().sidePanelOpen).toBe(true);
    expect(sent.at(-1)).toMatchObject({ type: "side_ask", anchor: { path, inline: true, blob: "b1" } });
  });

  it("a refusal is a toast (there is no composer to hold it)", async () => {
    const { askAtCode } = await import("./components/guide/InlineAsk");
    const { useToast } = await import("./toast");
    bridge("side_limit");
    await askAtCode({ path, line: 11, side: "new" }, "Q");
    expect(useToast.getState().text).toEqual(expect.any(String));
    expect(useToast.getState().text).not.toBe("");
    useToast.getState().hide();
  });

  it("the tooltips say where the answer opens", async () => {
    const html = await renderView();
    expect(html).toContain('title="Ask Claude to explain the syntax here and how it works — the answer opens under the code; the main conversation is not affected" data-testid="Explain hunk 0"');
    const { DiffHeader } = await import("./components/diff/DiffHeader");
    const header = (cardsShown: boolean) =>
      renderEl(DiffHeader, { file, noteCount: 0, absolutePath: "/p/app/sync.py", editorLine: 11, showFullFile: !cardsShown, onToggleFullFile: () => undefined, sideBySide: false, onToggleSideBySide: () => undefined, collapseUnchanged: false, onToggleCollapseUnchanged: () => undefined, reviewLocked: false, onAccept: () => undefined, onReject: () => undefined, cardsShown });
    expect(header(true)).toContain('title="Ask Claude what changed in this file and why — the answer opens above the diff; the main conversation is not affected" data-testid="Summarize change"');
    expect(header(false)).toContain('title="Ask Claude in a side question what changed in this file and why — the main conversation is not affected" data-testid="Summarize change"');
  });
});
