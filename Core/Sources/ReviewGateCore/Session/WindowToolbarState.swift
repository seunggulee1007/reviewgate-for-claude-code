import Foundation

/// What a workbench window's toolbar shows, as one Equatable value. The toolbar takes only this (and its actions reach the
/// store themselves), so a window re-render that leaves it alone — a HUD tick, a status line, a pane measured again during
/// a layout pass — keeps the toolbar's items as they were. Built inside the window's body, a toolbar item was made anew on
/// every render, and SwiftUI handed it to AppKit's toolbar again: during a layout pass that asked the window for another
/// pass each time, until AppKit stopped the app ("more Update Constraints in Window passes than there are views").
public struct WindowToolbarState: Equatable, Sendable {
    public var hasProject = false
    /// The PR tab shows: Refresh reloads the PR lists only.
    public var onPRs = false
    /// Refresh is on: a project is open, or the PR tab shows (PR lists need no project) — and no refresh runs.
    public var canRefresh = false
    /// The side-questions button: the review shows and the engine knows side questions (§21).
    public var showsSideToggle = false
    public var sideRunning = false
    /// The agent panel's button: the review shows.
    public var showsAgentsToggle = false
    public var agentsLive = false
    /// The spinner: a refresh runs, or the PR lists load on the PR tab.
    public var showsProgress = false
    /// MARK: file-tree (§84.5): the folder tree's button — the engine lists folders (an older one: no button).
    public var showsFileTreeToggle = false

    public init() {}

    /// `onPRs`: the PR tab shows; `showsReview`: the tab shows the review (the diff, the chat and the agent panel).
    @MainActor public init(_ store: AppState, onPRs: Bool, showsReview: Bool) {
        hasProject = store.projectURL != nil
        self.onPRs = onPRs
        canRefresh = (store.projectInfo != nil || onPRs) && !store.isRefreshing
        showsSideToggle = showsReview && hasProject && store.side.isSupported
        sideRunning = store.side.runningCount > 0
        showsAgentsToggle = showsReview && hasProject
        agentsLive = store.liveAgentCount > 0
        showsProgress = store.isRefreshing || (onPRs && store.pr.isLoading)
        showsFileTreeToggle = store.fileTree.isAvailable
    }
}
