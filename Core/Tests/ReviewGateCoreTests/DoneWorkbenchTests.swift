import Testing
import Foundation
@testable import ReviewGateCore

// MARK: task-rules — docs/PROTOCOL.md §75.5: which finished workbenches are ticked, forced, removed by themselves; the scan
// and the removes through the engine; an engine before §75.

@Suite @MainActor struct DoneWorkbenchTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "DoneWorkbenchTests.\(UUID().uuidString)")! }

    private let clean = WorkbenchDone(path: "/work/acme-wt/feature/1", branch: "feature/1", reason: .prMerged, pr: 12)
    private let dirty = WorkbenchDone(path: "/work/acme-wt/feature/2", branch: "feature/2", reason: .merged, dirty: true, unpushed: 2)
    private let locked = WorkbenchDone(path: "/work/acme-wt/feature/3", branch: "feature/3", reason: .gone, locked: true)

    @Test func rules() {
        #expect(DoneWorkbenchRules.warnings(clean, openHere: false).isEmpty)
        #expect(DoneWorkbenchRules.tickedAtFirst(clean, openHere: false))
        #expect(!DoneWorkbenchRules.force(clean, openHere: false))
        #expect(DoneWorkbenchRules.autoRemovable(clean, openHere: false))
        // Open in a window of this app: a warning, never removed by itself, forced when ticked.
        #expect(DoneWorkbenchRules.warnings(clean, openHere: true).count == 1)
        #expect(!DoneWorkbenchRules.autoRemovable(clean, openHere: true))
        // …but not forced for that alone: its window closes first, and the engine looks for uncommitted changes once more.
        #expect(!DoneWorkbenchRules.force(clean, openHere: true))
        #expect(!DoneWorkbenchRules.force(WorkbenchDone(path: "/p", branch: "b", reason: .merged, locked: true), openHere: true))
        #expect(DoneWorkbenchRules.force(dirty, openHere: true) && DoneWorkbenchRules.force(dirty, openHere: false))
        #expect(DoneWorkbenchRules.blocked(clean, openHere: true) == nil)
        // Uncommitted changes and unpushed commits: two warnings, unticked.
        #expect(DoneWorkbenchRules.warnings(dirty, openHere: false).count == 2)
        #expect(!DoneWorkbenchRules.tickedAtFirst(dirty, openHere: false))
        #expect(!DoneWorkbenchRules.autoRemovable(dirty, openHere: false))
        // Held by another session (not a window here): cannot be ticked.
        #expect(DoneWorkbenchRules.blocked(locked, openHere: false) != nil)
        #expect(DoneWorkbenchRules.blocked(locked, openHere: true) == nil)
        #expect(!DoneWorkbenchRules.autoRemovable(locked, openHere: false))
    }

    @Test func words() {
        #expect(!DoneWorkbenchRules.reason(clean).isEmpty)
        #expect(DoneWorkbenchRules.reason(clean).contains("12"))
        #expect(DoneWorkbenchRules.reason(WorkbenchDone(path: "/p", branch: "b", reason: .prMerged)) == DoneWorkbenchRules.reason(dirty))
        #expect(DoneWorkbenchRules.reason(locked) != DoneWorkbenchRules.reason(dirty))
        #expect(DoneWorkbenchText.found(3).contains("3"))
        #expect(DoneWorkbenchText.cleaned(2).contains("2"))
    }

    @Test func settingDefaultsOn() {
        let d = defaults()
        #expect(AppSettings.autoCleanDoneWorkbenches(defaults: d))
        AppSettings.setAutoCleanDoneWorkbenches(false, defaults: d)
        #expect(!AppSettings.autoCleanDoneWorkbenches(defaults: d))
    }

    private func openStore() -> AppState {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        store.handle(.state(s))
        return store
    }

    @Test func scanAndAutoClean() async {
        let store = openStore()
        var asked: [EngineCommand] = []
        store.replySink = { command in
            asked.append(command)
            if case .workbenchDoneScan = command { return .workbenchDone(WorkbenchDoneReply(items: [clean, dirty, locked])) }
            return .result(id: "r", ok: true, error: nil)
        }
        #expect(await store.scanDoneWorkbenches())
        #expect(store.doneWorkbenches.map(\.branch) == ["feature/1", "feature/2", "feature/3"])
        #expect(store.doneWorkbench(at: "/work/acme-wt/feature/2/")?.branch == "feature/2")
        // Only the clean one, not open anywhere, goes — its branch too, never forced.
        #expect(await store.autoCleanDoneWorkbenches(openPaths: []) == 1)
        #expect(asked.last == .workbenchRemove(path: "/work/acme-wt/feature/1", force: false, deleteBranch: true, branch: "feature/1"))
        #expect(store.doneWorkbenches.map(\.branch) == ["feature/2", "feature/3"])
        #expect(store.doneCleaned == 1)
        store.dismissDoneCleaned()
        #expect(store.doneCleaned == nil)
        // Open in a window here: left alone.
        store.replySink = { command in
            if case .workbenchDoneScan = command { return .workbenchDone(WorkbenchDoneReply(items: [clean])) }
            Issue.record("removed \(command)")
            return .result(id: "r", ok: true, error: nil)
        }
        #expect(await store.scanDoneWorkbenches())
        #expect(await store.autoCleanDoneWorkbenches(openPaths: [AppSettings.projectKey(URL(fileURLWithPath: clean.path))]) == 0)
        #expect(store.doneCleaned == nil)
    }

    @Test func anEngineBeforeTheScan() async {
        let store = openStore()
        store.replySink = { _ in .workbenchDone(WorkbenchDoneReply(items: [clean])) }
        #expect(await store.scanDoneWorkbenches())
        store.replySink = { _ in throw EngineClientError.refused("unknown command: workbench_done_scan", code: "unknown_command") }
        #expect(await !store.scanDoneWorkbenches())
        #expect(store.doneWorkbenches.isEmpty)
    }

    @Test func removingOne() async {
        let store = openStore()
        store.replySink = { _ in .workbenchDone(WorkbenchDoneReply(items: [clean, dirty])) }
        await store.scanDoneWorkbenches()
        var asked: [EngineCommand] = []
        store.replySink = { command in
            asked.append(command)
            if case .workbenchDoneScan = command { return .workbenchDone(WorkbenchDoneReply(items: [clean, dirty])) }
            return .result(id: "r", ok: true, error: nil, extras: ResultExtras(branchKept: "not fully merged"))
        }
        #expect(await store.removeDoneWorkbench(dirty, deleteBranch: true, force: true) == .removed(branchKept: "not fully merged"))
        #expect(asked == [.workbenchDoneScan(fetch: false), .workbenchRemove(path: dirty.path, force: true, deleteBranch: true, branch: "feature/2")])
        #expect(store.doneWorkbenches == [clean])
        store.replySink = { _ in throw EngineClientError.refused("worktree_locked", code: "worktree_locked") }
        guard case .failed = await store.removeDoneWorkbench(clean, deleteBranch: false, force: false) else { Issue.record("not failed"); return }
        #expect(store.doneWorkbenches == [clean])
    }

    /// Changed since the scan, so refused without force: looked at again, and the row says why from then on.
    @Test func aRowRefusedForNewChangesShowsThem() async {
        let store = openStore()
        var now = clean
        store.replySink = { command in
            if case .workbenchDoneScan = command { return .workbenchDone(WorkbenchDoneReply(items: [now, locked])) }
            throw EngineClientError.refused("worktree_dirty", code: "worktree_dirty")
        }
        await store.scanDoneWorkbenches()
        now.dirty = true
        guard case .failed = await store.removeDoneWorkbench(clean, deleteBranch: true, force: false) else { Issue.record("not failed"); return }
        #expect(store.doneWorkbenches == [now, locked])
        #expect(!DoneWorkbenchRules.tickedAtFirst(now, openHere: false))
    }

    /// A commit made there while the sheet was open: the ticked row's head goes along, so the engine refuses it (a later scan
    /// renewed the merged PR's tip it would otherwise delete with -D); looked at again, the row shows the new commit.
    @Test func aRowWhoseCommitsChangedIsKept() async {
        let shown = WorkbenchDone(path: "/work/acme-wt/feature/6", branch: "feature/6", reason: .prMerged, pr: 6, head: "aaa111")
        let now = WorkbenchDone(path: shown.path, branch: shown.branch, reason: .prMerged, pr: 6, unpushed: 1, head: "bbb222")
        for force in [false, true] {
            let store = openStore()
            store.doneWorkbenches = [shown]
            var asked: [EngineCommand] = []
            store.replySink = { command in
                asked.append(command)
                if case .workbenchDoneScan = command { return .workbenchDone(WorkbenchDoneReply(items: [force ? shown : now])) }
                if case let .workbenchRemove(_, _, _, head, _) = command, head != "bbb222" {
                    throw EngineClientError.refused("worktree_head_changed", code: "worktree_head_changed")
                }
                return .result(id: "r", ok: true, error: nil)
            }
            let outcome = await store.removeDoneWorkbench(shown, deleteBranch: true, force: force)
            #expect(outcome == .failed(EngineMessages.refusal(code: "worktree_head_changed", error: "worktree_head_changed")))
            #expect(EngineMessages.refusal(code: "worktree_head_changed", error: "worktree_head_changed") != "worktree_head_changed")
            #expect(asked.contains(.workbenchRemove(path: shown.path, force: force, deleteBranch: true, head: "aaa111", branch: "feature/6")))
            #expect(store.doneWorkbenches == [force ? shown : now])
        }
    }

    /// The sheet shows the last scan: what came since (a file saved there, one more commit, another session) was not what
    /// the user ticked, and a forced remove would delete it without a word.
    @Test func aForcedRemoveLooksAgain() async {
        let store = openStore()
        let shown = WorkbenchDone(path: "/work/acme-wt/feature/4", branch: "feature/4", reason: .gone, unpushed: 2)
        func with(_ change: (inout WorkbenchDone) -> Void) -> WorkbenchDone { var w = shown; change(&w); return w }
        var now: [WorkbenchDone]? = []
        var removes = 0
        store.replySink = { command in
            if case .workbenchDoneScan = command {
                guard let now else { throw EngineClientError.refused("git failed", code: "git_failed") }
                return .workbenchDone(WorkbenchDoneReply(items: now))
            }
            removes += 1
            return .result(id: "r", ok: true, error: nil)
        }
        for (change, why) in [(with { $0.dirty = true }, with { $0.dirty = true; $0.unpushed = 0 }),
                              (with { $0.unpushed = 3 }, with { $0.unpushed = 3 }),
                              (with { $0.locked = true }, with { $0.locked = true; $0.unpushed = 0 })] {
            store.doneWorkbenches = [shown]
            now = [change]
            let words = DoneWorkbenchRules.warnings(why, openHere: false)
            #expect(words.count == 1)
            #expect(await store.removeDoneWorkbench(shown, deleteBranch: true, force: true) == .failed(words[0]))
            #expect(store.doneWorkbenches == [change])   // the row says it now
        }
        // No longer listed, on another branch, or the scan failed: not removed either.
        for items in [[], [with { $0.branch = "feature/5" }], nil] as [[WorkbenchDone]?] {
            now = items
            guard case .failed = await store.removeDoneWorkbench(shown, deleteBranch: true, force: true) else { Issue.record("removed"); return }
        }
        #expect(removes == 0)
        // Nothing new (fewer commits): it goes. Without force there is no second scan.
        now = [with { $0.unpushed = 1 }]
        #expect(await store.removeDoneWorkbench(shown, deleteBranch: true, force: true) == .removed(branchKept: nil))
        now = nil
        #expect(await store.removeDoneWorkbench(clean, deleteBranch: true, force: false) == .removed(branchKept: nil))
        #expect(removes == 2)
    }
}
