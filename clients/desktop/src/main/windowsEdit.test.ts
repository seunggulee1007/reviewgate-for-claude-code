// §83.7 — the real close and quit paths of src/main/windows.ts with a window whose file editor holds unsaved text.
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Win = EventEmitter & { webContents: EventEmitter & { id: number; sent: unknown[][] }; destroyed: boolean; hidden: boolean; close(): void };
const electron = vi.hoisted(() => ({ ipc: new Map<string, (...a: unknown[]) => unknown>(), wins: [] as unknown[], boxes: [] as { message: string }[], answer: 0, quits: 0 }));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  let ids = 0;
  class BrowserWindow extends EventEmitter {
    static getFocusedWindow = () => null;
    destroyed = false;
    hidden = false;
    webContents = Object.assign(new EventEmitter(), { id: ++ids, sent: [] as unknown[][], isDestroyed: () => this.destroyed, send: (...a: unknown[]) => void this.webContents.sent.push(a), replaceMisspelling: () => undefined });
    constructor() {
      super();
      electron.wins.push(this);
    }
    isDestroyed = () => this.destroyed;
    isMinimized = () => false;
    isMaximized = () => false;
    isFullScreen = () => false;
    getBounds = () => ({ x: 0, y: 0, width: 1000, height: 637 });
    getNormalBounds = this.getBounds;
    show = () => undefined;
    focus = () => undefined;
    setMenuBarVisibility = () => undefined;
    setTitle = () => undefined;
    loadFile = async () => undefined;
    hide = () => void (this.hidden = true);
    close = () => void this.emit("close", { preventDefault: () => undefined });
    destroy = () => {
      this.destroyed = true;
      this.emit("closed");
    };
  }
  return {
    app: { quit: () => void (electron.quits += 1), getPath: () => "/tmp/acme", getVersion: () => "0.0.0", getLocale: () => "en", isPackaged: false },
    BrowserWindow,
    clipboard: {},
    dialog: { showMessageBox: async (...a: unknown[]) => (electron.boxes.push(a.at(-1) as { message: string }), { response: electron.answer, checkboxChecked: false }) },
    ipcMain: { on: (c: string, f: (...a: unknown[]) => unknown) => void electron.ipc.set(c, f), handle: () => undefined },
    Menu: {},
    nativeTheme: { shouldUseDarkColors: true },
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };
});
vi.mock("@reviewgate/engine", async (real) => ({
  ...(await real<object>()),
  createPlatform: () => ({}),
  ReviewEngine: class {
    state = { gate: { phase: "idle" }, session: { open: false }, project: null, changedFiles: [], sessions: { list: [], openTabIds: [] } };
    on = () => () => undefined;
    handle = async () => undefined;
    dispose = async () => undefined;
  },
}));
vi.mock("../shared/closeGuard.js", async (real) => ({ ...(await real<object>()), windowQuitState: () => ({}), closePrompt: () => null, quitPrompt: () => null }));
vi.mock("./settings.js", () => ({ loadSettings: () => ({}), saveSettings: () => undefined, engineSettings: () => ({}), addRecentProject: () => undefined, setCachedCapabilities: () => undefined }));
vi.mock("./log.js", () => ({ logLine: () => undefined, logDir: () => "/tmp/acme" }));
vi.mock("./pty/nodePty.js", () => ({ ptyAvailable: () => false }));
vi.mock("./pty/ptyWindow.js", () => ({ createWindowPtyHub: () => ({ killAll: async () => undefined, killAllSync: () => undefined }) }));

import { allWorkbenches, closeProjectInWindow, confirmQuit, createWindow, initWindows } from "./windows";

const from = (win: Win, channel: string, ...args: unknown[]) => electron.ipc.get(channel)!({ sender: win.webContents }, ...args);
const asked = (win: Win) => win.webContents.sent.filter((m) => m[0] === "rg:leaveEdit");
const turn = () => new Promise((r) => setTimeout(r, 5));
/** The page answers the close guard's query with nothing, as it does. */
const extras = async (win: Win) => {
  await turn();
  const q = win.webContents.sent.filter((m) => m[0] === "rg:closeGuardQuery").at(-1);
  if (q) from(win, "rg:closeGuardExtras", q[1], null);
  await turn();
};
let wins: Win[];

beforeEach(() => {
  for (const w of electron.wins as Win[]) if (!w.destroyed) (w as unknown as { destroy(): void }).destroy();
  electron.wins.length = 0;
  initWindows({ e2e: null, rebuildMenu: () => undefined });
  createWindow();
  createWindow();
  wins = electron.wins as Win[];
});

