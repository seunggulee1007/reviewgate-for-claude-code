import SwiftUI
import ReviewGateCore

/// The workbench window's toolbar: Open Project, Go to File, Refresh, the side-question and agent panel buttons, the
/// spinner. It takes one Equatable value (`WindowToolbarState`) and no closure of the window's, so a window re-render that
/// leaves that value alone — the HUD, the status line, a pane measured again during a layout pass — does not make its
/// items again. Made in `MainWindow.body`, every render handed AppKit's toolbar new items in the middle of a layout pass,
/// which asked the window for one more pass each time; after hours in the background the window ran out of passes and
/// AppKit stopped the app (`-[NSWindow _postWindowNeedsUpdateConstraints]`).
struct WorkbenchToolbar: ToolbarContent {
    let state: WindowToolbarState
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @AppStorage(AgentPanel.storageKey) private var showAgentPanel = false
    @AppStorage(SidePanel.storageKey) private var showSidePanel = false

    var body: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            Button("Open Project", systemImage: "folder") { ProjectOpener.choose(store: store) }
                .help("Open a project folder (⌘O)")
                .accessibilityLabel("Open Project")
                .accessibilityIdentifier("Open Project")
        }
        ToolbarItem(placement: .navigation) {
            // MARK: file-tree (§84.5): the folder tree column at the far left.
            if state.showsFileTreeToggle {
                Button { model.toggleFileTreeTick += 1 } label: {
                    Label("Folder Tree", systemImage: "list.bullet.indent")
                }
                .help("Show or hide the folder tree (⌃⌘E)")
                .accessibilityIdentifier("Toggle folder tree")
            }
        }
        ToolbarItem(placement: .primaryAction) {
            // MARK: code-browser (§47): any file of the project, read-only. §65.9: Search Everywhere, its keys in the tooltip.
            if state.hasProject {
                Button("Search Everywhere", systemImage: "magnifyingglass") { store.codeBrowser.showSearchEverywhere(.all) }
                    .help("Search Everywhere — classes, files and symbols (press Shift twice; ⌘P for files, ⌥⌘⇧C for classes); Find in Project: ⇧⌘F")
                    .accessibilityIdentifier("Go to File")
            }
        }
        ToolbarItem(placement: .primaryAction) {
            Button("Refresh", systemImage: "arrow.clockwise") { refresh() }
                .disabled(!state.canRefresh)
                .help("Refresh the review, branches, workbenches and PRs (⌘R)")
                .accessibilityLabel("Refresh")
                .accessibilityIdentifier("Refresh")
        }
        ToolbarItem(placement: .primaryAction) {
            if state.showsSideToggle {
                Button { withAnimation(.easeInOut(duration: 0.2)) { showSidePanel.toggle() } } label: {
                    Label("Side questions", systemImage: state.sideRunning ? "bubble.left.and.text.bubble.right.fill" : "bubble.left.and.text.bubble.right")
                }
                .help("Show or hide side questions — ask about a change without touching the main conversation (⌥⌘S)")
                .accessibilityIdentifier("Toggle side panel")
            }
        }
        ToolbarItem(placement: .primaryAction) {
            if state.showsAgentsToggle {
                Button { showAgentPanel.toggle() } label: {
                    Label("Agents", systemImage: state.agentsLive ? "person.2.wave.2.fill" : "person.2.wave.2")
                }
                .help("Show or hide the agent activity panel (⌥⌘A)")
                .accessibilityIdentifier("Toggle agent panel")
            }
        }
        ToolbarItem(placement: .primaryAction) {
            if state.showsProgress {
                ProgressView().controlSize(.small)
                    .accessibilityIdentifier("Refreshing")
            }
        }
    }

    /// ⌘R / toolbar: `refresh` (everything applicable); on the PR tab only the PR lists. Read at the click, not the render.
    private func refresh() {
        let onPRs = state.onPRs
        guard (store.projectInfo != nil || onPRs) && !store.isRefreshing else { return }
        Task { await store.refresh(scope: onPRs ? [.pr] : nil) }
    }
}
