/**
 * `rg:notify`: OS notifications for a window the user is not looking at, plus the attention badge
 * (dock / Unity count via `app.setBadgeCount`; on Windows the taskbar overlay dot and a frame flash).
 * The request is validated (src/main/notify.ts `validateNotify`: allowlisted kind, bounded text); a click
 * focuses the window that asked. Focusing a window clears its share of the badge — and, polish PX-15, closes the
 * notifications it posted, so the Action Center keeps none the user has already seen in the window.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, nativeImage, Notification, powerMonitor, shell, type NativeImage } from "electron";
import { logLine } from "./log.js";
import { AttentionCounter, badgeDescription, Coalescer, dotBitmap, shouldNotify, validateNotify } from "./notify.js";
import { groupEnabled, notificationSettingsUrl, notifyGroupOf } from "./notify.js"; // MARK: wave4b w4-notify
import { answerOfButton, notificationAnswerButtons } from "./notify.js"; // MARK: terminal-win (§57.15)
import { loadSettings } from "./settings.js";
import type { NotificationClick } from "../shared/ipc.js";
import { SoundGate, soundCategoryOf, soundFilesOf, soundToPlay, WINDOWS_NOTIFICATION_SOUND } from "../shared/notificationSounds.js"; // §39.7

type Deps = {
  focusWindow: (win: BrowserWindow) => void;
  /** §57.15: whether the session is locked now (`powerMonitor.getSystemIdleState(0)`); injectable for tests. */
  systemIdleState?: () => "active" | "idle" | "locked" | "unknown";
};

const counter = new AttentionCounter();
const coalescer = new Coalescer();
/** The notification currently shown per window + key — replaced (not stacked) by a newer one. */
const shown = new Map<string, Notification>();
const tracked = new WeakSet<BrowserWindow>();
let overlay: NativeImage | null = null;

// MARK: §39.7 a sound per kind of notification — Windows' own sounds (%SystemRoot%\Media), played by the window's renderer

const soundGate = new SoundGate();
/** The sounds found when Settings last listed them (name → file); read once otherwise. */
let soundFiles: Map<string, string> | null = null;
const soundBytesCache = new Map<string, Uint8Array>();
const MAX_SOUND_BYTES = 4 * 1024 * 1024;

function soundsDir(): string | null {
  return process.platform === "win32" ? join(process.env["SystemRoot"] ?? "C:\\Windows", "Media") : null;
}

function listSounds(): Map<string, string> {
  const dir = soundsDir();
  try {
    soundFiles = dir ? soundFilesOf(readdirSync(dir)) : new Map();
  } catch {
    soundFiles = new Map();
  }
  return soundFiles;
}

/** A listed sound's bytes (never a path the renderer names: only a file of the folder's own listing); null when it is not there. */
function soundBytes(name: string): Uint8Array | null {
  const file = (soundFiles ?? listSounds()).get(name);
  const dir = soundsDir();
  if (!file || !dir) return null;
  const cached = soundBytesCache.get(name);
  if (cached) return cached;
  try {
    const path = join(dir, file);
    if (statSync(path).size > MAX_SOUND_BYTES) return null;
    const bytes = new Uint8Array(readFileSync(path));
    soundBytesCache.set(name, bytes);
    return bytes;
  } catch {
    return null;
  }
}

function overlayIcon(): NativeImage {
  overlay ??= nativeImage.createFromBitmap(dotBitmap(16), { width: 16, height: 16 });
  return overlay;
}

function refreshBadge(win: BrowserWindow | null): void {
  const total = counter.total();
  if (process.platform === "darwin" || process.platform === "linux") {
    try {
      app.setBadgeCount(total);
    } catch {
      /* unsupported desktop */
    }
  }
  if (process.platform === "win32" && win && !win.isDestroyed()) {
    const n = counter.count(win.webContents.id);
    win.setOverlayIcon(n > 0 ? overlayIcon() : null, badgeDescription(n));
    win.flashFrame(n > 0);
  }
}

function track(win: BrowserWindow): void {
  if (tracked.has(win)) return;
  tracked.add(win);
  const id = win.webContents.id;
  win.on("focus", () => {
    // MARK: polish p-lifecycle (PX-15): the window in front is where the card or the summary is — its notifications go.
    closeShown(id);
    if (counter.count(id) === 0) return;
    counter.clear(id);
    refreshBadge(win);
  });
  win.on("closed", () => {
    counter.clear(id);
    coalescer.forget(id);
    closeShown(id);
    refreshBadge(null);
  });
}

/** Closes (and forgets) every notification window `id` posted. */
export function closeShown(id: number): void {
  for (const [k, n] of shown) {
    if (!k.startsWith(`${id}\u0000`)) continue;
    shown.delete(k);
    n.close();
  }
}

