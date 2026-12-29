import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §75.4: the task read as soon as its rule matches — what a read is for, which answer still counts and
/// what Start does with it.
@Suite struct TaskRunReadAheadTests {
    private let tracker = TaskRule(id: "t", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: .mcp,
                                   mcpServer: "tracker", base: "develop", branch: "feature/{project}/{number}")
    private let plain = TaskRule(id: "p", name: "Plain", match: "{project}-{number}", read: .none, branch: "feature/{project}/{number}")

    private func plan(_ input: String, _ rules: [TaskRule]? = nil) throws -> TaskStartPlan {
        try #require(TaskStartPlan.make(input: input, rules: rules ?? [tracker, plain], settings: .default))
    }

    private let found = TaskReadFound(task: FetchedTask(id: "2", title: "Cart total", url: "https://tasks.example.com/task/1/2"),
                                      fields: ["project": "acme", "number": "102"], summary: "Fix the cart total.")

    @Test func theKey() throws {
        let link = try plan("https://tasks.example.com/task/1/2")
        let key = try #require(TaskReadKey(plan: link, base: "/work/acme"))
        #expect(key.reference == "https://tasks.example.com/task/1/2" && key.base == "/work/acme")
        #expect(key.read == .mcp(server: "tracker", fields: [TaskReadField(name: "project"), TaskReadField(name: "number")]))
        // Another task, another base project, another server or other values asked: another key.
        #expect(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme") != key)
        #expect(TaskReadKey(plan: link, base: "/work/other") != key)
        var other = tracker
        other.mcpServer = "tracker2"
        #expect(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2", [other]), base: "/work/acme") != key)
        other = tracker
        other.branch = "feature/{project}"
        #expect(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2", [other]), base: "/work/acme") != key)
        // The values the user types do not change what is read.
        var edited = link
        edited.editedBranch = "mine"
        edited.editedFolder = "/work/mine"
        #expect(TaskReadKey(plan: edited, base: "/work/acme") == key)
        // Nothing to read ahead: no plan, a rule that reads nothing, no base project yet (cloned first).
        #expect(TaskReadKey(plan: nil, base: "/work/acme") == nil)
        #expect(TaskReadKey(plan: try plan("ACME-7"), base: "/work/acme") == nil)
        #expect(TaskReadKey(plan: link, base: nil) == nil)
        #expect(TaskReadKey(plan: link, base: "") == nil)
        // A GitHub issue (the fallback's `task_fetch`) is read ahead too.
        let issue = try #require(TaskStartPlan.make(input: "https://github.com/acme/widgets/issues/42", rules: [], settings: .default))
        #expect(TaskReadKey(plan: issue, base: "/work/acme")?.read == .github(ref: "https://github.com/acme/widgets/issues/42"))
    }

    @Test func oneReadPerKeyAndItsAnswer() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        #expect(ahead.atStart(a) == .read)
        do { let sent = ahead.begin(nil); #expect(!sent) }
        do { let sent = ahead.begin(a); #expect(sent) }
        #expect(ahead.phase(for: a) == .reading && ahead.atStart(a) == .wait)
        do { let sent = ahead.begin(a); #expect(!sent) }   // never the same key twice
        do { let sent = ahead.finish(a, .read(found.task, fields: found.fields, summary: found.summary)); #expect(sent) }
        #expect(ahead.found(for: a) == found && ahead.atStart(a) == .skip(found))
        do { let sent = ahead.begin(a); #expect(!sent) }   // read already
        do { let sent = ahead.finish(a, .failed("late")); #expect(!sent) }   // one answer per read
        #expect(ahead.found(for: a) == found)
    }

    @Test func aStaleAnswerIsDropped() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/other"))
        var ahead = TaskReadAhead()
        do { let sent = ahead.begin(a); #expect(sent) }
        do { let sent = ahead.begin(b); #expect(sent) }   // the base project changed while a was read
        do { let sent = ahead.finish(a, .read(found.task, fields: found.fields, summary: found.summary)); #expect(!sent) }
        #expect(ahead.found(for: a) == nil && ahead.found(for: b) == nil)
        #expect(ahead.phase(for: a) == nil && ahead.phase(for: b) == .reading)
        #expect(ahead.atStart(a) == .read && ahead.atStart(b) == .wait)
        do { let sent = ahead.finish(b, .read(found.task, fields: found.fields, summary: found.summary)); #expect(sent) }
        #expect(ahead.found(for: b) == found && ahead.found(for: nil) == nil)
        // The late answer is a's own: back to a, it is shown without a second read.
        do { let sent = ahead.begin(a); #expect(!sent) }
        #expect(ahead.found(for: a) == found && ahead.found(for: b) == nil)
    }

    @Test func aKeyIsNeverReadTwice() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        // Read, another task, back: the first answer again.
        _ = ahead.begin(a)
        ahead.sending(a)
        ahead.finish(a, .read(found.task, fields: found.fields, summary: found.summary))
        do { let sent = ahead.begin(b); #expect(sent) }
        ahead.sending(b)
        do { let sent = ahead.begin(a); #expect(!sent) }
        #expect(ahead.found(for: a) == found && ahead.atStart(a) == .skip(found))
        // b's read was sent and has no answer yet: back to b waits for that one, never a second read.
        do { let sent = ahead.begin(b); #expect(!sent) }
        #expect(ahead.phase(for: b) == .reading && ahead.atStart(b) == .wait)
        do { let kept = ahead.finish(b, .failed("timeout")); #expect(kept) }
        #expect(ahead.phase(for: b) == .failed("timeout"))
        // A failed read is not read ahead again either: Start reads it.
        _ = ahead.begin(a)
        do { let sent = ahead.begin(b); #expect(!sent) }
        #expect(ahead.atStart(b) == .read)
    }

    @Test func aReadStoppedAfterItWasSentCanBeSentAgain() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        _ = ahead.begin(a)
        ahead.sending(a)
        _ = ahead.begin(b)
        ahead.cancel(a)   // its answer was the cancellation, not the task's
        do { let sent = ahead.begin(a); #expect(sent) }
    }

    @Test func aFailureIsQuietAndStartReadsAgain() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        _ = ahead.begin(a)
        do { let sent = ahead.finish(a, .failed("this project has no MCP server named tracker")); #expect(sent) }
        #expect(ahead.phase(for: a) == .failed("this project has no MCP server named tracker"))
        #expect(ahead.atStart(a) == .read)
        do { let sent = ahead.begin(a); #expect(!sent) }   // not read ahead again: Start reads
        // An engine that cannot read tasks: failed without a reason.
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        _ = ahead.begin(b)
        ahead.finish(b, .unsupported)
        #expect(ahead.phase(for: b) == .failed(nil) && ahead.atStart(b) == .read)
    }

    @Test func aCancelledReadIsForgotten() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        _ = ahead.begin(a)
        ahead.cancel(b)   // not the current one: nothing changes
        #expect(ahead.phase(for: a) == .reading)
        ahead.cancel(a)
        #expect(ahead.phase(for: a) == nil && ahead.atStart(a) == .read)
        do { let sent = ahead.begin(a); #expect(sent) }   // stopped before its answer: it can be read again
        ahead.finish(a, .read(found.task, fields: found.fields, summary: found.summary))
        ahead.cancel(a)   // an answer kept is not forgotten
        #expect(ahead.found(for: a) == found)
    }
}
