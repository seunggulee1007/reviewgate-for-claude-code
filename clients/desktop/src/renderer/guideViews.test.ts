/**
 * MARK: guide — the guide on screen (docs/PROTOCOL.md §79.7) as static markup from the store's state (the engine bridge
 * mocked; the §79 JSON shapes injected): the block rows over their code (unified and split), the risk lines' ▲, "diff에
 * 해설 보이기" off, and the known-language rule applied at once. In English (keys), so the words do not wait for ko.json.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, EngineCommand, FileDiff, GateState, GuideFile, GuideState, ReviewState } from "@reviewgate/engine";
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

describe("the guide in the diff (§79.7)", () => {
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
  });

  /** Server rendering reads zustand's initial state: copy the current ones into it (test-only). */
  const render = async (props: Record<string, unknown> = {}) => {
    Object.assign(useStore.getInitialState(), useStore.getState());
    Object.assign(useGuide.getInitialState(), useGuide.getState());
    const { UnifiedView } = await import("./components/diff/UnifiedView");
    return renderToStaticMarkup(createElement(UnifiedView, { diff, notes: [], composer: null, onOpenComposer: () => undefined, onCloseComposer: () => undefined, onAddNote: () => undefined, onRemoveNote: () => undefined, path: "app/sync.py", ...props } as never));
  };
  const rowsAndLines = (html: string) => [...html.matchAll(/data-testid="Guide row (\d+)"|<div class="line[^"]*" data-id="(\d+)"/g)].map((m) => (m[1] ? `guide ${m[1]}` : m[2]));

  it("puts each block's row above its first shown line — moved above the removed line — with its level, text and chips", async () => {
    const html = await render();
    expect(rowsAndLines(html)).toEqual(["0", "1", "guide 11", "2", "3", "4", "guide 13", "5"]);
    expect(html).toContain('aria-label="Risk" role="img">▲</span><span class="guide-does">Retries three times</span>');
    expect(html).toContain(">Risks 1</span>");
    expect(html).toContain(">Syntax 1</span>");
    expect(html).toMatch(/<button type="button" class="guide-row-main" aria-expanded="false" title="Retries three times\nClick to show the risks and syntax notes"/);
    // a routine block: a faint dot, nothing to open
    expect(html).toContain('<div class="guide-row-main static" title="Logs the result"><span class="guide-level faint" title="Nothing notable" aria-label="Nothing notable" role="img">·</span>');
    // the row's "⋯" has a name; a risk's line has its ▲ with the text as the tooltip
    expect(html).toContain('aria-label="Guide actions"');
    expect(html).toMatch(/<div class="line add guide-risk-line" data-id="3"[^>]*><span class="sr-only">[^<]*<\/span><span class="guide-line-mark" title="No backoff between retries"/);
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
    const s = useStore.getState().state;
    useStore.setState({ state: { ...s, gate: gate({ guide: guideState([guideFile({ guideId: "gd-0000000b" })]) }) } as ReviewState });
    expect(await render()).not.toContain("Guide row");
  });
});
