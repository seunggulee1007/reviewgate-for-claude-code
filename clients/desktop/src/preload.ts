/**
 * `window.rg` (src/shared/ipc.ts `RGBridge`): commands → main, EngineEvents ← main, plus dialogs / settings / editor.
 * The renderer is sandboxed (src/main/windows.ts): this preload may only use `electron`'s
 * contextBridge / ipcRenderer and the sandbox's `process` subset (argv, platform) — no Node modules.
 */
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { EditBlock, EngineCommand, EngineEvent, PartialSeries, WorkbenchProgressEvent } from "@reviewgate/engine";
import type { AppSettings, DraftEditEvent, EditorKind, ExecutableKind, IdeKind, MenuAction, NotifyRequest, ProjectUI, RGBridge, UpdateStatus } from "./shared/ipc.js";
import type { NotificationClick } from "./shared/ipc.js"; // MARK: wave4b w4-notify
import type { CrashNotice } from "./shared/ipc.js"; // MARK: crash-report
import type { WorkbenchSetupReport } from "./shared/flowSettings.js"; // MARK: wave3 desktop-flow
import type { CloseGuardExtras } from "./shared/closeGuard.js"; // MARK: polish p-lifecycle (P1-chrome-01)
import type { MenuEnabled } from "./shared/menuState.js"; // MARK: polish p-lifecycle (P1-chrome-09)
import type { PtyExit, PtyOpen } from "./shared/ipc.js"; // MARK: terminal-win (§57.17)

function arg(name: string): string | undefined {
  const p = `--${name}=`;
  return process.argv.find((a) => a.startsWith(p))?.slice(p.length);
}

/** `{__error}` replies (a refusal in main) become rejections. */
async function unwrap<T>(p: Promise<unknown>): Promise<T> {
  const r = await p;
  if (r && typeof r === "object" && "__error" in r) throw new Error(String((r as { __error: unknown }).__error));
  return r as T;
}

const e2eRole = arg("rg-e2e") as "primary" | "secondary" | undefined;

