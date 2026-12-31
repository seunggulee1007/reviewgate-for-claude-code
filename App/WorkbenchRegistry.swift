import SwiftUI
import AppKit
import ReviewGateCore

/// `WindowModel.diffJump`: the file to show in the review diff and the line (a new line number) to scroll to. `tick` is new
/// for every link, so the same link again is a new request.
struct DiffJump: Equatable {
    let path: String
    let line: Int?
    let tick: Int
    /// code-nav (§62): a line outside the diff's hunks opens the file read-only at that line instead.
    var orFile = false
    /// MARK: guide — §81.3: a link (`AppState.openReviewLink`): its line or the first shown row after it, in the diff; no
    /// line: the file's first change.
    var link = false
}

/// Per-window view state that the menu bar needs to reach (`FocusedValues.workbenchWindow`).
@MainActor
@Observable
final class WindowModel {
    var tab: MainTab = .changes
    /// §65.9: Shift pressed twice in this window opens Search Everywhere.
    @ObservationIgnored let doubleShift = DoubleShiftMonitor()
    // MARK: task-start (§63)
    /// The start screen covers the chat area (바로 시작 · 업무로 시작 · 대화로 열기).
    var showStartScreen = false
    /// The project the start screen was last decided for (a tab switch never brings it back).
    var startScreenCheckedRoot: String?
    /// The next project this window opens shows no start screen (a launch restore, a headless run).
    var suppressNextStartScreen = false
    // M13: sheets / dialogs the Review and Workbenches menus open (the views bind to these).
    /// Accept-all summary sheet (audit 1.9).
    var showAcceptAll = false
    /// The same summary sheet opened by the message box's "Accept N & Continue" (the composer presents it: the review list
    /// may be on another tab); its confirm accepts and tells Claude to continue.
    var showAcceptAllContinue = false
    /// §58.1: that sheet opened by "Accept All & Reply" (Claude asked something): its confirm accepts and sends nothing.
    var acceptAllReplies = false
    /// §58.1: bumped after "Reply": the chat column puts the keyboard in its message box (a terminal chat: the terminal).
    var focusAnswerTick = 0
    /// Commit accepted sheet (M12).
    var showCommit = false
    /// New Workbench sheet (M10).
    var showNewWorkbench = false
    /// The chat pane's sidecar-log disclosure; the error banner's "Show log" opens it (audit 4.2).
    var showSidecarLog = false
    /// Bumped by ⌘⇧C: the chat pane focuses its composer, or sends the notes when there are any (audit 1.11).
    var requestChangesTick = 0
    /// M16: bumped by ⌘⇧D (View → Toggle Diff Pane); `MainWindow` collapses / expands the diff pane.
    var toggleDiffTick = 0
    /// Bumped by View → Toggle Agent Panel (⌥⌘A); `MainWindow` flips the remembered inspector state.
    var toggleAgentPanelTick = 0
    /// MARK: file-tree (§84.5): bumped by View › 폴더 트리 보기/숨기기 (⌃⌘E) and the toolbar button.
    var toggleFileTreeTick = 0
    /// ⌃⌘E showed the folder tree: its list takes the keys when it appears.
    @ObservationIgnored var focusFileTreeOnShow = false
    /// "Why it changed" → transcript: the tool_use row the chat scrolls to (and flashes); set with `revealTick` bumped.
    var revealToolUseId: String?
    var revealTick = 0
    /// Bumped by ⌘F (Edit → Find in Chat); the chat opens / focuses its find bar.
    var findTick = 0
    /// §21: View → Toggle Side Questions (⌥⌘S).
    var toggleSidePanelTick = 0
    /// §21: Review → Ask About Selection (⌥⌘/).
    var askSelectionTick = 0
    /// §23: the changed-files list's "Mention in Chat" — the chat adds `mentionPaths` to its composer on `mentionTick`.
    var mentionPaths: [String] = []
    var mentionTick = 0
    // MARK: wave1 mac-perms
    /// "카드로 이동" (agent panel, timeline, HUD): the permission card the chat scrolls to and highlights.
    var revealPermissionRequestId: String?
    var revealPermissionTick = 0
    // MARK: wave1 mac-review
    /// §31.5: the "Finish review" confirmation (the Changes header button, Review → Finish Review…).
    var showFinishReview = false
    /// accept-baseline (§66): the file whose "라운드 시작으로 되돌리기" waits for its confirm.
    var roundRejectPath: String?
    // MARK: wave1 mac-session
    /// §33.4: the branch the New Workbench sheet starts with (a blocked EnterWorktree's name); nil = empty.
    var newWorkbenchBranch: String?
    // MARK: wave4d w4d-plan
    /// §42.1 [새 워크벤치에서 구현]: the New Workbench sheet hands the pending plan to the workbench it creates (in this mode).
    var newWorkbenchPlanMode: PermissionMode?
    /// §30: bumped to open the chat history with `highlightChatId` marked (the resume notice's "이전 대화 보기").
    var showChatHistoryTick = 0
    var highlightChatId: String?
    // MARK: wave2 mac-diff
    /// Bumped by ⌥⌘F (Edit → Find in Diff): the diff / full-file / history / PR diff list in front opens its find bar.
    var diffFindTick = 0
    /// The diff find bar's "Aa" / "W" / ".*", for as long as the window is open.
    var diffFindOptions = FindOptions()
    /// A chat link to a file under review (`ChatLinkOpener`, "Show diff"): the diff pane opens — also for the file already
    /// selected with the pane collapsed, which `selectedPath` never says — and the diff scrolls to `line` and marks it.
    /// `DiffView` takes it (back to nil) once its diff is there.
    var diffJump: DiffJump?
    private var diffJumpTick = 0