describe("unsaved text holds a window (§83.7)", () => {
  it("a window without any closes as before", async () => {
    wins[0]!.close();
    await extras(wins[0]!);
    expect(asked(wins[0]!)).toEqual([]);
    expect(wins[0]!.hidden).toBe(true);
  });

  it("Cancel keeps the window, and the next close asks again; a discard closes it", async () => {
    const win = wins[0]!;
    from(win, "rg:unsavedEdit", "cart.ts");
    win.close();
    await extras(win);
    expect(asked(win)).toEqual([["rg:leaveEdit", expect.any(Number), true]]);
    expect(win.hidden).toBe(false);
    from(win, "rg:leaveEditHeard", asked(win)[0]![1]);
    from(win, "rg:leaveEditAnswer", asked(win)[0]![1], false);
    await turn();
    expect(win.hidden).toBe(false);
    win.close();
    await extras(win);
    expect(asked(win)).toHaveLength(2);
    from(win, "rg:leaveEditAnswer", asked(win)[1]![1], true);
    await turn();
    expect(win.hidden).toBe(true);
  });

  it("a quit asks in the window that has some, with no quit question on", async () => {
    from(wins[1]!, "rg:unsavedEdit", "cart.ts");
    const quit = confirmQuit("quit");
    await Promise.all(wins.map(extras));
    expect(asked(wins[0]!)).toEqual([]);
    from(wins[1]!, "rg:leaveEditAnswer", asked(wins[1]!)[0]![1], false);
    expect(await quit).toBe(false);
  });

  it("a quit asks again about text typed in the first window while the second was asked", async () => {
    for (const w of wins) from(w, "rg:unsavedEdit", "cart.ts");
    const quit = confirmQuit("quit");
    await Promise.all(wins.map(extras));
    from(wins[0]!, "rg:unsavedEdit", null);
    from(wins[0]!, "rg:leaveEditAnswer", asked(wins[0]!)[0]![1], true);
    await turn();
    from(wins[0]!, "rg:unsavedEdit", "cart.ts");
    from(wins[1]!, "rg:leaveEditAnswer", asked(wins[1]!)[0]![1], true);
    await turn();
    expect(wins.map((w) => asked(w).length)).toEqual([2, 1]);
    from(wins[0]!, "rg:leaveEditAnswer", asked(wins[0]!)[1]![1], false);
    expect(await quit).toBe(false);
  });

  it("a page that loaded again has none", async () => {
    from(wins[0]!, "rg:unsavedEdit", "cart.ts");
    wins[0]!.webContents.emit("did-navigate");
    wins[0]!.close();
    await extras(wins[0]!);
    expect(asked(wins[0]!)).toEqual([]);
  });
});

describe("a workbench is removed from another window (§83.7)", () => {
  const remove = async (path: string, exceptId = -1) => {
    let v: string | undefined;
    void closeProjectInWindow(path, exceptId).then((x) => (v = x));
    await turn();
    return () => v;
  };
  let win: Win;
  beforeEach(() => {
    win = wins[1]!;
    const wb = allWorkbenches().find((w) => (w.win as unknown) === win)!;
    wb.projectRoot = wb.projectPath = "/work/acme-wt/a";
  });

  it("asks in the window that has it open: the answer says whether the folder may go", async () => {
    expect((await remove("/work/acme-wt/b"))()).toBe("none");
    expect((await remove("/work/acme-wt/a", win.webContents.id))()).toBe("none");
    for (const [ok, want] of [[false, "kept"], ["saved", "saved"], [true, "closed"]] as const) {
      from(win, "rg:unsavedEdit", "cart.ts");
      const said = await remove("/work/acme-wt/a");
      expect(said()).toBeUndefined();
      from(win, "rg:unsavedEdit", ok === false ? "cart.ts" : null);
      from(win, "rg:leaveEditAnswer", asked(win).at(-1)![1], ok);
      await turn();
      expect(said()).toBe(want);
      if (ok !== true) expect(win.hidden).toBe(false);
    }
    await extras(win);
    expect(win.hidden).toBe(true);
  });

  it("text typed while its project closed keeps the folder", async () => {
    from(win, "rg:unsavedEdit", "cart.ts");
    const said = await remove("/work/acme-wt/a");
    from(win, "rg:leaveEditAnswer", asked(win).at(-1)![1], true);
    from(win, "rg:unsavedEdit", "late.ts");
    await turn();
    expect(said()).toBe("kept");
  });

  it("a page that hangs: closed and given up there, the window closes and the folder may go — asked once; Cancel keeps both", async () => {
    vi.useFakeTimers();
    try {
      const boxes = electron.boxes.length;
      from(win, "rg:unsavedEdit", "cart.ts");
      const remove = async (answer: number) => {
        electron.answer = answer;
        const said = closeProjectInWindow("/work/acme-wt/a", -1);
        await vi.advanceTimersByTimeAsync(60_000);
        return said;
      };
      expect(await remove(1)).toBe("kept");
      expect([win.hidden, electron.boxes.length - boxes]).toEqual([false, 1]);
      expect(await remove(0)).toBe("closed");
      expect([win.hidden, electron.boxes.length - boxes]).toEqual([true, 2]);
    } finally {
      electron.answer = 0;
      vi.useRealTimers();
    }
  });

  it("finds the window that has the folder open by another name (a link, another case)", async () => {
    const real = realpathSync.native(mkdtempSync(join(tmpdir(), "rg-edit-")));
    const link = `${real}-link`;
    symlinkSync(real, link, "junction");
    allWorkbenches().find((w) => (w.win as unknown) === win)!.projectRoot = link;
    from(win, "rg:unsavedEdit", "cart.ts");
    const said = await remove(real);
    expect(asked(win)).toHaveLength(1);
    from(win, "rg:leaveEditAnswer", asked(win)[0]![1], false);
    await turn();
    expect(said()).toBe("kept");
    rmSync(link);
    rmSync(real, { recursive: true });
  });
});
