import Foundation
import Testing
@testable import ReviewGateCore

/// The window toolbar's slice (`WindowToolbarState`): what keeps ticking while a window sits in the background — the HUD,
/// a running agent's progress — leaves it equal, so the toolbar's items are not handed to AppKit again on each render.
@Suite @MainActor struct WindowToolbarStateTests {
    private func makeStore() -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "WindowToolbarStateTests.\(UUID().uuidString)")!)
    }

    private func snapshot(seq: Int) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = ProjectInfo(path: "/repo", root: "/repo", name: "repo", branch: "main", remoteURL: nil)
        s.gate = GateInfo(phase: .running, canSend: false, canRequestChanges: false, blockedReason: nil, collectError: nil,
                          pendingCount: 0, changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: "a1",
                          turnEndTree: nil, lastReviewSummary: nil)
        s.hud.agents = [AgentNode(id: "t1", toolUseId: "a1", type: "executor", status: .running)]
        return s
    }

    @Test func whatTicksInTheHUDLeavesTheToolbarEqual() {
        let store = makeStore()
        let first = snapshot(seq: 1)
        store.handle(.state(first))
        let before = WindowToolbarState(store, onPRs: false, showsReview: true)
        #expect(before.hasProject && before.agentsLive && before.showsAgentsToggle)

        // The turn goes on: a new tool, more context, a second agent running beside the first.
        var next = first
        next.seq = 2
        next.hud.activity = HUDActivity(kind: .tool, toolName: "Read", detail: "a.ts")
        next.hud.contextTokens = 1234
        next.hud.agents.append(AgentNode(id: "t2", toolUseId: "a2", type: "explore", status: .running))
        store.handle(.state(next))
        #expect(WindowToolbarState(store, onPRs: false, showsReview: true) == before)
    }

    @Test func whatTheToolbarShowsChangesIt() {
        let store = makeStore()
        let first = snapshot(seq: 1)
        store.handle(.state(first))
        let before = WindowToolbarState(store, onPRs: false, showsReview: true)

        var done = first
        done.seq = 2
        done.hud.agents = [AgentNode(id: "t1", toolUseId: "a1", type: "executor", status: .completed)]
        store.handle(.state(done))
        let after = WindowToolbarState(store, onPRs: false, showsReview: true)
        #expect(after != before)
        #expect(!after.agentsLive)

        // The PR tab: no review buttons.
        let prs = WindowToolbarState(store, onPRs: true, showsReview: false)
        #expect(!prs.showsAgentsToggle && !prs.showsSideToggle && prs.canRefresh)
    }

    /// 0.6.11 crashed seconds after restoring its windows (`_postWindowNeedsUpdateConstraints` under
    /// `Toolbar.LocationStorage.updatedVendedItems`): the inspector's width, read by the window's body, was measured with
    /// `.rounded()` alone — the split's inspector item wobbling between 340.0 and 340.5 pt flipped it 340 ↔ 341 on every
    /// layout pass, each flip re-rendered the window and its toolbar, which wobbled the split again. Settled, it stays.
    @Test func aHalfPointWobbleOfTheInspectorKeepsItsWidth() {
        let wobble: [Double] = [340.5, 340.0, 340.5, 340.0, 340.5]
        #expect(Set(wobble.map { $0.rounded() }) == [340, 341])   // what rounding alone wrote, one pass after another
        // From the window's starting value (340): no write at all.
        for measured in wobble { #expect(PaneSplit.settledWidth(measured, kept: 340) == 340) }
        // From the first measure (341, rounded up from 340.5): one write at most, then it holds.
        var kept = PaneSplit.settledWidth(wobble[0], kept: 0)
        #expect(kept == 341)
        var writes = 0
        for _ in 0..<3 {
            for measured in wobble.dropFirst() {
                let next = PaneSplit.settledWidth(measured, kept: kept)
                if next != kept { writes += 1 }
                kept = next
            }
        }
        #expect(writes <= 1, "a half-point wobble kept writing the inspector's width (\(writes) writes)")
        #expect(PaneSplit.settledWidth(380, kept: kept) == 380)   // the user dragging the divider still counts
    }

    /// Every width the main window measures during layout and its body reads is written settled (`PaneSplit.settledWidth`)
    /// — a raw or merely rounded width re-renders the window (and hands AppKit's toolbar its items) on each half-point
    /// wobble, the loop AppKit ends by stopping the app. A width no body reads says so in the comment above it.
    @Test func theMainWindowsMeasuredWidthsAreSettled() throws {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }
        let source = try String(contentsOf: url.appendingPathComponent("App/UI/MainWindow.swift"), encoding: .utf8)
        let lines = source.components(separatedBy: "\n")
        var inDebug = false
        var checked = 0
        for (index, line) in lines.enumerated() {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("#if DEBUG") { inDebug = true; continue }
            if trimmed.hasPrefix("#endif") || trimmed.hasPrefix("#else") { inDebug = false; continue }
            guard !inDebug, trimmed.contains(".onGeometryChange(for: CGFloat.self)") else { continue }
            checked += 1
            let action = lines[index..<min(index + 5, lines.count)].joined(separator: "\n")
            let above = index > 0 ? lines[index - 1] : ""
            #expect(!trimmed.contains(".rounded() }"), "MainWindow.swift:\(index + 1) rounds a measured width instead of settling it")
            #expect(action.contains("PaneSplit.settledWidth") || above.contains("Not read by the body"),
                    "MainWindow.swift:\(index + 1) writes a measured width without PaneSplit.settledWidth")
        }
        #expect(checked >= 5)   // the window, the sidebar, the inspector, the window's width, the terminal area
    }
}