    func showReviewDiff(path: String, line: Int?, orFile: Bool = false, link: Bool = false) {
        diffJumpTick += 1
        diffJump = DiffJump(path: path, line: line, tick: diffJumpTick, orFile: orFile, link: link)
    }
    // MARK: guide — §80.1
    /// The review diff's lines are on screen (not its full file or -w view): ⌥⌘/ asks at the clicked line there.
    var reviewDiffLinesShown = false
    /// Bumped by ⌥⌘/ for that: `DiffView` opens the composer under its clicked line (or the picked lines).
    var askAtCodeTick = 0
    // The sidebar tabs rebuild their list when shown again: what the user opened there lives here, per window (`MainWindow`
    // empties it for another project).
    /// §39.1: the bulk Changes list's opened folders; agents-13: the author it shows (nil: all).
    var changesExpandedFolders: Set<String> = []
    var changesAuthorFilter: String?
    /// §38.3: the History tab's search, and the rounds the user opened / closed.
    var historyQuery = ""
    var historyExpansion: [String: Bool] = [:]
    // MARK: wave3 mac-agents
    /// §36.1: the subagent whose "Agent details" sheet is open (its Agent tool_use id); nil = closed.
    var agentDetail: AgentDetailRequest?
    // MARK: wave4 w4-input
    /// polish-06: Chat → the tab at ⌘1…⌘9; the tab strip opens it (a record-only chat asks first) and clears it.
    var chatTabRequest: String?
    // MARK: wave4b w4-notify
    /// A clicked notification's card / summary: the chat scrolls there on `notificationRevealTick` (or when it appears)
    /// and clears it (`openFromNotification`).
    var notificationReveal: AttentionTarget?
    var notificationRevealTick = 0

    /// §36.1: opens the "Agent details" sheet (`report`: scrolled to the report — "View full report").
    func showAgentDetails(toolUseId: String, report: Bool = false) {
        agentDetail = AgentDetailRequest(toolUseId: toolUseId, focusReport: report)
    }

    /// Puts `text` into the chat's composer (after what is typed there) and focuses it — never sent by itself. One way in
    /// for every view ("Send to main chat" §36.1, "Send to Claude" on PR comments §36.14): the chat takes `composerDraft`
    /// on `composerDraftTick`, or when it appears.
    func insertIntoComposer(_ text: String) {
        guard !text.isEmpty else { return }
        composerDraft = composerDraft.map { $0 + "\n\n" + text } ?? text
        composerDraftTick &+= 1
    }
    // MARK: wave3 mac-session
    /// §36.9: the "Import a CLI session" sheet (the sidebar's other-sessions section, the chat tabs' menu).
    var showCliImport = false
    // MARK: wave3 mac-flow
    /// §36.14: the PR the New Workbench sheet checks out ("Open as workbench"); the sheet clears it when it closes.
    var newWorkbenchFromPr: PRWorkbenchRequest?
    // MARK: §49 Run as Task
    /// The New Workbench sheet runs as "Run as Task" with this text (the composer's draft, "" from the menu); nil = a plain
    /// workbench. The sheet clears it when it closes.
    var newWorkbenchTask: String?
    /// A task taken from the composer started in its workbench: the composer empties its draft if it still holds that text.
    var startedTaskText: String?
    var startedTaskTick = 0

    /// §9 "New Chat in a Workbench" (⌥⌘T, the chat menu, the held switch's chip): its one-field sheet.
    var showWorkbenchChat = false
    // MARK: task-link (§75.11)
    /// `reviewgate://task?ref=…`: the task sheet this window shows with that ref (`TaskLinkSheet`); nil = none.
    var taskLink: TaskLink?

