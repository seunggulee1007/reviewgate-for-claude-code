import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82: the task start's wire in Swift — `create_branch {changes, requireFetch}`, `switch_branch {changes}`,
/// `workbench_create {requireFetch}`, `restore_left_changes {stash}`, `task_start_check` and its reply, and what
/// `state.branches` and a `result` carry about uncommitted changes.
@Suite struct TaskStartWireTests {
    private func json(_ c: EngineCommand) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(c)) as? [String: Any])
    }

    private let stash = String(repeating: "a", count: 40)

    @Test func theBranchCommands() throws {
        let leave = try json(.createBranch(name: "feature/acme/7", from: "origin/develop", fetch: true, changes: .leave, requireFetch: true))
        #expect(leave["type"] as? String == "create_branch" && leave["changes"] as? String == "leave" && leave["from"] as? String == "origin/develop")
        #expect(leave["fetch"] as? Bool == true && leave["requireFetch"] as? Bool == true)
        #expect(try json(.createBranch(name: "x", changes: .bring))["changes"] as? String == "bring")
        // Nothing new unless asked: the §61 / §75.3 command as it was.
        #expect(Set(try json(.createBranch(name: "x", from: "develop")).keys) == ["type", "name", "from"])

        let open = try json(.switchBranch(name: "feature/acme/7", changes: .leave))
        #expect(open["type"] as? String == "switch_branch" && open["name"] as? String == "feature/acme/7" && open["changes"] as? String == "leave")
        #expect(Set(try json(.switchBranch(name: "main")).keys) == ["type", "name"])

        let restore = try json(.restoreLeftChanges(stash: stash))
        #expect(restore["type"] as? String == "restore_left_changes" && restore["stash"] as? String == stash)
    }

    @Test func theWorkbenchRequiresItsFetch() throws {
        let strict = try json(.workbenchCreate(branch: "feature/acme/7", from: "origin/develop", path: "/work/acme-7",
                                               options: WorkbenchCreateOptions(fetch: true, requireFetch: true)))
        #expect(strict["requireFetch"] as? Bool == true && strict["fetch"] as? Bool == true && strict["path"] as? String == "/work/acme-7")
        #expect(try json(.workbenchCreate(branch: "b", options: WorkbenchCreateOptions(fetch: true)))["requireFetch"] == nil)
    }

    @Test func theCheckIsAskedAndAnswered() throws {
        let asked = try json(.taskStartCheck(path: "/work/acme", branch: "feature/acme/7", folder: "/work/acme-7", location: .sibling, taskId: "ACME-7"))
        #expect(asked["type"] as? String == "task_start_check" && asked["path"] as? String == "/work/acme")
        #expect(asked["branch"] as? String == "feature/acme/7" && asked["folder"] as? String == "/work/acme-7")
        #expect(asked["location"] as? String == "sibling" && asked["taskId"] as? String == "ACME-7")
        #expect(Set(try json(.taskStartCheck(path: "/work/acme")).keys) == ["type", "path"])
        #expect(EngineCommand.taskStartCheck(path: "/work/acme").type == "task_start_check")

        let raw = #"""
        {"type":"task_start_check","id":"7","path":"/work/acme","git":true,"current":"main","uncommitted":3,
         "branches":["main","develop"],"remotes":["origin/main","origin/develop"],"remoteDefault":"origin/main",
         "branch":{"name":"feature/acme/7","valid":true,"exists":true,"worktree":"/work/acme-wt/feature/acme/7"},
         "folder":{"path":"/work/acme-7","state":"taken","branch":null,"free":"/work/acme-7-ACME-7"}}
        """#
        let event = try JSONDecoder().decode(EngineEvent.self, from: Data(raw.utf8))
        guard case let .taskStartCheck(check) = event else { Issue.record("not a check: \(event)"); return }
        #expect(event.replyId == "7")
        #expect(check.path == "/work/acme" && check.git && check.current == "main" && check.uncommitted == 3)
        #expect(check.branches == ["main", "develop"] && check.remotes == ["origin/main", "origin/develop"] && check.remoteDefault == "origin/main")
        #expect(check.branch == TaskStartCheckReply.Branch(name: "feature/acme/7", valid: true, exists: true, worktree: "/work/acme-wt/feature/acme/7"))
        #expect(check.folder == TaskStartCheckReply.Folder(path: "/work/acme-7", state: .taken, branch: nil, free: "/work/acme-7-ACME-7"))
        // 0.6.1: a branch only on the remote.
        let remote = try JSONDecoder().decode(TaskStartCheckReply.Branch.self, from: Data(#"{"name":"feature/acme/9","valid":true,"exists":false,"worktree":null,"remote":"origin/feature/acme/9"}"#.utf8))
        #expect(remote == TaskStartCheckReply.Branch(name: "feature/acme/9", remote: "origin/feature/acme/9"))
        #expect(check.branch?.remote == nil)

        // Not a git repository: nothing else; a state this client does not know reads as taken (never as free).
        let plain = try JSONDecoder().decode(TaskStartCheckReply.self, from: Data(#"{"path":"/work/notes","git":false,"current":null,"uncommitted":0,"branches":[],"remotes":[],"remoteDefault":null}"#.utf8))
        #expect(!plain.git && plain.branch == nil && plain.folder == nil && plain.current == nil)
        let odd = try JSONDecoder().decode(TaskStartCheckReply.Folder.self, from: Data(#"{"path":"/x","state":"mystery","branch":null,"free":null}"#.utf8))
        #expect(odd.state == .taken)
    }

    @Test func whatTheStateAndAResultCarry() throws {
        let raw = #"""
        {"list":[],"isWorktreeDirty":true,"uncommitted":2,
         "leftChanges":[{"stash":"0123456789012345678901234567890123456789","branch":"main","at":"2026-12-07T09:00:00.000Z","paths":["a.txt","src/b.swift"]},
                        {"stash":"9876543210987654321098765432109876543210","branch":"main","at":null}]}
        """#
        let info = try JSONDecoder().decode(BranchesInfo.self, from: Data(raw.utf8))
        #expect(info.uncommitted == 2 && info.hasUncommittedChanges)
        #expect(info.leftChanges?.count == 2 && info.leftChanges?.first?.paths == ["a.txt", "src/b.swift"] && info.leftChanges?.first?.date != nil)
        #expect(info.leftChanges?.last?.at == nil && info.leftChanges?.last?.paths == [])
        // An engine before §82: no count — its switch guard says whether the tree is dirty.
        var old = try JSONDecoder().decode(BranchesInfo.self, from: Data(#"{"list":[],"isWorktreeDirty":true}"#.utf8))
        #expect(old.uncommitted == nil && old.leftChanges == nil && !old.hasUncommittedChanges)
        old.switchBlocker = .dirtyWorktree
        #expect(old.hasUncommittedChanges)
        old.uncommitted = 0
        #expect(!old.hasUncommittedChanges)

        let reply = try JSONDecoder().decode(EngineEvent.self, from: Data(#"{"type":"result","id":"3","ok":true,"changes":"left","stash":"abc"}"#.utf8))
        guard case let .result(_, ok, _, _, _, _, extras) = reply else { Issue.record("not a result"); return }
        #expect(ok && extras?.changes == "left" && extras?.stash == "abc")
    }
}
