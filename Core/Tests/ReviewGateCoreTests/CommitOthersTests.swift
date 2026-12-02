import Foundation
import Testing
@testable import ReviewGateCore

/// MARK: git-sync — docs/PROTOCOL.md §68.5 on the Mac: `commit_others` / `commit.extraPaths` on the wire,
/// `state.commit.otherChanges`, the commit sheet's second group (none ticked, untracked on request) and the sheet opening
/// for files outside the review alone.
@Suite @MainActor struct CommitOthersTests {
    private func json(_ command: EngineCommand) throws -> [String: Any] {
        let data = try NDJSON.encodeLine(EngineCommandEnvelope(id: nil, command: command))
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func makeStore() -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "CommitOthersTests.\(UUID().uuidString)")!)
    }

    @Test func theCommandsAndRepliesOnTheWire() throws {
        #expect(try json(.commitOthers())["type"] as? String == "commit_others")
        #expect(try json(.commitOthers())["paths"] == nil)
        #expect(try json(.commitOthers(paths: ["a.txt"]))["paths"] as? [String] == ["a.txt"])
        let commit = try json(.commitWithOthers(message: "both", paths: [], extraPaths: ["notes.md"], push: nil))
        #expect(commit["type"] as? String == "commit")
        #expect(commit["paths"] as? [String] == [])   // no review file ticked: not "every accepted file"
        #expect(commit["extraPaths"] as? [String] == ["notes.md"])
        #expect(commit["push"] == nil)

        guard case let .commitOthers(reply) = try NDJSON.decode(EngineEvent.self, from: #"""
        {"type":"commit_others","id":"o1","truncated":false,"files":[
          {"path":"new-name.txt","oldPath":"old-name.txt","status":"R","untracked":false},
          {"path":".omc/state.json","oldPath":null,"status":"?","untracked":true,"hidden":true},
          {"status":"M"}]}
        """#) else { Issue.record("not commitOthers"); return }
        #expect(reply.id == "o1" && !reply.truncated)
        #expect(reply.files == [OtherChange(path: "new-name.txt", oldPath: "old-name.txt", status: "R"),
                                OtherChange(path: ".omc/state.json", status: "?", untracked: true, hidden: true)])

        let state = try NDJSON.decode(CommitState.self, from: #"{"canCommit":false,"acceptedPaths":[],"suggestedMessage":"","otherChanges":{"tracked":2,"untracked":"x"}}"#)
        #expect(state.otherChanges == OtherChangeCounts(tracked: 2, untracked: 0))
        #expect(try NDJSON.decode(CommitState.self, from: #"{"canCommit":false}"#).otherChanges == nil)   // an older engine
    }

    @Test func theSecondGroupStartsUntickedAndHidesUntrackedUntilAsked() {
        let files = [OtherChange(path: "README.md"), OtherChange(path: "notes.md", status: "?", untracked: true)]
        #expect(CommitOthersRules.visible(files, showUntracked: false).map(\.path) == ["README.md"])
        #expect(CommitOthersRules.visible(files, showUntracked: true).map(\.path) == ["README.md", "notes.md"])
        // A ticked untracked file that is hidden again is not committed.
        #expect(CommitOthersRules.extraPaths(ticked: ["notes.md", "README.md"], files: files, showUntracked: false) == ["README.md"])
        #expect(CommitOthersRules.extraPaths(ticked: [], files: files, showUntracked: true).isEmpty)
        #expect(!CommitOthersRules.canCommit(reviewTicked: 0, extras: 0))
        #expect(CommitOthersRules.canCommit(reviewTicked: 0, extras: 1))
    }

    @Test func aSheetOfOnlyOtherChangesIsNotAboutAcceptedFiles() {
        #expect(CommitOthersRules.othersOnly(reviewListed: 0, others: 2, truncated: false))
        #expect(CommitOthersRules.othersOnly(reviewListed: 0, others: 0, truncated: true))   // over 500, none listed
        #expect(!CommitOthersRules.othersOnly(reviewListed: 1, others: 2, truncated: false))   // the review's files lead
        #expect(!CommitOthersRules.othersOnly(reviewListed: 0, others: 0, truncated: false))   // nothing at all: as before
    }

    @Test func aCommitOfOnlyOtherChangesSuggestsTheirMessage() throws {
        let reply = try NDJSON.decode(CommitOthersReply.self, from: #"{"files":[{"path":"README.md","oldPath":null,"status":"M","untracked":false}],"truncated":false,"suggestedMessage":"Update README.md"}"#)
        #expect(reply.suggestedMessage == "Update README.md")
        #expect(try NDJSON.decode(CommitOthersReply.self, from: #"{"files":[],"truncated":false}"#).suggestedMessage == nil)   // an older engine
        let review = "Apply accepted changes"
        #expect(CommitOthersRules.message(current: review, reviewSuggestion: review, othersSuggestion: "Update README.md", othersOnly: true) == "Update README.md")
        #expect(CommitOthersRules.message(current: "", reviewSuggestion: review, othersSuggestion: "Update 2 files", othersOnly: true) == "Update 2 files")
        // A typed draft, a review file listed, an older engine: the message stays.
        #expect(CommitOthersRules.message(current: "fix: typo", reviewSuggestion: review, othersSuggestion: "Update README.md", othersOnly: true) == nil)
        #expect(CommitOthersRules.message(current: review, reviewSuggestion: review, othersSuggestion: "Update README.md", othersOnly: false) == nil)
        #expect(CommitOthersRules.message(current: review, reviewSuggestion: review, othersSuggestion: nil, othersOnly: true) == nil)
    }

    @Test func theSheetOpensForFilesOutsideTheReviewAlone() {
        let store = makeStore()
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/Users/dev/acme", root: "/Users/dev/acme", name: "acme", branch: "main", remoteURL: nil)
        store.handle(.state(s))
        #expect(!store.canOpenCommitSheet)
        #expect(store.commitSheetBlocker == "No files to commit")   // sweep 1.10: the greyed "Commit…" says why
        s.seq = 2
        s.commit = CommitState(otherChanges: OtherChangeCounts(tracked: 1, untracked: 0))
        store.handle(.state(s))
        #expect(store.otherChangeCounts?.total == 1)
        #expect(store.canOpenCommitSheet)
        #expect(store.commitSheetBlocker == nil)
        #expect(EngineMessages.refusal(error: "invalid_extra:b.txt") == "b.txt is no longer a change outside the review — reopen the commit sheet")
    }

    /// Sweep2 b.7: after Accept all & Continue the accepted files left the list (a fresh A) but the engine keeps them in
    /// `commit.acceptedPaths` — the sheet opens on them, ticked, as accepted files ("Commit (2)…"), not as other changes.
    @Test func acceptedFilesOfAnEndedRoundStayTheSheetsAcceptedFiles() {
        let store = makeStore()
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/Users/dev/acme", root: "/Users/dev/acme", name: "acme", branch: "main", remoteURL: nil)
        s.commit = CommitState(canCommit: true, acceptedPaths: ["src/cart.ts", "test/cart.test.ts"])
        store.handle(.state(s))
        #expect(store.changedFiles.isEmpty)
        #expect(store.acceptedPaths == ["src/cart.ts", "test/cart.test.ts"])
        #expect(store.committablePaths == ["src/cart.ts", "test/cart.test.ts"])
        #expect(CommitAcceptRules.listed(committable: store.committablePaths, files: store.changedFiles) == ["src/cart.ts", "test/cart.test.ts"])
        #expect(store.canOpenCommitSheet)
    }

    @Test func theMessageFollowsTheTickedFilesUntilTyped() {
        #expect(CommitOthersRules.followingTicks(current: "Update 2 files", lastSuggestion: "Update 2 files", newSuggestion: "Update a.txt") == "Update a.txt")
        #expect(CommitOthersRules.followingTicks(current: "my words", lastSuggestion: "Update 2 files", newSuggestion: "Update a.txt") == nil)
        #expect(CommitOthersRules.followingTicks(current: "Update a.txt", lastSuggestion: "Update a.txt", newSuggestion: "Update a.txt") == nil)
        #expect(CommitOthersRules.followingTicks(current: "x", lastSuggestion: nil, newSuggestion: "Update a.txt") == nil)
    }

    @Test func theSheetAsksForTheOtherChanges() async {
        let store = makeStore()
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/Users/dev/acme", root: "/Users/dev/acme", name: "acme", branch: "main", remoteURL: nil)
        store.handle(.state(s))
        var sent: [EngineCommand] = []
        store.replySink = { command in
            sent.append(command)
            return .commitOthers(CommitOthersReply(files: [OtherChange(path: "README.md")]))
        }
        let others = await store.loadOtherChanges()
        #expect(others?.files.map(\.path) == ["README.md"])
        #expect(sent == [.commitOthers()])
    }
}
