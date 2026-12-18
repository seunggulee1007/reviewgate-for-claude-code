import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §75.2 / §75.3: the wire of the one-step task start and of finished workbenches, on JSON samples — and
/// what an engine before §75 sends (nothing of it) still decodes.
@Suite struct TaskRulesWireTests {
    private func json(_ c: EngineCommand) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(c)) as? [String: Any])
    }

    private func event(_ raw: String) throws -> EngineEvent {
        try JSONDecoder().decode(EngineEvent.self, from: Data(raw.utf8))
    }

    @Test func theCommands() throws {
        let read = try json(.taskRead(ref: "https://tasks.example.com/task/1/2", server: "tracker",
                                      fields: [TaskReadField(name: "project", hint: "the task's project code"), TaskReadField(name: "number")]))
        #expect(read["type"] as? String == "task_read" && read["ref"] as? String == "https://tasks.example.com/task/1/2" && read["server"] as? String == "tracker")
        let fields = try #require(read["fields"] as? [[String: Any]])
        #expect(fields.count == 2 && fields[0]["name"] as? String == "project" && fields[0]["hint"] as? String == "the task's project code" && fields[1]["hint"] == nil)

        let branch = try json(.createBranch(name: "feature/acme/7", from: "origin/develop", fetch: true))
        #expect(branch["type"] as? String == "create_branch" && branch["from"] as? String == "origin/develop" && branch["fetch"] as? Bool == true)
        #expect(try json(.createBranch(name: "x"))["fetch"] == nil)

        let scan = try json(.workbenchDoneScan(fetch: false))
        #expect(scan["type"] as? String == "workbench_done_scan" && scan["fetch"] as? Bool == false)
        #expect(try json(.workbenchDoneScan())["fetch"] == nil)

        let remove = try json(.workbenchRemove(path: "/work/acme-wt/f", force: true, deleteBranch: true))
        #expect(remove["type"] as? String == "workbench_remove" && remove["deleteBranch"] as? Bool == true && remove["force"] as? Bool == true)
        #expect(try json(.workbenchRemove(path: "/w"))["deleteBranch"] == nil)
        #expect(try json(.workbenchRemove(path: "/w", head: "abc123"))["head"] as? String == "abc123")
        #expect(try json(.workbenchRemove(path: "/w", branch: "feature/a"))["branch"] as? String == "feature/a")
        #expect(try json(.workbenchRemove(path: "/w"))["head"] == nil)
    }

    @Test func theReplies() throws {
        guard case let .taskRead(r) = try event(#"{"type":"task_read","id":"4","title":"Cart total is wrong","fields":{"project":"acme","number":"7","odd":3},"summary":"Fix the total."}"#) else {
            Issue.record("not task_read"); return
        }
        #expect(r.id == "4" && r.title == "Cart total is wrong" && r.fields == ["project": "acme", "number": "7"] && r.summary == "Fix the total.")
        guard case let .taskRead(empty) = try event(#"{"type":"task_read"}"#) else { Issue.record("not task_read"); return }
        #expect(empty == TaskReadReply())

        let raw = #"""
        {"type":"workbench_done","id":"9","items":[
          {"path":"/work/acme-wt/a","branch":"feature/a","reason":"pr_merged","pr":123,"dirty":false,"unpushed":0,"locked":false,"head":"abc123"},
          {"path":"/work/acme-wt/b","branch":"feature/b","reason":"merged","dirty":true,"unpushed":2,"locked":true},
          {"path":"/work/acme-wt/c","branch":"feature/c","reason":"gone"},
          {"path":"/work/acme-wt/d","branch":"feature/d","reason":"later"},
          {"branch":"feature/e","reason":"gone"}]}
        """#
        guard case let .workbenchDone(done) = try event(raw) else { Issue.record("not workbench_done"); return }
        #expect(done.id == "9" && done.items.map(\.branch) == ["feature/a", "feature/b", "feature/c"])
        #expect(done.items[0] == WorkbenchDone(path: "/work/acme-wt/a", branch: "feature/a", reason: .prMerged, pr: 123, head: "abc123"))
        #expect(done.items[1].head == nil)
        #expect(done.items[1].dirty && done.items[1].unpushed == 2 && done.items[1].locked && done.items[1].reason == .merged)
        #expect(done.items[2].reason == .gone && !done.items[2].dirty)
    }

    @Test func resultsCarryTheirExtras() throws {
        guard case let .result(_, ok, _, _, _, _, extras) = try event(#"{"type":"result","id":"1","ok":true,"existingBranch":true}"#) else { Issue.record("no result"); return }
        #expect(ok && extras?.existingBranch == true)
        guard case let .result(_, _, _, _, _, _, nested) = try event(#"{"type":"result","id":"1","ok":true,"data":{"existingBranch":true,"branchKept":"not fully merged"}}"#) else { Issue.record("no result"); return }
        #expect(nested?.existingBranch == true && nested?.branchKept == "not fully merged")
        guard case let .result(_, _, error, code, _, _, refusal) = try event(#"{"type":"result","id":"1","ok":false,"error":"branch_in_use:/work/acme-wt/f","code":"branch_in_use","data":{"path":"/work/acme-wt/f"}}"#) else { Issue.record("no result"); return }
        #expect(error == "branch_in_use:/work/acme-wt/f" && code == "branch_in_use" && refusal?.path == "/work/acme-wt/f")
        // A plain result carries nothing extra.
        guard case let .result(_, _, _, _, _, _, none) = try event(#"{"type":"result","id":"1","ok":true}"#) else { Issue.record("no result"); return }
        #expect(none == nil)
    }

    @Test func theRemoteDefaultBranch() throws {
        let info = try JSONDecoder().decode(BranchesInfo.self, from: Data(#"{"list":[],"isWorktreeDirty":false,"remoteDefault":"origin/main"}"#.utf8))
        #expect(info.remoteDefault == "origin/main")
        let old = try JSONDecoder().decode(BranchesInfo.self, from: Data(#"{"list":[],"isWorktreeDirty":false}"#.utf8))
        #expect(old.remoteDefault == nil)
    }
}