    /// §49: opens the New Workbench sheet as "Run as Task" with `text`.
    func runAsTask(_ text: String) {
        newWorkbenchTask = text
        showNewWorkbench = true
    }
    /// Text for the composer (`insertIntoComposer`: PR comments §36.14, an agent's report §36.1) — the chat takes it on
    /// `composerDraftTick`, or when it appears (the PR tab has no chat).
    var composerDraft: String?
    var composerDraftTick = 0
    // MARK: r1-composer M12
    /// The chat column's composer and transcript state, kept by the window (§38.1): the chat is made again when it comes
    /// back from the PRs tab or after an engine that stopped, and what is typed (with its mentions and images), the
    /// question card's picks, a deny instruction, the plan card's notes and the folds are still there. PR comments sent
    /// to Claude join the draft kept here.
    let chatComposer = ComposerModel()
    let chatTranscript = TranscriptViewState()
    // MARK: terminal-chat (§57.5)
    /// The window's terminal chats: their PTYs live here, so the PRs tab or a re-render never ends one.
    let terminals = TerminalHub()
    /// §57.5: how the window shows a terminal chat's review panel now (side by side, or a drawer over the terminal) and
    /// whether it is open — set by the window (the tour reads them).
    var terminalReviewLayout: TerminalReviewLayout = .sideBySide
    var reviewPanelOpen = false
    /// §57.5: the chat tabs' height over a terminal chat (with their divider) — the review drawer starts under them, so the
    /// tabs' + and ⋯ stay visible and clickable while it is open.
    var terminalHeaderHeight: CGFloat = 0
    /// §57.5: the rows between the chat tabs and the terminal (the status strip, the change-request strip, the permission
    /// cards) — the drawer starts under them too, so a card's question is never under the drawer (0 with no terminal).
    var terminalRowsHeight: CGFloat = 0
    /// §57.6: the bottom terminal panel's shells (⌃`).
    let shell = ShellPanelModel()
    // MARK: polish p-foundation — seeds the polish lanes fill in (types and helpers: App/UI/Common/WindowSeeds.swift)
    /// P2-review-19: Review › "메모 추가…" (⌥⌘N) asks the diff for the composer; the diff says whether it can open one now.
    var addNoteTick = 0
    var canAddNote = false
    /// P2-review-20: Review › "다음 변경" / "이전 변경" (⌥⌘] / ⌥⌘[) — the diff on screen goes to the next / previous change
    /// block, past the file's last / first one to the next / previous file (`diffChangeNavigation`).
    var nextChangeTick = 0
    var previousChangeTick = 0
    /// The diff panes on screen with a file (review, live, history, PR): the change items are on while there is one.
    var changeNavigationPanes: Set<UUID> = []
    /// P3-transcript-17: View › "최신 메시지로 이동" (⌥⌘↓), Edit › "다음 찾기" / "이전 찾기" (⌘G / ⇧⌘G), and a page of the
    /// chat up / down from the message box (PageUp / PageDown).
    var jumpToLatestTick = 0
    var transcriptFindNextTick = 0
    var transcriptFindPreviousTick = 0
    var transcriptPageUpTick = 0
    var transcriptPageDownTick = 0
    /// P2-review-09: focus the History tab's search field.
    var historySearchFocusTick = 0
    /// r2-review-flow — polish P5-sheets-46: Review › "이 브랜치로 PR 만들기…" (⌥⌘K) opens the window's PR sheet.
    var createPRTick = 0
    // MARK: r2-chats-cards — polish P4-composer-05 / PX-19 (the Chat menu)
    /// Chat › "커맨드…" (⌘/): the composer takes the focus and opens (or closes) its command palette.
    var commandsTick = 0
    /// Chat › "채팅 이름 바꾸기…": the tab strip asks for a new title of the chat on screen.
    var renameChatTick = 0
    /// Chat › "이미지 첨부…": the composer opens its image picker.
    var attachImagesTick = 0
    // MARK: b-slash (§56.5)
    /// A HUD popover a typed built-in opens (`/model`, `/context`): the HUD's chip shows `hudPopover` on the tick.
    var hudPopover: HUDPopoverRequest = .model
    var hudPopoverTick = 0
    /// `/agents`: the agent panel opens (never closes, as View › Toggle Agent Panel may).
    var showAgentPanelTick = 0
    /// §56.5 `/diff`: bumped to show the review's diff pane (`MainWindow`).
    var showReviewTick = 0
    /// Bumped by a typed `/plan open` (§56.5): the plan card opens its plan at full size.
    var showPlanTick = 0
    /// PX-19: chats whose tabs were closed in this window, the latest last — Chat › "닫은 채팅 탭 다시 열기" (⌘⇧T).
    var closedChatTabs: [String] = []
    /// P2-review-09: where the user last clicked — ⌘F finds in the diff after a click in it. Read when a command runs; not
    /// observed (a click must not redraw anything).
    @ObservationIgnored var lastFocusArea: WindowFocusArea = .other
    /// P2-review-21: the review notes being written, per file — kept while the diff is gone (another tab, the full file).
    /// A plain reference: typing must not redraw the diff.
    let noteDrafts = NoteDrafts()
    /// P2-review-22: where the diff of each file was scrolled to (path → the row key the list scrolls by). Not observed.
    @ObservationIgnored var diffScrollAnchor: [String: String] = [:]
    /// MARK: file-edit (§83): the text view of the file being edited (`EditedFile.id`), kept while another tab hides it: its
    /// undo steps, selection and place. Not observed.
    @ObservationIgnored var codeEditor: (fileId: Int, controller: CodeEditorController)?
    /// PX-20: where each chat was read (chat id → anchor), to come back there. Not observed.
    @ObservationIgnored var chatScrollAnchors: [String: ChatScrollAnchor] = [:]
    /// P5-sheets-09: the commit sheet's split cards, kept when the sheet closes; reused when it opens on the same files
    /// (`CommitSplitSession.paths`), dropped after the commits are made. Not observed.
    @ObservationIgnored var commitSplitStash: CommitSplitSession?
    /// P1-chrome-01 / P2-review-21: what closing this window would lose, by key — each says its line for the close / quit
    /// confirmation, or nil when there is nothing now. Register with `.registersUnsavedWork(_:line:)`. Not observed.
    @ObservationIgnored private(set) var unsavedWork: [String: @MainActor () -> String?] = [:]

