/**
 * Main process bootstrap: app lifecycle, crash handling, diagnostics and the startup windows
 * (`REVIEWGATE_PROJECT`, else the windows of the last session — docs/M19-MULTIPROJECT.md).
 * Windows and their engines live in src/main/windows.ts, the `rg:*` handlers in src/main/ipc.ts.
 */
import { app, BrowserWindow, clipboard, crashReporter, ipcMain, shell } from "electron";
import { spawnSync } from "node:child_process";
import { statSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { configureNodePty, nodePty } from "./pty/nodePty.js"; // MARK: terminal-win (§57.17)
import { runPtySelftest, selftestArg } from "./pty/selftest.js";
import { buildMenu, type MenuHandlers } from "./menu.js";
import { secondInstanceAction, type SecondInstanceData } from "./singleInstance.js";
import { applyAppearance, detectWindowsClaude, loadSettings, saveSettings, storedUpdateRecord } from "./settings.js";
import { installE2E, type E2EMode } from "./e2e.js";
import { e2eOutArg, e2eUserDataArg, installTerminalE2E } from "./e2eTerminal.js"; // MARK: terminal-win (§57.17)
import { installIPC } from "./ipc.js";
import { installNotifications } from "./notifications.js";
import { installReadiness } from "./readiness.js"; // MARK: polish p-lifecycle (P5-sheets-44)
import { afterEnginesStopped, checkForUpdatesNow, installUpdates } from "./update.js"; // MARK: polish p-lifecycle (P5-sheets-49), §48 Windows
import { bringForwardCommand, installerStillRunning, processAlive, validRecord } from "./updateInstall.js";
import { closeGuardReason } from "../shared/closeGuard.js";
import { appUserModelId } from "./notify.js"; // MARK: wave4b w4-notify
import { logDir, logLine } from "./log.js";
import { redactLog } from "./logRedact.js";
import { installNavigationGuards } from "./navigationGuard.js";
import {
  allWorkbenches,
  APP_ORIGIN,
  closeProjectInWindow, // §83.7
  confirmQuit, // MARK: wave4 w4-safety / polish p-lifecycle (P1-chrome-01)
  createWindow,
  disposeAll,
  engineFor,
  findWindowFor,
  focusedWorkbench, // MARK: polish p-lifecycle (P1-chrome-09)
  focusProjectWindow,
  focusWindow,
  hideAllWindows, // MARK: polish p-lifecycle (P1-chrome-05)
  initWindows,
  leaveEdits, // §83.7
  isSessionEnding, // MARK: polish p-lifecycle (PX-14)
  openEngineWithoutWindow, // MARK: task-rules (§75.10)
  openInNewWindow,
  persistWindows,
  restoreWindows,
  withTimeout,
  takeLastWindowQuit, // MARK: polish p-lifecycle (P1-chrome-01)
  workbenchFor,
} from "./windows.js";
import { ledgerFile, PtyPidLedger, windowsProcessTable, windowsTerminate } from "./pty/ptyOrphans.js";
import { currentLanguage, initI18n, t } from "../renderer/i18n"; // MARK: wave4 w4-safety — the close / quit confirm speaks the UI language
import { helpLinks } from "./links.js"; // MARK: polish p-lifecycle (P1-chrome-08)
// MARK: crash-report — the last run's crash, offered once at launch as a prefilled GitHub issue
import { crashIssueDraft, crashNotice, errorRecord, goneRecord, isCrashReason, issueFullText, issueURL, takeCrash, writeCrashRecord, type CrashRecord } from "./crashReport.js";

app.setPath("userData", join(app.getPath("appData"), "ReviewGate"));
// MARK: terminal-win — §57.17: an e2e run keeps everything in its scratch folder (`--rg-user-data`, honoured only with an
// e2e flag); `--e2e-terminal` is the hidden terminal-chat run (src/main/e2eTerminal.ts, Windows CI).
const E2E_TERMINAL = process.argv.includes("--e2e-terminal");
const e2eUserData = e2eUserDataArg(process.argv);
if (e2eUserData) app.setPath("userData", e2eUserData);
// MARK: crash-report: a native crash leaves a minidump under app.getPath("crashDumps") — kept on this machine, never uploaded.
crashReporter.start({ uploadToServer: false });
// Every renderer is sandboxed (the windows also set `sandbox: true`); navigation is app-only (src/main/navigationGuard.ts).
app.enableSandbox();
// MARK: wave4b w4-notify — Windows shows toasts only for the AUMID of the installer's Start menu shortcut (= appId).
if (process.platform === "win32") app.setAppUserModelId(appUserModelId(app.isPackaged, process.execPath));
installNavigationGuards(APP_ORIGIN);
const E2E: E2EMode | null = process.argv.includes("--e2e") ? { project: process.env.REVIEWGATE_PROJECT ?? "" } : null;
// MARK: terminal-win — PROTOCOL §57.17: node-pty loads from app.asar.unpacked when packaged (src/main/pty/nodePty.ts).
configureNodePty({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
// `--rg-pty-selftest[=<out.json>]`: node-pty + ConPTY under this Electron, then exit — no lock, no window, no settings.
const PTY_SELFTEST = selftestArg(process.argv);
if (PTY_SELFTEST) {
  void runPtySelftest({ load: nodePty(), platform: process.platform, arch: process.arch, osRelease: release(), env: process.env, cwd: tmpdir(), electron: process.versions.electron ?? null })
    .then((r) => {
      const json = JSON.stringify(r);
      if (PTY_SELFTEST.out) writeFileSync(PTY_SELFTEST.out, json);
      else process.stdout.write(`${json}\n`);
      app.exit(r.ok ? 0 : 1);
    })
    .catch(() => app.exit(1));
}

// Audit daily-19: one ReviewGate process per user — a second launch hands its project to this one and quits instead of
// opening the same worktrees with a second set of engines (src/main/singleInstance.ts). The --e2e harness skips the lock.
// §48 Windows: ReviewGate opened again while its update's installer still runs (updateInstall.ts `installerStillRunning`)
// leaves at once — before the lock and any window, keeping the record — and brings the installer's window to the front
// first (its progress, or a box waiting behind other windows); the installer starts ReviewGate when it is done.
const UPDATE_INSTALLING =
  process.platform === "win32" && app.isPackaged && E2E === null && !E2E_TERMINAL && PTY_SELFTEST === null && installerStillRunning({ raw: storedUpdateRecord(), running: app.getVersion(), argv: process.argv, now: Date.now(), alive: processAlive });
if (UPDATE_INSTALLING) {
  const pid = validRecord(storedUpdateRecord())?.pid;
  logLine("main", "main", `update: the installer is still running (pid ${pid ?? "?"}) — this launch brings it to the front and leaves`);
  if (pid) {
    const c = bringForwardCommand(pid, process.env["SystemRoot"]);
    try {
      spawnSync(c.command, c.args, { stdio: "ignore", windowsHide: true, timeout: 4000 });
    } catch {
      /* best effort */
    }
  }
  app.exit(0);
}
const secondLaunchData: SecondInstanceData = { project: process.env.REVIEWGATE_PROJECT ?? "" };
const primaryInstance = !UPDATE_INSTALLING && (E2E !== null || E2E_TERMINAL || PTY_SELFTEST !== null || app.requestSingleInstanceLock(secondLaunchData));
if (!primaryInstance) app.exit(0);
const isDirectory = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
app.on("second-instance", (_e, argv, workingDirectory, additionalData) => {
  void app.whenReady().then(() => {
    const action = secondInstanceAction(argv, workingDirectory, additionalData, isDirectory, { firstUserArg: process.defaultApp ? 2 : 1 });
    logLine("main", "main", `second launch: ${action.kind === "open" ? `open ${action.path}` : "focus a window"}`);
    if (action.kind === "open") {
      void openInNewWindow(action.path);
      return;
    }
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (win) focusWindow(win);
    else createWindow();
  });
});

/** Versions, log folder and the focused window's last `ReviewState` as JSON (docs/M11-WINDOWS.md), masked. */
function diagnosticsText(): string {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const wb = win ? workbenchFor(win.webContents) : undefined;
  const diagnostics = {
    app: `ReviewGate ${app.getVersion()}`,
    electron: process.versions.electron,
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    logDir: logDir(),
    settings: loadSettings(),
    state: wb?.engine.state ?? null,
  };
  // wave3 check-clients: masked like the log file (the Mac's LogRedactor rules) — the state holds paths under the home folder.
  return redactLog(JSON.stringify(diagnostics, null, 2));
}

/** Help → Copy Diagnostics. */
function copyDiagnostics(): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  clipboard.writeText(diagnosticsText());
  logLine("main", "main", "diagnostics copied to the clipboard");
  // MARK: polish p-lifecycle (P1-chrome-13): it says so in the window (it only wrote the log line).
  if (win && !win.isDestroyed()) win.webContents.send("rg:toast", t("Diagnostics copied — paste them into your report"));
}

/** MARK: polish p-lifecycle (P1-chrome-08): Help › Report an Issue… — the diagnostics on the clipboard, then a new issue. */
function reportIssue(): void {
  copyDiagnostics();
  void shell.openExternal(helpLinks(currentLanguage()).newIssue);
}

const menuHandlers: MenuHandlers = {
  newWindow: () => void createWindow(),
  openInNewWindow: () => void openInNewWindow(),
  copyDiagnostics,
  checkForUpdates: () => void checkForUpdatesNow(), // MARK: polish p-lifecycle (P5-sheets-49)
  reportIssue, // MARK: polish p-lifecycle (P1-chrome-08)
  // MARK: polish p-lifecycle (P1-chrome-07): File › Open Recent › Clear Menu — the list, the empty window's and the jump list.
  clearRecent: () => {
    saveSettings({ recentProjects: [] });
    app.clearRecentDocuments();
    rebuildMenu();
  },
  // MARK: polish p-lifecycle (P1-chrome-09): the menu bar follows the focused window.
  focused: () => {
    const wb = focusedWorkbench();
    return wb ? { state: wb.engine.state, menu: wb.menuEnabled ?? null } : null;
  },
};
const rebuildMenu = () => buildMenu(menuHandlers);

// ---------------------------------------------------------------- lifecycle

/** A crash in main must not leave `claude` running: log, dispose every engine (≤ 3 s), exit 1 (§3.7). */
let crashing = false;
const platformLine = `${process.platform} ${process.arch}`;
function onCrash(kind: string, err: unknown): void {
  const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
  logLine("main", "error", `${kind}: ${msg}`);
  if (crashing) return;
  crashing = true;
  // MARK: crash-report: the next launch offers to send it (written before anything else can fail).
  writeCrashRecord(app.getPath("userData"), errorRecord(kind, err, app.getVersion(), platformLine));
  void withTimeout(disposeAll(), 3000).finally(() => app.exit(1));
}
process.on("uncaughtException", (err) => onCrash("uncaughtException", err));
process.on("unhandledRejection", (err) => onCrash("unhandledRejection", err));
// MARK: crash-report: a window's page or another process of the app gone (not a clean exit, not a kill) — the window may
// carry on blank or without its GPU; the next launch offers to send it.
app.on("render-process-gone", (_e, _wc, d) => {
  if (!isCrashReason(d.reason)) return;
  logLine("main", "error", `renderer gone: ${d.reason} (exit ${d.exitCode})`);
  writeCrashRecord(app.getPath("userData"), goneRecord("render-process-gone", { reason: d.reason, exitCode: d.exitCode, process: "renderer" }, app.getVersion(), platformLine));
});
app.on("child-process-gone", (_e, d) => {
  if (!isCrashReason(d.reason)) return;
  const name = [d.type, d.name ?? d.serviceName].filter(Boolean).join(": ");
  logLine("main", "error", `child process gone: ${name} ${d.reason} (exit ${d.exitCode})`);
  writeCrashRecord(app.getPath("userData"), goneRecord("child-process-gone", { reason: d.reason, exitCode: d.exitCode, process: name }, app.getVersion(), platformLine));
});

/**
 * MARK: crash-report: the last run's crash (`takeCrash` at launch), until it is sent or closed. Every window shows it
 * (src/renderer/components/CrashNotice.tsx): Send Error opens the prefilled issue, Copy Full Report copies all of it.
 */
let pendingCrash: CrashRecord | null = null;
function broadcastCrashNotice(): void {
  const notice = pendingCrash && crashNotice(pendingCrash);
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send("rg:crashNotice", notice);
}
function installCrashNotice(): void {
  if (!E2E && !E2E_TERMINAL && !process.env.REVIEWGATE_PROJECT) {
    pendingCrash = takeCrash({ dir: app.getPath("userData"), dumps: app.getPath("crashDumps"), version: app.getVersion(), platform: platformLine });
    if (pendingCrash) logLine("main", "main", `the last run crashed (${pendingCrash.kind}) — offering to send it`);
  }
  ipcMain.handle("rg:crashNotice", () => pendingCrash && crashNotice(pendingCrash));
  ipcMain.handle("rg:sendCrashReport", () => {
    if (!pendingCrash) return;
    const draft = crashIssueDraft(pendingCrash, diagnosticsText());
    void shell.openExternal(issueURL(helpLinks(currentLanguage()).newIssue, draft));
    pendingCrash = null;
    broadcastCrashNotice();
  });
  ipcMain.handle("rg:copyCrashReport", (evt) => {
    if (!pendingCrash) return;
    clipboard.writeText(issueFullText(crashIssueDraft(pendingCrash, diagnosticsText())));
    evt.sender.send("rg:toast", t("Full report copied"));
  });
  ipcMain.handle("rg:closeCrashNotice", () => {
    pendingCrash = null;
    broadcastCrashNotice();
  });
}

let quitting = false;
// MARK: wave4 w4-safety / polish p-lifecycle — P1-chrome-01: quitting asks (each window's reasons; "Ask before quitting",
// or while work would stop "Ask before closing while Claude works"); the last window's close on Windows comes here too.
let quitConfirmed = false;
let quitAsking = false;
app.on("before-quit", (e) => {
  if (quitting) return;
  e.preventDefault();
  if (!quitConfirmed && !crashing && !isSessionEnding()) {
    if (quitAsking) return;
    quitAsking = true;
    void confirmQuit(takeLastWindowQuit() ? "lastWindow" : "quit").then((ok) => {
      quitAsking = false;
      if (!ok) return;
      quitConfirmed = true;
      app.quit();
    });
    return;
  }
  quitting = true;
  // M19: the window list is written while the engines (and their project paths) are still alive.
  persistWindows();
  // P1-chrome-05 / P5-sheets-53: the windows go at once, and a stuck engine never holds the quit (at most 6 s).
  hideAllWindows();
  // §48 Windows: a quit for an update starts the installer once every engine has stopped (nothing of ours is left for it).
  void withTimeout(disposeAll(), 6000)
    .then(() => afterEnginesStopped())
    .finally(() => app.exit(0));
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin" || E2E) app.quit();
});
app.on("activate", () => {
  if (PTY_SELFTEST) return;
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
// MARK: polish p-lifecycle (P1-chrome-09): another window in front — its project, its items, its chat tabs.
app.on("browser-window-focus", () => rebuildMenu());

void app.whenReady().then(async () => {
  if (!primaryInstance || PTY_SELFTEST) return;
  logLine("main", "main", `ReviewGate ${app.getVersion()} electron ${process.versions.electron} ${process.platform} ${sep}`);
  initI18n(app.getLocale(), process.platform); // MARK: wave4 w4-safety
  applyAppearance();
  // win32: an npm `claude.cmd` cannot be spawned without a shell (EINVAL) — resolve it before any engine starts.
  await detectWindowsClaude();
  // MARK: terminal-win — §57.17: PTY children the last run left behind (main died without its exit hook) end before any
  // new one starts; only the instance that holds the single-instance lock (never an e2e run beside the real app).
  let ptyLedger: PtyPidLedger | null = null;
  if (process.platform === "win32" && E2E === null && !E2E_TERMINAL) {
    ptyLedger = new PtyPidLedger({
      ...ledgerFile(app.getPath("userData")),
      table: windowsProcessTable(),
      terminate: windowsTerminate(),
      log: (level, msg) => logLine("main", level, msg),
    });
    void ptyLedger.cleanUp();
  }
  initWindows({ e2e: E2E, rebuildMenu, hidden: E2E_TERMINAL, ptyLedger });
  rebuildMenu();
  installIPC({
    engineFor,
    namedFor: (sender) => workbenchFor(sender)?.named.files() ?? [],
    allEngines: () => allWorkbenches().map((w) => ({ engine: w.engine, projectRoot: w.projectRoot, projectRepo: w.projectRepo ?? null })),
    findWindowFor,
    createWindow,
    openInNewWindow,
    focusProjectWindow,
    rebuildMenu,
    ptyHubFor: (sender) => workbenchFor(sender)?.pty, // MARK: terminal-win (§57.17)
    openEngineWithoutWindow, // MARK: task-rules (§75.10)
    closeProjectInWindow,
  });
  installNotifications({ focusWindow });
  installCrashNotice(); // MARK: crash-report: before the first window asks for it
  installReadiness(); // MARK: polish p-lifecycle (P5-sheets-44): the empty window's checklist
  // MARK: polish p-lifecycle (P5-sheets-49): at launch, then every 6 hours. §48 Windows: the restart waits for the windows
  // where Claude works or a card waits, and quits without asking (they are idle, or the user said Restart Now).
  if (!E2E && !E2E_TERMINAL)
    installUpdates({
      blockers: () =>
        allWorkbenches().flatMap((w) => {
          const reason = !w.closing && !w.win.isDestroyed() ? (closeGuardReason(w.engine.state) ?? (w.unsavedEdit ? ("editing" as const) : null)) : null;
          return reason ? [{ id: w.win.id, name: basename(w.projectRoot ?? w.projectPath ?? ""), reason }] : [];
        }),
      leaveEdits: async () => (await leaveEdits(allWorkbenches(), true)) !== false, // §83.7
      quit: () => {
        quitConfirmed = true;
        app.quit();
      },
      focus: (id) => {
        const win = BrowserWindow.fromId(id);
        if (win && !win.isDestroyed()) focusWindow(win);
      },
    });

  if (E2E_TERMINAL) {
    installTerminalE2E(process.env.REVIEWGATE_PROJECT ?? "", { createWindow: (o) => createWindow({ ...o, noStartScreen: true }), disposeAll, claudePath: () => loadSettings().claudePath }, e2eOutArg(process.argv));
    return;
  }

  if (E2E) {
    installE2E(E2E, { createWindow, disposeAll });
    createWindow({ e2eRole: "primary" });
    return;
  }
  if (process.env.REVIEWGATE_PROJECT) {
    createWindow({ project: process.env.REVIEWGATE_PROJECT, noStartScreen: true }); // §63.4: headless runs and the tours
    return;
  }
  // M19: no explicit project — reopen the last session's windows, else the empty state as before.
  if (!(await restoreWindows())) createWindow();
});
