// §84 on Windows: a row of the folder tree as drawn — the ARIA tree item, the folder's open state and dot, the review's
// M / A / D, "직접 수정" for a file saved in the app, a deleted file, the "N more" row and a folder's retry.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initI18n } from "../i18n";
import type { TreeRow } from "./treeModel";

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { platform: "win32", copyText: async () => undefined },
  };
  initI18n("ko", "win32");
});
afterAll(() => initI18n("en", "darwin"));

/** A row as the tests write it: where it sits among its folder's rows is filled in (2 of 5). */
type RowIn = TreeRow extends infer R ? (R extends TreeRow ? Omit<R, "pos" | "size"> : never) : never;

async function draw(row: RowIn, selected = false): Promise<string> {
  const { TreeRowView } = await import("./FolderTree");
  return renderToStaticMarkup(createElement(TreeRowView, { row: { ...row, pos: 2, size: 5 } as TreeRow, id: "ft-row-0", selected }));
}

describe("folder tree rows", () => {
  it("a folder is a tree item with its level, open state and a dot when it holds changes", async () => {
    const html = await draw({ kind: "dir", key: "src/main", path: "src/main", name: "main", depth: 1, expanded: true, dot: 2, load: null }, true);
    expect(html).toContain('role="treeitem"');
    expect(html).toContain('aria-level="2"');
    expect(html).toContain('aria-setsize="5"');
    expect(html).toContain('aria-posinset="2"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-label="안에 바뀐 파일 2개"');
    expect(html).toContain('title="src/main — 안에 바뀐 파일 2개"');
    expect(html).toContain(">main</span>");
  });

  it("a changed file carries its letter, a file saved in the app reads 직접 수정", async () => {
    const changed = await draw({ kind: "file", key: "a.ts", path: "a.ts", name: "a.ts", depth: 0, mark: { status: "A", savedInApp: false }, deleted: false });
    expect(changed).toContain("ft-mark green");
    expect(changed).toContain('aria-label="추가됨"');
    expect(changed).not.toContain("aria-expanded");
    const mine = await draw({ kind: "file", key: "b.ts", path: "b.ts", name: "b.ts", depth: 0, mark: { status: "M", savedInApp: true }, deleted: false });
    expect(mine).toContain("edited pill gray external");
    expect(mine).toMatch(/aria-label="직접 수정 — /);
  });

  it("a deleted file is struck through and says it is only in the review", async () => {
    const html = await draw({ kind: "file", key: "old.ts", path: "src/old.ts", name: "old.ts", depth: 1, mark: { status: "D", savedInApp: false }, deleted: true });
    expect(html).toContain("deleted");
    expect(html).toContain("src/old.ts — 리뷰에서 삭제된 파일");
    expect(html).toContain("ft-mark red");
  });

  it("a truncated folder's last row points to Go to File with the Windows key", async () => {
    const html = await draw({ kind: "more", key: "more:", path: "", depth: 0, count: 1234 });
    expect(html).toContain("1,234개 더 있어요 — 파일로 이동(Ctrl+P)으로 찾아요");
  });

  it("a folder that failed shows its message and a retry for that folder only", async () => {
    const html = await draw({ kind: "status", key: "status:docs", path: "docs", depth: 1, load: { kind: "failed", message: "이 폴더를 읽지 못했어요: timed out" } });
    expect(html).toContain("이 폴더를 읽지 못했어요: timed out");
    expect(html).toContain("이 폴더를 읽지 못했어요: timed out — 누르면 다시 시도해요");
    expect(html).toContain('data-testid="Tree retry docs"');
    expect(html).toContain("다시 시도");
  });
});

describe("a long folder (§84: 5 000 entries before \"N more\")", () => {
  it("draws only a window of rows — the rest is spacer height — each with its place in the folder", async () => {
    const { FolderTree } = await import("./FolderTree");
    const { useFolderTree } = await import("./treeStore");
    const { useStore } = await import("../store");
    const entries = Array.from({ length: 5000 }, (_, i) => ({ name: `file-${i}.ts`, kind: "file" as const }));
    const tree = { dirs: { "": { entries, truncated: false, total: 5000, treeVersion: 1 } }, expanded: [], status: {}, selected: null };
    // a server render reads a store's initial state (no layout, no effects): the column's state goes there for this render
    const app = useStore.getInitialState();
    const column = useFolderTree.getInitialState();
    const was = { state: app.state, tree: column.tree };
    app.state = { ...app.state, project: { ...(app.state.project ?? {}), root: "/work/acme", name: "acme" } as typeof app.state.project, changedFiles: [] };
    column.tree = tree;
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(FolderTree));
    } finally {
      app.state = was.state;
      column.tree = was.tree;
    }
    const drawn = html.match(/role="treeitem"/g)?.length ?? 0;
    expect(drawn).toBeGreaterThan(20);
    expect(drawn).toBeLessThan(60);
    expect(html).toContain('aria-setsize="5000"');
    expect(html).toContain('aria-posinset="1"');
    expect(html).not.toContain("file-4999.ts");
    expect(html).toMatch(/class="ft-spacer"[^>]*style="height:\d+px"/);
  });
});

describe("Ctrl+Shift+E (§84.6)", () => {
  const key = { key: "E", code: "KeyE", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true };
  it("toggles the column by the physical key — a Korean layout's ㄷ, and while a syllable is composed (229)", async () => {
    const { togglesTree } = await import("./FolderTreeHost");
    expect(togglesTree(key)).toBe(true);
    expect(togglesTree({ ...key, key: "ㄷ" })).toBe(true);
    expect(togglesTree({ ...key, key: "Process", keyCode: 229, isComposing: true } as typeof key)).toBe(true);
  });
  it("not for auto-repeat, a key a field already took, or without Shift / with Alt", async () => {
    const { togglesTree } = await import("./FolderTreeHost");
    expect(togglesTree({ ...key, repeat: true })).toBe(false);
    expect(togglesTree({ ...key, defaultPrevented: true })).toBe(false);
    expect(togglesTree({ ...key, shiftKey: false })).toBe(false);
    expect(togglesTree({ ...key, altKey: true })).toBe(false);
  });
});