    func registerUnsavedWork(_ key: String, line: @escaping @MainActor () -> String?) { unsavedWork[key] = line }
    func unregisterUnsavedWork(_ key: String) { unsavedWork[key] = nil }

    /// The lines of what closing would lose now, in key order.
    var unsavedWorkLines: [String] { unsavedWork.keys.sorted().compactMap { unsavedWork[$0]?() } }
    #if DEBUG
    /// r1-composer M11: the composer's send button in the window (SwiftUI's global space) — the layout check
    /// (App/Debug/ScreenshotTour.swift) says when it is cut off. Not observed.
    @ObservationIgnored var debugSendFrame: CGRect = .zero
    /// r1-composer: the cards above the composer — `width` the height they are shown at, `height` the height they need.
    @ObservationIgnored var debugCardsHeights: CGSize = .zero
    /// composer: the slash palette in the window (SwiftUI's global space; `.zero` while it is closed) and its rows.
    @ObservationIgnored var debugPaletteFrame: CGRect = .zero
    @ObservationIgnored var debugPaletteRows: [String] = []
    /// composer: the queue bar above the box (`.zero` while it is not shown).
    @ObservationIgnored var debugQueueBarFrame: CGRect = .zero
    /// §57.5: a terminal chat's review panel — beside the terminal or the drawer over it (`.zero` before it showed) — and
    /// the chat tabs over the terminal, in SwiftUI's global space: the terminal tour checks the order and the drawer's top.
    @ObservationIgnored var debugReviewFrame: CGRect = .zero
    @ObservationIgnored var debugTerminalHeaderFrame: CGRect = .zero
    /// MARK: file-tree (§84.5): the folder tree column (`.zero` while hidden) and whether the sidebar is out of the way — the
    /// tree tour checks who stepped aside.
    @ObservationIgnored var debugFileTreeFrame: CGRect = .zero
    @ObservationIgnored var debugSidebarHidden = false
    /// §50.3: the queue bar's tools by name (`steer.edit`, `steer.takeBack`, `queued.edit`, `queued.remove`; `.zero` when gone).
    @ObservationIgnored var debugQueueTools: [String: CGRect] = [:]
    /// §56.1: the /btw answer over the box (`.zero` while it is not shown).
    @ObservationIgnored var debugBtwFrame: CGRect = .zero
    /// §56.4: the `/mcp` list over the box (`.zero` while it is closed) and its rows' server names.
    @ObservationIgnored var debugMcpFrame: CGRect = .zero
    @ObservationIgnored var debugMcpRows: [String] = []
    /// The review diff's header and its Accept button as shown — the layout check says when Accept is past the pane's edge.
    @ObservationIgnored var debugDiffHeaderFrame: CGRect = .zero
    @ObservationIgnored var debugAcceptFrame: CGRect = .zero
    #endif

    func reveal(toolUseId: String) {
        revealToolUseId = toolUseId
        revealTick += 1
    }

    /// wave1 mac-perms: scrolls the chat to the card of `requestId`.
    func revealPermission(requestId: String) {
        revealPermissionRequestId = requestId
        revealPermissionTick += 1
    }
}

