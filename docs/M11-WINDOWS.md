# M11 — Windows desktop client (Electron)

`clients/desktop/` is the Windows-first ReviewGate client: the same in-process engine as the sidecar
(`@reviewgate/engine`, docs/M9-ENGINE.md §3.2) inside Electron's main process, one engine per
window (a window is a workbench, docs/M10-WORKBENCHES.md), a React renderer that mirrors the Mac app
(Sidebar · diff pane · chat) with Monaco for side-by-side diffs. It runs on macOS for development.

## Build / run / package

```sh
npm ci                                    # repo root (workspaces: engine, sidecar, clients/*)
npm run typecheck -w clients/desktop      # renderer + main tsconfigs
npm test -w clients/desktop               # vitest: src/main/*.test.ts (settings / IPC / cmd.exe quoting / claude.cmd / orphans)
npm run dev -w clients/desktop            # vite HMR + esbuild watch + electron
npm run build -w clients/desktop          # dist/main/main.mjs, dist/main/preload.cjs, dist/renderer/
npm run dist:win -w clients/desktop       # NSIS installer → clients/desktop/release/ReviewGate Setup <version>.exe
npm run dist:mac -w clients/desktop       # unsigned .app → clients/desktop/release/mac-arm64/ReviewGate.app (dev only)
REVIEWGATE_PROJECT=/path/to/repo npm run dev -w clients/desktop   # open a project in the first window
```