export function installNotifications(deps: Deps): void {
  const idleState = deps.systemIdleState ?? (() => powerMonitor.getSystemIdleState(0));
  /** §57.15: fail-closed — only a state that says the session is unlocked; "locked", "unknown" or a throw are not. */
  const unlocked = (): boolean => {
    try {
      const state = idleState();
      return state === "active" || state === "idle";
    } catch {
      return false;
    }
  };
  ipcMain.handle("rg:notify", (evt, raw: unknown) => {
    const req = validateNotify(raw);
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (!req || !win || win.isDestroyed()) {
      if (!req) logLine(`w${evt.sender.id}`, "warn", "ipc: notify refused (invalid request)");
      return false;
    }
    track(win);
    const settings = loadSettings();
    if (!shouldNotify({ enabled: settings.notifications !== false, focused: win.isFocused(), supported: Notification.isSupported() })) return false;
    if (!groupEnabled(settings, notifyGroupOf(req.kind))) return false; // MARK: wave4b w4-notify — Settings › Notifications
    const id = win.webContents.id;
    if (!coalescer.admit(id, req.key)) return false;
    const slot = `${id}\u0000${req.key}`;
    shown.get(slot)?.close();
    // MARK: terminal-win (§57.15): a terminal permission's toast carries [한 번 허용] [거부] (or [거부] alone).
    const actions = req.answers ? notificationAnswerButtons(req.answers).map((b) => ({ type: "button" as const, text: b.label })) : undefined;
    // §39.7: the kind's own sound — a Windows sound ReviewGate plays itself (the toast is silent), or "default": the
    // toast's own; also for a pick no longer on this PC. One per category every 2 s over every window.
    const category = soundCategoryOf(req.kind, req.stopped === true);
    const pick = soundToPlay(settings, category);
    const sounds = pick !== null && soundGate.admits(category);
    const bytes = sounds && pick !== "default" ? soundBytes(pick) : null;
    const n = new Notification({ title: req.title, body: req.body, silent: !sounds || bytes !== null, ...(actions ? { actions } : {}) });
    n.on("click", () => {
      if (win.isDestroyed()) return;
      deps.focusWindow(win);
      // MARK: wave4b w4-notify — §39.6: the window opens the chat and the card / summary the notification was about.
      const click: NotificationClick = { kind: req.kind, ...(req.target ? { target: req.target } : {}) };
      win.webContents.send("rg:notificationClick", click);
    });
    // MARK: terminal-win (§57.15): a button answers the dialog in the window that posted it, without bringing it forward
    // (as the Mac's banner actions) — the renderer answers as its card does.
    if (req.answers) {
      const answers = req.answers;
      n.on("action", (details) => {
        const answer = answerOfButton(answers, details.actionIndex);
        if (answer === null || win.isDestroyed()) return;
        // Windows shows toasts on the lock screen: [한 번 허용] counts only on a PC known to be unlocked (the Mac's
        // `.authenticationRequired`) — otherwise it is only logged; [거부] goes through.
        if (answer && !unlocked()) {
          logLine(`w${id}`, "warn", "notification: Allow once ignored (the PC may be locked) — answer in the window");
          return;
        }
        const click: NotificationClick = { kind: req.kind, ...(req.target ? { target: req.target } : {}), answer };
        win.webContents.send("rg:notificationClick", click);
      });
    }
    n.on("failed", (_e, error) => {
      // MARK: wave4b w4-notify — Windows refused it (no Start menu shortcut for the AUMID, notifications off for the app…).
      logLine(`w${id}`, "warn", `notification not shown: ${String(error)}`);
      if (!win.isDestroyed() && !troubled.has(id)) {
        troubled.add(id);
        win.webContents.send("rg:notificationTrouble");
      }
    });
    // §39.7: the sound comes with a toast Windows really shows — one it refuses (notifications off for ReviewGate, no
    // Start menu shortcut) fails later and stays silent too.
    if (bytes) n.on("show", () => !win.isDestroyed() && win.webContents.send("rg:playSound", bytes));
    n.on("close", () => {
      if (shown.get(slot) === n) shown.delete(slot);
    });
    shown.set(slot, n);
    n.show();
    counter.add(id);
    refreshBadge(win);
    return true;
  });
  // MARK: wave4b w4-notify — §39.6: Settings' [알림 설정 열기]; the address is fixed per platform, never the renderer's.
  // §39.7: Settings lists Windows' sounds (read again each time it opens) and ▶ plays one ("default": Windows' own).
  ipcMain.handle("rg:notificationSounds", () => [...listSounds().keys()]);
  ipcMain.handle("rg:notificationSoundPreview", (_evt, choice: unknown) => {
    if (typeof choice !== "string" || choice === "none") return null;
    return soundBytes(choice === "default" ? WINDOWS_NOTIFICATION_SOUND : choice);
  });
  ipcMain.handle("rg:openNotificationSettings", async () => {
    const url = notificationSettingsUrl(process.platform);
    if (!url) return false;
    await shell.openExternal(url);
    return true;
  });
}

/** Windows whose renderer was already told that a notification did not show (once each). */
const troubled = new Set<number>();