/// One entry per open workbench window: its `AppState` (own engine process) and, once attached, its `NSWindow`.
@MainActor
final class WorkbenchWindowEntry {
    let store: AppState
    let model: WindowModel
    weak var window: NSWindow?
    /// M19: the project whose frame is currently being tracked; `rememberFrame` writes under this root.
    var frameRoot: String?
    // MARK: wave4 w4-safety
    /// daily-12: the close guard in front of the window's delegate (the window holds its delegate weakly).
    var closeGuard: NSWindowDelegate?

    init(store: AppState, model: WindowModel) {
        self.store = store
        self.model = model
    }

    /// Brings this window to the front (and the app with it).
    @discardableResult
    func focus(reason: StaticString = "workbench-window") -> Bool {
        guard let window else { return false }
        if window.isMiniaturized { window.deminiaturize(nil) }   // wave4b w4-notify: from the Dock, too
        SpaceDiagnostics.makeKeyAndOrderFront(window, reason)
        SpaceDiagnostics.activate(reason)
        return true
    }

    // MARK: polish p-lifecycle (P1-chrome-01)
    /// What closing this window now would stop, lose and leave (Core `QuitReason`), with the lines its parts registered.
    var quitState: WindowQuitState {
        let composer = model.chatComposer
        let typed = !composer.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return WindowQuitState(name: store.quitDisplayName,
                               reasons: store.quitReasons(draft: typed, draftImages: composer.images.count),
                               unsavedLines: model.unsavedWorkLines)
    }

    /// M19: `openWindows` / `ProjectUIState.frame` entry for this window, nil while it has no project.
    var openWindowState: AppSettings.OpenWindowState? {
        guard let url = store.projectURL else { return nil }
        return AppSettings.OpenWindowState(path: AppSettings.projectKey(url),
                                           frame: window.map { NSStringFromRect($0.frame) },
                                           space: window.flatMap(WindowSpaces.space(of:)))   // §78
    }

    /// M19 (spec 3): restores the frame `root` was last seen at, clamped to the screen it lands on.
    /// `preferred` (the `openWindows` snapshot taken at quit) wins over the per-project frame when given.
    func applySavedFrame(root: String, preferred: String? = nil) {
        frameRoot = root
        // The quit snapshot wins over the stored per-project frame and replaces it, so re-applying later agrees.
        var stored = AppSettings.projectUIState(root: root)
        if let preferred, stored.frame != preferred {
            stored.frame = preferred
            AppSettings.setProjectUIState(stored, root: root)
        }
        guard let window, let saved = preferred ?? stored.frame else { return }
        let rect = NSRectFromString(saved)
        guard rect.width > 0, rect.height > 0 else { return }
        window.setFrame(WorkbenchRegistry.clamp(rect, to: window), display: true)
    }

    /// Stores the current frame under the open project (move / resize / quit).
    func rememberFrame() {
        guard let window, let root = frameRoot else { return }
        var state = AppSettings.projectUIState(root: root)
        let frame = NSStringFromRect(window.frame)
        guard state.frame != frame else { return }
        state.frame = frame
        AppSettings.setProjectUIState(state, root: root)
    }
}

/// Every open workbench window (docs/M10-WORKBENCHES.md): lets the switcher focus an existing window instead of
/// opening the same worktree twice, gives the Settings scene and the menu bar a store to talk to, and lets
/// `AppDelegate` stop every engine on Quit.
@MainActor
@Observable
final class WorkbenchRegistry {
    static let shared = WorkbenchRegistry()

    private(set) var entries: [WorkbenchWindowEntry] = []
    /// The window that most recently became key.
    private(set) var focused: WorkbenchWindowEntry?
    /// `REVIEWGATE_PROJECT` is consumed by the first window only.
    var environmentProjectConsumed = false
    /// M19: the launch restore runs once, in whichever window comes up first.
    var restoreAttempted = false
    /// M19: set by `AppDelegate` once the window list has been persisted, so the windows closing during
    /// Quit do not overwrite it with a shorter list.
    var isTerminating = false
    private var fallbackStore: AppState?
    /// MARK: task-start — §63: folders whose next open in a new window shows no start screen (a launch restore's other
    /// windows, a workbench the app made); taken by that open.
    private var startScreenSuppressed: Set<String> = []

    func suppressStartScreen(for url: URL) { startScreenSuppressed.insert(AppSettings.projectKey(url)) }

    func takeStartScreenSuppression(for url: URL) -> Bool { startScreenSuppressed.remove(AppSettings.projectKey(url)) != nil }

    var stores: [AppState] { entries.map(\.store) }

    func register(_ entry: WorkbenchWindowEntry) {
        guard !entries.contains(where: { $0 === entry }) else { return }
        entries.append(entry)
        if focused == nil { focused = entry }
    }

    func unregister(_ entry: WorkbenchWindowEntry) {
        entries.removeAll { $0 === entry }
        if focused === entry { focused = entries.last }
    }

