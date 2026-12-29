import SwiftUI
import AppKit
import ReviewGateCore

/// §57.5: what moves the file list for a terminal chat's review panel — the panel opening or closing (`onFit(true)` on a
/// close or a new chat kind / switch: the user's "keep it" ends), the area's width, the tab — and the sidebar shown again.
private struct ReviewRoomObservers: ViewModifier {
    let collapsed: Bool
    let area: CGFloat
    let terminal: Bool
    let option: Bool
    let tab: MainTab
    let visibility: NavigationSplitViewVisibility
    let onFit: (_ reset: Bool) -> Void
    let onVisibility: (NavigationSplitViewVisibility) -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: collapsed) { _, collapsed in onFit(collapsed) }
            .onChange(of: area) { _, _ in onFit(false) }
            .onChange(of: terminal) { _, _ in onFit(true) }
            .onChange(of: option) { _, _ in onFit(true) }
            .onChange(of: tab) { _, _ in onFit(false) }
            .onChange(of: visibility) { _, visibility in onVisibility(visibility) }
    }
}

/// §57.5: the review drawer starts under the chat tabs and the terminal's rows. Their heights are measured during layout
/// (and the status strip's change every second it ticks), so they are read here and not in `MainWindow.body`: a new height
/// redraws this padding only, never the window with its toolbar in the middle of a layout pass.
private struct TerminalDrawerTopInset: ViewModifier {
    @Environment(WindowModel.self) private var model

    func body(content: Content) -> some View {
        content.padding(.top, model.terminalHeaderHeight + model.terminalRowsHeight)
    }
}

/// Sidebar mode: the session's changed files + chat, past review rounds (§14), or the PR browser.
enum MainTab: String, CaseIterable, Identifiable {
    case changes, history, prs
    case search   // MARK: code-browser (§47): Find in Project
    var id: String { rawValue }
    var title: LocalizedStringKey {
        switch self {
        case .changes: "Changes"
        case .history: "History"
        case .prs: "PRs"
        case .search: "Search"
        }
    }
    /// The diff + chat detail (and the agent panel) belong to this tab.
    var showsReview: Bool { self != .prs }
}