- Node ≥ 20 is only needed to build; the packaged app bundles Electron's Node.
- `dist:win` builds on macOS without wine: `electron-builder.yml` sets `win.signAndEditExecutable: false`
  (no rcedit → the exe keeps Electron's icon/version resource). No code signing; SmartScreen will warn.
- A release's installer is built on Windows by `.github/workflows/windows-installer.yml`, started by publishing the
  release (or by hand: `gh workflow run windows-installer.yml -f tag=vX.Y.Z`). There rcedit runs
  (`-c.win.signAndEditExecutable=true`), so the exe carries the app icon and version. It is named
  `ReviewGate-Setup-<version>.exe`, installed silently and launched once (still running after 20 s; a screenshot is
  the run's `smoke-screenshot` artifact), then attached to the release with its `.sha256`. Still unsigned.
- `dist:mac` uses `CSC_IDENTITY_AUTO_DISCOVERY=false` semantics (`mac.identity: null`) → unsigned, for local runs only.
- Nothing external is bundled: the engine spawns `claude`, `gh` and `git` from `PATH` (or the paths in Settings → Advanced).
  `electron-builder.yml` excludes `node_modules/@anthropic-ai/claude-agent-sdk-*/**` for every target: those
  optional SDK packages hold a ~200 MB native claude per platform that ReviewGate never runs (the engine always
  passes `pathToClaudeCodeExecutable` = the located claude and fails with `cli_not_found` when there is none), and a
  mac-built Windows installer used to carry the **darwin-arm64** one. No win32 package is needed either.

### Terminal: node-pty and xterm.js (Stage 3, PROTOCOL §57.17)

- **Pins (exact).** `node-pty` 1.1.0 (a `dependency`: it ships) and `@xterm/xterm` 6.0.0 with `@xterm/addon-fit` 0.11.0,
  `-webgl` 0.19.0, `-unicode11` 0.9.0, `-web-links` 0.12.0, `-search` 0.16.0, `-clipboard` 0.2.0 (`devDependencies`:
  vite bundles them into the renderer, as with Monaco and React). Licences: `clients/desktop/THIRD_PARTY_NOTICES.md`,
  shipped next to the app as `resources/THIRD_PARTY_NOTICES.md` (`extraResources`).
- **No rebuild for Electron.** node-pty 1.1.0 is built with node-addon-api (N-API), so its prebuilds
  (`prebuilds/{win32-x64,win32-arm64,darwin-x64,darwin-arm64}`) load in Electron 44 as they are; `npmRebuild: false`
  stays. win32-x64 carries ConPTY itself (`prebuilds/win32-x64/conpty/{conpty.dll,OpenConsole.exe}`), which the app always
  uses (`useConptyDll`). If a future node-pty drops prebuilds: `npx @electron/rebuild -f -w node-pty -v 44.5.1`.
- **Linux (CI only).** There is no linux prebuild: `npm ci` compiles it with node-gyp (python, make, g++ — present on the
  GitHub ubuntu runner). npm ≥ 11.19 blocks dependency install scripts unless `allowScripts` lists them, so the root
  `package.json` allows `node-pty@1.1.0` (and only it). Bumping node-pty means bumping that entry too.
- **Loading** (`main/pty/nodePty.ts`): lazily, once per process. Packaged: `require(<resources>/app.asar.unpacked/
  node_modules/node-pty)` by path; development: `require("node-pty")`. On Windows it needs build ≥ 18309 (Windows 10
  1903) — below that there is no PTY ("Terminal chat needs Windows 10 1903 or later"; winpty is never used). The result
  is hello's `capabilities.terminalChat` and `rg:pty:info`. macOS (development): the darwin prebuild's `spawn-helper`
  comes without its executable bit (`posix_spawnp failed`); the loader sets it back.
- **Self-test.** `ReviewGate.exe --rg-pty-selftest=<out.json>` (or `npx electron clients/desktop --rg-pty-selftest=…`)
  loads node-pty, runs `%ComSpec% /d /c echo rg-pty-ok` through ConPTY with the bundled `conpty.dll`, writes
  `{ok, nodePtyDir, conptyDll, openConsole, electron, osBuild, error?}` and exits 0 / 1. It runs before the
  single-instance lock (a running ReviewGate is not disturbed) and opens no window and no settings. CI runs it on Windows
  after the desktop build (`npx electron clients/desktop --rg-pty-selftest=…`, ci.yml) and in the silently installed app
  (windows-installer.yml), which also checks that node-pty's `lib`, `conpty.node`, `conpty.dll`, `OpenConsole.exe` and
  `resources/THIRD_PARTY_NOTICES.md` shipped and that no `.pdb`, `src`, `deps`, `third_party`, `win32-arm64` or `darwin-*`
  did. `OpenConsole.exe` joins the Defender process exclusions of the CI job.
- **Packaging.** `asarUnpack: node_modules/node-pty/**` — the `.node` files, the conout worker thread, `conpty.dll` /
  `OpenConsole.exe` and the console-list agent must be real files; main requires node-pty from
  `resources/app.asar.unpacked/node_modules/node-pty` by path. Excluded: node-pty's `src`, `deps` (winpty sources),
  `third_party` (a second ConPTY copy), `scripts`, `typings`, `binding.gyp`, every `.pdb`, `node-addon-api`, and the
  other OS's prebuilds (win: `darwin-*` and `win32-arm64`; mac: `win32-*`).
- **No fuse that disables RunAsNode**: node-pty's console-list agent `fork()`s, and the engine's `cli.js` version probe
  runs Electron as Node.

## Layout of `clients/desktop/src`

| Path | Role |
|---|---|
| `main/main.ts` | app lifecycle, one `ReviewEngine` per `BrowserWindow`, `rg:cmd` / `rg:request` / `rg:evt` IPC, file logger, `--e2e` |
| `main/menu.ts` | File / View / Help menus (Help → Copy Diagnostics, Logs Folder) |
| `main/settings.ts` | `userData/settings.json` (same keys as the Mac `AppSettings`) → engine `Settings`; win32 claude detection |
| `main/settingsGuard.ts` | which settings keys / values the renderer may write; executable-path validation |
| `main/navigationGuard.ts`, `main/ipcGuard.ts` | app-only navigation, no popups / webviews; engine-command allowlist, http(s)-only external URLs |
| `main/editor.ts`, `main/winCmd.ts` | Open in VS Code / IntelliJ; cmd.exe quoting for `.cmd` / `.bat` shims |
| `main/winClaude.ts` | resolves an npm `claude.cmd` shim to a spawnable program |
| `main/orphans.ts` | child-process listing for the e2e (ps / PowerShell CIM / wmic) |
| `main/update.ts`, `main/updateDownload.ts`, `main/updateVerify.ts`, `main/updateInstall.ts` | PROTOCOL §48: the release check and the in-app update (download from GitHub hosts, checksum / name / version / PE checks, the wait for Claude, the installer after the engines stop, the launch's notice) |
| `main/pty/` | PROTOCOL §57.17: `nodePty.ts` (loading, availability), `selftest.ts` (`--rg-pty-selftest`), `terminalLaunch.ts` (claude / shell launches), `ptyHub.ts` (a window's PTYs, flow control, lifecycle), `ptyWindow.ts` (the hub wired to Electron) |
| `main/editLeave.ts` | PROTOCOL §83.7: a window close, a quit and an update's restart ask in the window whose file editor has unsaved text (the page says so with `rg:unsavedEdit`); text typed in a window after its answer, while another one is asked, is asked about again; a page that does not answer in 1.5 s is asked about by main itself. The end of the Windows session asks nothing |
| `main/e2e.ts` | `--e2e` harness: report / screenshot / secondary-window IPC, orphan-process count, exit code |
| `preload.ts`, `shared/ipc.ts` | the `window.rg` bridge |
| `renderer/App.tsx` | layout: Sidebar (Changes \| PRs) · `DiffPane` / `PRDetail` · `ChatPane` · `<Dialogs />`; empty state with recents; menu actions — each pane inside an `ErrorBoundary` |
| `renderer/store.ts` | zustand: last `ReviewState` + transcript, selection, diff caches, dialogs |
| `renderer/fileEdit/` | PROTOCOL §83, a project file edited in the diff pane's place: `editModel.ts` (states, reasons, the start line — pure), `editStore.ts` (the one file being edited: its version, saves, what is in the way; the question before it closes — a save that waits for the engine, behind a commit's hook say, shows there as "Saving…" and can be left; after a save without an answer it looks at the file before anything is sent again), `editGuard.ts` (what the store's actions ask before they replace the editor; imports nothing), `editDoc.ts` (the Monaco model and options), `EditPane.tsx`, `EditButton.tsx` (Edit, "Edit here", Ctrl+E) |
| `renderer/diagnostics/` | PROTOCOL §85, the editor's compile and lint errors: `diagModel.ts` (which answer is the editor's, a diagnostic as a Monaco mark, counts, F8 — pure), `diagStore.ts` (`file_diagnostics` as the editor's text changes, the answer for the text on screen), `diagEditor.ts` (follows the editor's text, draws each source's squiggles and the gutter), `DiagnosticsBar.tsx` ("오류 N · 경고 M", the language server's state, the problems list; the compile check's button, result, output and consent question), `buildModel.ts` / `buildStore.ts` (the Java / Kotlin compile check: the latest run, consent, on save), `lintStore.ts` (ESLint's consent question, §85.10) |
| `renderer/tree/` | PROTOCOL §84, the folder tree at the window's far left: `treeModel.ts` (open folders, rows with the review's marks, the keys, what a `treeVersion` change asks again, when the column steps aside — pure), `treeStore.ts` (the `list_dir` requests, the open folders per project, visibility and width for the app), `FolderTree.tsx` (the column, its menu), `FolderTreeHost.tsx` (Ctrl+Shift+E, the View item, the divider, stepping aside for the review) |
| `renderer/e2e.ts` | the scripted scenario (below), driven through the store |
| `renderer/i18n/` | `ko.json` generated by `scripts/gen-i18n.mjs` from both `Localizable.xcstrings` + `ko.extra.json` |

`hello` (protocol v2, `client: "windows"` on win32) is sent by the main process right after the engine is
created; the renderer only subscribes (`window.rg.onEvent` replays the current snapshot via `rg:attach`)
and opens the initial project (`REVIEWGATE_PROJECT` → `--rg-project` → `window.rgInitialProject`).

## Renderer trust and Windows hardening (2026-10-20)

The renderer is treated as untrusted input to main:

- **Sandboxed renderer** — `sandbox: true` (+ `app.enableSandbox()`), `contextIsolation: true`, `nodeIntegration: false`,
  `nodeIntegrationInWorker: false`, `webviewTag: false`. The preload uses only `contextBridge` / `ipcRenderer` and the
  sandbox's `process.argv` / `process.platform` (`window.rg.sep` no longer comes from `node:path`).
- **Settings** — `rg:setSettings` keeps only the keys a Settings control writes, each type- and range-checked
  (`settingsGuard.ts`); everything else (`openWindows`, `recentProjects`, `cachedCapabilities`, `ui`, unknown keys) is
  dropped and logged. **`claudePath` / `ghPath` / `gitPath` are not renderer-writable**: Settings → Advanced → Toolchain
  overrides shows the path with **Choose…** (main's native file dialog → absolute, existing regular file, executable off
  Windows, named `claude` / `gh` / `git` — on Windows `claude.exe` / `claude.cmd`, `gh.exe`, `git.exe`) and
  **auto-detect** (clear). A stored override that fails the same check is ignored at load (logged).
- **Navigation** — every webContents (`web-contents-created`): `will-navigate` / `will-redirect` to anything but the
  renderer's own `index.html` (or the vite dev server origin under `npm run dev`) is cancelled — http(s) links open in
  the OS browser through the `rg:openExternal` allowlist; `window.open` is denied; `<webview>` never attaches.
- **CSP** — adds `object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'`; the packaged build's
  `connect-src` is `'self'` only (a vite build plugin strips the dev server's HMR socket, which `npm run dev` keeps).
- **Open in Editor** — only an absolute path and a positive line reach a spawn.
- **Show in Explorer** — `rg:showItemInFolder` (the sidebar's project folder, a permission card's file, an MCP server's
  config file, a mod's folder) shows a path only when it is inside the window's project, workbench or `/add-dir` folders
  or the app's own folders (`userData`, `crashDumps`), or is one the window's engine named (the file of a permission it
  asked about this session — waiting, answered or in a restored transcript, the last 500 kept in main — a mod, a
  `.mcp.json` of the project or a folder above it, the file that defines each MCP server of its last list — an inherited
  `.mcp.json` above a worktree's main checkout too — the CLI's `.claude.json`) — first by the path alone, so a
  `\\host\share` path outside them never reaches the disk, then by real paths (no symlink out; a named file that is
  itself a link — a dotfile kept elsewhere — is shown as the link in its folder's real path, never followed), compared
  as written — a real path has the disk's own case. The path-alone check goes part by part (never `path.win32.relative`,
  whose JS case folding makes the Kelvin sign U+212A a `k`), folding only A–Z on Windows: NTFS folds other letters by
  its own table, so a name that differs only in, say, `É` / `é` is refused rather than guessed; the links read are the
  path's own parts. A real path is the system's (`realpathSync.native`), else Node's own walk, which some RAM and
  virtual drives need — from then on for every path of the check, and since that walk keeps the case as written, those
  paths compare with A–Z folded (only A–Z). A `\\host\share` path is shown only under a root on a share, and a named
  file on a share only on the share of such a root. Before the real path, the links on the way are read as Windows
  follows them: each is replaced by where it leads — itself read the same way, before anything is read through it — and
  the parts after it go on from there, so a relative link is read from the folder it really is in (at most 40 links).
  The deepest allowed folder (the drive, for a named file) is reached that way first, through a link to a share it may
  be on; below it a link is followed only when it leads to a relative path, `X:\…` or `\\?\X:\…`, or to a share under an
  allowed root — an allow-list, so `\\?\GLOBALROOT\…`, `\\.\…` and the rest are refused. (A volume's mount point is a
  folder to Node, not a link, and is passed like one.) A path not on disk (a Write permission's file not written yet)
  shows the nearest folder above it that is, by its real path, when that folder is inside an allowed one (a named file's
  own folder is not allowed by the name alone). `\\?\` / `\\.\`, drive- or root-relative paths, `.` / `..` parts, a
  stream name and control characters are refused; the renderer gets "shown" or why not (`main/revealInProject.ts`
  `showTarget`). Left open: the disk can change between the checks and the shell's own look (a link made in that
  moment), and Windows drops a name's trailing dots and spaces, which the path-alone check does not (`a.` is not `a` to
  it: an allowed folder named so is refused; a link is read by the name Windows reads, and the real-path check still
  applies). The folder tree's own item sends a repo-relative path instead (§84.6), whose links main reads the same way
  before the real path (`revealTarget`).
- **Electron 44.5.1** (was 33.4.11, EOL). `console-message` uses the event details (positional args are deprecated).

Windows-specific:

- **`claude.cmd`** — Node ≥ 18.20.2 / 20.12.2 refuses to spawn `.cmd` / `.bat` without a shell (EINVAL). Main resolves
  the npm shim before the engine sees it (`winClaude.ts`, at startup for the PATH one and for an override): the `.exe` the
  shim runs → a native `claude.exe` inside `node_modules/@anthropic-ai/claude-code` → the shim itself when only `cli.js`
  exists (the engine then runs `cli.js` under Electron-as-node, `session/claude.ts resolveClaudeExecutable`) →
  `%USERPROFILE%\.local\bin\claude.exe`. In that `cli.js` case the engine's `claude --version` probe still execFile()s
  the shim and gets no version (cosmetic; engine change below).
- **Open in VS Code / IntelliJ** — `code.cmd` / `idea.bat` run as `cmd.exe /d /s /c ""<exe>" <args>"` with every argument
  quoted and `^`-escaped twice (cross-spawn's scheme, `winCmd.ts`), so spaces, `&`, `^`, `%VAR%`, `( )`, `!` and Korean
  in a path arrive unchanged (unit tests model cmd.exe's two parses + CommandLineToArgvW).
- **ErrorBoundary** — around the root and the sidebar, banners, diff / history / PR / start panes, chat, agent panel and
  dialogs: one pane crashing shows "화면 오류가 발생했어요" with **다시 그리기** (remount) / **로그 복사**; the error, plus
  `window.onerror` / unhandled rejections, goes to the main log (`[w<id>:error] renderer: …`).
- **e2e orphans on Windows** — `tasklist` has no parent-pid column, so children of main are listed with
  `Get-CimInstance Win32_Process -Filter "ParentProcessId=<pid>"` (wmic fallback); Electron / ReviewGate helpers and
  `conhost.exe` are excluded.

Verified on macOS 15 (2026-10-20, Electron 44.5.1): `npm test` 41 passed; typecheck + build clean; a smoke launch
(scratch `userData`) showed `sandbox: true`, `typeof process/require === "undefined"` in the page, `setSettings({claudePath})`
ignored, navigation to `file:///etc/hosts` and `window.open` blocked, a forced Sidebar error rendering the recovery UI while
the other panes stayed and Redraw restoring it (logged as `[w1:error] renderer: [Sidebar] …`); the full `--e2e` passed —
`{"ok": true, "turns": 13, "cost": 0.4963, "contextTokens": 45280, "maxStateBytes": 18468, "collectRetries": 0, "orphans": 0}`,
115 steps, exit 0. `dist:mac` → `ReviewGate.app` 317 MB (was 441 MB) with no `claude-agent-sdk-*` package in the asar or
`app.asar.unpacked`. `dist:win` was not re-run (it downloads the win32 Electron zip).

Engine-side follow-up (not changed here; engine/ is owned elsewhere): `platform/toolchain.ts versionOf` should run a
`.cmd` through `cmd.exe /d /s /c` (or `resolveClaudeExecutable`'s `cli.js` + `ELECTRON_RUN_AS_NODE`) so the version shows
for a cli.js-only npm install; `platform/win32.ts openTerminal` passes `command` to `cmd /c start cmd /k` unescaped
(fine for its fixed `gh auth login …` strings, unsafe for anything user-derived).

## Engine paths on Windows (2026-10-20)

Design (docs/PROTOCOL.md §20; `engine/src/platform/paths.ts`):
- Repo-relative paths on the wire stay POSIX (`src/a.ts`). Absolute paths (`project.root`, workbench paths, lock /
  gitdir paths, `changedOutside`, `toolFiles`) are native: `C:\Users\x\repo`, drive letter uppercased. Every path taken
  from git (`C:/…`, MSYS `/c/…`) goes through `toNativeAbs`. Before this change `project.root` and the worktree list
  were git's `C:/…` while paths built by Node were `C:\…`, so equality checks failed (`isCurrent`, worktree removal,
  the switch_project wait, the lock-conflict path) and the managed-worktree hash depended on the spelling.
- No string-prefix containment anywhere: `isInside` / `toRepoRelative` / `normalizeForCompare` resolve symlinks and,
  on Windows, 8.3 short names (`realpathSync.native`), then compare component by component — case-insensitive, both
  separators, `\\?\` / `\\.\` / `\??\` prefixes, trailing dots/spaces dropped.
- Security-relevant fixes on Windows (each was a real hole before):
  - **Containment** (`preEdit` / `canUseTool` outside-the-project `ask`): the old check compared `C:/…` (realpath with
    `/`) against the root, case-sensitively; `C:\REPO\x` or `c:\repo\x` for a repo at `C:\repo` counted as outside
    (spurious ask) and, worse, plan-file auto-allow and the review's tool attribution silently failed. Alternate data
    streams (`a.txt:hidden`, `src::$INDEX_ALLOCATION\x`) — content git never sees, i.e. a review bypass — device names
    (`NUL`, `COM1.txt`) and device namespaces (`\\.\pipe\…`, `\\?\Volume{…}`) are never inside: they always ask.
  - **`.git` detection**: `.git.`, `.git ` (Windows strips trailing dots/spaces), `.git::$INDEX_ALLOCATION`,
    `.git:stream` and the 8.3 alias `GIT~1` are `.git`; a `--separate-git-dir` path is matched by component, so
    `gd::$INDEX_ALLOCATION\hooks\x` is inside the git dir `gd`. Before, `C:\repo\.git.\hooks\pre-commit` (Windows
    writes it to `.git\hooks`) was neither a `.git` component nor outside the root, so the edit was auto-allowed.
  - **Plan files** (`<home>/.claude/plans/`): matched with `toRepoRelative`, so a native plans dir no longer fails the
    auto-allow (it denied plan writes on Windows) and a stream / lookalike folder never gets it.
  - **`cannot_remove_current`** compares canonical paths, so another spelling of the current worktree is still refused.
- `turn_end.toolFiles` and the post-Bash "explained by an edit" set are keyed by `normalizeForCompare`, so an Edit of
  `c:/repo/a.ts` and a post-Bash `C:\repo\a.ts` are one file.
- `writeBlob` (restore fallback) recreates a symlink entry as a symlink on Windows when the repository has
  `core.symlinks=true`; otherwise (Git for Windows' default) it writes the target text, as git itself does there.

Engine tests on windows-latest (`.github/workflows/ci.yml`, no `continue-on-error`):
- The win32 path rules are pure (`path.win32` + an explicit flavor) and run on every OS (`test/platform.paths.test.ts`).
- Skips, each only when the capability is really missing (probed): the two symlink tests in `engine.hunks.test.ts`
  (`fs.symlink` fails without the privilege; the runner has it, so they run there with `core.symlinks=true`); exec-bit
  assertions where `chmod` cannot set the bit (Windows) — the mode-only refusal of `reject_hunks` is covered there by
  a change recorded through the index (`git update-index --chmod=+x`, `core.fileMode=false`), which is how a mode change
  reaches git on Windows at all. Remaining win32 skips (6 of 588 on the runner): the two exec-bit tests in
  `git.checkpoint.test.ts` (no executable bit), SIGTERM→SIGKILL escalation in `util.exec.test.ts` (Windows has no
  catchable SIGTERM), the POSIX `locateToolchain` fixture and the darwin-only login-shell test in `platform.test.ts`,
  and the opt-in live `gh` suite (`GH_LIVE=1`, skipped everywhere). The `exec` and `gh auth status` tests now use node
  children / a node-based fake `gh.exe` and run on Windows too.
- Test-environment fixes, not product changes: a fake `gh.exe` (node.exe hard-linked + a `NODE_OPTIONS --require`
  preload, since execFile cannot start a script or `.cmd`), a node clean/smudge filter instead of MSYS `sed`, explicit
  `core.autocrlf` / `core.symlinks` in temp repos, and `rmSync` retries for EPERM/EBUSY after a child exits.
- Client note: the Electron renderer's tool-path → repo-relative matching (`clients/desktop/src/renderer/paths.ts`) now
  folds case for Windows roots. Per-project UI settings are keyed by a hash of `project.root`; on Windows that string
  changed from `C:/…` to `C:\…`, so UI state saved by an earlier Windows build is not found once (layout only). The Swift
  Mac app only ever sees POSIX paths and is unaffected.

## Verified on macOS (real engine + real `claude`)

`REVIEWGATE_PROJECT=/tmp/rg-scratch npx electron . --e2e` runs `src/renderer/e2e.ts`:

1. wait `state.project` + `session.open` + `gate.canSend`
2. `send "Reply with the word pong only"` → `turn_end`
3. `send "Append one new line containing exactly the word 'electron' at the very end of README.md (it must become the last line of the file), and create e1.txt with 3 lines. Do only that."` → `gate.phase == "reviewing"` (any permission card is auto-allowed by the script)
3a. `session_new` during the pending review (docs/PROTOCOL.md §9) → accepted, the review list / snapshot A / both pending files survive the switch, the new chat's `send` merges into the same review, then `session_open` back
4. `select_file README.md` (→ `file_diff`), `full_file README.md`
5. `accept README.md`, `reject e1.txt` → on disk: README's last line is `electron`, `e1.txt` absent
6. `add_note` on README + `request_changes "Change the appended line to 'electron v2'"` → reviewing → `accept_all`
7. screenshot with README in the diff pane (`REVIEWGATE_E2E_SHOT_DIR/m11-desktop.png`)
8. second `BrowserWindow` on the same project → `state.lockConflict` set there (assert) → window closed
9. one JSON line on stdout, engines disposed, orphan child processes counted, exit 0/1

Result (2026-09-16, macOS 15, Electron 33.4.11, Claude Code CLI on PATH; fresh repo, after the
`session_new`-during-a-pending-review change): `{"ok": true, "turns": 11, "cost": 0.0455, "contextTokens": 35081,
"maxStateBytes": 9078, "collectRetries": 0, "orphans": 0}` (exit 0; 96 scripted steps passed, including step 3a —
`chat switching allowed while files are plainly pending`, `review list survived the new chat
([["README.md","pending"],["e1.txt","pending"]])`, `the new chat's send merged into the same review`,
`three chats listed (3)`, `both files still pending after switching back (2)`).

Result (2026-09-14, macOS 15, Electron 33.4.11, Claude Code CLI on PATH):

Summary line: `{"ok": true, "turns": 3, "cost": 0.5627, "contextTokens": 34582, "maxStateBytes": 7731, "orphans": 0}` (exit 0; 25 scripted steps passed)

```json
{
  "project": "/tmp/rg-scratch",
  "role": "primary",
  "ok": true,
  "turns": 3,
  "cost": 0.5627,
  "contextTokens": 34582,
  "maxStateBytes": 7731,
  "screenshot": "<REVIEWGATE_E2E_SHOT_DIR>/m11-desktop.png",
  "secondary": {
    "role": "secondary",
    "ok": true,
    "lockConflict": {
      "path": "/private/tmp/rg-scratch",
      "pid": 29216,
      "since": "2026-09-14T02:27:12.271Z",
      "client": "mac"
    },
    "dialog": "lockConflict",
    "project": null
  },
  "orphans": 0,
  "orphanNames": []
}
```

Screenshot (`m11-desktop.png`): sidebar with `rg-scratch · main`, README.md marked accepted, the diff pane showing `+electron v2`, the chat with the transcript (Read/Edit/Write tool rows, an auto-allowed Bash permission card) and the HUD strip (context 34.7k / 1M, session cost, turn count, budget 1/5 · 4/200).

Artifacts built on macOS:
- `clients/desktop/release/ReviewGate Setup 0.1.0.exe` — NSIS x64 installer, 145,043,141 bytes (unsigned, default Electron icon)
- `clients/desktop/release/win-unpacked/` — the unpacked x64 app (488 MB)
- `clients/desktop/release/mac-arm64/ReviewGate.app` — unsigned arm64 .app for local runs (441 MB)

## Screenshot harness (`npm run shots`)

The Windows client's screens as PNGs, on a Mac or on Windows, without showing anything — the counterpart of the Mac's
quiet tour (`scripts/screenshots.sh`). No engine, no `claude`, no download: the renderer as shipped, fixture state, and
the Electron of `devDependencies`.

```sh
cd clients/desktop
npm run shots                                   # every scene; PNGs in $TMPDIR/reviewgate-win-shots/shots
SHOTS_DIR=/tmp/acme-shots SHOTS_SCENES=review,commit-others npm run shots
```

| Env | |
|---|---|
| `SHOTS_DIR` | scratch folder (default `$TMPDIR/reviewgate-win-shots`; refused inside the repository): the built renderer and harness, `shots/<scene>--<size>-<theme>-<lang>.png`, `report.json`, the user-data folder |
| `SHOTS_SCENES` | comma-separated scene names (default: all) |
| `SHOTS_PROBE` | a JavaScript expression evaluated in each page after its steps, printed as `probe …` (for chasing a finding) |

Each scene is shot at **1000 × 637** (the laptop the app is used on) and **900 × 560** (the window's minimum,
`main/windows.ts`), **dark** and **light**, in **en** and **ko** — 8 PNGs (a scene's `sizes` picks others: `1400x900`, a
large monitor's window, where the panes' clamp()ed floors reach their caps). The page gets the window less the
Windows 11 frame at 100 % (31 px title bar, 20 px menu bar, 8 px resize borders), and `window.rg.platform` is `win32`
(Ctrl key names, `\` paths). Fonts are the Mac's (no Segoe UI / Malgun Gothic), so widths are close, not exact.

**Pieces** (`clients/desktop/scripts/shots/`):

| File | |
|---|---|
| `run.mjs` | builds the renderer (vite, into `SHOTS_DIR`) and the harness (esbuild), prepares the quiet Electron, runs it, watches it from outside |
| `main.ts` | the harness's Electron main: one hidden offscreen window per shot, the fake main process (answers from the scene), the steps, the capture, the checks, `report.json` |
| `preload.ts` | the fake `window.rg`: typed `Required<RGBridge>` (a member added to `src/shared/ipc.ts` and missing here fails `tsc`); every call goes to the harness's main |
| `guard.ts` | imported first by `main.ts`: every `child_process` entry point throws (flow mode: all but `git` and the fake `claude`) |
| `baseState.ts` | the engine snapshot every scene starts from (no project) |
| `layoutCheck.ts` | the in-page check (below) |
| `scenes/*.json` | the scenes |
| `flows.ts`, `flows/*.json` | flow mode (below): the real engine and a scripted Claude on a throwaway repository |

**Scenes** are JSON: `settings` (over the app's `DEFAULTS`), `recent` (the recent-projects rows), `state` (merged over
`baseState.ts`; arrays replace), `events` (engine events after the state: `transcript_restore`, …), `replies` (an
engine request's reply by command type; `{"$by": "<field>", "map": {…}}` picks one by a field of the command),
`diffs` (unified patches by path: `select_file` replies), `bridge` (a `window.rg` call's value by name), `promptHistory`
(the open project's sent prompts, oldest first — the page's localStorage before the app starts, §70.1), `startScreen`
(true: the window's first project gets the start screen, §63.4, as a project the user opens does; the default skips it as
the tours do), `sizes` (the sizes shot, by name), `extends` (another scene file this one is merged over) and `steps`. Anywhere in a scene, `{"$fromNowMs": n}` is the run's now + n
as epoch ms and `{"$isoFromNow": s}` now + s seconds as an ISO time (§71: a session's start, a window's reset):

| Step | |
|---|---|
| `{"click": "<data-testid>"}` / `{"click": {"selector": "…"}}` / `{"click": {"text": "…"}}` | scrolls it into view and clicks it |
| `{"type": {"testid": "…", "value": "…"}}` | sets a field's value as React sees typing; `value` may be `{"en": "…", "ko": "…"}` |
| `{"key": "Enter", "ctrl": true}` | a key on the focused element |
| `{"menu": {"type": "settings"}}` | a menu action (as main sends `rg:menu`) |
| `{"press": "Enter"}` / `{"press": {"testid": "…"}}` | Chromium's own input, not an event made in the page: a key (Enter clicks the button that has the focus), or the mouse on a control's centre |
| `{"event": {…}}` | an engine event; `{"$lastCommand": "<type>", "field": "<name>"}` anywhere in it is that field of the page's last request of that type (PROTOCOL §85: the `version` a window makes for itself) |
| `{"state": {…}}` | the engine's next snapshot: this over the scene's state (the review changes while a dialog is open) |
| `{"waitFor": "<data-testid>"}`, `{"wait": 300}` | |
| `{"resize": "1400x900"}` | the window made another of the sizes, as the user resizes it |
| `{"drag": {"testid": "…", "dx": -200}}` / `{"drag": {…, "path": [[-600, 0], [200, 0]], "follow": true}}` | presses the mouse on its centre, moves through the offsets from the press (`dx` / `dy`: one leg) and releases — a divider's drag; `follow`: its centre must end under the pointer (±3 px) |
| `{"expect": {"testid": "…", "width": {"equals": 280}, "height": {"min": 80, "max": 300}}}` | its border box within the bounds (±`tolerance`, default 2 px); `{"atMin": true}`: at its own CSS min-width / min-height; `"inside": true`: not past the window's right or bottom edge — a miss marks the shot; `"focused": true`: it has the keyboard focus |

The first scenes: `no-project` (§69 cards, recent projects, one gone), `new-project` (New Project with a long Korean
first prompt), `task-project` (Start from a task, an issue link, the matching project preselected), `review` (three
changed files, a diff, the turn in the chat), `commit-others` (the commit dialog with other changes, an untracked one
shown), `settings-general` (Settings › General); §70: `history-search` (Ctrl+R over the prompts, a match highlighted),
`history-nomatch` (nothing matches), `thinking-off` (the composer bar's chip with thinking off), `chat-export` (`/export`'s
dialog); §71: `usage` (`/usage`'s dialog: the session block, three plan windows, one near its limit), `usage-empty` (no
CLI running, no windows yet), `todos` (the to-do checklist over the box while Claude works), `tasks` (`/tasks`' dialog:
a dev server and a test run with their output tails, an agent) and `tasks-empty` (nothing running); §72: `hooks` (`/hooks`'
dialog: user, project, local and plugin hooks by event), `hooks-off` (turned off in ReviewGate, All events),
`output-style` (`/output-style`'s dialog, another style picked), `plugins` (`/plugin manage`: an error, one off in ReviewGate,
a managed one, a disable's words and output), `plugins-install` (the install confirmation with its scopes), `plugins-uninstall` (the uninstall confirmation, on
취소 with a red button) and
`plugins-marketplaces` (the marketplaces and a source typed); the flow sweep (30–78, one scene per step of a user's
journey): `start-screen`, `first-message`; `chat-idle`, `rewind-dialog` (`/rewind`: on 취소, Ctrl+Enter presses nothing), `chat-queue`, `chat-typing-running`, `permission-card`,
`shell-mode`, `slash-palette`, `mention`, `model-menu`, `model-menu-listed` (the session listed its models: the effort row); `review-split`, `review-why`, `review-reject`,
`accept-all-continue`, `review-first-hold`, `request-changes` (on the engine's gate: a question can be sent while files
wait), `pane-dividers` (1000 × 637 and 1400 × 900: the chat divider down to the chat's 280 px and up to the diff pane's
floor, still under the pointer after a drag past its stop and back; the bottom panel up until only the transcript gives way,
down to its 80 px; the file list at its widest without cutting the chat), `agent-panel-tall` and its `-permission`,
`-question` and `-shrink` (1000 × 637: the agent panel dragged to its tallest, a card opening over it, a 1400 × 900 window
made small — it ends inside the window, the cards and the composer whole); `commit-dialog`, `commit-split`, `branch-menu`, `pull-refused`, `fetch-failed`; `panel-terminal`, `panel-terminal-failed` (the shell cannot start: the panel's words, the error under Details), `panel-output`,
`panel-run`, `panel-references`, `mcp-palette`, `settings-search`, `settings-search-none`; and the update banner's states
`update-available`, `update-pending`, `update-downloading`, `update-waiting`, `update-ready`, `update-failed`,
`update-notice-updated`, `update-notice-failed`, `update-settings`; §56.5: `skills-before`, `skills-after` (`/skills` before
and after the first message) and `slash-terminal-card` (`/desktop` beside the diff); `plan-card`, `plan-card-beside-diff` (its answers wrap in the narrow column), `plan-card-refused` (why, over the answers) and `plan-review` (the plan's dialog); `edit-save-unknown` (PROTOCOL §83.2: a save in the file editor whose answer never came); `reject-moved-text` (§83.4: the question for a file that may hold text the user saved, which Claude moved); `folder-tree` (§84: the column with the review closed — the file on screen revealed, M / A and the folders' dots, a folder cut at 5 000 entries, a folder's menu from Shift+F10) and `folder-tree-review` (the review open: at 1000 × 637 the column steps aside, at 1400 × 900 it stays); `editor-diagnostics` (PROTOCOL §85.2: a TypeScript file's problems in the editor, the count and its list open), `build-check-consent` (§85.5: 컴파일 검사's first press, the question with the command), `build-check-result` (a failed check's javac marks, "컴파일 오류 2개", the list with another file's problem), `eslint-consent` (§85.10: the header's ESLint button pressed, the question with the config's name) and `editor-eslint` (tsserver's and ESLint's marks side by side, both counted, the hover over ESLint's warning — a `hover` step moves Chromium's own pointer onto it). A request with no reply in the scene (or the harness's common empty
replies) is refused and listed as `note: no fixture for …`.

**Checks** — any finding marks the shot (`MARK` in the output, details in `report.json`) and the run exits 1:

- `CLIPPED` a non-scrolling box or a button whose content is larger than it (an ellipsis excuses the width, a line clamp the height);
- `CUT` a control or a line of text partly hidden by such a box (a dialog or a popover is not: it is fixed to the window), and a closed drop-down cutting its label short;
- `WRAPPED` a short word without a space (a count, a key) broken over two lines;
- `SIDEWAYS` a control or text past the right edge of a scrolling box (code may scroll sideways);
- `DIFF SCROLL` the diff scrolls sideways with no code line wider than its pane (a hunk header's buttons widen the rows);
- `OUTSIDE` past the window's edge with nothing to scroll, or a dialog or popover itself past it; `OVERLAP` two reachable controls over each other;
- `NO REASON` a control that is off with no tooltip saying why;
- `BLANK` a one-colour PNG or a page without text; `HOME` the real home folder's path in any text, title, label,
  placeholder or value.

**Safety model** — nothing shows and nothing takes focus while someone works on the Mac:

- On macOS the harness runs from an APFS clone of `node_modules/electron/dist/Electron.app` in `SHOTS_DIR/quiet`
  whose `Info.plist` says `LSUIElement` (no Dock icon, no menu bar) under its own bundle id
  (`io.github.seunggulee1007.reviewgate.shots-win`), signed ad hoc; `run.mjs` refuses to start it unless the plist says
  so, and unregisters it from LaunchServices afterwards (`lsregister -u`). Before `ready` the harness sets the
  activation policy to `prohibited` (it can never become the active app) and hides the Dock icon again.
- Every window is `show: false` with `webPreferences.offscreen: true` (no native window is ever on screen),
  `focusable: false`, captured with `webContents.capturePage()`. A window's `show` / `focus`, `browser-window-focus`,
  the app's `did-become-active`, or a window found visible after a shot is a `VISIBLE` violation and fails the run.
- `run.mjs` checks from outside every half second with `lsappinfo` (read only): the harness's application type must be
  `UIElement` / `BackgroundOnly` and it must never be the front app — its last line says how many samples it took.
- An error in the main process goes to stderr and exits (the entry catches it) — never Electron's error dialog box.
- No engine, no `claude`, no git, no shell: `guard.ts` makes every `child_process` call throw; engine commands go
  nowhere; requests are answered from the scene. User data, logs, crash dumps and the session's storage are under
  `SHOTS_DIR` (each shot an in-memory partition); the keychain is Chromium's mock one (no prompt). Fixture paths use
  `C:\Users\dev`, `acme`, `example.com`; the `HOME` check fails a shot that shows the real home folder.

### Flow mode (`npm run shots:flows`)

The same quiet windows, but behind them the **real engine** (`engine/src`, in the harness's main as the app's main has
it) on a throwaway git repository, so a flow's steps change state for real and the flow shoots the steps it names: send →
Claude edits files → review → accept / reject → Request changes → a second turn → commit → push to a local bare remote →
a teammate's commit → a refused pull → … — what fixture scenes (whose replies never move the state) cannot show.

```sh
cd clients/desktop
npm run shots:flows                                              # every flow, 1000×637 and 900×560, ko and en, dark
SHOTS_DIR=/tmp/acme-flows SHOTS_SCENES=d-refusals SHOTS_SIZES=1000x637 SHOTS_LOCALES=ko npm run shots:flows
```

| Env | |
|---|---|
| `SHOTS_SCENES` | comma-separated flow names (default: all of `scripts/shots/flows/*.json`) |
| `SHOTS_SIZES` / `SHOTS_LOCALES` | only these variants (`1000x637`, `900x560` / `ko`, `en`) |
| `SHOTS_FIXTURES` | where the fixture repositories go (default `$TMPDIR/rg-flows`; one folder per flow and variant, rebuilt each run) |

PNGs are `shots/<flow>--<nn>-<step>--<size>-<theme>-<lang>.png`; `report.json` adds per variant a log (`send:` what
reached Claude, `steer:`, `probe …:` values, an edit that did not apply) and `refused` (programs the guard refused);
`engine.log` is the engines' log.

- **Claude** is `ScriptedClaude` (`scripts/shots/flows.ts`): the engine tests' `FakeClaudeSession` playing the flow's
  `claude.turns` — each user message takes the first unused turn whose `when` (a regex) matches it, else the first
  unused one without `when`. A turn's acts: `{"say": …}` (text), `{"edit": "<path>", "replace": [[from, to]] |
  "append": … | "content": …}` (an Edit / Write call, written to disk as it runs), `{"bash": "<cmd>", "output": …, "writes": {"<path>": …}}`
  (`writes`: the files that change while it runs, credited to it),
  `{"hold": "<cmd>"}` (a call that runs until Stop interrupts it or a `{"claude": "release"}` step ends it),
  `{"ask": {"tool", "input"}}` (a permission request answered in the app), `{"plan": …}` (a plan-mode turn's plan: the card),
  `{"wait": ms}`; `claude.steer` is what it
  does with a message sent into the turn. The engine checks run.mjs's fake `claude` (it answers `--version` only).
- **Fixture**: `fixture.files` committed on `main`; `remote: true` adds a local bare `origin` (pushed) and a teammate's
  clone of it; `second` a second repository (`$repo2`); `untracked` files left uncommitted. `$repo`, `$repo2`, `$origin`
  in any string of the flow are those folders.
- **Steps**: the page steps above, and `{"shot": "<name>"}`, `{"until": "<JS over the engine state s>"}`,
  `{"claude": "release"}`, `{"disk": {"path", "append" | "content"}}` (a hand edit), `{"git": [args]}`,
  `{"upstream": {"files", "message"}}` (the teammate commits and pushes), `{"restart": true, "bridge": {…}}` (window
  and engine closed and opened again on the same data folder: an app restart), `{"bridge": {…}}`,
  `{"typed": "…"}`, `{"compose": ["ㅎ", "하", "한"], "open": true}` (an IME composition; `open`: not committed) and `{"press": "s",
  "modifiers": ["control"]}` (real keys through DevTools, for an editor that reads keys), `{"onDisk": {"path", "content"}}` (the
  file's exact content, or a step error), `{"assert": "<JS>", "label": …}` (a step error unless it is `true`), `{"leaveEdit": true}` (the window is about to close: the page's
  question about unsaved text, its answer into the log), `{"updateStatus": {…}}` (the update status main would push), `{"probe": "<JS>", "label": …}` (its value into the log).
  A click on a control under an open modal dialog is reported and not played (a user's click could not reach it).
- **Safety**: run.mjs gives the harness a `HOME`, a git global config (`Dev <dev@example.com>`), a Claude Code config dir
  and a ReviewGate data dir of its own under `SHOTS_DIR`, so nothing it runs reads or writes `~/.claude`, `~/.reviewgate`
  or `~/.gitconfig`; in flow mode `guard.ts` lets exactly `git` and that fake `claude` start (never a shell); the engine's
  platform never runs the login shell. The `HOME` check still looks for the real home folder.

The flows (`scripts/shots/flows/`): `a-first-turn` (send, Claude at work, the review, accept two / reject one, commit and
push, the branch menu), `b-second-turn` (a second message over a half-reviewed first, an accepted file changed again,
Request changes with typed text, Accept all & Continue, a commit of the files accepted before it — still its default,
no "other changes" (PROTOCOL §7) — not pushed), `c-queue-stop` (Send now into the turn, a
queued message, Stop mid-tool, the queue after it, continue), `d-refusals` (Reject of a file edited by hand since, a
pull refused over uncommitted changes, a push the remote rejects, pull / rebase over a diverged branch),
`e-chats-projects` (a second chat over the first's review, a closed tab reopened from Chat History, a second project and
back), `f-restart-update` (a restart after an update with the review restored, an update waiting while Claude works, a
restart mid-turn with the failed-update notice, continue), `g-reject-all` (Reject all over files Claude edited and files
its command changed, one the user's own save: Return cancels, the others are reverted alone, then only those are left),
`g-slash-screens` (PROTOCOL §56.5: each slash command typed, the app's screen it opens), `h-plan-command` (`/plan <text>`:
another chat or the PRs tab picked at once and the text, mention and image back in their chat, sent once in plan mode, into
that turn, held back with an image, over a waiting plan, in a normal turn),
`i-edit-file` (PROTOCOL §83: edit from a diff, Ctrl+S in the middle of a syllable, the file changed on disk — compare, overwrite,
reload —, the question before another file, mixed line endings kept, a file that cannot be edited), `j-edit-project-file`
(PROTOCOL §83: "Edit here", a file outside the review edited from Go to File, the question when the window closes, the
"Edited by you" label, a part of a file with the user's own edit reverted after asking), `k-edit-keeps` (PROTOCOL §83: U+2028, lone `\r`,
two byte order marks, mixed and doubled endings kept around the edited line, the text and its undo history after the PRs tab and after the
comparison, a file whose decomposed Korean name git composes), `l-save-waits` (PROTOCOL §83.7: a save behind a push whose hook
runs: closing the window and Done say so at once, Cancel answers, the question goes once it is saved), `m-edit-project-closes` (PROTOCOL §83.7:
the project closes under unsaved text: it stays with Copy, and can be saved once the project is open again).

## Updating (PROTOCOL §48 "Windows")

- **By hand: run the new installer over the old one — no uninstall needed.** It finds the installed ReviewGate, installs
  into the same folder (also one you picked), runs the old version's uninstaller silently first, and keeps your settings
  and logs (`%APPDATA%\ReviewGate`) and the Start menu / desktop shortcuts. What guarantees it is in
  `clients/desktop/electron-builder.yml`: `appId` fixed and no `nsis.guid` (the GUID that keys the install's registry
  entry), `productName` fixed, `perMachine: false`, `deleteAppDataOnUninstall: false`.
- **From the app** (0.5.18 on): the banner's [Install and Restart] downloads `ReviewGate-Setup-X.Y.Z.exe` and its
  `.sha256` from the GitHub release (GitHub hosts only, ≤ 400 MB), checks the checksum, the name, the version and the PE
  header, waits until no window has Claude working or a card waiting, then quits and runs
  `ReviewGate-Setup-X.Y.Z.exe /currentuser --updated` once every engine has stopped: the installer's own window shows
  the progress (and, if a file of the install is in use, "ReviewGate cannot be closed … Retry"). ReviewGate reopens
  as X by itself and says "Updated to ReviewGate X" (or why it did not install, with [Try Again]). [Download Page] is always
  there for doing it by hand. An all-users install (under Program Files) is updated the same way but elevated: Windows
  asks once for administrator rights (UAC) and the installer runs with `/allusers`; declined, ReviewGate reopens and says
  "Administrator rights were not given". (0.5.25–0.5.40 never started that elevated installer — their PowerShell was
  started detached and exited without running — and quit without coming back: an all-users install on one of them
  runs the fixed release's Setup once by hand.) A release whose Windows installer is not attached yet (CI adds it 10–15
  minutes after the DMG) says so under the banner's title and is looked up again every 3 minutes for an hour.
- **What the checksum is worth.** It comes from the same release as the installer: it catches a corrupted or truncated
  download, not a compromised release. The installer is not code-signed yet; Authenticode verification before running it
  comes with the SignPath signing.

## Windows verification checklist (for a Windows tester)

Prerequisites
- Node is **not** required for the packaged app.
- Git for Windows (`git` on PATH), GitHub CLI `gh` (on PATH), Claude Code CLI installed and logged in
  (`claude --version` and a `claude` chat work in a terminal).
- For a GitHub Enterprise host: `gh auth login --hostname ghe.example.com` done or use Settings → Accounts → Log in….

First run
1. Run `ReviewGate Setup 0.1.0.exe` (per-user install, folder selectable). SmartScreen: "More info → Run anyway" (unsigned).
2. Settings (Ctrl+,) → General: check the detected `claude` / `gh` / `git` paths; if one is empty use **Choose…** (a file dialog — paths can no longer be typed).
3. Settings → Accounts → Log in… for `ghe.example.com` (opens a terminal with `gh auth login`), then Refresh.
4. File → Open Project… (Ctrl+O): pick a git repository. The title bar shows `<repo> — <branch>`.

Scenarios
- [ ] `claude.exe` spawn + streaming: send "Reply with the word pong only" → text streams into the transcript, HUD shows tokens / cost / turn count.
- [ ] Permission card: send "Run `dir >> x.txt` with Bash" → an orange permission card appears; Allow → the tool runs; Deny → the model reports it.
- [ ] Accept / reject on an `autocrlf=true` repository containing a file with a Korean name (e.g. `문서/안내.md`): ask for an edit to it, the diff shows the change (no full-file CRLF churn), Accept keeps it, Reject restores the file byte-identically (`git status` clean).
- [ ] Close the window → Task Manager shows no leftover `claude.exe` / `node.exe` (Details tab, sort by name).
- [ ] File → New Workbench… → a second window opens on the new worktree with its own session; the first window's Workbench menu lists it.
- [ ] Open the same folder in a second window (File → New Window → Open Project… same path) → "This workbench is already open" dialog; Take over works.
- [ ] PRs tab: the list from GHE loads (Mine / Review requested), opening a PR shows files + diff, an inline draft comment + Submit review (COMMENT) lands on GHE.
- [ ] A folder that is no git repository (e.g. `C:\Users\dev\notes`): the dialog's **Track without git** opens it (no `.git` appears in it), a turn's edits are reviewed as usual (accept / reject), the header says "Not a git repository — changes tracked by ReviewGate", the PRs tab and the Workbenches menu section are gone, Commit is disabled with the reason (PROTOCOL §59).
- [ ] Edit a file (PROTOCOL §83): **Edit** in a diff's header, type Korean with the Windows IME, Ctrl+S in the middle of a syllable → saved, nothing doubled; a CRLF file stays CRLF (`git diff --stat` counts the touched lines only). With the file held open by another program the save says so and the text stays.
- [ ] Folder tree (PROTOCOL §84): Ctrl+Shift+E shows / hides the "파일" column at the far left (remembered after a restart); open a few folders, switch to a workbench and back — each keeps its own open folders; a file Claude changes gets its M / A after the turn, its folders a dot; right-click › 탐색기에서 보기 opens Explorer on it; at the 1000 × 637 window the column steps aside while a diff is open and comes back when it closes.
- [ ] Editor diagnostics (PROTOCOL §85): edit a `.ts` file with a type error → a red wavy line within a second of the pause, its message with `ts(NNNN)` on hover, a dot in the gutter, "오류 1 · 경고 0" in the header; click it → the list, click a problem → the caret there; F8 / Shift+F8 step through them; fix it → the marks go. Settings › Review › "JS/TS/Vue에 언어 서버 사용" off → no marks.
- [ ] ESLint (PROTOCOL §85.10): open a `.js` file of a project with an `eslint.config.mjs` and its dependencies installed → a small **ESLint** button in the header (none in a project without a config; off with "의존성을 먼저 설치해 주세요" before `npm install`); press it → "이 프로젝트의 ESLint를 실행할까요?" with the config's name and the focus on 취소 (Enter or Ctrl+Enter right away runs nothing), **허용** → within a few seconds a rule's mark beside tsserver's, `eslint(no-unused-vars)` on hover, both counted in "오류 N · 경고 M"; in the list (1000 × 637) a long rule such as `@typescript-eslint/no-unused-vars` leaves the message whole — the rule goes under it ending in "…", its place stays; type → tsserver's marks come first, ESLint's stay dimmed until its own answer; Settings › 리뷰 › 코드 탐색 › **허용 취소** → ESLint's marks go at once, tsserver's stay. With "JS/TS/Vue에 언어 서버 사용" off and ESLint allowed, a `.js` file still gets ESLint's marks alone.
- [ ] Compile check (PROTOCOL §85.5): open a `.java` file of a Gradle project built once in a terminal → **컴파일 검사** in the header; press it → the question with the `gradlew.bat …` command and the focus on 취소 (Enter or Ctrl+Enter right away runs nothing), **허용하고 검사** → spinner, 중지 works; a type error → red marks in the editor, "컴파일 오류 N개", the list opens other files; save again → it runs by itself. A project whose dependencies are not cached → "빌드가 실패했어요" and the output folded. Settings › 리뷰 › 코드 탐색 › **허용 취소** → the next press asks again.
- [ ] Korean UI: with a Korean Windows locale the UI is in Korean; shortcuts read `Ctrl+…`.

Needs a real Windows machine (2026-10-20 hardening — verified on macOS only by unit tests / smoke launch):
- [ ] npm-installed Claude Code (`npm i -g @anthropic-ai/claude-code`, only `claude.cmd` on PATH): a session starts, the log
      shows `claude on PATH: …\claude.cmd → …\claude.exe` (or keeps the `.cmd` when the package only has `cli.js`); no `spawn EINVAL`.
- [ ] Native installer only (`%USERPROFILE%\.local\bin\claude.exe`): unchanged behaviour.
- [ ] Settings → Choose… for claude: picking `claude.exe` / `claude.cmd` works; picking `notepad.exe` is refused ("Not used: the file must be named …").
- [ ] Open in VS Code on a file under a folder with a space, `&`, `%TEMP%`, `^` and Korean in its name (e.g. `C:\work\R&D 100%\한글^폴더\a.ts`)
      → VS Code opens that file at the line; nothing else runs.
- [ ] Open in IntelliJ (`idea64.exe`) on the same file.
- [ ] `npm run e2e -w clients/desktop` on Windows: the final line has `"orphans": 0` (not `-1`) — PowerShell CIM listing works.
- [ ] The installer no longer contains `resources\app.asar.unpacked\node_modules\@anthropic-ai\claude-agent-sdk-*` and is ~200 MB smaller; the app still starts sessions.
- [ ] Sandboxed renderer on Windows: Monaco diff renders, Ctrl+C/V in the composer, drag-resizing panes, links in chat open the browser.

Terminal chat (preview) and the shell panel — PROTOCOL §57.17 (Stage 3). What CI already proves on windows-latest: node-pty's
prebuild loads under Electron 44 and in the installed app (`--rg-pty-selftest`, ConPTY with its bundled `conpty.dll`); the
installer ships node-pty unpacked with only what it needs; a fake claude (npm's `claude.cmd` + `cli.js`, run under node.exe,
never through cmd.exe) drives a review turn through ConPTY in vitest (`terminalChat.pty.test.ts`: banner, Write → review,
the git guard, a rejected file's context, resize, 한글 bytes, ESC CR, /exit, resume, no orphans) and in a hidden Electron
window over the real IPC (`npm run e2e:terminal`: the page cannot get `terminal_spec`, a shell tab starts in the project,
no child left — OpenConsole counted; IME composition through CDP and Ctrl+` once the page has its terminal; each step
fails with its name past its own limit, the engines' stop at the end is bounded and the launcher kills a stuck Electron;
the guide's automatic fork is off there, as the fake speaks no stream-json). Turn on
Settings › Session › "Terminal chat (preview)" for the items below.
- [ ] Korean IME (Microsoft 한국어 IME / TSF) in a terminal chat: composing mid-line; Enter, Esc, Ctrl+C, arrows and
      Backspace while composing; Hanja conversion and where the candidate window sits; a composition committed when the
      terminal loses focus. (CI's CDP composition proves the xterm → PTY UTF-8 path, not TSF.)
- [ ] Real `claude.exe` (native installer) and an npm install (`claude.cmd` + `cli.js`, node.exe on PATH; without node the
      chat says "Terminal chat needs the native Claude Code (claude.exe) or Node on PATH"): the trust dialog, a permission
      wait → the strip, the notification and the taskbar; Esc → "Review now"; `/clear` and `/resume` followed; Alt+V image
      paste; Shift+Enter is a newline; the mouse in fullscreen mode; OSC 52 copy on select; rendering with and without
      "Repaint the whole screen each frame"; WebGL on a real GPU and over Remote Desktop (and Off).
- [ ] Menu shortcuts stay out of the TUI while the terminal has the keyboard: Ctrl+B, R, O, P, N, T reach Claude Code;
      Alt+letter does not open a menu; Ctrl+` on Korean, US and European layouts; AltGr characters.
- [ ] No orphans with real children (MCP servers, Bash through Git Bash): Task Manager shows no `claude.exe`, `node.exe`,
      `bash.exe` or `OpenConsole.exe` left after switching chats, closing the window and quitting.
- [ ] The shell panel: PowerShell 7 (`pwsh`) and Windows PowerShell 5.1 with the user's profiles, Command Prompt; tabs keep
      running while hidden; display scaling at 125 % / 150 %; High Contrast.
- [ ] The first PTY spawn under SmartScreen and Defender; no firewall prompt (the hook server binds 127.0.0.1).
- [ ] Windows 10 1903–22H2 and Windows 11; Windows 10 1809 shows the switch disabled with "Terminal chat needs Windows 10
      1903 or later".
- [ ] A long `--settings` / `--mcp-config` once Stage 2 adds flags: the 30,000-character guard refuses with "The command
      line for Claude Code is too long for Windows" rather than failing in CreateProcess.

Updating — PROTOCOL §48 "Windows". What CI proves: download + verify of a fake release served from 127.0.0.1 (redirect,
cap, checksum, PE header) on windows-latest, the steps and the installer's argv in vitest. Needs a real Windows machine
with an older release installed (e.g. 0.5.17 per user) and a newer one published with its installer and `.sha256`:
- [ ] The banner: [Install and Restart] → "Downloading … / … MB" with the bar moving → "Checking the download's
      checksum…" → "Ready — ReviewGate closes and reopens as X" → the windows close, and within ~30 s ReviewGate reopens
      as X (Help shows X) with "Updated to ReviewGate X" and [What's New]; the windows that were open are back.
- [ ] With Claude working in a window: "… is ready. Claude is working — …", the window's button brings it forward,
      the restart happens by itself when the turn ends; [Restart Now] asks first; [Cancel] removes
      `%APPDATA%\ReviewGate\updates\…`.
- [ ] **SmartScreen / Defender on the silent install.** The app writes the installer itself (no browser), so no
      Mark-of-the-Web (`Zone.Identifier`) is expected and SmartScreen should not ask — unverified: note whether
      SmartScreen, a UAC prompt, or a Defender scan / block appears, and how long the install takes with real-time
      protection on. Check `Get-Item …\ReviewGate-Setup-X.Y.Z.exe -Stream *` before the restart (no `Zone.Identifier`).
- [ ] No UAC prompt for the per-user install; the install folder (also a custom one) and both shortcuts are the same
      afterwards; `%APPDATA%\ReviewGate\settings.json` is untouched apart from the update's two keys, which are gone after
      the relaunch.
- [ ] Running the new installer by hand over the old one (no uninstall) upgrades in place the same way.
- [ ] Behind a proxy (system proxy settings): the download goes through it.
- [ ] **All-users install with UAC.** Install an older release for all users (Program Files, "Anyone who uses this
      computer"): the banner's line says "Windows asks once for administrator rights"; [Install and Restart] → the windows
      close → the UAC prompt (note whether it comes to the front or only flashes in the taskbar) → Yes: ReviewGate reopens
      as X, **not elevated** (Task Manager › Details › Elevated: No), still under Program Files, shortcuts kept → No:
      ReviewGate reopens as the old version with "… did not install — Administrator rights were not given …" and [Try
      Again]. Also as a standard (non-admin) user: the prompt asks for an administrator's password.
- [ ] Failure paths: a release without the `.exe` (Install off, the line "The Windows installer is still being
      uploaded …" with [Check Again]; once CI attaches it, Install turns on within ~3 minutes by itself); the network cut
      mid-download (why, [Try Again]); a copy not installed by the installer (Install off, the line says why, [Download
      Page] primary).
- [ ] Task Manager after the update: no `claude.exe` / `node.exe` left from the old version.

Release notes (the preview's known limits, for the release that ships it)
- Terminal chat on Windows is a **preview**, off by default (Settings › Session); it has not been verified on a real Windows
  machine yet. The shell panel (PowerShell / Command Prompt, Ctrl+`) is on wherever the terminal can run.
- Needs Windows 10 1903 or later, and Claude Code as `claude.exe` (or npm's `cli.js` with Node on PATH).
- Switching to another chat ends the terminal chat's Claude Code (what was typed but not sent is lost); it resumes the same
  conversation when you come back.
- Korean IME inside the terminal follows xterm.js's behaviour; if it misbehaves, keep using the classic chat.
- Request Changes, Find in Chat and the other chat-only items are off in a terminal chat: Claude Code's own TUI does them.

Logs
- `%APPDATA%\ReviewGate\logs\engine-YYYY-MM-DD.log` — every engine `log` event (`[w<id>:level]`) plus main-process lines.
  Help → Logs Folder opens it. `REVIEWGATE_VERBOSE=1` also echoes everything to the console.
- Settings: `%APPDATA%\ReviewGate\settings.json` (Help → Settings File Folder). `main.ts` pins `userData` to
  `<appData>/ReviewGate` so dev runs (`npm run dev`) and the packaged app share the same folder
  (macOS: `~/Library/Application Support/ReviewGate/`).

Reporting an issue
1. Help → Copy Diagnostics → paste into the ticket: versions, log folder, settings, and the last `ReviewState` JSON of the focused window.
2. Attach today's `engine-YYYY-MM-DD.log`.
3. Add the exact prompt / file names and, for git issues, `git config core.autocrlf` and `git status` output.

After a crash, the next launch shows **ReviewGate quit unexpectedly last time** in every window, once
(`src/main/crashReport.ts`, `src/renderer/components/CrashNotice.tsx`). What counts: main's `uncaughtException` /
`unhandledRejection` (the engine runs in main), a window's page gone (`render-process-gone`) or another process of the app
gone (`child-process-gone`) for any reason but a clean exit or a kill — each written to `%APPDATA%\ReviewGate\last-crash.json`
before the app goes on or exits — and, without that record, a minidump newer than the last one offered under
`app.getPath("crashDumps")` (`crashReporter.start({ uploadToServer: false })`: dumps stay on the machine and are never read
or sent, only their name and date; `crash-seen.json` remembers the newest one). Nothing older than 7 days is brought up.
**Send Error** opens a new GitHub issue with the title and body filled in — the kind, the error and its stack, the version,
then the diagnostics above — to review and submit; **Copy Full Report** copies all of it; **Close** hides it. Every line is
masked as the log is, plus any `C:\Users\<name>` or `/Users/<name>` → `~` and UUIDs; the link stays under 7,000 characters
(the diagnostics go first, then the lower stack lines).
