// §39.7 a sound per kind of notification (Windows): the Mac's categories and their distinct defaults, the picks Settings
// may store, and what main plays — a Windows sound by the renderer (the toast silent), or the toast's own for "Default".
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SOUNDS, isSoundChoice, SoundGate, soundCategoryOf, soundChoice, soundFilesOf, soundToPlay } from "../shared/notificationSounds";
import { sanitizeSettingsPatch } from "./settingsGuard.js";
import { validateNotify } from "./notify.js";

describe("categories and picks", () => {
  it("sorts every kind as the Mac does; a stopped turn sounds as an error", () => {
    expect(soundCategoryOf("permission")).toBe("permission");
    expect(soundCategoryOf("plan")).toBe("permission");
    expect(soundCategoryOf("question")).toBe("question");
    expect(soundCategoryOf("peer_message")).toBe("question");
    expect(soundCategoryOf("error")).toBe("error");
    expect(soundCategoryOf("turn_done")).toBe("turnFinished");
    expect(soundCategoryOf("turn_done", true)).toBe("error");
    expect(soundCategoryOf("side_answer")).toBe("turnFinished");
    expect(soundCategoryOf("agents_done")).toBe("turnFinished");
    // Only a turn_done carries `stopped` past main's check.
    expect(validateNotify({ kind: "turn_done", title: "t", body: "b", key: "k", stopped: true })?.stopped).toBe(true);
    expect(validateNotify({ kind: "error", title: "t", body: "b", key: "k", stopped: true })?.stopped).toBeUndefined();
    expect(validateNotify({ kind: "turn_done", title: "t", body: "b", key: "k", stopped: "yes" })?.stopped).toBeUndefined();
  });

  it("differs out of the box; a pick wins; silent with the switches off or None", () => {
    expect(new Set(Object.values(DEFAULT_SOUNDS)).size).toBe(4);
    expect(soundChoice({}, "turnFinished")).toBe("tada");
    expect(soundChoice({ notificationSounds: { turnFinished: "chimes" } }, "turnFinished")).toBe("chimes");
    expect(soundChoice({ notificationSounds: { turnFinished: "..\\x" } }, "turnFinished")).toBe("tada");
    expect(soundToPlay({}, "error")).toBe("Windows Critical Stop");
    expect(soundToPlay({ notificationSounds: { error: "default" } }, "error")).toBe("default");
    expect(soundToPlay({ notificationSounds: { error: "none" } }, "error")).toBeNull();
    expect(soundToPlay({ notificationSound: false }, "error")).toBeNull();
    expect(soundToPlay({ notifications: false }, "error")).toBeNull();
  });

  it("lists a folder's .wav files by name, never a path", () => {
    expect([...soundFilesOf(["tada.wav", "Windows Ding.WAV", "readme.txt", ".hidden.wav", "chimes.wav"]).entries()]).toEqual([
      ["chimes", "chimes.wav"],
      ["tada", "tada.wav"],
      ["Windows Ding", "Windows Ding.WAV"],
    ]);
    for (const bad of ["", "a/b", "a\\b", "C:x", "..", "a\nb", 3, null, "x".repeat(121)]) expect(isSoundChoice(bad)).toBe(false);
  });

  it("the renderer may store a pick per known category only", () => {
    expect(sanitizeSettingsPatch({ notificationSounds: { permission: "default", question: "none", error: "Windows Ding" } }).rejected).toEqual([]);
    expect(sanitizeSettingsPatch({ notificationSounds: { appUpdate: "tada" } }).rejected).toEqual(["notificationSounds"]);
    expect(sanitizeSettingsPatch({ notificationSounds: { error: "..\\..\\evil" } }).rejected).toEqual(["notificationSounds"]);
    expect(sanitizeSettingsPatch({ notificationSounds: ["tada"] }).rejected).toEqual(["notificationSounds"]);
  });

  it("sounds once per category every 2 s", () => {
    let now = 0;
    const gate = new SoundGate(2000, () => now);
    expect(gate.admits("turnFinished")).toBe(true);
    expect(gate.admits("turnFinished")).toBe(false);
    expect(gate.admits("error")).toBe(true);
    now = 2000;
    expect(gate.admits("turnFinished")).toBe(true);
  });
});

// ---------------------------------------------------------------- what main plays

