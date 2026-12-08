import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82.2 / §82.4.6: the changes a task start left on a branch come back with 되돌리기 — never by
/// themselves; a refusal keeps them set aside and says why. §82's refusals in the user's words.
@Suite @MainActor struct TaskLeftChangesTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "TaskLeftChangesTests.\(UUID().uuidString)")! }
    private func unbroken(_ s: String?) -> String? { s?.replacingOccurrences(of: "\u{2060}", with: "") }

    private let left = LeftChanges(stash: "0123456789012345678901234567890123456789", branch: "main", at: "2026-12-07T09:00:00Z",
                                   paths: ["a.txt", "src/b.swift"])

    private func snapshot() -> ReviewState {
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.branches.uncommitted = 0
        s.branches.leftChanges = [left]
        return s
    }

    @Test func restoreIsAskedNeverAutomatic() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        var asked: [EngineCommand] = []
        store.replySink = { command in asked.append(command); return .result(id: "r", ok: true, error: nil) }
        store.handle(.state(snapshot()))
        #expect(store.branchesInfo.leftChanges == [left] && asked.isEmpty)   // seen, nothing sent
        #expect(await store.restoreLeftChanges(left) == nil)
        #expect(asked == [.restoreLeftChanges(stash: left.stash)])
    }

    @Test func aRefusalKeepsThemAndSaysWhy() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        store.handle(.state(snapshot()))
        store.replySink = { _ in throw EngineClientError.refused("restore_conflict:local", code: "restore_conflict", paths: ["a.txt", "b.txt"]) }
        let local = unbroken(await store.restoreLeftChanges(left))
        #expect(local?.contains("a.txt") == true && local?.contains("1") == true)
        store.replySink = { _ in throw EngineClientError.refused("restore_conflict:branch", code: "restore_conflict", paths: ["a.txt"]) }
        let branch = unbroken(await store.restoreLeftChanges(left))
        #expect(branch?.contains("a.txt") == true && branch != local)
        store.replySink = { _ in throw EngineClientError.refused("stash_not_found") }
        #expect(await store.restoreLeftChanges(left)?.isEmpty == false)
        store.replySink = { _ in throw EngineClientError.refused("restore_failed:index.lock exists", code: "restore_failed") }
        #expect(await store.restoreLeftChanges(left)?.contains("index.lock") == true)
        // No project: nothing is sent.
        let empty = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        #expect(await empty.restoreLeftChanges(left) != nil)
    }

    @Test func theWords() {
        #expect(!TaskChangesText.leftNotice.isEmpty && !TaskChangesText.restore.isEmpty && TaskChangesText.restoreHelp(left).contains("main"))
        let help = TaskChangesText.leftHelp(left)
        #expect(help.contains("a.txt") && help.contains("src/b.swift"))
        let many = LeftChanges(stash: left.stash, branch: "main", paths: (1...10).map { "f\($0).txt" })
        let shown = TaskChangesText.leftHelp(many)
        #expect(shown.contains("f8.txt") && !shown.contains("f9.txt") && shown.contains("2"))
        #expect(!TaskChangesText.leftHelp(LeftChanges(stash: left.stash, branch: "main")).isEmpty)
        // §82's refusals, wherever they are shown.
        #expect(unbroken(EngineMessages.refusal(code: "changes_conflict", error: "changes_conflict:dev.txt", paths: ["dev.txt", "new.txt"]))?.contains("dev.txt") == true)
        #expect(EngineMessages.refusal(code: "changes_conflict", error: "changes_conflict:dev.txt, new.txt").contains("1"))
        #expect(EngineMessages.refusal(code: "stash_failed", error: "stash_failed:boom").contains("boom"))
        #expect(!EngineMessages.refusal(error: "stash_not_found").isEmpty)
    }

    @Test func leftOnABranchThatIsGone() async throws {
        // 0.6.1: decoded (absent from an older engine: not orphaned); this branch's own entry is shown first.
        let raw = #"[{"stash":"1111111111111111111111111111111111111111","branch":"main","at":null,"paths":["a.txt"]},{"stash":"2222222222222222222222222222222222222222","branch":"feature/acme-3","at":null,"paths":["b.txt","c.txt"],"orphaned":true}]"#
        let list = try JSONDecoder().decode([LeftChanges].self, from: Data(raw.utf8))
        #expect(list.map(\.orphaned) == [false, true])
        #expect(LeftChanges.shown(list)?.branch == "main")
        #expect(LeftChanges.shown([list[1]])?.branch == "feature/acme-3")
        #expect(LeftChanges.shown([]) == nil && LeftChanges.shown(nil) == nil)
        let gone = list[1]
        #expect(TaskChangesText.orphanNotice(gone).contains("feature/acme-3"))
        #expect(TaskChangesText.discardMessage(gone).contains("feature/acme-3") && TaskChangesText.discardMessage(gone).contains("2"))
        #expect(!TaskChangesText.discard.isEmpty && !TaskChangesText.discardHelp.isEmpty && !TaskChangesText.discardTitle.isEmpty)
        // 버리기 sends drop_left_changes for exactly that entry; a refusal is said.
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        var asked: [EngineCommand] = []
        store.replySink = { command in asked.append(command); return .result(id: "d", ok: true, error: nil) }
        store.handle(.state(snapshot()))
        #expect(await store.dropLeftChanges(gone) == nil)
        #expect(asked == [.dropLeftChanges(stash: gone.stash)])
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(EngineCommand.dropLeftChanges(stash: gone.stash))) as? [String: Any]
        #expect(json?["type"] as? String == "drop_left_changes" && json?["stash"] as? String == gone.stash)
        store.replySink = { _ in throw EngineClientError.refused("stash_not_found") }
        #expect(await store.dropLeftChanges(gone)?.isEmpty == false)
    }

    @Test func theDiscardCountIsEveryFileOrNone() throws {
        // 0.6.1: the engine's fileCount (past the 50 listed); unknown — no number, never 0 or a cut 50.
        let raw = #"[{"stash":"4444444444444444444444444444444444444444","branch":"feature/acme-4","at":null,"paths":["a.txt"],"fileCount":120,"orphaned":true}]"#
        let many = try #require(try JSONDecoder().decode([LeftChanges].self, from: Data(raw.utf8)).first)
        #expect(many.fileCount == 120 && TaskChangesText.discardMessage(many).contains("120"))
        #expect(TaskChangesText.leftHelp(many).contains("119"))
        let unread = LeftChanges(stash: many.stash, branch: "feature/acme-4", orphaned: true)
        let cut = LeftChanges(stash: many.stash, branch: "feature/acme-4", paths: (1...50).map { "f\($0).txt" }, orphaned: true)
        let older = LeftChanges(stash: many.stash, branch: "feature/acme-4", paths: ["a.txt", "b.txt"], orphaned: true)
        #expect(!TaskChangesText.discardMessage(unread).contains("0") && !TaskChangesText.discardMessage(cut).contains("50"))
        #expect(TaskChangesText.discardMessage(unread) == TaskChangesText.discardMessage(cut))
        #expect(TaskChangesText.discardMessage(older).contains("2") && TaskChangesText.discardMessage(older) != TaskChangesText.discardMessage(unread))
    }

    @Test func leftOnADetachedHead() throws {
        // 0.6.1: named after a commit, not a branch — said as left at that commit, never "that branch is gone".
        let raw = #"[{"stash":"3333333333333333333333333333333333333333","branch":"a1b2c3d","at":null,"paths":["a.txt"],"orphaned":true,"detached":true}]"#
        let at = try #require(try JSONDecoder().decode([LeftChanges].self, from: Data(raw.utf8)).first)
        #expect(at.detached && at.orphaned)
        var gone = at
        gone.detached = false
        #expect(TaskChangesText.orphanNotice(at).contains("a1b2c3d") && TaskChangesText.orphanNotice(at) != TaskChangesText.orphanNotice(gone))
        #expect(TaskChangesText.discardMessage(at).contains("a1b2c3d") && TaskChangesText.discardMessage(at) != TaskChangesText.discardMessage(gone))
        #expect(TaskChangesText.restoreHelp(at).contains("a1b2c3d"))
        let back = try JSONSerialization.jsonObject(with: JSONEncoder().encode(at)) as? [String: Any]
        #expect(back?["detached"] as? Bool == true)
        #expect(LeftChanges(stash: at.stash, branch: "main").detached == false)
    }
}