    /// The same window becoming key again (each activation, a sheet closing) publishes nothing: the app's scenes read
    /// `focused` (the Settings store), and an equal write would still invalidate them (§78).
    func setFocused(_ entry: WorkbenchWindowEntry) {
        guard focused !== entry else { return }
        focused = entry
    }

    /// The window whose store has `url` open (standardized path), if any.
    func entry(for url: URL) -> WorkbenchWindowEntry? {
        let path = AppSettings.projectKey(url)
        return entries.first { $0.store.projectURL.map(AppSettings.projectKey) == path }
    }

    func entry(for store: AppState) -> WorkbenchWindowEntry? { entries.first { $0.store === store } }

    /// M19: the window whose sidecar process is `pid` — the owner named by a `locked_by_other_session:<pid>`
    /// refusal when the lock is held by one of our own windows rather than a foreign session.
    func entry(enginePID pid: Int) -> WorkbenchWindowEntry? {
        guard pid > 0 else { return nil }
        return entries.first { $0.store.enginePID.map(Int.init) == pid }
    }

    /// Brings the window showing `url` to the front; false when no window has it open.
    @discardableResult
    func focusWindow(for url: URL, reason: StaticString = "focus-window-for-url") -> Bool {
        guard let entry = entry(for: url) else { return false }
        let window = entry.window ?? NSApp.windows.first { $0.title == entry.store.windowTitle && $0.isVisible }
        guard let window else { return false }
        if window.isMiniaturized { window.deminiaturize(nil) }   // wave4b w4-notify: a notification's window may sit in the Dock
        SpaceDiagnostics.makeKeyAndOrderFront(window, reason)
        SpaceDiagnostics.activate(reason)
        return true
    }

    // MARK: - Session restore (docs/M19-MULTIPROJECT.md)

    /// Writes the current window list to `AppSettings.openWindows` — called whenever a window opens a project,
    /// changes project or closes, and once more from `applicationShouldTerminate` before the engines are disposed.
    func persistOpenWindows() {
        // polish P1-chrome-02 / P5-sheets-52: the last window going away keeps the list it was in (a window that closed its
        // project but stays still writes the empty list — the user closed it on purpose). Core `OpenWindowList`.
        guard let list = OpenWindowList.toWrite(entries.map(\.openWindowState), terminating: isTerminating) else { return }
        AppSettings.setOpenWindows(list)
    }

    /// Quit path: persist first, then freeze the list so the closing windows cannot shrink it.
    func persistOpenWindowsForTermination() {
        for entry in entries { entry.rememberFrame() }
        AppSettings.setOpenWindows(entries.compactMap(\.openWindowState))
        isTerminating = true
    }

    // MARK: polish p-lifecycle (P1-chrome-01)
    /// The quit question over every window (nil: quit without asking) — ⌘Q / the Dock, or the last window's close.
    func quitPrompt(kind: QuitPrompt.Kind) -> QuitPrompt? {
        let projects = entries.filter { $0.store.projectURL != nil }.count
        return QuitPrompt.make(entries.map(\.quitState), kind: kind, confirmQuit: AppSettings.confirmQuit(),
                               confirmWhileWorking: AppSettings.confirmCloseWhileWorking(),
                               reopenCount: AppSettings.reopenLastProjects() ? min(projects, AppSettings.maxRestoredWindows) : nil,
                               asksUnsavedFile: entries.contains { $0.store.unsavedEditQuestion != nil })   // MARK: file-edit (§83)
    }

    /// Keeps a restored frame on screen: shrunk to the visible frame of the screen it overlaps most and
    /// nudged back inside it.
    static func clamp(_ frame: NSRect, to window: NSWindow?) -> NSRect {
        let screen = NSScreen.screens.max { a, b in
            a.frame.intersection(frame).areaOrZero < b.frame.intersection(frame).areaOrZero
        }
        guard let visible = (screen ?? window?.screen ?? NSScreen.main)?.visibleFrame else { return frame }
        var rect = frame
        rect.size.width = min(rect.width, visible.width)
        rect.size.height = min(rect.height, visible.height)
        rect.origin.x = min(max(rect.minX, visible.minX), visible.maxX - rect.width)
        rect.origin.y = min(max(rect.minY, visible.minY), visible.maxY - rect.height)
        return rect
    }

    /// The store the Settings scene talks to: the focused window's, else any open window's, else a lazily created
    /// idle one (its engine only starts if a setting actually needs it).
    var settingsStore: AppState {
        if let store = focused?.store ?? entries.first?.store { return store }
        if let fallbackStore { return fallbackStore }
        let store = AppState(engineScript: ReviewGateApp.resolveSidecarScript())
        store.fileLog = EngineLogFile.shared   // wave1 mac-session (robustness-03)
        fallbackStore = store
        return store
    }

