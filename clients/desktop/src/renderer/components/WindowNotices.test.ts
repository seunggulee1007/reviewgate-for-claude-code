/**
 * r2-review-flow M27 (§49.2): the window's information banners — the new CLI, a notification the OS did not show, a new
 * workbench's failed setup — one is its banner; two or more fold into one "알림 N개" chip whose popover holds them
 * (react-dom/server, props only).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement, type FunctionComponent, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initI18n } from "../i18n";
import type { WindowNotice } from "./WindowNotices";

type ChipProps = { count: number; children: ReactNode; initiallyOpen?: boolean };
let Chip: FunctionComponent<ChipProps>;
let noticesOf: (p: { cliVersion: boolean; notifications: boolean; setupReport: boolean; leftChanges?: boolean }) => WindowNotice[];
let folds: (notices: readonly WindowNotice[]) => boolean;

beforeAll(async () => {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: { type: "result", ok: true } }), setSettings: async () => ({}), notify: async () => true, onEvent: () => () => undefined, platform: "darwin" },
  };
  const mod = await import("./WindowNotices");
  Chip = mod.WindowNoticesChip;
  noticesOf = mod.windowNoticesOf;
  folds = mod.foldsWindowNotices;
  initI18n("ko", "darwin");
});
afterAll(() => initI18n("en", "darwin"));

const chip = (props: ChipProps) => renderToStaticMarkup(createElement(Chip, props));

describe("window notices (M27, §49.2)", () => {
  it("lists the banners that stand in the order they are drawn", () => {
    expect(noticesOf({ cliVersion: true, notifications: true, setupReport: true })).toEqual(["cliVersion", "notifications", "setupReport"]);
    expect(noticesOf({ cliVersion: false, notifications: true, setupReport: true })).toEqual(["notifications", "setupReport"]);
    expect(noticesOf({ cliVersion: false, notifications: false, setupReport: false })).toEqual([]);
    // §82.4 item 6: changes a task start left on this branch — 되돌리기, last
    expect(noticesOf({ cliVersion: true, notifications: false, setupReport: false, leftChanges: true })).toEqual(["cliVersion", "leftChanges"]);
  });

  it("one notice stays its banner; two or more fold into the chip", () => {
    expect(folds([])).toBe(false);
    expect(folds(["cliVersion"])).toBe(false);
    expect(folds(["cliVersion", "setupReport"])).toBe(true);
    expect(folds(["cliVersion", "notifications", "setupReport"])).toBe(true);
  });

  it("the folded row says how many, what a click shows, and keeps the banners out of the way until it is opened", () => {
    const html = chip({ count: 2, children: createElement("div", { className: "banner orange" }, "새 CLI 2.1.308") });
    expect(html).toContain("알림 2개");
    const button = /<button[^>]*data-testid="Window notices chip"[^>]*>/.exec(html)?.[0];
    expect(button).toContain('title="이 창의 알림 — CLI 버전, 알림 설정, 워크벤치 준비, 이 브랜치에 두고 간 변경 — 클릭해서 보기"'); // what the popover holds
    expect(button).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="Window notices popover"');
    expect(html).not.toContain("새 CLI 2.1.308");
  });

  it("opened, its popover holds the banners as they are, named for VoiceOver", () => {
    const html = chip({ count: 3, initiallyOpen: true, children: createElement("div", { className: "banner orange" }, "새 CLI 2.1.308") });
    expect(/<button[^>]*data-testid="Window notices chip"[^>]*>/.exec(html)?.[0]).toContain('aria-expanded="true"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="알림 3개"');
    expect(html).toContain("새 CLI 2.1.308");
  });
});

// MARK: task-changes — §82.4 item 6: the notice for changes a task start left on the checked-out branch.
describe("changes left on this branch (§82)", () => {
  it("says so with 되돌리기 (the tooltip: when and the files), and nothing without an entry", async () => {
    const { useStore } = await import("../store");
    const { LeftChangesNotice, leftChangesOf } = await import("./LeftChangesNotice");
    const init = useStore.getInitialState();
    const entry = { stash: "0123456789abcdef0123456789abcdef01234567", branch: "main", at: null, paths: ["src/a.ts", "notes.md"] };
    expect(leftChangesOf(undefined)).toBeNull();
    expect(leftChangesOf([entry])).toBe(entry);
    expect(renderToStaticMarkup(createElement(LeftChangesNotice))).toBe("");
    Object.assign(init, { state: { ...init.state, branches: { ...init.state.branches, leftChanges: [entry] } } });
    const html = renderToStaticMarkup(createElement(LeftChangesNotice));
    expect(html).toContain("이 브랜치에 두고 간 변경이 있어요");
    expect(html).toMatch(/<button[^>]*title="두고 간 변경을 이 브랜치에 되돌려요\nsrc\/a.ts\nnotes.md"[^>]*data-testid="Left changes restore">되돌리기</);
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Left changes discard");
  });

  it("0.6.1: changes left on a branch that is gone show when this branch has none — 되돌리기 and 버리기 (asked first)", async () => {
    const { useStore } = await import("../store");
    const { LeftChangesNotice, leftChangesOf } = await import("./LeftChangesNotice");
    const init = useStore.getInitialState();
    const own = { stash: "0123456789abcdef0123456789abcdef01234567", branch: "main", at: null, paths: ["src/a.ts"] };
    const gone = { stash: "89abcdef0123456789abcdef0123456789abcdef", branch: "feature/acme-3", at: null, paths: ["b.txt"], orphaned: true as const };
    expect(leftChangesOf([own, gone])).toBe(own);
    expect(leftChangesOf([gone])).toBe(gone);
    Object.assign(init, { state: { ...init.state, branches: { ...init.state.branches, leftChanges: [gone] } } });
    const html = renderToStaticMarkup(createElement(LeftChangesNotice));
    expect(html).toContain("feature/acme-3에 두고 간 변경이 있어요 — 그 브랜치는 이제 없어요");
    expect(html).toMatch(/data-testid="Left changes restore">되돌리기</);
    expect(html).toMatch(/<button[^>]*title="지워요 — 되돌릴 수 없어요"[^>]*data-testid="Left changes discard">버리기</);
  });

  it("0.6.1: changes left on a detached HEAD say the commit — never that a branch is gone", async () => {
    const { useStore } = await import("../store");
    const { LeftChangesNotice } = await import("./LeftChangesNotice");
    const init = useStore.getInitialState();
    const at = { stash: "89abcdef0123456789abcdef0123456789abcdef", branch: "a1b2c3d", at: null, paths: ["b.txt"], orphaned: true as const, detached: true as const };
    Object.assign(init, { state: { ...init.state, branches: { ...init.state.branches, leftChanges: [at] } } });
    const html = renderToStaticMarkup(createElement(LeftChangesNotice));
    expect(html).toContain("커밋 a1b2c3d에 두고 간 변경이 있어요");
    expect(html).not.toContain("그 브랜치는 이제 없어요");
    expect(html).toMatch(/data-testid="Left changes discard">버리기</);
  });

  it("0.6.1: while one runs, the buttons say which — putting them back, or discarding them", async () => {
    const { runningText } = await import("./LeftChangesNotice");
    expect(runningText("restore")).toBe("되돌리는 중…");
    expect(runningText("drop")).toBe("버리는 중…");
    expect(runningText(null)).toBeNull();
  });
});
