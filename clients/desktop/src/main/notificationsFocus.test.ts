// MARK: polish p-lifecycle — PX-15: a window coming to the front closes the notifications it posted (the Action Center
// keeps none the user has already seen in the window).
import { describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (evt: unknown, raw: unknown) => unknown>();
const made: { closed: boolean; shown: boolean; options: Record<string, unknown>; emit: (event: string, ...args: unknown[]) => void }[] = [];
vi.mock("electron", () => {
  class Notification {
    closed = false;
    shown = false;
    private listeners = new Map<string, (...args: unknown[]) => void>();
    static isSupported = () => true;
    constructor(public options: Record<string, unknown> = {}) {
      made.push(this);
    }
    on(event: string, cb: (...args: unknown[]) => void) {
      this.listeners.set(event, cb);
    }
    emit(event: string, ...args: unknown[]) {
      this.listeners.get(event)?.(...args);
    }
    show() {
      this.shown = true;
    }
    close() {
      this.closed = true;
      this.listeners.get("close")?.();
    }
  }
  return {
    app: { setBadgeCount: () => undefined },
    BrowserWindow: { fromWebContents: (wc: { win: unknown }) => wc.win },
    ipcMain: { handle: (channel: string, fn: (evt: unknown, raw: unknown) => unknown) => handlers.set(channel, fn) },
    nativeImage: { createFromBitmap: () => ({}) },
    Notification,
    shell: { openExternal: async () => undefined },
  };
});
vi.mock("./settings.js", () => ({ loadSettings: () => ({ notifications: true }) }));
vi.mock("./log.js", () => ({ logLine: () => undefined }));

function fakeWindow(id: number) {
  const on = new Map<string, () => void>();
  let focused = false;
  const sent: [string, unknown][] = [];
  const win = {
    webContents: { id, send: (channel: string, payload: unknown) => sent.push([channel, payload]) },
    isDestroyed: () => false,
    isFocused: () => focused,
    on: (event: string, cb: () => void) => on.set(event, cb),
    setOverlayIcon: () => undefined,
    flashFrame: () => undefined,
  };
  return { win, sent, focus: () => ((focused = true), on.get("focus")?.()) };
}

describe("notifications of a window in front (PX-15)", () => {
  it("are closed when it gets the focus; another window's stay", async () => {
    const { installNotifications } = await import("./notifications");
    installNotifications({ focusWindow: () => undefined });
    const notify = handlers.get("rg:notify")!;
    const a = fakeWindow(1);
    const b = fakeWindow(2);
    const req = (key: string) => ({ kind: "permission", title: "Permission needed", body: "Bash: npm test", key });
    expect(await notify({ sender: { id: 1, win: a.win } }, req("perm:1"))).toBe(true);
    expect(await notify({ sender: { id: 1, win: a.win } }, req("turn:2"))).toBe(true);
    expect(await notify({ sender: { id: 2, win: b.win } }, req("perm:3"))).toBe(true);
    expect(made.map((n) => n.shown)).toEqual([true, true, true]);
    a.focus();
    expect(made.map((n) => n.closed)).toEqual([true, true, false]);
  });
});

describe("§57.15 a terminal permission's toast", () => {
  it("carries [한 번 허용] [거부]; a button answers in its window without bringing it forward", async () => {
    const { installNotifications } = await import("./notifications");
    const focused: unknown[] = [];
    installNotifications({ focusWindow: (w) => void focused.push(w), systemIdleState: () => "idle" });
    const notify = handlers.get("rg:notify")!;
    const w = fakeWindow(7);
    const target = { chatId: "t1", requestId: "r1" };
    expect(await notify({ sender: { id: 7, win: w.win } }, { kind: "permission", title: "t", body: "b", key: "termperm:t1:r1", target, answers: "allowDeny" })).toBe(true);
    const n = made[made.length - 1]!;
    expect(n.options["actions"]).toEqual([{ type: "button", text: "Allow Once" }, { type: "button", text: "Deny" }]);
    n.emit("action", { actionIndex: 1, selectionIndex: -1 }, 1, -1);
    n.emit("action", { actionIndex: 5, selectionIndex: -1 }, 5, -1); // not a button of its own: nothing
    expect(w.sent).toEqual([["rg:notificationClick", { kind: "permission", target, answer: false }]]);
    expect(focused).toEqual([]);
    n.emit("action", { actionIndex: 0, selectionIndex: -1 }, 0, -1); // unlocked: Allow once goes through
    expect(w.sent.at(-1)).toEqual(["rg:notificationClick", { kind: "permission", target, answer: true }]);
    // Deny only; a plain permission has no buttons.
    await notify({ sender: { id: 7, win: w.win } }, { kind: "permission", title: "t", body: "b", key: "termperm:t1:r2", target: { chatId: "t1", requestId: "r2" }, answers: "deny" });
    expect(made[made.length - 1]!.options["actions"]).toEqual([{ type: "button", text: "Deny" }]);
    await notify({ sender: { id: 7, win: w.win } }, { kind: "permission", title: "t", body: "b", key: "perm:r3", target: { chatId: "c1", requestId: "r3" } });
    expect(made[made.length - 1]!.options["actions"]).toBeUndefined();
  });
});

describe("§57.15 a terminal permission's toast on the lock screen", () => {
  const cases: [string, () => "active" | "idle" | "locked" | "unknown"][] = [
    ["locked", () => "locked"],
    ["unknown", () => "unknown"],
    ["a throw", () => {
      throw new Error("no idle state");
    }],
  ];
  it.each(cases)("%s: drops Allow once (only logged) and lets Deny through", async (_name, systemIdleState) => {
    const { installNotifications } = await import("./notifications");
    installNotifications({ focusWindow: () => undefined, systemIdleState });
    const notify = handlers.get("rg:notify")!;
    const w = fakeWindow(8);
    const target = { chatId: "t1", requestId: `r-${_name}` };
    await notify({ sender: { id: 8, win: w.win } }, { kind: "permission", title: "t", body: "b", key: `termperm:t1:r-${_name}`, target, answers: "allowDeny" });
    const n = made[made.length - 1]!;
    n.emit("action", { actionIndex: 0, selectionIndex: -1 }, 0, -1);
    expect(w.sent).toEqual([]);
    n.emit("action", { actionIndex: 1, selectionIndex: -1 }, 1, -1);
    expect(w.sent).toEqual([["rg:notificationClick", { kind: "permission", target, answer: false }]]);
  });
});
