/**
 * §81.5 (client): a terminal chat's turn now has its report, so a file's `why` comes as `reported` there too — and the
 * review panel of a terminal chat (the drawer's DiffPane, components/terminal/TerminalSplit.tsx ReviewPane) shows "Why it
 * changed" with that text, open; nothing there hides it. (react-dom/server; Monaco is not what this tests.)
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangedFileState, ReviewState } from "@reviewgate/engine";

vi.mock("../../monaco", () => ({ monaco: {}, languageFor: () => "plaintext" }));

type Store = typeof import("../../store").useStore;
let useStore: Store;
let DiffPane: FunctionComponent;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true, addEventListener: () => undefined, removeEventListener: () => undefined };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: {} }), notify: async () => true, onEvent: () => () => undefined, platform: "win32" },
  };
  (globalThis as unknown as { localStorage: unknown }).localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  useStore = (await import("../../store")).useStore;
  DiffPane = (await import("./DiffPane")).default;
});

const changed = (more: Partial<ChangedFileState>): ChangedFileState =>
  ({ path: "app/cart.py", oldPath: null, status: "M", state: "pending", added: 3, deleted: 1, isBinary: false, tools: ["Edit"], toolUseIds: [], noteCount: 0, origin: "tool", ...more }) as ChangedFileState;

/** The review panel of a live terminal chat showing `file` (a server render reads the store's first snapshot). */
function drawer(file: ChangedFileState): string {
  const init = useStore.getInitialState();
  Object.assign(init, {
    selectedPath: file.path,
    selectedDiff: null,
    diffLoading: true,
    state: {
      ...init.state,
      project: { path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: null },
      sessions: { list: [{ id: "t1", title: "Terminal", kind: "terminal" }], currentId: "t1", openTabIds: ["t1"] },
      changedFiles: [file],
    } as unknown as ReviewState,
  });
  return renderToStaticMarkup(createElement(DiffPane));
}

describe("Why in a terminal chat's review panel (§81.5)", () => {
  it("a file its hooks recorded shows the turn's report, open", () => {
    const html = drawer(changed({ toolUseIds: ["toolu_1"], why: { text: "취소된 주문의 재고를 되돌려요", source: "reported" } }));
    expect(html).toContain("Why it changed");
    expect(html).toContain("취소된 주문의 재고를 되돌려요");
    expect(html).toMatch(/class="change-cause open"/);
    expect(html).not.toContain("No recorded reason");
  });

  it("no call recorded: the report still shows under 'no recorded cause'", () => {
    const html = drawer(changed({ why: { text: "결제 실패 때 재시도를 한 번 더 해요", source: "reported" } }));
    expect(html).toContain("No recorded cause — ask a side question");
    expect(html).toContain("결제 실패 때 재시도를 한 번 더 해요");
  });
});