const handlers = new Map<string, (evt: unknown, raw: unknown) => unknown>();
const made: { options: Record<string, unknown> }[] = [];
let settings: Record<string, unknown> = {};
/** Toasts posted and not yet shown or refused by the OS; `settle` answers them (`failed` instead of `show` when refused). */
const pending: (() => void)[] = [];
let refused = false;
const settle = () => pending.splice(0).forEach((f) => f());
vi.mock("electron", () => {
  class Notification {
    static isSupported = () => true;
    private listeners = new Map<string, (...args: unknown[]) => void>();
    constructor(public options: Record<string, unknown> = {}) {
      made.push(this);
    }
    on(event: string, cb: (...args: unknown[]) => void) {
      this.listeners.set(event, cb);
    }
    show() {
      pending.push(() => (refused ? this.listeners.get("failed")?.({}, "refused") : this.listeners.get("show")?.()));
    }
    close() {}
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
vi.mock("./settings.js", () => ({ loadSettings: () => settings }));
vi.mock("./log.js", () => ({ logLine: () => undefined }));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  readdirSync: () => ["tada.wav", "Windows Critical Stop.wav", "Windows Notify System Generic.wav", "chimes.wav"],
  statSync: () => ({ size: 3 }),
  readFileSync: (p: string) => Buffer.from(p.endsWith("tada.wav") ? [1, 2, 3] : [9]),
}));

describe("what a notification plays", () => {
  const platform = process.platform;
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
    return () => Object.defineProperty(process, "platform", { value: platform });
  });

  it("a Windows sound by the window (the toast silent), Windows' own for Default, nothing for None", async () => {
    const { installNotifications } = await import("./notifications");
    installNotifications({ focusWindow: () => undefined });
    const notify = handlers.get("rg:notify")!;
    const sent: [string, unknown][] = [];
    const win = { webContents: { id: 1, send: (c: string, p: unknown) => sent.push([c, p]) }, isDestroyed: () => false, isFocused: () => false, on: () => undefined, setOverlayIcon: () => undefined, flashFrame: () => undefined };
    const post = (kind: string, key: string, extra: Record<string, unknown> = {}) => notify({ sender: { id: 1, win } }, { kind, title: "t", body: "b", key, ...extra });

    // A toast Windows refuses (notifications off for ReviewGate): silent, nothing played.
    settings = { notifications: true, notificationSounds: { question: "tada" } };
    refused = true;
    await post("question", "q:0");
    settle();
    expect(sent.filter(([c]) => c === "rg:playSound")).toEqual([]);
    refused = false;
    sent.length = 0;

    settings = { notifications: true };
    await post("turn_done", "turn:1");
    expect(made.at(-1)!.options["silent"]).toBe(true);
    expect(sent).toEqual([]); // not before Windows shows it
    settle();
    expect(sent).toEqual([["rg:playSound", new Uint8Array([1, 2, 3])]]);

    // The same category within 2 s (another window, a burst): silent, nothing played.
    sent.length = 0;
    await post("agents_done", "agents:1");
    expect(made.at(-1)!.options["silent"]).toBe(true);
    expect(sent).toEqual([]);

    settings = { notifications: true, notificationSounds: { permission: "default", question: "none", error: "gone from this PC" } };
    await post("permission", "perm:1");
    expect(made.at(-1)!.options["silent"]).toBe(false); // Windows' own toast sound
    await post("question", "perm:2");
    expect(made.at(-1)!.options["silent"]).toBe(true);
    await post("turn_done", "turn:2", { stopped: true }); // error: a pick no longer here — Windows' own sound
    expect(made.at(-1)!.options["silent"]).toBe(false);
    settle();
    expect(sent.filter(([c]) => c === "rg:playSound")).toEqual([]);

    // ▶ in Settings: the listed sounds, a pick's bytes, Windows' notification sound for Default, none for None.
    expect(await handlers.get("rg:notificationSounds")!({}, undefined)).toEqual(["chimes", "tada", "Windows Critical Stop", "Windows Notify System Generic"]);
    expect(await handlers.get("rg:notificationSoundPreview")!({}, "tada")).toEqual(new Uint8Array([1, 2, 3]));
    expect(await handlers.get("rg:notificationSoundPreview")!({}, "default")).toEqual(new Uint8Array([9]));
    expect(await handlers.get("rg:notificationSoundPreview")!({}, "none")).toBeNull();
    expect(await handlers.get("rg:notificationSoundPreview")!({}, "..\\..\\secret")).toBeNull();
  });
});
