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
}