    /// Every store that may own an engine process (open windows + the Settings fallback).
    var allStores: [AppState] { stores + (fallbackStore.map { [$0] } ?? []) }
}

private extension NSRect {
    /// 0 for the null rect `intersection` returns when two frames do not overlap.
    var areaOrZero: CGFloat { isNull || isEmpty ? 0 : width * height }
}

// MARK: - Focused window plumbing

/// The focused value is the window's one entry: equal exactly when it is the same entry, so SwiftUI's focused-values diff
/// (which the toolbar's items are handed again on) sees no change while the window keeps its entry.
extension WorkbenchWindowEntry: Equatable {
    nonisolated static func == (lhs: WorkbenchWindowEntry, rhs: WorkbenchWindowEntry) -> Bool { lhs === rhs }
}

struct WorkbenchWindowKey: FocusedValueKey {
    typealias Value = WorkbenchWindowEntry
}

extension FocusedValues {
    /// The key window's workbench (store + view model), for the menu bar commands.
    var workbenchWindow: WorkbenchWindowEntry? {
        get { self[WorkbenchWindowKey.self] }
        set { self[WorkbenchWindowKey.self] = newValue }
    }
}

/// Hands the hosting `NSWindow` to the registry entry and reports key-window changes.
struct WindowAttacher: NSViewRepresentable {
    let entry: WorkbenchWindowEntry

    func makeNSView(context: Context) -> NSView {
        let view = AttachView()
        view.entry = entry
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        (nsView as? AttachView)?.entry = entry
    }

    final class AttachView: NSView {
        var entry: WorkbenchWindowEntry?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            // Selector observers are unregistered automatically when the view is deallocated.
            NotificationCenter.default.removeObserver(self, name: NSWindow.didBecomeKeyNotification, object: nil)
            NotificationCenter.default.removeObserver(self, name: NSWindow.didMoveNotification, object: nil)
            NotificationCenter.default.removeObserver(self, name: NSWindow.didEndLiveResizeNotification, object: nil)
            guard let window, let entry else { return }
            entry.window = window
            CloseGuardDelegate.install(on: window, entry: entry)   // wave4 w4-safety (daily-12)
            NotificationCenter.default.addObserver(self, selector: #selector(becameKey), name: NSWindow.didBecomeKeyNotification, object: window)
            // M19: the frame is remembered per project (`ProjectUIState.frame`) as the user moves / resizes.
            NotificationCenter.default.addObserver(self, selector: #selector(frameChanged), name: NSWindow.didMoveNotification, object: window)
            NotificationCenter.default.addObserver(self, selector: #selector(frameChanged), name: NSWindow.didEndLiveResizeNotification, object: window)
            if window.isKeyWindow { WorkbenchRegistry.shared.setFocused(entry) }
        }

        @objc private func frameChanged(_ note: Notification) {
            entry?.rememberFrame()
        }

        @objc private func becameKey(_ note: Notification) {
            guard let entry else { return }
            WorkbenchRegistry.shared.setFocused(entry)
            AttentionCenter.shared.windowBecameKey(entry)   // MARK: polish p-lifecycle (PX-15)
            if let window { CloseGuardDelegate.install(on: window, entry: entry) }   // wave4 w4-safety: SwiftUI may swap it
        }
    }
}

// MARK: - §78 Windows back on their desktops

/// The Mission Control desktop a window is on, and moving it back there on launch. macOS has no public API for either:
/// these are the window server's private SkyLight calls (the ones yabai uses), loaded by name — any symbol missing, or any
/// call failing, and the window simply stays on the current desktop. On macOS 14.5+ a window is moved by giving the target
/// desktop a temporary compatibility id and putting the window in that workspace; before that, `SLSMoveWindowsToManagedSpace`.
@MainActor
enum WindowSpaces {
    private typealias MainConnection = @convention(c) () -> Int32
    private typealias CopySpacesForWindows = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?
    private typealias CopyManagedDisplaySpaces = @convention(c) (Int32) -> Unmanaged<CFArray>?
    private typealias MoveWindowsToManagedSpace = @convention(c) (Int32, CFArray, UInt64) -> Void
    private typealias SpaceSetCompatID = @convention(c) (Int32, UInt64, Int32) -> Int32
    private typealias SetWindowListWorkspace = @convention(c) (Int32, UnsafeMutablePointer<UInt32>, Int32, Int32) -> Int32
    private typealias ActiveSpace = @convention(c) (Int32) -> UInt64

    private struct API {
        let connection: MainConnection
        let spacesForWindows: CopySpacesForWindows
        let displaySpaces: CopyManagedDisplaySpaces
        let moveLegacy: MoveWindowsToManagedSpace?
        let setCompatID: SpaceSetCompatID?
        let setWorkspace: SetWindowListWorkspace?
        let activeSpace: ActiveSpace?
    }

