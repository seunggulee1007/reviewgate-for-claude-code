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

async function draw(row: TreeRow, selected = false): Promise<string> {
  const { TreeRowView } = await import("./FolderTree");
  return renderToStaticMarkup(createElement(TreeRowView, { row, id: "ft-row-0", selected }));
}

describe("folder tree rows", () => {
  it("a folder is a tree item with its level, open state and a dot when it holds changes", async () => {
    const html = await draw({ kind: "dir", key: "src/main", path: "src/main", name: "main", depth: 1, expanded: true, dot: 2, load: null }, true);
    expect(html).toContain('role="treeitem"');
    expect(html).toContain('aria-level="2"');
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
