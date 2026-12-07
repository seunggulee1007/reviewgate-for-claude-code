/**
 * §81.3: the "↳ 쓰는 코드" / "↰ 쓰는 곳" chips say where they open — a "쓰는 코드" chip at its first name's declaration
 * (`FileUse.lines`), a "쓰는 곳" chip at the using file's first use (`usedAt`), a file's first change without them — and a
 * chip of two names or more lists each name at its own line. (react-dom/server; the store loads with the window mocked.)
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, FileUse } from "@reviewgate/engine";

type Store = typeof import("../../store").useStore;
let useStore: Store;
let FileUsesRow: FunctionComponent<{ file: ChangedFileState }>;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: { type: "result", ok: true } }), onEvent: () => () => undefined, platform: "win32" },
  };
  useStore = (await import("../../store")).useStore;
  FileUsesRow = (await import("./ChangeCause")).FileUsesRow;
});

const changed = (path: string, uses?: FileUse[]): ChangedFileState =>
  ({ path, oldPath: null, status: "M", state: "pending", added: 3, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: [], noteCount: 0, origin: "tool", ...(uses ? { uses } : {}) }) as ChangedFileState;

/** FileUsesRow of `file` with `files` as the review's files (a server render reads the store's first snapshot). */
function render(file: ChangedFileState, files: ChangedFileState[]): string {
  const first = useStore.getInitialState();
  Object.assign(first, { state: { ...first.state, changedFiles: files } });
  return renderToStaticMarkup(createElement(FileUsesRow, { file }));
}
const titleOf = (html: string, testId: string) => html.match(new RegExp(`title="([^"]*)"[^>]*data-testid="${testId}"`))?.[1] ?? null;

describe("§81.3 file-use chips", () => {
  it("a 'uses' chip opens at its first name's declaration and says so; Alt+click peeks", () => {
    const controller = changed("api/OrderController.java", [{ path: "svc/OrderService.java", names: ["findPending"], lines: [42] }]);
    const html = render(controller, [controller, changed("svc/OrderService.java")]);
    expect(titleOf(html, "File use svc/OrderService.java")).toBe("svc/OrderService.java — findPending\nOpens at line 42 · Alt+click to peek");
    expect(html).not.toContain("File use names");
  });

  it("two names or more: ▾ lists each at its own line; lines of another length are ignored (the first change)", () => {
    const two = changed("api/A.java", [{ path: "svc/S.java", names: ["findPending", "findAll"], lines: [42, 60] }]);
    const html = render(two, [two, changed("svc/S.java")]);
    expect(html).toContain('data-testid="File use names svc/S.java"');
    expect(html).toContain('aria-label="svc/S.java: each name at its line"');

    const odd = changed("api/A.java", [{ path: "svc/S.java", names: ["findPending", "findAll"], lines: [42] }]);
    const oddHtml = render(odd, [odd, changed("svc/S.java")]);
    expect(titleOf(oddHtml, "File use svc/S.java")).toBe("svc/S.java — findPending, findAll\nOpens at its first change");
    expect(oddHtml).not.toContain("File use names");
  });

  it("a 'used by' chip opens the using file at its first use (usedAt)", () => {
    const service = changed("svc/OrderService.java");
    const controller = changed("api/OrderController.java", [{ path: "svc/OrderService.java", names: ["findPending"], lines: [42], usedAt: [17] }]);
    const html = render(service, [controller, service]);
    expect(html).toContain('data-testid="File used by"');
    expect(titleOf(html, "File use api/OrderController.java")).toBe("api/OrderController.java — findPending\nOpens at line 17 · Alt+click to peek");
  });
});