    private static let api: API? = {
        guard let handle = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY) else { return nil }
        func symbol<T>(_ name: String, _: T.Type) -> T? { dlsym(handle, name).map { unsafeBitCast($0, to: T.self) } }
        guard let connection = symbol("SLSMainConnectionID", MainConnection.self),
              let spaces = symbol("SLSCopySpacesForWindows", CopySpacesForWindows.self),
              let displays = symbol("SLSCopyManagedDisplaySpaces", CopyManagedDisplaySpaces.self) else { return nil }
        return API(connection: connection, spacesForWindows: spaces, displaySpaces: displays,
                   moveLegacy: symbol("SLSMoveWindowsToManagedSpace", MoveWindowsToManagedSpace.self),
                   setCompatID: symbol("SLSSpaceSetCompatID", SpaceSetCompatID.self),
                   setWorkspace: symbol("SLSSetWindowListWorkspace", SetWindowListWorkspace.self),
                   activeSpace: symbol("SLSGetActiveSpace", ActiveSpace.self))
    }()

    /// The desktop in front on each display, in display order (diagnostics only; "Displays have separate Spaces").
    static func currentSpaceIDs() -> [UInt64] {
        guard let api, let displays = api.displaySpaces(api.connection())?.takeRetainedValue() as? [[String: Any]] else { return [] }
        return displays.compactMap { ((($0["Current Space"] as? [String: Any])?["id64"]) as? NSNumber)?.uint64Value }
    }

    /// The desktop in front right now (diagnostics only); nil when the call is missing.
    static func activeSpaceID() -> UInt64? {
        guard let api, let active = api.activeSpace else { return nil }
        return active(api.connection())
    }

    /// yabai's marker ("yabe"): the compatibility id the target desktop holds for the instant of the move.
    private static let compatID: Int32 = 0x7961_6265
    /// All desktops a window is on (current, other and user ones).
    private static let allSpacesMask: Int32 = 0x7

    /// The user desktops of every display (full-screen ones left out): id → uuid.
    private static func userSpaces(_ api: API, _ cid: Int32) -> [UInt64: String] {
        guard let displays = api.displaySpaces(cid)?.takeRetainedValue() as? [[String: Any]] else { return [:] }
        var out: [UInt64: String] = [:]
        for display in displays {
            for space in display["Spaces"] as? [[String: Any]] ?? [] {
                guard (space["type"] as? NSNumber)?.intValue == 0, let id = (space["id64"] as? NSNumber)?.uint64Value else { continue }
                out[id] = space["uuid"] as? String ?? ""
            }
        }
        return out
    }

    /// The one user desktop `window` is on; nil when it is on none or several, on a full-screen one, or unknown.
    static func space(of window: NSWindow) -> AppSettings.WindowSpace? {
        guard let api, window.windowNumber > 0, window.isVisible else { return nil }
        let cid = api.connection()
        guard let ids = api.spacesForWindows(cid, allSpacesMask, [NSNumber(value: window.windowNumber)] as CFArray)?
            .takeRetainedValue() as? [NSNumber], ids.count == 1 else { return nil }
        let id = ids[0].uint64Value
        guard let uuid = userSpaces(api, cid)[id] else { return nil }
        return AppSettings.WindowSpace(id: id, uuid: uuid)
    }

    /// Moves `window` to `space` when that desktop is still there (same id and uuid) and the window is elsewhere; true when
    /// it was moved. Never throws: a failing call leaves the window where it is.
    @discardableResult
    static func move(_ window: NSWindow, to space: AppSettings.WindowSpace?) -> Bool {
        guard let space, AppSettings.restoreWindowSpaces(), let api, window.windowNumber > 0 else { return false }
        let cid = api.connection()
        guard userSpaces(api, cid)[space.id] == space.uuid, self.space(of: window)?.id != space.id else { return false }
        var wid = UInt32(truncatingIfNeeded: window.windowNumber)
        if ProcessInfo.processInfo.isOperatingSystemAtLeast(OperatingSystemVersion(majorVersion: 14, minorVersion: 5, patchVersion: 0)) {
            guard let setCompatID = api.setCompatID, let setWorkspace = api.setWorkspace else { return false }
            guard setCompatID(cid, space.id, compatID) == 0 else { return false }
            let err = setWorkspace(cid, &wid, 1, compatID)
            _ = setCompatID(cid, space.id, 0)
            guard err == 0 else { return false }
        } else {
            guard let moveLegacy = api.moveLegacy else { return false }
            moveLegacy(cid, [NSNumber(value: wid)] as CFArray, space.id)
        }
        return self.space(of: window)?.id == space.id
    }
}