struct MainWindow: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store
    @Binding var tab: MainTab
    @Environment(WindowModel.self) private var model
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    /// Mirrors `store.needsGitInit` so the sheet is driven by plain view state.
    @State private var showGitInit = false
    @State private var showNewBranch = false
    @State private var newBranchName = ""
    // M10 workbenches
    @Environment(\.openWindow) private var openWindow
    @State private var showCreatePR = false
    /// §61: the PR sheet's "New Branch…" — the branch sheet opens once the PR sheet is gone.
    @State private var newBranchAfterPR = false
    /// Workbench waiting for the "remove?" confirmation.
    @State private var removeCandidate: WorkbenchInfo?
    /// Removal refused (dirty / in use): offer `force`.
    @State private var forceRemoveCandidate: WorkbenchInfo?
    @State private var removeRefusal = ""
    /// URL of the PR banner the user dismissed.
    @State private var dismissedPRURL: String?
    /// SHA of the commit banner the user dismissed (M12).
    @State private var dismissedCommitSha: String?
    @State private var pushing = false
    // M15 per-project UI state (`AppSettings.projectUIState`): restored when the project opens, saved on change.
    /// Root whose state is loaded.
    @State private var uiStateRoot: String?
    /// Diff pane width as a fraction of the diff+chat split (0…1).
    @State private var diffFraction = 0.5
    /// M16: the diff pane is collapsed to an edge tab (chat takes the width); auto-collapses when nothing is changed.
    @State private var diffCollapsed = false
    /// §57.5: the terminal's share of a terminal chat's split (the review panel, left of it, the rest), remembered across
    /// launches.
    @AppStorage("terminalReviewSplit") private var terminalFraction = 0.55
    /// §57.5: the width of a terminal chat's terminal + review area (the edge tab aside) — side by side or a drawer.
    @State private var terminalAreaWidth: CGFloat = 0
    /// The agent activity inspector (remembered across launches; ⌥⌘A, the toolbar button, the HUD agents chip).
    @AppStorage(AgentPanel.storageKey) private var showAgentPanel = false
    /// §21 the side-question inspector (remembered; shares the inspector column with the agent panel).
    @AppStorage(SidePanel.storageKey) private var showSidePanel = false
    /// Window width, to make room for the agent panel in narrow windows.
    @State private var windowWidth: CGFloat = 0
    /// The sidebar was hidden to make room for the agent panel (restored when the panel closes or the window widens).
    @State private var sidebarHiddenForPanel = false
    /// §57.5: a terminal chat's review panel moves the file list away while beside it the panel would be a drawer
    /// (`PaneSplit.reviewHidesSidebar`; the View menu's and the edge tab's "Hide Sidebar While Reviewing" switch).
    @AppStorage(AppSettings.Key.terminalReviewHidesSidebar) private var reviewHidesSidebar = true
    /// The file list's width with its divider, kept while it is hidden (the terminal tour's 1000 pt window: 301 pt).
    @State private var sidebarWidth: CGFloat = 301
    /// The sidebar is out of the way for the review panel (it comes back when the panel closes or fits beside it).
    @State private var sidebarHiddenForReview = false
    /// The user brought the sidebar back while the panel was open: it stays until the panel closes.
    @State private var sidebarKeptForReview = false
    /// §57.5: the drawer holds the keyboard (the user opened it): ↑ / ↓ go through the changes, ⌘↩ accepts, Esc closes.
    @FocusState private var drawerFocused: Bool
    /// §16: the applied-extensions sheet (from the fallback banner).
    @State private var showExtensions = false
    // MARK: wave4 w4-install
    /// Bumped when the switcher removes a recent, so the menu re-reads the list.
    @State private var recentsTick = 0
    @AppStorage(AppSettings.Key.runAsTaskEnabled) private var runAsTaskEnabled = true   // §49
    // MARK: file-tree (§84.5): the folder tree column at the far left, outside the sidebar.
    /// The user's choice (per app, ⌃⌘E / View › 폴더 트리 보기/숨기기 / the toolbar button).
    @AppStorage(AppSettings.Key.fileTreeShown) private var fileTreeShown = true
    @AppStorage(AppSettings.Key.fileTreeWidth) private var fileTreeWidth = FileTreeColumnFit.defaultWidth
    /// The column is out of the way: the window cannot hold it beside what the detail needs (it comes back with the room).
    @State private var treeHiddenForRoom = false
    /// The user brought the column back while the room was short: the sidebar steps aside for it until the pane closes.
    @State private var treeKept = false
    /// The sidebar stepped aside so the column stays (a project file in the pane, or `treeKept`).
    @State private var sidebarHiddenForTree = false
    /// The user brought the sidebar back over the column: the column steps aside until the pane closes.
    @State private var sidebarKeptOverTree = false
    /// The whole window's width (the column, the sidebar and the detail).
    @State private var fullWidth: CGFloat = 0
    @State private var treeDragStart: Double?
    /// The column's width on screen: the user's (`fileTreeWidth`), narrower where the window cannot hold that (0: not fitted yet).
    @State private var treeShownWidth: Double = 0
    /// The inspector's width as the user left it (it counts in what the detail needs).
    @State private var inspectorWidth: CGFloat = 340

    var body: some View {
        @Bindable var model = model
        windowColumns
            // M19: when the lock holder is one of OUR windows, focus it instead of offering a takeover.
            .onChange(of: store.lockConflict?.pid) { _, _ in focusOwnWindowHoldingLock() }
            .alert("This workbench is already open", isPresented: Binding(get: { store.lockConflict != nil && ownWindowHoldingLock() == nil }, set: { if !$0 { store.cancelTakeover() } }),
                   presenting: store.lockConflict) { _ in
                Button("Take over") { Task { await store.takeOver() } }
                Button("Cancel", role: .cancel) { store.cancelTakeover() }
            } message: { lock in
                Text("This workbench is already open in another window or session (pid \(String(lock.pid)), since \(lockSince(lock))). Take over?")
            }
            // §19.1: a whole-file reject refused because the user edited files after the review — nothing was reverted.
            .alert(forceRejectTitle,
                   isPresented: Binding(get: { store.forceRejectRequest != nil }, set: { if !$0 { store.cancelForceReject() } }),
                   presenting: store.forceRejectRequest) { _ in
                Button("Revert anyway", role: .destructive) { store.confirmForceReject() }
                    .accessibilityIdentifier("Force reject confirm")
                Button("Cancel", role: .cancel) { store.cancelForceReject() }
                    .accessibilityIdentifier("Force reject cancel")
            } message: { request in
                Text(forceRejectMessage(request))
            }
            // wave1 mac-review — §31–32: reverting changes from outside the app, the stale-review sheet, Finish review.
            .modifier(ReviewProvenanceModals())
            .modifier(SessionToolsModals())   // wave3 mac-session (§36.9): CLI 세션 가져오기
            .modifier(TaskLinkSheet())   // MARK: task-link (§75.11): reviewgate://task?ref=… opens the task sheet
            // §59: every way in is off in a folder tracked without git; this keeps a stray one from opening the sheet.
            .sheet(isPresented: Binding(get: { model.showNewWorkbench && !store.isShadowProject }, set: { model.showNewWorkbench = $0 }), onDismiss: { model.newWorkbenchBranch = nil; model.newWorkbenchPlanMode = nil; model.newWorkbenchTask = nil }) {
                NewWorkbenchSheet(initialBranch: model.newWorkbenchBranch ?? "") { url in workbenchCreated(url) }   // wave4d w4d-plan
            }
            .onChange(of: model.showNewWorkbench) { _, show in
                guard show, store.isShadowProject else { return }
                model.showNewWorkbench = false
                model.newWorkbenchBranch = nil; model.newWorkbenchPlanMode = nil; model.newWorkbenchTask = nil
            }
            // §9 New Chat in a Workbench: never in a folder tracked without git (§59), where every way in is off.
            .sheet(isPresented: Binding(get: { model.showWorkbenchChat && store.workbenchChatBlocker == nil }, set: { model.showWorkbenchChat = $0 })) {
                WorkbenchChatSheet { url in openWorkbench(url) }
            }
            .onChange(of: model.createPRTick) { _, _ in if store.projectURL != nil, !store.isShadowProject { showCreatePR = true } }   // polish P5-sheets-46
            .sheet(isPresented: $showCreatePR, onDismiss: {
                guard newBranchAfterPR else { return }
                newBranchAfterPR = false
                newBranchName = ""
                showNewBranch = true
            }) {
                CreatePRSheet(onNewBranch: { newBranchAfterPR = true })   // §61: on the base branch, a branch comes first
            }
            .alert("Remove workbench?", isPresented: Binding(get: { removeCandidate != nil }, set: { if !$0 { removeCandidate = nil } }),
                   presenting: removeCandidate) { wb in
                Button("Remove", role: .destructive) { Task { await removeWorkbench(wb, force: false) } }
                Button("Cancel", role: .cancel) {}
            } message: { wb in
                Text("Deletes the worktree folder \(wb.path). The branch \(wb.branch ?? "") is kept.")
            }
            .alert("Could not remove workbench", isPresented: Binding(get: { forceRemoveCandidate != nil }, set: { if !$0 { forceRemoveCandidate = nil } }),
                   presenting: forceRemoveCandidate) { wb in
                Button("Force remove", role: .destructive) { Task { await removeWorkbench(wb, force: true) } }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("\(removeRefusal)\n\nForce removal discards uncommitted changes and ignores another session's lock.")
            }
    }

    // MARK: Folder tree column (§84.5)

    /// The column shows: the user's choice, room for it, and an engine that lists folders (§84: an older one, quietly not).
    private var treeVisible: Bool { fileTreeShown && !treeHiddenForRoom && store.fileTree.isAvailable }

    /// The folder tree at the far left, then the sidebar and the detail as before.
    private var windowColumns: some View {
        HStack(spacing: 0) {
            if treeVisible {
                FileTreeColumn()
                    .frame(width: CGFloat(treeShownWidth > 0 ? treeShownWidth : fileTreeWidth))
                    #if DEBUG
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { model.debugFileTreeFrame = $0 }
                    .onDisappear { model.debugFileTreeFrame = .zero }
                    #endif
                treeDivider
            }
            splitView
        }
        #if DEBUG
        .onChange(of: columnVisibility, initial: true) { _, visibility in model.debugSidebarHidden = visibility == .detailOnly }
        #endif
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            let settled = CGFloat(PaneSplit.settledWidth(Double(width), kept: Double(fullWidth)))
            guard settled != fullWidth else { return }
            fullWidth = settled
            fitFileTree()
        }
        .modifier(FileTreeFitObservers(paneCollapsed: diffCollapsed, terminal: store.shownChatIsTerminal,
                                       inspector: showAgentPanel || showSidePanel, visibility: columnVisibility,
                                       browsing: store.codeBrowser.isOpen || store.fileEditor.file.map { !$0.fromReview } == true,
                                       shown: fileTreeShown, width: fileTreeWidth, tab: tab, available: store.fileTree.isAvailable,
                                       sidebar: sidebarWidth, inspectorWidth: inspectorWidth, project: store.projectURL,
                                       toggleTick: model.toggleFileTreeTick,
                                       onFit: fitFileTree, onToggle: toggleFileTree,
                                       onPaneClosed: { treeKept = false; sidebarKeptOverTree = false }))
    }

    /// The column's edge: drag to resize (remembered per app, 160–420 pt) — never so wide that the detail beside the sidebar
    /// gets less than it needs: the drag stops there.
    private var treeDivider: some View {
        Rectangle()
            .fill(Color(nsColor: .separatorColor))
            .frame(width: 1)
            .overlay {
                Color.clear
                    .frame(width: 9)
                    .contentShape(Rectangle())
                    .pointerStyle(.columnResize)   // set and reset by SwiftUI (no cursor push left behind)
                    .gesture(
                        DragGesture(minimumDistance: 1, coordinateSpace: .global)
                            .onChanged { value in
                                let start = treeDragStart ?? (treeShownWidth > 0 ? treeShownWidth : fileTreeWidth)
                                treeDragStart = start
                                let width = FileTreeColumnFit.dragged(
                                    start + Double(value.translation.width), window: Double(fullWidth),
                                    sidebar: columnVisibility != .detailOnly ? Double(sidebarWidth) : 0, need: treeRoom().need)
                                if width != fileTreeWidth { fileTreeWidth = width }
                                if width != treeShownWidth { treeShownWidth = width }
                            }
                            .onEnded { _ in
                                treeDragStart = nil
                                fitFileTree()
                            }
                    )
                    .help(String(localized: "Drag to resize the folder tree"))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text("Folder tree divider"))
                    .accessibilityIdentifier("File tree divider")
            }
    }

    /// ⌃⌘E: hides the column the user sees, or brings it back — also where the room is short, the sidebar stepping aside
    /// for it until the pane closes; where even that leaves the chat too narrow, a toast says so.
    private func toggleFileTree() {
        guard store.fileTree.isAvailable else { return }
        if treeVisible {
            fileTreeShown = false
            model.focusFileTreeOnShow = false
            treeKept = false
            treeHiddenForRoom = false
            restoreSidebarFromTree()
            return
        }
        fileTreeShown = true
        treeHiddenForRoom = false
        treeKept = true
        sidebarKeptOverTree = false
        model.focusFileTreeOnShow = true
        fitFileTree()
        if treeHiddenForRoom {
            model.focusFileTreeOnShow = false
            Toast.show(String(localized: "The window is too narrow for the folder tree beside the chat — widen it or close the diff pane (⌘⇧D)"),
                       systemImage: "sidebar.left")
        }
    }

    /// §84.5: who steps aside where the window cannot hold the column, the sidebar and what the detail needs
    /// (`FileTreeColumnFit`) — the column, unless the pane shows a project file or the user brought the column back: then the
    /// sidebar. No animation: beside a terminal chat each frame would resize the terminal.
    private func fitFileTree() {
        guard fullWidth > 0 else { return }
        guard fileTreeShown, store.fileTree.isAvailable else {
            if treeHiddenForRoom { treeHiddenForRoom = false }
            restoreSidebarFromTree()
            return
        }
        let fit = treeFit(sidebarShown: columnVisibility != .detailOnly || sidebarHiddenForTree)
        if fit.yield != .tree, fit.width != treeShownWidth { treeShownWidth = fit.width }
        switch fit.yield {
        case .none:
            if treeHiddenForRoom { treeHiddenForRoom = false }
            restoreSidebarFromTree()
        case .sidebar:
            if treeHiddenForRoom { treeHiddenForRoom = false }
            guard !sidebarHiddenForTree, columnVisibility != .detailOnly else { return }
            sidebarHiddenForTree = true
            var quiet = Transaction()
            quiet.disablesAnimations = true
            withTransaction(quiet) { columnVisibility = .detailOnly }
        case .tree:
            restoreSidebarFromTree()
            if !treeHiddenForRoom { treeHiddenForRoom = true }
        }
    }

    /// What the detail right of the sidebar needs now (`FileTreeColumnFit.detailNeed`), and whether the column is the one kept.
    private func treeRoom() -> (need: Double, prefersTree: Bool) {
        let reviewShows = tab.showsReview && store.projectURL != nil
        let browsing = store.codeBrowser.isOpen || store.fileEditor.file.map { !$0.fromReview } == true
        let prefersTree = !sidebarKeptOverTree && (treeKept || browsing)
        let need = FileTreeColumnFit.detailNeed(
            paneOpen: reviewShows && !diffCollapsed, terminal: reviewShows && store.shownChatIsTerminal,
            inspector: reviewShows && (showAgentPanel || showSidePanel) ? Double(inspectorWidth) : 0,
            minTerminal: Double(TerminalHost.width(columns: Self.terminalColumns)), reviewFloor: Self.reviewFloorWidth,
            drawerOK: prefersTree)
        return (need, prefersTree)
    }

    /// Who steps aside and the column's width, the sidebar counted when `sidebarShown`.
    private func treeFit(sidebarShown: Bool) -> FileTreeColumnFit.Fit {
        let room = treeRoom()
        return FileTreeColumnFit.fit(window: Double(fullWidth), width: fileTreeWidth,
                                     sidebar: sidebarShown ? Double(sidebarWidth) : 0, need: room.need, prefersTree: room.prefersTree)
    }

    /// Another rule (the agent or review panel) is about to bring the sidebar back: true when the column would send it away
    /// again right after — the column takes it over instead, so the sidebar changes once (one resize of a terminal, not two).
    private func treeKeepsSidebarAside() -> Bool {
        guard fullWidth > 0, fileTreeShown, store.fileTree.isAvailable, !sidebarHiddenForTree,
              treeFit(sidebarShown: true).yield == .sidebar else { return false }
        sidebarHiddenForTree = true
        if treeHiddenForRoom { treeHiddenForRoom = false }
        return true
    }

    /// The column is about to bring the sidebar back: true when a terminal chat's review panel would send it away again right
    /// after — the panel takes it over instead.
    private func reviewKeepsSidebarAside() -> Bool {
        guard reviewWantsSidebarAside(sidebarHidden: true) else { return false }
        sidebarHiddenForReview = true
        return true
    }

    /// The sidebar back from stepping aside for the column (unless the agent or review panel still wants the room).
    private func restoreSidebarFromTree() {
        guard sidebarHiddenForTree else { return }
        sidebarHiddenForTree = false
        guard !sidebarHiddenForPanel, !sidebarHiddenForReview, !reviewKeepsSidebarAside() else { return }
        var quiet = Transaction()
        quiet.disablesAnimations = true
        withTransaction(quiet) { columnVisibility = .all }
    }

    /// The tab shown: with no project there are no tabs (sweep 1.1), so the start screen whatever was picked before.
    private var shownTab: MainTab { store.projectURL == nil ? .changes : tab }

    private var splitView: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            VStack(spacing: 0) {
                // Sweep 1.1: with no project the start cards are the one empty state — no tabs with nothing behind them.
                if store.projectURL != nil {
                    Picker("Sidebar", selection: $tab) {
                        ForEach(MainTab.allCases.filter { $0 != .prs || !store.isShadowProject }) { Text($0.title).tag($0) }   // §59: no PRs
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .overlay { ChangesTabBadge(tab: tab) }   // wave1 mac-session (daily-03)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .accessibilityIdentifier("Sidebar tab")
                    Divider()
                }
                switch shownTab {
                case .changes: sidebar
                case .history:
                    if store.projectURL == nil { noProjectSidebar } else { ReviewHistoryList() }
                case .prs: PRListView()
                case .search:   // MARK: code-browser (§47)
                    if store.projectURL == nil { noProjectSidebar } else { ProjectSearchSidebar() }
                }
            }
            // The column width must stay the outermost modifier: wrapped, NavigationSplitView ignored it (a ~190 pt sidebar).
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                // Settled as the area's width is (below): the panel's layout and the file list stepping aside read it too.
                guard width > 0 else { return }
                let settled = CGFloat(PaneSplit.settledWidth(Double(width + 1), kept: Double(sidebarWidth)))
                if settled != sidebarWidth { sidebarWidth = settled }
            }
            .navigationSplitViewColumnWidth(min: 260, ideal: 300, max: 420)
        } detail: {
            switch shownTab {
            case .changes, .history, .search:
                if store.projectURL == nil {
                    VStack(spacing: 0) {
                        AppMoveBanner()   // MARK: wave4 w4-install — running from a disk image: Move to Applications / Later
                        CrashReportBanner()   // MARK: crash-report — the previous run crashed: Send Error / Copy Full Report / Close
                        AppUpdateBannerView()   // MARK: app-update (§48) — "ReviewGate x is available" (with its divider)
                        // An engine that failed to start or stopped leaves the window empty: the banner says why.
                        if let banner = store.errorBanner {
                            errorBanner(banner)
                            Divider()
                        }
                        if let file = store.unsavedTextWithoutProject {   // MARK: file-edit (§83.9)
                            UnsavedTextBanner(file: file)
                            Divider()
                        }
                        EmptyProjectView()
                    }
                } else {
                    VStack(spacing: 0) {
                        AppMoveBanner()   // MARK: wave4 w4-install — running from a disk image: Move to Applications / Later
                        CrashReportBanner()   // MARK: crash-report — the previous run crashed: Send Error / Copy Full Report / Close
                        StorageBanners()   // MARK: wave4b w4b-bigturn (§39.1) — a save failed / the disk is almost full
                        // M16: the one banner stack — error, commit, restored review and integrity notices.
                        if let banner = store.errorBanner {
                            errorBanner(banner)
                            Divider()
                        }
                        if let fallback = store.extensionsFallbackBanner {   // wave3 mac-session: once closed, closed for the project
                            extensionsFallbackBanner(fallback)
                            Divider()
                        }
                        // r2-review-flow M27: notifications off, the CLI version, an update, a failed setup, a temporary folder —
                        // two or more fold into one "알림 N개" chip.
                        WindowNoticesStack()
                        if let commit = store.lastCommit, dismissedCommitSha != commit.sha {
                            commitBanner(commit)
                            Divider()
                        }
                        RejectUndoBanner()   // MARK: wave4c w4c-trust (§41.2): "거절했어요 — [거절 취소]" (with its divider)
                        ReviewNoticesBar()
                        if store.isReviewRestored || !store.changedOutside.isEmpty || !store.ignoredTouched.isEmpty || !store.filteredByPattern.isEmpty {
                            Divider()
                        }
                        // The edge tab stays while the pane is open, so the way back (collapse) is where expand was. The
                        // chat is the split's trailing pane open or closed: one view, so the message being typed, the
                        // transcript's scroll position and the focus survive the diff pane opening (a review begins) or closing.
                        // MARK: terminal-chat (§57.6): the bottom terminal panel (⌃`) under the diff and the chat.
                        VStack(spacing: 0) {
                            Group {
                                if store.shownChatIsTerminal {
                                    terminalSplit
                                } else {
                                    HStack(spacing: 0) {
                                        diffEdgeTab
                                        Divider()
                                        // r1-composer M11: in a laptop window the chat keeps 380 pt beside the diff (the diff the rest, down
                                        // to 240) — squeezed to ~311 pt its composer lost the send button past the window's edge.
                                        SplitPane(fraction: $diffFraction, minLeading: 420, minTrailing: 380, leadingFloor: 240, collapsed: diffCollapsed,
                                                  onCommit: { fraction in updateUIState { $0.diffFraction = fraction } }) {
                                            reviewPane
                                        } trailing: {
                                            ChatView()
                                        }
                                    }
                                }
                            }
                            .frame(minHeight: 200, maxHeight: .infinity)
                            .overlay { StartScreenOverlay() }   // MARK: task-start (§63): 바로 시작 · 업무로 시작 · 대화로 열기
                            if model.shell.visible { ShellPanelView() } else { PanelStatusBar() }   // c-panel (§57.18)
                        }
                    }
                    .inspector(isPresented: inspectorVisible) {
                        Group {
                            if showSidePanel {
                                SidePanelView()
                            } else {
                                AgentPanelView()
                            }
                        }
                        .inspectorColumnWidth(min: 280, ideal: 340, max: 560)
                        // file-tree (§84.5): what the detail needs. Settled as the sidebar's and the area's widths are: the
                        // body reads it, and `.rounded()` alone flipped 340 ↔ 341 on each half-point wobble of the split's
                        // inspector item (340.0 / 340.5 on a 2× screen) — every flip re-rendered the window and its toolbar
                        // in the middle of a layout pass, which wobbled the split again, until AppKit stopped the app.
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                            guard width > 0 else { return }
                            let settled = CGFloat(PaneSplit.settledWidth(Double(width), kept: Double(inspectorWidth)))
                            if settled != inspectorWidth { inspectorWidth = settled }
                        }
                    }
                }
            case .prs:
                VStack(spacing: 0) {
                    ClaudeWaitingBar { tab = .changes }   // wave1 mac-session (daily-03)
                    PRDetailView()
                }
            }
        }
        .navigationTitle(store.windowTitle)
        // The toolbar takes one Equatable value: a re-render of this window that leaves it alone does not hand AppKit's
        // toolbar new items in the middle of a layout pass (WorkbenchToolbar).
        .toolbar { WorkbenchToolbar(state: WindowToolbarState(store, onPRs: tab == .prs, showsReview: tab.showsReview)) }
        .onChange(of: store.needsGitInit, initial: true) { _, needs in showGitInit = needs }
        .onChange(of: store.side.inlineStaleCloses) { _, _ in   // MARK: guide (§80.1): a snapshot closed the ask box
            Toast.show(String(localized: "The file changed, so the ask box closed — what you typed is back when you ask here again"),
                       systemImage: "bubble.left.and.text.bubble.right")
        }
        .onChange(of: store.projectInfo?.root, initial: true) { _, root in restoreUIState(root: root) }
        .onChange(of: tab) { _, new in updateUIState { $0.sidebarTab = new.rawValue } }
        .onChange(of: tab == .prs && store.isShadowProject, initial: true) { _, hidden in if hidden { tab = .changes } }   // §59
        .onChange(of: store.selectedPath) { _, path in
            if let path {
                updateUIState { $0.selectedPath = path }
                setDiffCollapsed(false, remember: false)   // M16: picking a file always shows its diff
            }
        }
        .onChange(of: model.diffJump?.tick) { _, tick in
            if tick != nil { setDiffCollapsed(false, remember: false) }   // a link to the file already selected shows its diff too
        }
        .onChange(of: store.historySelection) { _, selection in
            if selection != nil { setDiffCollapsed(false, remember: false) }   // a history file always shows its diff
        }
        .onChange(of: store.liveSelection) { _, selection in
            if selection != nil { setDiffCollapsed(false, remember: false) }   // wave2 mac-flow: so does a live one
        }
        .onChange(of: tab) { _, new in
            // Leaving the history (another tab, the turn summary's file links) returns the pane to the current review.
            if new != .history { store.closeHistoryDiff() }
        }
        .sheet(isPresented: $showExtensions) { ExtensionsSheet() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            // Coming back from another editor: the same review re-diff as ⌘R, so files saved there show up.
            if store.gatePhase == .reviewing, !store.isRefreshing { Task { await store.refresh(scope: [.review]) } }
            Task { await store.lookAtEditedFile() }   // MARK: file-edit (§83.7)
            store.recheckEditability()
            store.fileTree.refresh()   // MARK: file-tree (§84.2): a listing older than 5 s is read again
        }
        .onChange(of: store.changedFiles.isEmpty) { _, empty in
            // M16: files arriving expand the diff pane; an empty review (nothing selected) collapses it — unless a project
            // file is open there (code-browser, §47).
            setDiffCollapsed(empty && store.selectedFile == nil && !store.codeBrowser.isOpen && !store.fileEditor.isOpen, remember: false)
        }
        .onChange(of: model.toggleDiffTick) { _, _ in setDiffCollapsed(!diffCollapsed) }
        .onChange(of: store.gatePhase) { _, phase in
            // §57.5: a terminal chat's review panel opens for each review, also after the user closed it during the last one.
            if phase == .reviewing, store.shownChatIsTerminal, store.hasPendingReview { setDiffCollapsed(false, remember: false) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
            guard width > 0 else { return }
            let settled = CGFloat(PaneSplit.settledWidth(Double(width), kept: Double(windowWidth)))
            guard settled != windowWidth else { return }
            windowWidth = settled
            fitAgentPanel()
        }
        // §57.5: the file list steps aside for a terminal chat's review panel where it would otherwise be a drawer.
        .modifier(ReviewRoomObservers(collapsed: diffCollapsed, area: terminalAreaWidth, terminal: store.shownChatIsTerminal,
                                      option: reviewHidesSidebar, tab: tab, visibility: columnVisibility,
                                      onFit: { reset in
                                          if reset { sidebarKeptForReview = false }
                                          fitReviewSidebar()
                                      },
                                      onVisibility: { visibility in
                                          // The toolbar's sidebar button while the panel had it hidden: the user wants it —
                                          // left alone until the panel closes.
                                          if visibility != .detailOnly, sidebarHiddenForReview {
                                              sidebarHiddenForReview = false
                                              sidebarKeptForReview = true
                                          }
                                          // MARK: file-tree (§84.5): the same over the folder tree — it steps aside instead.
                                          if visibility != .detailOnly, sidebarHiddenForTree {
                                              sidebarHiddenForTree = false
                                              sidebarKeptOverTree = true
                                              treeKept = false
                                              fitFileTree()
                                          }
                                      }))
        .modifier(InspectorObservers(showAgentPanel: $showAgentPanel, showSidePanel: $showSidePanel, tab: $tab,
                                     onFit: fitAgentPanel, onAskSelection: askAboutSelection))
        .modifier(CodeBrowserObservers(tab: $tab) { setDiffCollapsed(false, remember: false) })   // MARK: code-browser (§47)
        .modifier(CodeNavObservers(panelAvailable: tab != .prs))   // MARK: code-nav (§62); ide-nav (§65.8): 참조 tab
        .onChange(of: model.toggleAgentPanelTick) { _, _ in
            if !tab.showsReview { tab = .changes; showAgentPanel = true } else { showAgentPanel.toggle() }
        }
        .onChange(of: model.showAgentPanelTick) { _, _ in   // §56.5: `/agents`
            if !tab.showsReview { tab = .changes }
            showAgentPanel = true
        }
        .onChange(of: model.showReviewTick) { _, _ in showReview() }
        .sheet(isPresented: $showGitInit, onDismiss: { if store.needsGitInit { store.cancelGitInit() } }) {
            GitInitSheet()
        }
    }

    // MARK: Agent panel room

    /// Below this window width the sidebar, the diff + chat minimums and the agent panel cannot all fit.
    private static let agentPanelRoomWidth: CGFloat = 1320

    /// With the agent panel open in a narrow window the sidebar steps aside (the toolbar button brings it back);
    /// it returns once the panel closes or the window is wide enough.
    private func fitAgentPanel() {
        guard windowWidth > 0 else { return }
        let tight = (showAgentPanel || showSidePanel) && tab.showsReview && windowWidth < Self.agentPanelRoomWidth
        if tight, !sidebarHiddenForPanel, columnVisibility != .detailOnly {
            sidebarHiddenForPanel = true
            withAnimation(.easeInOut(duration: 0.2)) { columnVisibility = .detailOnly }
        } else if !tight, sidebarHiddenForPanel {
            sidebarHiddenForPanel = false
            guard !sidebarHiddenForReview, !sidebarHiddenForTree else { return }   // the review panel (or the folder tree) still wants the room
            guard !treeKeepsSidebarAside() else { return }   // MARK: file-tree (§84.5): the column takes it over — one change
            withAnimation(.easeInOut(duration: 0.2)) { columnVisibility = .all }
        }
    }

    // MARK: Review panel room (§57.5)

    /// A terminal chat's open review panel hides the file list exactly when beside it the panel would be a drawer: where
    /// the area then holds 80 columns and the panel it sits beside the terminal (a 1280 pt window), else the drawer is 45 %
    /// of the wider area (1000 pt: 440 pt instead of 360). One switch, no animation — each frame of one resized the terminal
    /// (a SIGWINCH and a redraw of the TUI each). The sidebar comes back when the panel closes, the chat is not a terminal
    /// chat or the window is wide enough for both.
    private func fitReviewSidebar() {
        guard terminalAreaWidth > 0 else { return }
        let hidden = columnVisibility == .detailOnly
        let wants = reviewWantsSidebarAside(sidebarHidden: hidden)
        var quiet = Transaction()
        quiet.disablesAnimations = true
        if wants, !sidebarHiddenForReview, !hidden {
            sidebarHiddenForReview = true
            withTransaction(quiet) { columnVisibility = .detailOnly }
        } else if !wants, sidebarHiddenForReview {
            sidebarHiddenForReview = false
            // MARK: file-tree (§84.5): where the column would send the sidebar away right after, it takes it over — one change.
            if !sidebarHiddenForPanel, !sidebarHiddenForTree, !treeKeepsSidebarAside() { withTransaction(quiet) { columnVisibility = .all } }
        }
    }

    /// The review panel's rule alone: the sidebar steps aside for a terminal chat's open panel where beside it the panel would
    /// be a drawer.
    private func reviewWantsSidebarAside(sidebarHidden: Bool) -> Bool {
        guard terminalAreaWidth > 0 else { return false }
        return reviewHidesSidebar && store.shownChatIsTerminal && tab.showsReview && !diffCollapsed && !sidebarKeptForReview
            && PaneSplit.reviewHidesSidebar(area: Double(terminalAreaWidth), sidebar: Double(sidebarWidth), sidebarHidden: sidebarHidden,
                                            minTerminal: Double(TerminalHost.width(columns: Self.terminalColumns)),
                                            reviewFloor: Self.reviewFloorWidth)
    }

    // MARK: Side questions (§21)

    /// The inspector column shows the side panel or the agent panel (never both).
    private var inspectorVisible: Binding<Bool> {
        Binding(get: { showAgentPanel || showSidePanel },
                set: { if !$0 { showAgentPanel = false; showSidePanel = false } })
    }

    /// ⌥⌘/: a side question on what is selected — the clicked diff line, else the selected file (current review or
    /// history), else the conversation in general.
    private func askAboutSelection() {
        guard store.projectInfo != nil, store.side.isSupported else { return }
        if tab == .history || store.historySelection != nil, let sel = store.historySelection {
            store.side.compose(anchor: SideAnchor(path: sel.path, entryId: sel.entryId))
            return
        }
        if let path = store.selectedPath {
            // MARK: guide — §80.1: a clicked line of the review diff on screen: the composer under it, not the panel.
            if let anchor = store.side.selectionAnchor, anchor.path == path, anchor.line != nil, model.reviewDiffLinesShown,
               !store.codeBrowser.isOpen {
                model.askAtCodeTick &+= 1
                return
            }
            if let anchor = store.side.selectionAnchor, anchor.path == path {
                store.side.compose(anchor: anchor)
            } else {
                store.side.compose(anchor: SideAnchor(path: path))
            }
            return
        }
        store.side.compose(anchor: nil)
    }

    // MARK: The review pane

    /// What the diff pane shows: a project file (§47), a past round's file (§14), the running turn's change (§34.6) or the
    /// current review's file.
    private var reviewPane: some View {
        // MARK: file-edit (§83): the editor over what it was opened from, which keeps its place for "Done".
        let editing = store.fileEditor.file
        return Color.clear   // each as wide as the pane, whatever the other needs
            .overlay {
                shownInReviewPane
                    .opacity(editing == nil ? 1 : 0)
                    .disabled(editing != nil)
                    .allowsHitTesting(editing == nil)
                    .accessibilityHidden(editing != nil)
            }
            .overlay { if let editing { FileEditorView(file: editing) } }
            // MARK: diagnostics (§85.5): the compile check's consent, asked by the editor or the read-only view under it.
            .sheet(item: Binding(get: { store.diagnostics.consent.map(BuildConsentAsk.init) },
                                 set: { if $0 == nil { store.diagnostics.consent = nil } })) { ask in
                BuildCheckConsentSheet(command: ask.command)
            }
            // §85.10: ESLint's, asked only by the header's ESLint button.
            .sheet(item: Binding(get: { store.diagnostics.lintConsent.map(LintConsentAsk.init) },
                                 set: { if $0 == nil { store.diagnostics.lintConsent = nil } })) { ask in
                LintConsentSheet(config: ask.config)
            }
    }

    @ViewBuilder
    private var shownInReviewPane: some View {
        if store.codeBrowser.isOpen {
            // MARK: code-browser (§47): a project file, read-only, until "Back to review".
            ProjectFileView().equatable()
        } else if tab == .history || store.historySelection != nil {
            // §14: a past round's file, read-only, until "Back to current review".
            HistoryDiffView { tab = .changes }
        } else if store.liveSelection != nil {
            // wave2 mac-flow (§34.6): the running turn's change so far, read-only.
            LiveDiffView()
        } else {
            // wave7 w7-state (§45.2): equal inputs (no closures) — a window re-render skips it.
            DiffView(
                file: store.selectedFile,
                diff: store.selectedDiff,
                truncated: store.selectedDiffTruncated,
                isReviewLocked: store.isReviewLocked)
        }
    }

    // MARK: The terminal chat's split (§57.5)

    /// A terminal chat: the terminal takes the window and the review panel (the diff pane) opens on its left — next to the
    /// file list, so a file picked there is one step from its diff — while there is something to review. The terminal
    /// never goes below 80 columns: where 80 columns and the panel's floor fit side by side the panel is the split's leading
    /// pane; in a narrower window it is a drawer over the terminal's left side, under the chat tabs (their + and ⋯ stay
    /// reachable), and the terminal moves right of it (`terminalDrawerInset`: the TUI reflows to the columns left, so no line
    /// of Claude's is cut under the drawer). Either way the terminal is the split's trailing pane — one view, so the TUI
    /// keeps the keyboard; only its size (and the PTY's winsize) changes.
    private var terminalSplit: some View {
        let minTerminal = Double(TerminalHost.width(columns: Self.terminalColumns))
        let overlay = terminalLayout == .overlay
        // The split's fraction is the leading pane's (the review panel's); the remembered one stays the terminal's share.
        let reviewFraction = Binding(get: { 1 - terminalFraction }, set: { terminalFraction = 1 - $0 })
        return HStack(spacing: 0) {
            diffEdgeTab
            Divider()
            ZStack(alignment: .topLeading) {
                SplitPane(fraction: reviewFraction, collapsed: diffCollapsed || overlay,
                          clamp: { want, total in
                              CGFloat(PaneSplit.reviewPanelWidth(Double(want), total: Double(total), minTerminal: minTerminal,
                                                                 reviewFloor: Self.reviewFloorWidth))
                          }) {
                    if !overlay {
                        terminalReviewPanel
                            .accessibilityElement(children: .contain)
                            .accessibilityLabel(Text("Review panel"))
                            #if DEBUG
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { model.debugReviewFrame = $0 }
                            #endif
                    }
                } trailing: {
                    ChatView()
                }
                if overlay && !diffCollapsed {
                    reviewDrawer
                        .modifier(TerminalDrawerTopInset())
                }
            }
            // Whole points, written only once it moved a point (`PaneSplit.settledWidth`): the body reads it, and a half-point
            // wobble rebuilt the split view and its inspector until AppKit gave up on the window's constraints.
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                let settled = CGFloat(PaneSplit.settledWidth(Double(width), kept: Double(terminalAreaWidth)))
                if settled != terminalAreaWidth { terminalAreaWidth = settled }
            }
        }
        .onChange(of: terminalLayout, initial: true) { _, layout in
            model.terminalReviewLayout = layout
            // The window widened under a drawer that held the keyboard: the drawer is gone, the terminal has it again.
            if layout == .sideBySide, drawerFocused { model.terminals.focus(chatId: store.currentSessionId) }
        }
        .onChange(of: diffCollapsed, initial: true) { _, collapsed in model.reviewPanelOpen = !collapsed }
    }

    /// §57.5 (sweep 2 m.2): a terminal chat's review panel — the review's files in a compact list on top while the file
    /// list is stepped aside (`TerminalReviewFiles`: what waits and what is next stay in sight), then the pane.
    private var terminalReviewPanel: some View {
        VStack(spacing: 0) {
            if columnVisibility == .detailOnly, !store.changedFiles.isEmpty, tab != .history, store.historySelection == nil {
                TerminalReviewFiles()
                Divider()
            }
            reviewPane
        }
    }

    /// §57.5: side by side or a drawer, for the area's width now.
    private var terminalLayout: TerminalReviewLayout {
        PaneSplit.terminalReviewLayout(total: Double(terminalAreaWidth), minTerminal: Double(TerminalHost.width(columns: Self.terminalColumns)),
                                       reviewFloor: Self.reviewFloorWidth)
    }

    /// §57.5: the review panel over the terminal in a narrow window — on its left, next to the file list, from under the
    /// chat tabs to the bottom, a shadow on its edge, a strip of the terminal left visible. Opened by the user (the edge tab,
    /// ⌘⇧D) it takes the keyboard — ↑ / ↓ the next / previous change, ⌘↩ accept, Esc closes it and the terminal has the
    /// keyboard again; opened by itself for a new review it leaves the keyboard in the terminal (Esc there stays the TUI's).
    private var reviewDrawer: some View {
        terminalReviewPanel
            .frame(width: CGFloat(PaneSplit.reviewDrawerWidth(total: Double(terminalAreaWidth), reviewFloor: Self.reviewFloorWidth)))
            .frame(maxHeight: .infinity)
            .background(Color(nsColor: .windowBackgroundColor))
            .overlay(alignment: .trailing) { Divider() }
            .compositingGroup()
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.55 : 0.22), radius: 14, x: 4)
            .focusable()
            .focusEffectDisabled()
            .focused($drawerFocused)
            .onKeyPress(.downArrow) {
                guard !Self.textHasKeyboard else { return .ignored }
                model.nextChangeTick += 1
                return .handled
            }
            .onKeyPress(.upArrow) {
                guard !Self.textHasKeyboard else { return .ignored }
                model.previousChangeTick += 1
                return .handled
            }
            .onKeyPress(.return, phases: .down) { press in
                // ⌘↩: accept the file on screen (as ⌘⇧A) and go on to the next pending one.
                guard press.modifiers == .command, !Self.textHasKeyboard, let file = store.selectedFile, file.state == .pending,
                      !store.isAcceptLocked else { return .ignored }
                ReviewUndo.accept(file, store: store)
                return .handled
            }
            .onExitCommand { setDiffCollapsed(true) }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text("Review panel over the terminal"))
            .accessibilityHint(Text("↑ / ↓ go through the changes, ⌘↩ accepts the file, Esc or ⌘⇧D closes it"))
            .accessibilityIdentifier("Review drawer")
            #if DEBUG
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { model.debugReviewFrame = $0 }
            #endif
    }

    /// A field in the drawer has the keyboard — "여기에 묻기", "이어서 묻기", a note, the find bar (a field editor or a text
    /// view): its ↑ / ↓ move the caret and its ⌘↩ is its own, so the drawer's keys leave it be (SwiftUI asks the drawer's
    /// handlers before the text does: ⌘↩ accepted the file asked about, and its question was lost with the composer).
    private static var textHasKeyboard: Bool { NSApp.keyWindow?.firstResponder is NSText }

    /// The terminal's width when the review panel fits beside it (it never goes below), and the panel's floor — where the
    /// diff header's icon-only controls still show Accept (~350 pt with Reject, the editor menu…).
    private static let terminalColumns = 80
    static let reviewFloorWidth: Double = 360

    /// §57.5 (sweep 2 m.1): how far the terminal moves right for the open drawer, in an area `total` points wide
    /// (`PaneSplit.terminalDrawerInset`).
    static func terminalDrawerInset(total: CGFloat, layout: TerminalReviewLayout, open: Bool) -> CGFloat {
        CGFloat(PaneSplit.terminalDrawerInset(total: Double(total), layout: layout, open: open, reviewFloor: reviewFloorWidth))
    }

    // MARK: Diff pane collapse (M16)

    /// The thin edge tab left of the diff pane, next to the file list; click (or ⌘⇧D) collapses or expands it. §57.5: a
    /// terminal chat's review panel opens there too, left of the terminal — the tab reads "Review" and its badge is the
    /// number of files waiting for a verdict (the tooltip and VoiceOver say "리뷰 패널 열기 · 대기 N개").
    private var diffEdgeTab: some View {
        let terminal = store.shownChatIsTerminal
        let opens = diffCollapsed   // the chevron points where the pane goes
        let pending = store.pendingFiles.count
        return Button {
            setDiffCollapsed(!diffCollapsed)
        } label: {
            VStack(spacing: 6) {
                Image(systemName: opens ? "chevron.right" : "chevron.left").font(.caption2.weight(.semibold))
                let word = terminal ? String(localized: "Review") : String(localized: "Diff")
                if word.count <= 3 {
                    // A short word (Korean "리뷰") reads upright, one syllable under the other; turned it lay on its side.
                    VStack(spacing: 0) {
                        ForEach(Array(word.enumerated()), id: \.offset) { Text(verbatim: String($0.element)) }
                    }
                    .font(.caption.weight(.medium))
                    .accessibilityHidden(true)
                } else {
                    Text(verbatim: word)
                        .font(.caption.weight(.medium))
                        .fixedSize()
                        .rotationEffect(.degrees(-90))
                        .frame(width: 12, height: 40)
                        .accessibilityHidden(true)
                }
                if pending > 0 {
                    Text(verbatim: String(pending))
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 4).padding(.vertical, 1)
                        .background(Color.orange.wash(colorScheme, light: 0.20, dark: 0.28), in: Capsule())
                        .accessibilityHidden(true)
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 10)
            .frame(width: 22)
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .background(Color(nsColor: .windowBackgroundColor))
        .help(edgeTabHelp(terminal: terminal, pending: pending))
        .accessibilityLabel(edgeTabLabel(terminal: terminal, pending: pending))
        .accessibilityHint(terminal ? (terminalLayout == .overlay
                                       ? Text("It opens over the terminal, next to the file list (⌘⇧D)")
                                       : Text("The review panel opens left of the terminal, next to the file list (⌘⇧D)"))
                                    : Text(verbatim: ""))
        .accessibilityIdentifier("Diff edge tab")
        .contextMenu {
            if terminal {
                Toggle("Hide Sidebar While Reviewing", isOn: $reviewHidesSidebar)
                    .help("In a terminal chat, the file list steps aside while the review panel is open and would otherwise cover the terminal")
            }
        }
    }

    /// "리뷰 패널 열기 · 대기 N개" (a terminal chat) / "Show diff pane · N pending" — what the click does and what the badge counts.
    private func edgeTabLabel(terminal: Bool, pending: Int) -> Text {
        switch (terminal, diffCollapsed, pending > 0) {
        case (true, true, true): Text("Open review panel · \(pending) pending")
        case (true, true, false): Text("Open review panel")
        case (true, false, true): Text("Close review panel · \(pending) pending")
        case (true, false, false): Text("Close review panel")
        case (false, true, true): Text("Show diff pane · \(pending) pending")
        case (false, true, false): Text("Show diff pane")
        case (false, false, true): Text("Hide diff pane · \(pending) pending")
        case (false, false, false): Text("Hide diff pane")
        }
    }

    /// The label, then where it opens (a terminal chat: over the terminal in a narrow window) and the key.
    private func edgeTabHelp(terminal: Bool, pending: Int) -> Text {
        let label = edgeTabLabel(terminal: terminal, pending: pending)
        guard terminal else { return label + Text(verbatim: " (⌘⇧D)") }
        let place = !diffCollapsed ? Text("the terminal takes the width")
            : terminalLayout == .overlay ? Text("over the terminal, next to the file list") : Text("between the file list and the terminal")
        return label + Text(verbatim: " — ") + place + Text(verbatim: " (⌘⇧D)")
    }

    /// `remember` (explicit toggles only — ⌘⇧D, the edge tab) persists the choice per project; automatic
    /// collapse/expand never does, so the remembered value stays what the user last asked for.
    private func setDiffCollapsed(_ collapsed: Bool, remember: Bool = true) {
        guard collapsed != diffCollapsed else { return }
        if store.shownChatIsTerminal {
            // §57.5: the drawer the user opens takes the keyboard (not one that opens by itself for a review); closing the
            // drawer that held it gives it back to the terminal.
            let handBack = collapsed && drawerFocused
            let focusDrawer = !collapsed && remember && openedLayout == .overlay
            // §57.5: no animation beside a terminal — each of its frames resized the terminal, and the TUI redrew at every
            // width on the way (nine SIGWINCHs for one open); now one resize, one redraw.
            diffCollapsed = collapsed
            if focusDrawer { Task { @MainActor in drawerFocused = true } }   // once the drawer is in the window
            if handBack { model.terminals.focus(chatId: store.currentSessionId) }
        } else {
            withAnimation(.easeInOut(duration: 0.15)) { diffCollapsed = collapsed }
        }
        if remember { updateUIState { $0.diffCollapsed = collapsed } }
    }

    /// §56.5 `/diff`: the current review in the diff pane — over a past round's file or a project file — opened when it is
    /// collapsed, as ⌘⇧D opens it; never closed. The running turn's change (§34.6), already shown there, stays.
    private func showReview() {
        tab = .changes
        store.closeHistoryDiff()
        store.closeProjectFile()
        setDiffCollapsed(false)
    }

    /// §57.5: the layout the review panel opens in — side by side where moving the file list away makes room for it.
    private var openedLayout: TerminalReviewLayout {
        let minTerminal = Double(TerminalHost.width(columns: Self.terminalColumns))
        guard reviewHidesSidebar, columnVisibility != .detailOnly, !sidebarKeptForReview, terminalAreaWidth > 0 else { return terminalLayout }
        return PaneSplit.terminalReviewLayout(total: Double(terminalAreaWidth + sidebarWidth), minTerminal: minTerminal,
                                              reviewFloor: Self.reviewFloorWidth)
    }

    // MARK: Per-project UI state (M15)

    private func restoreUIState(root: String?) {
        guard root != uiStateRoot else { return }
        uiStateRoot = root
        // The sidebar lists' folders, author filter, history search and rounds belonged to the project before.
        model.changesExpandedFolders = []
        model.changesAuthorFilter = nil
        model.historyQuery = ""
        model.historyExpansion = [:]
        guard let root else { diffFraction = 0.5; diffCollapsed = false; return }
        let saved = AppSettings.projectUIState(root: root)
        diffFraction = saved.diffFraction ?? 0.5
        if let raw = saved.sidebarTab, let savedTab = MainTab(rawValue: raw) { tab = savedTab }
        if let path = saved.selectedPath, store.changedFiles.contains(where: { $0.path == path }) { store.selectedPath = path }
        // M16: the remembered choice; without one, collapsed exactly while there is nothing to show.
        diffCollapsed = saved.diffCollapsed ?? (store.changedFiles.isEmpty && store.selectedFile == nil)
    }

    private func updateUIState(_ change: (inout AppSettings.ProjectUIState) -> Void) {
        guard let root = uiStateRoot else { return }
        var state = AppSettings.projectUIState(root: root)
        let before = state
        change(&state)
        if state != before { AppSettings.setProjectUIState(state, root: root) }
    }

    // MARK: Workbenches (docs/M10-WORKBENCHES.md)

    /// M19: the window of ours that already holds the refused worktree's lock — matched by the window registry
    /// first (the path is open in one of our windows) and by the sidecar pid the refusal named second.
    private func ownWindowHoldingLock() -> WorkbenchWindowEntry? {
        guard let lock = store.lockConflict else { return nil }
        let registry = WorkbenchRegistry.shared
        let byPath = store.lockConflictURL.flatMap { registry.entry(for: $0) }
        let entry = byPath ?? registry.entry(enginePID: lock.pid)
        return entry?.store === store ? nil : entry
    }

    private func focusOwnWindowHoldingLock() {
        guard store.lockConflict != nil, let entry = ownWindowHoldingLock() else { return }
        entry.focus(reason: "lock-conflict")
        store.cancelTakeover()
    }

    private func lockSince(_ lock: LockConflict) -> String {
        guard let date = lock.sinceDate else { return lock.since }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    /// MARK: wave4d w4d-plan — §42.1: a workbench made for the pending plan gets it first (its window implements it when it
    /// opens); a refusal stays on the plan card. Either way the new workbench opens.
    private func workbenchCreated(_ url: URL) {
        WorkbenchRegistry.shared.suppressStartScreen(for: url)   // MARK: task-start (§63): it opens into its fresh chat
        // A workbench some window already shows ("Open that workbench") would only take the plan when it is opened again.
        guard let mode = model.newWorkbenchPlanMode, store.pendingPlan != nil, WorkbenchRegistry.shared.entry(for: url) == nil else {
            model.newWorkbenchPlanMode = nil
            openWorkbench(url)
            return
        }
        model.newWorkbenchPlanMode = nil
        Task {
            // A refusal is logged and the plan card stays here (it is still pending).
            _ = await store.handPlanToWorkbench(mode: mode, path: url.path)
            openWorkbench(url)
        }
    }

    /// Opens `url` in its own window, or focuses the window that already has it open.
    private func openWorkbench(_ url: URL) {
        if WorkbenchRegistry.shared.focusWindow(for: url) { return }
        SpaceDiagnostics.note("open-window", "main-window"); openWindow(id: "workbench", value: ProjectOpener.newWindowValue(url))
    }

    private func removeWorkbench(_ wb: WorkbenchInfo, force: Bool) async {
        // Our own window on that worktree holds its lock: close the project there first (releases the lock),
        // then the window itself once the worktree is gone.
        let ownWindow = WorkbenchRegistry.shared.entry(for: URL(fileURLWithPath: wb.path)).flatMap { $0.store === store ? nil : $0 }
        if let ownWindow, ownWindow.store.projectURL != nil {
            if !force, ownWindow.store.isWorktreeDirty || ownWindow.store.hasPendingReview {
                removeRefusal = workbenchRefusalText("worktree_dirty")
                forceRemoveCandidate = wb
                return
            }
            // MARK: file-edit (§83): unsaved text there asks first; a text saved just now is not deleted without saying so.
            switch await ownWindow.store.closeProjectBeforeRemoval() {
            case .closed: break
            case .stayed: return
            case .saved:
                removeRefusal = String(localized: "A file there was saved or is still being saved. Nothing was removed.")
                forceRemoveCandidate = wb
                return
            }
        }
        if let refusal = await store.removeWorkbench(path: wb.path, force: force) {
            if !force {
                removeRefusal = workbenchRefusalText(refusal)
                forceRemoveCandidate = wb
            }
            return
        }
        ownWindow?.window?.close()
        await store.refreshWorkbenches()
    }

    @ViewBuilder
    private var workbenchSection: some View {
        let current = store.projectURL?.standardizedFileURL.path
        Section("Workbenches") {
            ForEach(store.workbenches.list) { wb in
                let isCurrent = URL(fileURLWithPath: wb.path).standardizedFileURL.path == current
                Menu {
                    Button(isCurrent ? "This window" : "Open in Window") { if !isCurrent { openWorkbench(URL(fileURLWithPath: wb.path)) } }
                        .disabled(isCurrent)
                        .accessibilityIdentifier("Open workbench \(wb.branch ?? wb.path)")
                    Button("Reveal in Finder") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: wb.path)]) }
                    Divider()
                    Button("Remove Workbench…", role: .destructive) { removeCandidate = wb }
                        .disabled(wb.isMain || isCurrent)
                        .accessibilityIdentifier("Remove workbench \(wb.branch ?? wb.path)")
                    if wb.isMain || isCurrent {   // why it is off, as the branch menu's footer
                        Text(verbatim: workbenchRefusalText(wb.isMain ? "cannot_remove_main" : "cannot_remove_current"))
                    }
                } label: {
                    Text(verbatim: workbenchTitle(wb, isCurrent: isCurrent))
                } primaryAction: {
                    if !isCurrent { openWorkbench(URL(fileURLWithPath: wb.path)) }
                }
                .help(store.doneWorkbench(at: wb.path).map { "\(wb.path)\n\(DoneWorkbenchRules.reason($0))" } ?? wb.path)   // §75.5
                .accessibilityIdentifier("Workbench \(wb.branch ?? wb.path)")
            }
            if store.workbenches.list.isEmpty {
                Text("No workbenches")
            }
            Button("New Workbench…") { model.showNewWorkbench = true }
                .disabled(store.projectInfo == nil)
                .accessibilityIdentifier("New Workbench…")
            if runAsTaskEnabled {   // §49
                Button("Run as Task…") { model.runAsTask("") }
                    .disabled(store.projectInfo == nil)
                    .accessibilityIdentifier("Run as Task…")
            }
            Button("Prune") { Task { await store.pruneWorkbenches() } }
                .disabled(store.projectInfo == nil)
                .accessibilityIdentifier("Prune workbenches")
            // MARK: task-rules — §75.5
            Button("Find Finished Workbenches") { Task { await DoneWorkbenchesNotice.scan(store) } }
                .disabled(store.projectInfo == nil || store.isShadowProject)
                .help(store.projectInfo == nil ? EngineMessages.refusal(error: "no_project")
                      : String(localized: "Workbenches whose PR was merged, whose branch is in the base, or whose remote branch was deleted"))
                .accessibilityIdentifier("Find finished workbenches")
        }
    }

    /// `branch · ● (dirty) · in use` — menus cannot render badges, so the row is text.
    private func workbenchTitle(_ wb: WorkbenchInfo, isCurrent: Bool) -> String {
        var parts = [wb.branch ?? String(localized: "detached")]
        if wb.isMain { parts.append(String(localized: "primary")) }
        if isCurrent { parts.append("✓") }
        if wb.dirty == true { parts.append("●") }
        if store.doneWorkbench(at: wb.path) != nil { parts.append(String(localized: "Done·finished")) }   // §75.5 "끝남"
        // Locked by an engine that is not one of this app's windows (the lock pid is the sidecar's, one per window).
        if wb.locked != nil, !isCurrent, WorkbenchRegistry.shared.entry(for: URL(fileURLWithPath: wb.path)) == nil {
            parts.append(String(localized: "in use"))
        }
        return parts.joined(separator: " · ")
    }

    /// Sweep 1.1: nothing of its own while the start cards (and the recent projects) fill the window — a second "No project
    /// open" beside them read as two empty states.
    private var noProjectSidebar: some View {
        Color.clear
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var sidebar: some View {
        if store.projectURL == nil {
            noProjectSidebar
        } else {
            VStack(alignment: .leading, spacing: 0) {
                projectHeader
                Divider()
                ChangedFilesList()
                OtherSessionsSection()   // wave3 mac-session (§36.9): 이 저장소의 다른 Claude 세션
            }
        }
    }

    /// Which repo this session touches: root path, branch and remote, so it is never ambiguous.
    private var projectHeader: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                projectSwitcher
                if !store.isMainWorkbench {
                    Text("workbench")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.accentColor.wash(colorScheme, light: 0.15, dark: 0.25), in: Capsule())
                        .foregroundStyle(Color.accentColor)
                        .help(String(localized: "A git worktree of \(store.repoDisplayName) with its own Claude session"))
                        .accessibilityIdentifier("Workbench badge")
                }
            }
            // Branch / remote only make sense once the folder is an opened git repository.
            if store.isShadowProject {
                noGitLine   // §59
            } else if let info = store.projectInfo {
                HStack(spacing: 6) {
                    branchSwitcher(info)
                    if let remote = info.remoteURL {
                        Label(remote, systemImage: "cloud")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.middle)
                            .help(remote)
                            .accessibilityIdentifier("Project remote")
                    }   // no remote: nothing to say (a plain local repository is not a warning)
                }
            }
            gitSyncNoticeRow   // MARK: git-sync (§68)
            LeftChangesNotice()   // MARK: task-changes (§82.4.6): changes a task start left on this branch · 되돌리기
            DoneWorkbenchesNotice()   // MARK: task-rules (§75.5)
            if let model = store.model {
                Text(model).font(.caption2).foregroundStyle(.secondary)
            }
            if let pr = store.lastCreatedPR, dismissedPRURL != pr.url {
                createdPRBanner(pr)
            }
        }
        .padding(12)
        .task(id: store.projectInfo?.root) {
            store.dismissGitSyncNotice()   // MARK: git-sync (§68): another project's outcome is not this one's
            if store.projectInfo != nil {
                await store.refreshBranches()
                await store.refreshWorkbenches()
                await store.autoFetch()   // MARK: git-sync — §68.4 (throttled by the engine, quiet)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { note in
            // Another window may have created / removed a workbench: refresh the list when this one comes back.
            guard let window = note.object as? NSWindow, WorkbenchRegistry.shared.entry(for: store)?.window === window,
                  store.projectInfo != nil else { return }
            Task {
                await store.refreshWorkbenches()
                await store.autoFetch()   // MARK: git-sync — §68.4: back to the front → a quiet fetch (at most every 5 min)
            }
        }
        .sheet(isPresented: $showNewBranch) { newBranchSheet }
    }

    /// §59: in place of the branch line — the folder is tracked without git, calmly, with what that means on hover.
    private var noGitLine: some View {
        Label("Not a git repository — changes tracked by ReviewGate", systemImage: "eye")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1).truncationMode(.tail)
            .help("ReviewGate keeps a hidden copy of this folder outside it to show and revert what Claude changed; the folder itself has no .git. Commit, branches, workbenches and PRs are off — initialize git in the folder to have them.")
            .accessibilityIdentifier("Not a git repository")
    }

    /// `state.pr.lastCreatedPR` after "Create PR from this branch…": the URL plus Open / dismiss.
    private func createdPRBanner(_ pr: CreatedPR) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "arrow.triangle.pull").foregroundStyle(.green)
            VStack(alignment: .leading, spacing: 1) {
                Text("PR created").font(.caption.weight(.medium))
                Text(verbatim: pr.url).font(.caption2).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                    .textSelection(.enabled)
            }
            Spacer(minLength: 4)
            Button("Open") { if let url = URL(string: pr.url) { NSWorkspace.shared.open(url) } }
                .controlSize(.small)
                .accessibilityIdentifier("Open PR")
            Button { dismissedPRURL = pr.url } label: { Image(systemName: "xmark") }
                .buttonStyle(IconButtonStyle(padding: 2))
                .controlSize(.small)
                .accessibilityLabel("Dismiss")
                .accessibilityIdentifier("Dismiss PR banner")
        }
        .padding(8)
        .background(Color.green.wash(colorScheme, light: 0.10, dark: 0.18), in: RoundedRectangle(cornerRadius: 8))
        .padding(.top, 4)
        .accessibilityIdentifier("PR created banner")
    }

    // MARK: Error banner (audit 4.2)

    /// Non-modal: the last engine `error` event — its style, words, actions and log menu (`SessionErrorBanner`, PROTOCOL §30).
    private func errorBanner(_ banner: ErrorBanner) -> some View {
        SessionErrorBanner(banner: banner)
    }

    private var forceRejectTitle: String {
        if let request = store.forceRejectRequest, !store.isAboutOwnSaves(request) { return String(localized: "Changes made after the review will be lost — revert anyway?") }
        return String(localized: "Your own edits will be lost — revert anyway?")
    }

    /// The force-reject alert's body: the files whose own edits would be lost.
    private func forceRejectMessage(_ request: ForceRejectRequest) -> String {
        let shown = request.paths.prefix(8).joined(separator: "\n")
        let more = request.paths.count > 8 ? "\n" + String(localized: "…and \(request.paths.count - 8) more") : ""
        if !store.isAboutOwnSaves(request) {   // MARK: file-edit (§83.4)
            return String(localized: "These files changed after the review and may hold edits of your own. Reverting discards those too:") + "\n\n" + shown + more
        }
        if case .rejectHunks = request.command {   // MARK: file-edit (§83.2)
            return String(localized: "You edited this file here after Claude's change. Your edits in the parts being reverted are discarded:") + "\n\n" + shown
        }
        return String(localized: "You edited these files after the review. Reverting restores the content from before Claude's turn and discards your edits:") + "\n\n" + shown + more
    }

    // MARK: Extensions fallback banner (docs/PROTOCOL.md §16)

    /// The CLI did not initialize with the user's settings in time: the session runs without plugins / MCP servers /
    /// hooks until the project is reopened. Retry reopens it; "Extensions…" shows what was applied (and lets the user
    /// turn the hanging plugin off).
    private func extensionsFallbackBanner(_ fallback: ExtensionsFallback) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "puzzlepiece.extension.fill").foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text("Extensions took longer than \(fallback.timeoutSeconds) s to load, so the session started without them")
                    .font(.callout.weight(.medium))
                    .lineLimit(2)
                    .accessibilityIdentifier("Extensions fallback text")
                Text("Plugins, MCP servers and hooks from ~/.claude are off for this project until you retry. A slow VPN or plugin marketplace is the usual cause — check the network, or turn off the plugin that hangs.")
                    .font(.caption).foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 4)
            Button("Retry with extensions") { Task { await store.retryWithExtensions() } }
                .controlSize(.small)
                .disabled(store.isRunning)
                .help("Restart the session and load your user settings again (the review list and the chat are kept)")   // §36.7 retry_extensions
                .accessibilityIdentifier("Retry with extensions")
            Button("Extensions…") { showExtensions = true }
                .controlSize(.small)
                .accessibilityIdentifier("Show extensions")
            Button {
                store.dismissExtensionsFallback()
                store.sessionTools.silenceFallbackBanner()   // wave3 mac-session (§36.7): the HUD chip stays
            } label: { Image(systemName: "xmark") }
                .buttonStyle(IconButtonStyle(padding: 2))
                .controlSize(.small)
                .accessibilityLabel("Dismiss")
                .accessibilityIdentifier("Dismiss extensions fallback")
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Color.orange.wash(colorScheme, light: 0.10, dark: 0.18))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Extensions fallback banner")
    }

    // MARK: Commit banner (docs/M12-COMMIT.md)

    /// `state.commit.lastCommit`: green "Committed <sha> on <branch> · Pushed/Not pushed" with "Create PR…" and, when
    /// pushed to a GitHub remote, "Open"; red with "Push now" when the push failed.
    private func commitBanner(_ commit: LastCommit) -> some View {
        let failed = commit.pushError != nil
        let webURL = commit.pushed ? commitWebURL(remote: store.projectInfo?.remoteURL, sha: commit.sha, ghHost: store.pr.host) : nil
        return HStack(spacing: 8) {
            Image(systemName: failed ? "exclamationmark.triangle.fill" : "checkmark.seal.fill")
                .foregroundStyle(failed ? Color.red : Color.green)
            VStack(alignment: .leading, spacing: 1) {
                Text("Committed \(commit.shortSha) on \(commit.branch) · \(commit.pushed ? String(localized: "Pushed") : String(localized: "Not pushed"))")
                    .font(.callout.weight(.medium))
                    .lineLimit(1)
                    .accessibilityIdentifier("Commit banner text")
                if let pushError = commit.pushError {
                    Text(verbatim: commitRefusalText(pushError))
                        .font(.caption).foregroundStyle(.red)
                        .lineLimit(2).textSelection(.enabled)
                        .accessibilityIdentifier("Commit push error")
                } else if let series = store.flow.lastSeries, series.commits.count > 1, series.commits.last?.sha == commit.sha {
                    // §53: "커밋 N개 만들기" made these, the banner's commit the last of them.
                    Text(verbatim: CommitSplitText.done(series.commits, pushed: false))
                        .font(.caption).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.tail)
                        .accessibilityIdentifier("Commit banner series")
                } else {
                    Text(verbatim: commit.message.split(whereSeparator: \.isNewline).first.map(String.init) ?? "")
                        .font(.caption).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            Spacer(minLength: 4)
            if pushing || store.gitSync?.pulling == true { ProgressView().controlSize(.small) }
            if GitSyncRules.commitNeedsPull(commit, current: store.currentBranch) {
                // Sweep 2 d.1: the remote moved on — a push would fail again; pull its commits first (git pull --no-rebase).
                Button("Pull") { Task { await store.pull(merge: true) } }
                    .controlSize(.small)
                    .disabled(store.pullDisabledReason != nil)
                    .help(store.pullDisabledReason ?? String(localized: "Brings in the remote's new commits (git pull --no-rebase) — then push"))
                    .accessibilityIdentifier("Pull before push")
            } else if failed {
                Button("Push now") {
                    pushing = true
                    Task { await store.pushNow(); pushing = false }
                }
                .controlSize(.small)
                .disabled(pushing)
                .accessibilityIdentifier("Push now")
            }
            Button("Create PR…") { showCreatePR = true }
                .controlSize(.small)
                .disabled(store.prCreateBlocker != nil)   // §61: also on the default branch (main → main)
                .help(store.prCreateBlocker ?? String(localized: "Push this branch and open a pull request (gh pr create)"))
                .accessibilityIdentifier("Create PR from commit")
            if let webURL {
                Button("Open") { NSWorkspace.shared.open(webURL) }
                    .controlSize(.small)
                    .help(webURL.absoluteString)
                    .accessibilityIdentifier("Open commit")
            }
            Button { dismissedCommitSha = commit.sha } label: { Image(systemName: "xmark") }
                .buttonStyle(IconButtonStyle(padding: 2))
                .controlSize(.small)
                .accessibilityLabel("Dismiss")
                .accessibilityIdentifier("Dismiss commit banner")
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background((failed ? Color.red : Color.green).wash(colorScheme, light: 0.10, dark: 0.18))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(failed ? "Commit push failed banner" : "Commit banner")
    }

    // MARK: Branch switcher

    /// The branch chip is a menu: current branch ✓, other local branches (with ↑ahead ↓behind),
    /// "New Branch…" and "Refresh". Switching is disabled — with the reason as a footer — while a
    /// review is pending, a tracked file has uncommitted changes, or Claude is working (§61: then Commit… is offered).
    /// A new branch takes uncommitted work along, so only Claude working disables it.
    /// MARK: git-sync — §68.7: the ↑ahead ↓behind badge and the fetch / pull spinner sit beside the menu, not in its label:
    /// a macOS menu button draws only its label's first title and icon, so anything else there never showed.
    private func branchSwitcher(_ info: ProjectInfo) -> some View {
        HStack(spacing: 4) {
            branchMenu(info)
            let badge = GitSyncRules.badge(store.currentBranch)
            if !badge.isEmpty {
                Text(verbatim: badge).font(.caption2.monospacedDigit().weight(.semibold)).foregroundStyle(.secondary)
                    .fixedSize()
                    .help(branchChipHelp(store.branchSwitchBlocker()))
                    .accessibilityLabel(GitSyncRules.badgeHelp(store.currentBranch) ?? badge)
                    .accessibilityIdentifier("Branch ahead behind")
            }
            if store.gitSync?.isBusy == true || store.gitPushing {
                let busy = store.gitPushing ? String(localized: "Pushing…") : store.gitSync?.pulling == true ? String(localized: "Pulling…") : String(localized: "Fetching…")
                ProgressView().controlSize(.mini)
                    .help(busy)
                    .accessibilityLabel(busy)
                    .accessibilityIdentifier("Branch sync progress")
            }
        }
    }

    private func branchMenu(_ info: ProjectInfo) -> some View {
        let blocker = store.branchSwitchBlocker()
        let createBlocker = store.branchCreateBlocker()
        let prBlocker = store.prCreateBlocker
        return Menu {
            ForEach(store.branches) { branch in
                Button {
                    if !branch.isCurrent { Task { await store.switchBranch(branch.name) } }
                } label: {
                    if branch.isCurrent {
                        Label(branch.name, systemImage: "checkmark")
                    } else {
                        Text(verbatim: branchTitle(branch))
                    }
                }
                .disabled(branch.isCurrent || blocker != nil)
                // A greyed row says why: it is the branch you are on, or what holds a switch (the same words as below).
                .help(branch.isCurrent ? String(localized: "You are on this branch")
                      : blocker.map(blockerReason) ?? String(localized: "Switch to \(branch.name)"))
                .accessibilityIdentifier("Branch \(branch.name)")
            }
            if store.branches.isEmpty {
                Text("No branches")
            }
            Divider()
            Button("New Branch…") { newBranchName = ""; showNewBranch = true }
                .disabled(createBlocker != nil)
                .help(createBlocker?.localizedDescription ?? String(localized: "Create a branch from HEAD and check it out — uncommitted changes come along"))
                .accessibilityIdentifier("New Branch…")
            Button("Refresh Branches") { Task { await store.refreshBranches() } }
                .help(String(localized: "Read the branch list again"))
                .accessibilityIdentifier("Refresh branches")
            if let sync = store.gitSync {   // MARK: git-sync — §68
                Divider()
                syncMenuItems(sync)
            }
            Divider()
            Button("Create PR from this branch…") { showCreatePR = true }
                .disabled(prBlocker != nil)   // §61: not a dirty tree or a pending review — what goes up is the commits
                .help(prBlocker ?? String(localized: "Push this branch and open a pull request (gh pr create)"))
                .accessibilityIdentifier("Create PR from this branch…")
            // MARK: git-sync — §68.5: changes outside the review (and no review to commit from) can be committed from here too.
            if blocker != .dirtyWorktree, (store.otherChangeCounts?.total ?? 0) > 0 {
                Button("Commit…") { model.showCommit = true }
                    .disabled(!store.canOpenCommitSheet)
                    .help(store.commitSheetBlocker ?? String(localized: "Commit changed files — the review's and your own"))
                    .accessibilityIdentifier("Commit from branch menu")
            }
            if let blocker {
                Divider()
                Text(verbatim: blockerReason(blocker))
                if blocker == .dirtyWorktree {   // §61: the way forward where the block is shown
                    Button("Commit…") { model.showCommit = true }
                        .disabled(!store.canOpenCommitSheet)
                        .help(store.commitSheetBlocker ?? String(localized: "Commit the changes, then switch branches"))
                        .accessibilityIdentifier("Commit before switching branch")
                }
            }
        } label: {
            HStack(spacing: 4) {
                Label {
                    if let branch = info.branch { Text(branch) } else { Text("detached") }
                } icon: {
                    Image(systemName: "arrow.triangle.branch")
                }
                .font(.caption.monospaced())
                .lineLimit(1)
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            }
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(branchChipHelp(blocker))
        .accessibilityLabel("Branch switcher")
        .accessibilityIdentifier("Branch switcher")
    }

    // MARK: git-sync — §68

    /// The chip's tooltip: why switching is off, else "Switch branch", then the ahead / behind and the last fetch.
    private func branchChipHelp(_ blocker: BranchSwitchBlocker?) -> String {
        var lines = [blocker.map(blockerReason) ?? String(localized: "Switch branch")]
        if let counts = GitSyncRules.badgeHelp(store.currentBranch) { lines.append(counts) }
        if let fetched = GitSyncText.lastFetched(store.gitSync?.lastFetchAt) { lines.append(fetched) }
        return lines.joined(separator: "\n")
    }

    /// Fetch, Pull (fast-forward only), Rebase onto the upstream when diverged, and the last fetch — each with its reason.
    @ViewBuilder private func syncMenuItems(_ sync: GitSyncState) -> some View {
        let current = store.currentBranch
        let upstream = sync.upstream ?? current?.upstream
        Button {
            Task { await store.fetch() }
        } label: {
            Label(sync.fetching ? String(localized: "Fetching…") : String(localized: "Fetch"), systemImage: "arrow.triangle.2.circlepath")
        }
        .disabled(store.fetchDisabledReason != nil)
        .help(store.fetchDisabledReason ?? String(localized: "git fetch --prune: updates the remote branches and the ↑↓ counts; your files are not touched"))
        .accessibilityIdentifier("Fetch")
        if sync.remotes.count > 1 {
            Button("Fetch All Remotes") { Task { await store.fetch(all: true) } }
                .disabled(store.fetchDisabledReason != nil)
                .help(store.fetchDisabledReason ?? "git fetch --all --prune")
                .accessibilityIdentifier("Fetch all remotes")
        }
        Button {
            Task { await store.pull() }
        } label: {
            let behind = current?.behind ?? 0
            Label(sync.pulling ? String(localized: "Pulling…")
                  : behind > 0 ? String(localized: "Pull \(behind) commit(s)") : String(localized: "Pull"),
                  systemImage: "arrow.down.circle")
        }
        .disabled(store.pullDisabledReason != nil || store.isBranchDiverged)
        .help(store.pullDisabledReason
              ?? (store.isBranchDiverged ? EngineMessages.refusal(error: "pull_diverged:\(current?.ahead ?? 0),\(current?.behind ?? 0)")
                  : String(localized: "Fetches, then fast-forwards this branch to \(upstream ?? "upstream") — never a merge, and uncommitted changes are never overwritten")))
        .accessibilityIdentifier("Pull")
        if store.isBranchDiverged, let upstream {
            // Sweep 2 d.2: a way out besides the rebase — the merge commit `git pull --no-rebase` makes (a review may stand).
            Button("Merge \(upstream) into this branch") { Task { await store.pull(merge: true) } }
                .disabled(store.pullDisabledReason != nil)
                .help(store.pullDisabledReason
                      ?? String(localized: "Merges the \(current?.behind ?? 0) incoming commit(s) of \(upstream) with a merge commit (git pull --no-rebase); a conflict undoes the merge and nothing changes"))
                .accessibilityIdentifier("Merge upstream")
            Button("Rebase onto \(upstream)") { Task { await store.pull(rebase: true) } }
                .disabled(store.rebaseDisabledReason != nil)
                .help(store.rebaseDisabledReason
                      ?? String(localized: "Replays this branch's \(current?.ahead ?? 0) commit(s) on top of \(upstream); a conflict undoes the rebase and nothing changes"))
                .accessibilityIdentifier("Rebase onto upstream")
        }
        if store.pushItemShown, let current {
            // Sweep 2 a.9: Push whenever the branch is ahead — not only from the commit banner.
            Button {
                Task { await store.pushBranch() }
            } label: {
                Label(store.gitPushing ? String(localized: "Pushing…") : GitSyncText.pushLabel(current), systemImage: "arrow.up.circle")
            }
            .disabled(store.pushDisabledReason != nil)
            .help(store.pushDisabledReason ?? GitSyncText.pushHelp(current))
            .accessibilityIdentifier("Push")
        }
        if let error = sync.lastFetchError {
            Text(verbatim: EngineMessages.refusal(error: error))
        } else if let fetched = GitSyncText.lastFetched(sync.lastFetchAt) {
            Text(verbatim: fetched)
        }
    }

    /// What the last Fetch / Pull came to, under the branch line (a refused pull lists the files it would replace).
    @ViewBuilder private var gitSyncNoticeRow: some View {
        if let notice = store.gitSyncNotice {
            HStack(alignment: .top, spacing: 6) {
                Image(systemName: notice.kind == .error ? "exclamationmark.triangle.fill" : notice.kind == .success ? "checkmark.circle.fill" : "info.circle")
                    .foregroundStyle(notice.kind == .error ? Color.orange : notice.kind == .success ? Color.green : Color.secondary)
                // At most four lines: a pull refused over many files grew the sidebar's header past the window's height
                // (the whole window then laid out taller than itself at 1000 × 637). The whole text and every file are
                // in the tooltip.
                let help = notice.paths.isEmpty ? notice.text : notice.text + "\n\n" + notice.paths.joined(separator: "\n")
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: notice.text)
                        .font(.caption)
                        .lineLimit(4)
                        .truncationMode(.tail)
                        .textSelection(.enabled)
                    if notice.listsPaths {
                        // The files a refused pull names, on one line of their own: never a name broken across lines.
                        Text(verbatim: notice.pathsLine)
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .accessibilityIdentifier("Sync notice files")
                    }
                    // Sweep 2 d.5: off only with its reason (Claude working, a collection…) — with nothing left to commit (the
                    // files went in meanwhile) the button goes rather than standing greyed without a word.
                    if notice.offersCommit, store.canOpenCommitSheet || store.commitLockReason != nil {
                        // Sweep 4.1: the way out where the refusal says it — the commit sheet (with nothing in the review,
                        // the sheet of the changes outside it, §68.8).
                        let blocker = store.commitSheetBlocker
                        Button("Commit…") { model.showCommit = true }
                            .controlSize(.small)
                            .disabled(blocker != nil)
                            .help(blocker ?? String(localized: "Commit these changes, then pull again"))
                            .accessibilityIdentifier("Commit from pull refusal")
                            .padding(.top, 2)
                    }
                }
                .help(help)
                Spacer(minLength: 4)
                if notice.offersPull {
                    // Sweep 2 d.1: a push the remote rejected — pull its new commits, then push again.
                    Button("Pull") { Task { await store.pull(merge: true) } }
                        .controlSize(.small)
                        .disabled(store.pullDisabledReason != nil)
                        .help(store.pullDisabledReason ?? String(localized: "Brings in the remote's new commits (git pull --no-rebase) — then push"))
                        .accessibilityIdentifier("Pull from sync notice")
                }
                if notice.offersTerminal {
                    // Sweep 2 d.2: a merge / rebase that hit a conflict — the terminal is where it can be merged and resolved.
                    Button("Open Terminal") { model.shell.show(.terminal) }
                        .controlSize(.small)
                        .help(String(localized: "Merge in the terminal (git pull --no-rebase) and resolve the conflicts yourself"))
                        .accessibilityIdentifier("Open terminal from sync notice")
                }
                Button {
                    store.dismissGitSyncNotice()
                } label: {
                    Image(systemName: "xmark").font(.caption2)
                }
                .buttonStyle(.borderless)
                .help("Dismiss")
                .accessibilityLabel("Dismiss")
                .accessibilityIdentifier("Dismiss sync notice")
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(notice.kind == .error ? "Sync error" : "Sync notice")
        }
    }

    private func branchTitle(_ branch: BranchInfo) -> String {
        var parts = [branch.name]
        if branch.ahead > 0 { parts.append("↑\(branch.ahead)") }
        if branch.behind > 0 { parts.append("↓\(branch.behind)") }
        return parts.joined(separator: "  ")
    }

    private func blockerReason(_ blocker: BranchSwitchBlocker) -> String {
        switch blocker {
        case .pendingReview(let n): String(localized: "Review \(n) pending files first")
        case .dirtyWorktree: String(localized: "Working tree has uncommitted changes")
        case .running: String(localized: "Claude is working")
        }
    }

    /// Client-side mirror of `git check-ref-format --branch`, so the hint updates as the user types.
    private var newBranchHint: String? { branchNameHint(newBranchName, existing: store.branches) }

    private var newBranchSheet: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("New Branch").font(.headline)
            TextField("Branch name", text: $newBranchName)
                .textFieldStyle(.roundedBorder)
                .font(.body.monospaced())
                .accessibilityIdentifier("New branch name")
                .onSubmit { createBranch() }
            if let hint = newBranchHint {
                Text(hint).font(.caption).foregroundStyle(.secondary)
                    .accessibilityIdentifier("New branch hint")
            } else {
                if store.isWorktreeDirty {   // §61
                    Text("Branches from \(store.projectInfo?.branch ?? "HEAD") and checks it out — your uncommitted changes come along.")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("Branches from \(store.projectInfo?.branch ?? "HEAD") and checks it out.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { showNewBranch = false }
                    .keyboardShortcut(.cancelAction)
                Button("Create branch") { createBranch() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(newBranchHint != nil || store.branchCreateBlocker() != nil)
                    .help(store.branchCreateBlocker()?.localizedDescription ?? newBranchHint ?? "")
                    .accessibilityIdentifier("Create branch")
            }
        }
        .padding(20)
        .frame(width: 400)
    }

    private func createBranch() {
        guard newBranchHint == nil else { return }
        let name = newBranchName.trimmingCharacters(in: .whitespaces)
        showNewBranch = false
        Task { await store.createBranch(name) }
    }

    /// The project name doubles as a switcher: recent projects, plus open / reveal / close.
    private var projectSwitcher: some View {
        let current = store.projectURL?.standardizedFileURL
        let recentEntries = { _ = recentsTick; return RecentProjects.entries() }()   // MARK: wave4 w4-install (daily-17): no scratch folders; gone ones apart
        let recents = recentEntries.filter(\.exists).map(\.url)
        return Menu {
            ForEach(recents, id: \.self) { url in
                let isCurrent = url.standardizedFileURL == current
                Button {
                    // M19: ⌥-click opens the row in its own window instead of switching this one.
                    if ProjectOpener.optionKeyDown {
                        ProjectOpener.openInNewWindow(url, openWindow: openWindow)
                    } else if !isCurrent {
                        ProjectOpener.requestSwitch(to: url, store: store)
                    }
                } label: {
                    if isCurrent {
                        Label(url.lastPathComponent, systemImage: "checkmark")
                    } else {
                        Text(url.lastPathComponent)
                    }
                }
                .help(url.path)
                .disabled(isCurrent && !ProjectOpener.optionKeyDown)
            }
            // MARK: wave4 w4-install (daily-17): a folder that is gone — a submenu that says so and removes it; or all of them.
            ForEach(recentEntries.filter { !$0.exists }, id: \.url) { MissingRecentMenu(url: $0.url) { recentsTick += 1 } }
            if recentEntries.contains(where: { !$0.exists }) {
                Button("Remove Missing from List") {
                    RecentProjects.removeMissing()
                    recentsTick += 1
                }
                .accessibilityIdentifier("Remove missing recents")
            }
            if recentEntries.isEmpty {
                Text("No recent projects")
            }
            if !recents.isEmpty {
                // M19: the same rows, each in a window of its own (⌥-click above does the same thing).
                Menu("Open in New Window") {
                    ForEach(recents, id: \.self) { url in
                        Button(url.lastPathComponent) { ProjectOpener.openInNewWindow(url, openWindow: openWindow) }
                            .help(url.path)
                            .accessibilityIdentifier("Open in New Window \(url.lastPathComponent)")
                    }
                }
            }
            Divider()
            if !store.isShadowProject {   // §59: no worktrees without a repository
                workbenchSection
                Divider()
            }
            PeerInboundProjectMenu()   // wave1 mac-session (§29)
            Divider()
            Button("Open Project…") { ProjectOpener.choose(store: store) }
                .keyboardShortcut("o", modifiers: .command)
            Button("Open in New Window…") { ProjectOpener.chooseForNewWindow(openWindow: openWindow) }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .accessibilityIdentifier("Open in New Window")
            Button("Reveal in Finder") {
                if let url = store.projectURL { NSWorkspace.shared.activateFileViewerSelecting([url]) }
            }
            // The folder's path is no longer a line of the header: here and in the name's tooltip.
            Button("Copy Path", systemImage: "doc.on.doc") {
                if let path = store.projectInfo?.root ?? store.projectURL?.path { Clipboard.copy(path, toast: String(localized: "Path copied")) }
            }
            .accessibilityIdentifier("Copy project path")
            Button("Close Project") { Task { await store.closeProject() } }
        } label: {
            HStack(spacing: 4) {
                Text(store.repoDisplayName).font(.headline)
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
            }
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(Text("Switch project (⌘⇧O)") + Text(verbatim: "\n" + (store.projectInfo?.root ?? store.projectURL?.path ?? "")))
        .accessibilityLabel("Project switcher")
        .accessibilityIdentifier("Project switcher")
    }
}

/// Detail-pane empty state: a prominent Open button plus the recent-projects list.
/// The inspector column's bookkeeping, split out of `MainWindow.splitView` (one long modifier chain is too much for the
/// type checker): the side panel and the agent panel replace each other, entry points bring the side panel forward.
/// MARK: file-tree (§84.5): what moves the folder tree column — the pane opening or closing (closed: the user's "keep it"
/// ends on either side), the chat kind, the inspector, the sidebar shown or hidden, a project file in the pane, the column's
/// own switch and width, the tab, an engine that lists folders, ⌃⌘E.
private struct FileTreeFitObservers: ViewModifier {
    let paneCollapsed: Bool
    let terminal: Bool
    let inspector: Bool
    let visibility: NavigationSplitViewVisibility
    let browsing: Bool
    let shown: Bool
    let width: Double
    let tab: MainTab
    let available: Bool
    let sidebar: CGFloat
    let inspectorWidth: CGFloat
    let project: URL?
    let toggleTick: Int
    let onFit: () -> Void
    let onToggle: () -> Void
    let onPaneClosed: () -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: paneCollapsed) { _, collapsed in
                if collapsed { onPaneClosed() }
                onFit()
            }
            .onChange(of: terminal) { _, _ in onFit() }
            .onChange(of: inspector) { _, _ in onFit() }
            .onChange(of: visibility) { _, _ in onFit() }
            .onChange(of: browsing) { _, _ in onFit() }
            .onChange(of: shown) { _, _ in onFit() }
            .onChange(of: width) { _, _ in onFit() }   // a drag's end fits it too; a width set elsewhere (another window)
            .onChange(of: tab) { _, _ in onFit() }
            .onChange(of: available) { _, _ in onFit() }
            .onChange(of: sidebar) { _, _ in onFit() }
            .onChange(of: inspectorWidth) { _, _ in if inspector { onFit() } }
            // Another project (or workbench): the user's moves were about the last one's pane.
            .onChange(of: project) { _, _ in
                onPaneClosed()
                onFit()
            }
            .onChange(of: toggleTick) { _, _ in onToggle() }
    }
}

private struct InspectorObservers: ViewModifier {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Binding var showAgentPanel: Bool
    @Binding var showSidePanel: Bool
    @Binding var tab: MainTab
    let onFit: () -> Void
    let onAskSelection: () -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: showAgentPanel) { _, on in
                if on { showSidePanel = false }
                onFit()
            }
            .onChange(of: showSidePanel) { _, on in
                if on { showAgentPanel = false; store.side.panelOpened() }
                onFit()
            }
            // §21: an entry point ("Why?", a badge, ⌥⌘/) asked for the side panel.
            .onChange(of: store.side.presentTick) { _, _ in
                if !tab.showsReview { tab = .changes }
                if !showSidePanel { withAnimation(.easeInOut(duration: 0.2)) { showSidePanel = true } }
            }
            .onChange(of: model.toggleSidePanelTick) { _, _ in
                if !tab.showsReview { tab = .changes; showSidePanel = true } else {
                    withAnimation(.easeInOut(duration: 0.2)) { showSidePanel.toggle() }
                }
            }
            .onChange(of: model.askSelectionTick) { _, _ in onAskSelection() }
    }
}

