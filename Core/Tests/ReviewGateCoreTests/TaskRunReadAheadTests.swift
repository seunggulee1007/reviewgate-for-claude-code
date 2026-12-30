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

    private func read(_ found: TaskReadFound) -> TaskReadOutcome { .read(found.task, fields: found.fields, summary: found.summary) }

    @Test func oneReadPerKeyAndItsAnswer() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        #expect(ahead.atStart(a) == .read)
        do { let none = ahead.begin(nil); #expect(none == nil) }
        let tTicket = ahead.begin(a)
        let t = try #require(tTicket)
        #expect(t.key == a)
        #expect(ahead.phase(for: a) == .reading && ahead.atStart(a) == .wait)
        do { let again = ahead.begin(a); #expect(again == nil) }   // never the same key twice
        do { let kept = ahead.finish(t, read(found)); #expect(kept) }
        #expect(ahead.found(for: a) == found && ahead.atStart(a) == .skip(found))
        do { let again = ahead.begin(a); #expect(again == nil) }   // read already
        do { let kept = ahead.finish(t, .failed("late")); #expect(!kept) }   // one answer per read
        #expect(ahead.found(for: a) == found)
    }

    @Test func aStaleAnswerIsDropped() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/other"))
        var ahead = TaskReadAhead()
        let taTicket = ahead.begin(a)
        let ta = try #require(taTicket)
        ahead.sending(ta)
        let tbTicket = ahead.begin(b)
        let tb = try #require(tbTicket)   // the base project changed while a was read
        do { let kept = ahead.finish(ta, read(found)); #expect(!kept) }
        #expect(ahead.found(for: a) == nil && ahead.found(for: b) == nil)
        #expect(ahead.phase(for: a) == nil && ahead.phase(for: b) == .reading)
        #expect(ahead.atStart(a) == .read && ahead.atStart(b) == .wait)
        do { let kept = ahead.finish(tb, read(found)); #expect(kept) }
        #expect(ahead.found(for: b) == found && ahead.found(for: nil) == nil)
        // The late answer is a's own: back to a, it is shown without a second read.
        do { let again = ahead.begin(a); #expect(again == nil) }
        #expect(ahead.found(for: a) == found && ahead.found(for: b) == nil)
    }

    @Test func aKeyIsNeverReadTwice() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        // Read, another task, back: the first answer again.
        let taTicket = ahead.begin(a)
        let ta = try #require(taTicket)
        ahead.sending(ta)
        ahead.finish(ta, read(found))
        let tbTicket = ahead.begin(b)
        let tb = try #require(tbTicket)
        ahead.sending(tb)
        do { let again = ahead.begin(a); #expect(again == nil) }
        #expect(ahead.found(for: a) == found && ahead.atStart(a) == .skip(found))
        // b's read was sent and has no answer yet: back to b waits for that one, never a second read.
        do { let again = ahead.begin(b); #expect(again == nil) }
        #expect(ahead.phase(for: b) == .reading && ahead.atStart(b) == .wait)
        do { let kept = ahead.finish(tb, .failed("timeout")); #expect(kept) }
        #expect(ahead.phase(for: b) == .failed("timeout"))
        // A failed read is not read ahead again either: Start reads it.
        _ = ahead.begin(a)
        do { let again = ahead.begin(b); #expect(again == nil) }
        #expect(ahead.atStart(b) == .read)
    }

    @Test func aReadStoppedAfterItWasSentCanBeSentAgain() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        let taTicket = ahead.begin(a)
        let ta = try #require(taTicket)
        ahead.sending(ta)
        _ = ahead.begin(b)
        ahead.cancel(ta)   // its answer was the cancellation, not the task's
        do { let again = ahead.begin(a); #expect(again != nil) }
    }

    /// A first read of a waits for its engine, the sheet goes to b and back to a (a second read begins), then the first one
    /// wakes cancelled: it changes nothing — the second read's answer is shown and Start does not read again.
    @Test func anOlderReadOfTheKeyChangesNothing() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        let a1Ticket = ahead.begin(a)
        let a1 = try #require(a1Ticket)   // waiting for the engine, not sent yet
        _ = ahead.begin(b)                      // a1's task is cancelled
        let a2Ticket = ahead.begin(a)
        let a2 = try #require(a2Ticket)   // a1 was never sent: a2 is
        #expect(a1 != a2)
        ahead.sending(a2)
        ahead.cancel(a1)                        // a1 wakes cancelled
        #expect(ahead.phase(for: a) == .reading && ahead.atStart(a) == .wait)
        ahead.sending(a1)
        do { let kept = ahead.finish(a1, .failed("cancelled")); #expect(!kept) }
        #expect(ahead.phase(for: a) == .reading)
        do { let kept = ahead.finish(a2, read(found)); #expect(kept) }
        #expect(ahead.found(for: a) == found && ahead.atStart(a) == .skip(found))
    }

    @Test func aFailureIsQuietAndStartReadsAgain() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        let taTicket = ahead.begin(a)
        let ta = try #require(taTicket)
        do { let kept = ahead.finish(ta, .failed("this project has no MCP server named tracker")); #expect(kept) }
        #expect(ahead.phase(for: a) == .failed("this project has no MCP server named tracker"))
        #expect(ahead.atStart(a) == .read)
        do { let again = ahead.begin(a); #expect(again == nil) }   // not read ahead again: Start reads
        // An engine that cannot read tasks: failed without a reason.
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        let tbTicket = ahead.begin(b)
        let tb = try #require(tbTicket)
        ahead.finish(tb, .unsupported)
        #expect(ahead.phase(for: b) == .failed(nil) && ahead.atStart(b) == .read)
    }

    @Test func aCancelledReadIsForgotten() throws {
        let a = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/2"), base: "/work/acme"))
        let b = try #require(TaskReadKey(plan: try plan("https://tasks.example.com/task/1/3"), base: "/work/acme"))
        var ahead = TaskReadAhead()
        let taTicket = ahead.begin(a)
        let ta = try #require(taTicket)
        ahead.cancel(TaskReadTicket(key: b, number: 1))   // not a's: nothing changes
        #expect(ahead.phase(for: a) == .reading)
        ahead.cancel(ta)
        #expect(ahead.phase(for: a) == nil && ahead.atStart(a) == .read)
        let againTicket = ahead.begin(a)
        let again = try #require(againTicket)   // stopped before its answer: it can be read again
        ahead.finish(again, read(found))
        ahead.cancel(again)   // an answer kept is not forgotten
        #expect(ahead.found(for: a) == found)
    }
}