const bridge: RGBridge = {
  send: (cmd: EngineCommand) =>
    void ipcRenderer.invoke("rg:cmd", cmd).then((r: { __error?: string } | undefined) => {
      // Main refused the command (src/main/ipcGuard.ts); surface it in the devtools console.
      if (r && typeof r === "object" && "__error" in r) console.warn(`rg:cmd ${cmd.type}: ${r.__error}`);
    }),
  request: async (cmd: EngineCommand) => {
    const r = (await ipcRenderer.invoke("rg:request", cmd)) as { __error?: string };
    if (r && typeof r === "object" && "__error" in r) throw new Error(r.__error);
    return r as never;
  },
  requestDetailed: async (cmd: EngineCommand) => {
    const r = (await ipcRenderer.invoke("rg:request", cmd)) as { __error?: string; __code?: string; __paths?: string[]; __partial?: PartialSeries; __version?: string; __reason?: EditBlock };
    if (r && typeof r === "object" && "__error" in r) {
      return { ok: false as const, error: String(r.__error), ...(typeof r.__code === "string" ? { code: r.__code } : {}), ...(Array.isArray(r.__paths) ? { paths: r.__paths.map(String) } : {}), ...(r.__partial && typeof r.__partial === "object" ? { partial: r.__partial } : {}), ...(typeof r.__version === "string" ? { version: r.__version } : {}), ...(typeof r.__reason === "string" ? { reason: r.__reason } : {}) };
    }
    return { ok: true as const, reply: r as never };
  },
  onEvent: (cb: (ev: EngineEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, ev: EngineEvent) => cb(ev);
    ipcRenderer.on("rg:evt", listener);
    // Replay the current snapshot: events emitted before this renderer loaded are gone.
    void ipcRenderer.invoke("rg:attach").then((state) => {
      if (state) cb({ type: "state", state });
    });
    return () => ipcRenderer.removeListener("rg:evt", listener);
  },
  onMenu: (cb: (a: MenuAction) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, a: MenuAction) => cb(a);
    ipcRenderer.on("rg:menu", listener);
    return () => ipcRenderer.removeListener("rg:menu", listener);
  },
  chooseDirectory: () => ipcRenderer.invoke("rg:chooseDirectory"),
  pickAddDirectory: () => ipcRenderer.invoke("rg:pickAddDirectory"), // §67.1
  saveExportFile: (name: string) => ipcRenderer.invoke("rg:saveExportFile", name), // §70.3
  openInEditor: (path: string, line: number | null, editor?: EditorKind) => ipcRenderer.invoke("rg:openInEditor", path, line, editor),
  openInIde: (ide: IdeKind, path: string, line: number, column: number) => ipcRenderer.invoke("rg:openInIde", ide, path, line, column),
  openExternal: (url: string) => ipcRenderer.invoke("rg:openExternal", url),
  openLog: () => ipcRenderer.invoke("rg:openLog"),
  showItemInFolder: (path: string) => ipcRenderer.invoke("rg:showItemInFolder", path),
  revealInProject: (path: string) => ipcRenderer.invoke("rg:revealInProject", path), // §84
  mcpConfigFile: (action: "stat" | "open" | "create", path: string) => ipcRenderer.invoke("rg:mcpConfigFile", action, path),
  openMarkdown: (path: string) => ipcRenderer.invoke("rg:openMarkdown", path), // MARK: wave4d w4d-config (§42.3)
  openGraphHtml: (path: string) => ipcRenderer.invoke("rg:openGraphHtml", path), // MARK: wave5 w5-graph (§43.3)
  getSettings: () => ipcRenderer.invoke("rg:getSettings"),
  setSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke("rg:setSettings", patch),
  pickExecutable: (kind: ExecutableKind) => unwrap(ipcRenderer.invoke("rg:pickExecutable", kind)),
  clearExecutable: (kind: ExecutableKind) => unwrap(ipcRenderer.invoke("rg:clearExecutable", kind)),
  // MARK: wave3 desktop-session — §36.8
  pinClaudeVersion: (version: string) => unwrap(ipcRenderer.invoke("rg:pinClaudeVersion", version)),
  setUI: (hash: string, patch: ProjectUI) => ipcRenderer.invoke("rg:setUI", hash, patch),
  openWorkbenchWindow: (path: string, setupReport?: WorkbenchSetupReport, draft?: string, created?: boolean, autoSend?: boolean) =>
    ipcRenderer.invoke("rg:openWorkbenchWindow", path, setupReport ?? null, draft ?? null, created === true, autoSend === true),
  // MARK: wave3 desktop-flow — §36.12 a new workbench's failed setup, §36.14 PR comments into another window's composer
  takeWorkbenchSetupReport: (paths: string[]) => ipcRenderer.invoke("rg:takeWorkbenchSetupReport", paths),
  composeInWindow: (path: string, text: string) => ipcRenderer.invoke("rg:composeInWindow", path, text),
  takeWorkbenchDraft: (paths: string[]) => ipcRenderer.invoke("rg:takeWorkbenchDraft", paths), // §9 New Chat in a Workbench
  takeTaskAutoSend: (paths: string[]) => ipcRenderer.invoke("rg:takeTaskAutoSend", paths), // MARK: task-rules — §75.4
  // MARK: task-rules — §75.10: the run's engine on another base project
  taskBaseOpen: (path: string) => ipcRenderer.invoke("rg:taskBase:open", path),
  taskBaseRequest: async (cmd: EngineCommand) => {
    const r = (await ipcRenderer.invoke("rg:taskBase:request", cmd)) as { __error?: string; __code?: string; __paths?: string[] };
    if (r && typeof r === "object" && "__error" in r) return { ok: false as const, error: String(r.__error), ...(typeof r.__code === "string" ? { code: r.__code } : {}), ...(Array.isArray(r.__paths) ? { paths: r.__paths.map(String) } : {}) };
    return { ok: true as const, reply: r as never };
  },
  onTaskBaseProgress: (cb: (ev: WorkbenchProgressEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, ev: WorkbenchProgressEvent) => cb(ev);
    ipcRenderer.on("rg:taskBase:progress", listener);
    return () => ipcRenderer.removeListener("rg:taskBase:progress", listener);
  },
  taskBaseClose: () => ipcRenderer.invoke("rg:taskBase:close"),
  openInNewWindow: (path?: string) => ipcRenderer.invoke("rg:openInNewWindow", path),
  focusProjectWindow: (path: string) => ipcRenderer.invoke("rg:focusProjectWindow", path),
  closeProjectInWindow: (path: string) => ipcRenderer.invoke("rg:closeProjectInWindow", path),
  toolchainInfo: () => ipcRenderer.invoke("rg:toolchainInfo"),
  logError: (message: string) => ipcRenderer.invoke("rg:logError", message),
  copyText: (text: string) => ipcRenderer.invoke("rg:copyText", text),
  // MARK: composer parity — §56.3 Ctrl+G: the draft in an external editor, each save back here
  draftEditStart: (text: string) => ipcRenderer.invoke("rg:draftEditStart", text),
  draftEditFinish: (id: string) => ipcRenderer.invoke("rg:draftEditFinish", id),
  onDraftEdit: (cb: (ev: DraftEditEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, ev: DraftEditEvent) => cb(ev);
    ipcRenderer.on("rg:draftEdit", listener);
    return () => ipcRenderer.removeListener("rg:draftEdit", listener);
  },
  // MARK: polish p-foundation — P1-chrome-24 a dropped folder's path, P4-composer-40 an image to the clipboard
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  copyImage: (dataUrl: string) => ipcRenderer.invoke("rg:copyImage", dataUrl),
  pickImages: () => ipcRenderer.invoke("rg:pickImages"),
  // MARK: polish p-lifecycle — P1-chrome-01: the page's part of the close / quit question (main waits at most 0.6 s)
  onCloseGuardQuery: (provide: () => CloseGuardExtras) => {
    const listener = (_e: Electron.IpcRendererEvent, id: number) => {
      let extras: CloseGuardExtras | null = null;
      try {
        extras = provide();
      } catch {
        // A page that cannot say counts as having nothing to lose; closing is never blocked by it.
      }
      ipcRenderer.send("rg:closeGuardExtras", id, extras);
    };
    ipcRenderer.on("rg:closeGuardQuery", listener);
    return () => ipcRenderer.removeListener("rg:closeGuardQuery", listener);
  },
  // §83.7: the file editor's unsaved text, and main's question about it before the window goes
  reportUnsavedEdit: (name: string | null) => ipcRenderer.send("rg:unsavedEdit", name),
  onLeaveEdit: (ask: (keep: boolean) => Promise<boolean | "saved">) => {
    const listener = (_e: Electron.IpcRendererEvent, id: number, keep: boolean) => {
      ipcRenderer.send("rg:leaveEditHeard", id);
      void ask(keep).then(
        (ok) => ipcRenderer.send("rg:leaveEditAnswer", id, ok),
        () => ipcRenderer.send("rg:leaveEditAnswer", id, false),
      );
    };
    ipcRenderer.on("rg:leaveEdit", listener);
    return () => ipcRenderer.removeListener("rg:leaveEdit", listener);
  },
  // MARK: polish p-lifecycle — P1-chrome-03: main asks before the page switches or closes its project
  confirmProjectChange: (change: "switch" | "close", extras: CloseGuardExtras) => ipcRenderer.invoke("rg:confirmProjectChange", change, extras),
  // MARK: polish p-lifecycle — P5-sheets-44: what the first screen checks (main finds it)
  readiness: () => ipcRenderer.invoke("rg:readiness"),
  // MARK: polish p-lifecycle — P1-chrome-09: what this page's menu items can do now
  reportMenuState: (state: MenuEnabled) => ipcRenderer.send("rg:menuState", state),
  // MARK: polish p-lifecycle — P1-chrome-13: main says something happened (Help › Copy Diagnostics)
  onToast: (cb: (text: string) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, text: unknown) => {
      if (typeof text === "string" && text.length > 0) cb(text.slice(0, 300));
    };
    ipcRenderer.on("rg:toast", listener);
    return () => ipcRenderer.removeListener("rg:toast", listener);
  },
  // MARK: polish p-lifecycle — P5-sheets-49: a newer release for the banner
  updateStatus: () => ipcRenderer.invoke("rg:updateStatus"),
  onUpdateStatus: (cb: (status: UpdateStatus) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, status: UpdateStatus) => cb(status);
    ipcRenderer.on("rg:updateStatus", listener);
    return () => ipcRenderer.removeListener("rg:updateStatus", listener);
  },
  openUpdate: () => ipcRenderer.invoke("rg:openUpdate"),
  dismissUpdate: () => ipcRenderer.invoke("rg:dismissUpdate"),
  // §48 Windows: the in-app install
  installUpdate: () => ipcRenderer.invoke("rg:installUpdate"),
  cancelUpdate: () => ipcRenderer.invoke("rg:cancelUpdate"),
  restartNowForUpdate: () => ipcRenderer.invoke("rg:restartNowForUpdate"),
  dismissUpdateNotice: (which: "install" | "notice") => ipcRenderer.invoke("rg:dismissUpdateNotice", which),
  checkUpdatesNow: () => ipcRenderer.invoke("rg:checkUpdatesNow"),
  checkUpdateAgain: () => ipcRenderer.invoke("rg:checkUpdateAgain"),
  focusUpdateBlocker: (id: number) => ipcRenderer.invoke("rg:focusUpdateBlocker", id),
  updateNotes: (version: string) => ipcRenderer.invoke("rg:updateNotes", version),
  // MARK: crash-report — the last run's crash
  crashNotice: () => ipcRenderer.invoke("rg:crashNotice"),
  onCrashNotice: (cb: (notice: CrashNotice | null) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, notice: CrashNotice | null) => cb(notice);
    ipcRenderer.on("rg:crashNotice", listener);
    return () => ipcRenderer.removeListener("rg:crashNotice", listener);
  },
  sendCrashReport: () => ipcRenderer.invoke("rg:sendCrashReport"),
  copyCrashReport: () => ipcRenderer.invoke("rg:copyCrashReport"),
  closeCrashNotice: () => ipcRenderer.invoke("rg:closeCrashNotice"),
  notify: (req: NotifyRequest) => ipcRenderer.invoke("rg:notify", req),
  // MARK: wave4b w4-notify — §39.6
  onNotificationClick: (cb: (click: NotificationClick) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, click: NotificationClick) => cb(click);
    ipcRenderer.on("rg:notificationClick", listener);
    return () => ipcRenderer.removeListener("rg:notificationClick", listener);
  },
  onNotificationTrouble: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("rg:notificationTrouble", listener);
    return () => ipcRenderer.removeListener("rg:notificationTrouble", listener);
  },
  openNotificationSettings: () => ipcRenderer.invoke("rg:openNotificationSettings"),
  // §39.7: a sound per kind of notification
  onPlaySound: (cb: (bytes: Uint8Array) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, bytes: Uint8Array) => cb(bytes);
    ipcRenderer.on("rg:playSound", listener);
    return () => ipcRenderer.removeListener("rg:playSound", listener);
  },
  notificationSounds: () => ipcRenderer.invoke("rg:notificationSounds"),
  notificationSoundPreview: (choice: string) => ipcRenderer.invoke("rg:notificationSoundPreview", choice),
  // MARK: wave4 w4-install (daily-17)
  recentProjects: () => ipcRenderer.invoke("rg:recentProjects"),
  removeRecentProject: (path: string | null) => ipcRenderer.invoke("rg:removeRecentProject", path),
  sep: process.platform === "win32" ? "\\" : "/",
  locale: arg("rg-locale") ?? "en",
  platform: process.platform,
  e2e: e2eRole ? { role: e2eRole, project: arg("rg-project") ?? "" } : null,
  e2eReport: (result: unknown) => ipcRenderer.send("rg:e2e:report", result),
  e2eReadFile: (path: string) => ipcRenderer.invoke("rg:e2e:readFile", path),
  e2eScreenshot: (name: string) => ipcRenderer.invoke("rg:e2e:screenshot", name),
  e2eOpenSecondary: () => ipcRenderer.invoke("rg:e2e:openSecondary"),
  e2eGitLog: () => ipcRenderer.invoke("rg:e2e:gitLog"),
  // MARK: terminal-win — PROTOCOL §57.17: PTYs in main; requests invoke, bytes / sizes / acks are one-way sends
  pty: {
    info: () => ipcRenderer.invoke("rg:pty:info"),
    open: (req: PtyOpen) => ipcRenderer.invoke("rg:pty:open", req),
    restart: (ptyId: string) => ipcRenderer.invoke("rg:pty:restart", ptyId),
    kill: (ptyId: string) => ipcRenderer.invoke("rg:pty:kill", ptyId),
    attach: (ptyId: string) => ipcRenderer.invoke("rg:pty:attach", ptyId),
    list: () => ipcRenderer.invoke("rg:pty:list"),
    input: (ptyId: string, data: string) => ipcRenderer.send("rg:pty:input", ptyId, data),
    resize: (ptyId: string, cols: number, rows: number) => ipcRenderer.send("rg:pty:resize", ptyId, cols, rows),
    ack: (ptyId: string, chars: number) => ipcRenderer.send("rg:pty:ack", ptyId, chars),
    focus: (focused: boolean) => ipcRenderer.send("rg:pty:focus", focused),
    detectRuns: () => ipcRenderer.invoke("rg:run:detect"), // MARK: c-panel (§57.18)
    onData: (cb: (ptyId: string, data: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, ptyId: string, data: string) => cb(ptyId, data);
      ipcRenderer.on("rg:pty:data", listener);
      return () => ipcRenderer.removeListener("rg:pty:data", listener);
    },
    onExit: (cb: (e: PtyExit) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, ev: PtyExit) => cb(ev);
      ipcRenderer.on("rg:pty:exit", listener);
      return () => ipcRenderer.removeListener("rg:pty:exit", listener);
    },
  },
};

contextBridge.exposeInMainWorld("rg", bridge);
contextBridge.exposeInMainWorld("rgInitialProject", arg("rg-project") ?? null);
// MARK: task-start — §63.4: the app opened this window with work of its own; its first project skips the start screen.
contextBridge.exposeInMainWorld("rgNoStartScreen", process.argv.includes("--rg-no-start-screen"));