private struct EmptyProjectView: View {
    @Environment(AppState.self) private var store
    /// Sweep 1.4: more below the window's edge (the recent list cut mid-row at 900 × 460) — a fade says it scrolls.
    @State private var moreBelow = false

    var body: some View {
        // §69: the cards and the recent projects are taller than a short window; they scroll there instead of laying the
        // whole window out taller than the screen (the sidebar's tabs pushed off the top), and stay centred when they fit.
        GeometryReader { geometry in
            ScrollView {
                content
                    .padding(.horizontal, 32).padding(.vertical, 24)
                    .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .onScrollGeometryChange(for: Bool.self) { g in
                g.contentOffset.y + g.containerSize.height < g.contentSize.height - 8
            } action: { _, more in moreBelow = more }
            .overlay(alignment: .bottom) {
                if moreBelow {
                    LinearGradient(colors: [Color(nsColor: .windowBackgroundColor).opacity(0), Color(nsColor: .windowBackgroundColor)],
                                   startPoint: .top, endPoint: .bottom)
                        .frame(height: 44)
                        .overlay(alignment: .bottom) {
                            Image(systemName: "chevron.compact.down")
                                .font(.title3)
                                .foregroundStyle(.secondary)
                                .padding(.bottom, 4)
                        }
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
        }
    }

    private var content: some View {
        VStack(spacing: 16) {
            Image(systemName: "folder").font(.system(size: 44)).foregroundStyle(.secondary)
            if let opening = store.openingProject {
                // An open on its way (it may wait on git — capped by the engine, which then says why): never a silent window.
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Opening \(opening.lastPathComponent)…").font(.title2.weight(.semibold))
                }
                .help(opening.path)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("Opening project")
            } else {
                Text("How do you want to start?").font(.title2.weight(.semibold))
            }
            Text("ReviewGate runs Claude in a folder and gates every change behind your review — no folder yet? Start with New Project.")
                .font(.callout).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 520)   // two even lines over the cards, not one long line and a last word
            // §69: New · Start from a task · Open a folder… (Open Project), 1 / 2 / 3, the arrows and ↩.
            NoProjectStartCards()

            RecentProjectsList()   // MARK: wave4 w4-install (daily-17): a missing folder dimmed with "Not found", every row removable
        }
    }
}
