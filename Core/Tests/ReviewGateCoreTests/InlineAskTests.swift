import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §80 on the Mac: which threads show as cards at the code and where, and the composer against
/// fake replies (a refusal keeps it open with the reason; the side panel never moves).
@Suite @MainActor struct InlineAskTests {
    private static let path = "api/src/main/java/com/acme/OrderService.java"

    private func makeState() -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "InlineAskTests.\(UUID().uuidString)")!)
    }

    private func thread(_ id: String, _ anchor: SideAnchor?, created: String, status: SideThreadStatus = .idle) -> SideThread {
        SideThread(id: id, mainSessionId: "chat-1", anchor: anchor, createdAt: created, updatedAt: created, title: id, status: status)
    }

    private func line(_ id: Int, _ kind: DiffLineKind, old: Int? = nil, new: Int? = nil) -> DiffDisplayItem {
        let diffLine = DiffLine(id: id, kind: kind, oldNo: old, newNo: new, text: "")
        return DiffDisplayItem(id: DiffDisplayItem.key(diffLine), kind: .line(diffLine))
    }

    // MARK: Which cards

    @Test func onlyThisFilesThreadsAskedAtTheCodeOldestFirst() {
        let threads = [
            thread("newest", SideAnchor(inlineAt: Self.path, line: 44, side: .new, blob: "b2"), created: "2026-12-07T08:03:00.000Z"),
            thread("panel", SideAnchor(path: Self.path, line: 44, side: .new), created: "2026-12-07T08:00:00.000Z"),   // not inline
            thread("other", SideAnchor(inlineAt: "web/src/App.tsx", line: 3, side: .new, blob: "x"), created: "2026-12-07T08:00:00.000Z"),
            thread("past", { var a = SideAnchor(inlineAt: Self.path, line: 44, side: .new, blob: "b2"); a.entryId = "e1"; return a }(),
                   created: "2026-12-07T08:00:00.000Z"),
            thread("hunk", SideAnchor(inlineAt: Self.path, hunkId: 1, blob: "b2"), created: "2026-12-07T08:02:00.000Z"),
            thread("old", SideAnchor(inlineAt: Self.path, line: 40, side: .old, blob: "b1"), created: "2026-12-07T08:01:00.000Z"),
            thread("summary", SideAnchor(inlineAt: Self.path, blob: "b2"), created: "2026-12-07T08:01:00.000Z"),
            thread("staleHunk", SideAnchor(inlineAt: Self.path, hunkId: 0, blob: "b1"), created: "2026-12-07T08:04:00.000Z"),
            thread("hidden", SideAnchor(inlineAt: Self.path, line: 1, side: .new, blob: "b2"), created: "2026-12-07T08:05:00.000Z"),
        ]
        let cards = InlineCards.cards(threads, path: Self.path, blob: "b2", hidden: ["hidden"])
        #expect(cards.map(\.id) == ["old", "summary", "hunk", "newest", "staleHunk"])
        #expect(cards.map(\.place) == [.line(.old, 40), .file, .hunk(1), .line(.new, 44), .file])   // a stale hunk: the file header
        #expect(cards.map(\.stale) == [true, false, false, false, true])
        // An engine before `blob`: nothing is stale.
        #expect(InlineCards.cards(threads, path: Self.path, blob: nil).allSatisfy { !$0.stale })
    }

    // MARK: Where

    @Test func underTheLineOnItsSideElseTheHunkHeaderElseTheFileHeader() {
        let items = [line(0, .hunkHeader), line(1, .del, old: 40), line(2, .add, new: 40), line(3, .context, old: 41, new: 41),
                     line(4, .hunkHeader), line(5, .add, new: 60)]
        let headers = [0: 0, 4: 1]
        let made = [
            InlineCard(thread: thread("a", nil, created: "1"), place: .line(.new, 40), stale: false),
            InlineCard(thread: thread("b", nil, created: "2"), place: .line(.old, 40), stale: false),
            InlineCard(thread: thread("c", nil, created: "3"), place: .hunk(1), stale: false),
            InlineCard(thread: thread("d", nil, created: "4"), place: .line(.new, 99), stale: false),   // not shown
            InlineCard(thread: thread("e", nil, created: "5"), place: .file, stale: false),
            InlineCard(thread: thread("f", nil, created: "6"), place: .line(.new, 40), stale: true),
        ]
        let whole = InlineCards.place(made, items: items, hunkByHeader: headers, wholeReview: true)
        #expect(whole.byItem.mapValues { $0.map(\.id) } == ["L2": ["a", "f"], "L1": ["b"], "L4": ["c"]])
        #expect(whole.file.map(\.id) == ["d", "e"])
        // Outside the whole review an old-side line or a hunk id names nothing here: the file header.
        let range = InlineCards.place(made, items: items, hunkByHeader: headers, wholeReview: false)
        #expect(range.byItem.mapValues { $0.map(\.id) } == ["L2": ["a", "f"]])
        #expect(range.file.map(\.id) == ["b", "c", "d", "e"])
        #expect(InlineCards.item(for: .line(.new, 41), items: items, hunkByHeader: headers, wholeReview: false) == "L3")
        #expect(InlineCards.place([], items: items, hunkByHeader: headers, wholeReview: true).isEmpty)
    }

    @Test func theComposerTakesTheKeyboardOnceAsItOpens() {
        let app = makeState()
        let anchor = SideAnchor(inlineAt: Self.path, line: 42, side: .new, blob: "b2")
        app.side.openInlineComposer(anchor)
        #expect(app.side.inlineComposer?.takesFocus == true)
        app.side.inlineComposerTookFocus()
        #expect(app.side.inlineComposer?.takesFocus == false)
        // Drawn again (the list scrolled, the drawer opened again by itself): the keyboard stays where it is.
        app.side.inlineComposerTookFocus()
        #expect(app.side.inlineComposer?.takesFocus == false)
        #expect(app.side.inlineComposer?.anchor == anchor)
        // Opened anew — here again or elsewhere — it takes it.
        app.side.openInlineComposer(anchor)
        #expect(app.side.inlineComposer?.takesFocus == true)
        app.side.closeInlineComposer()
        app.side.inlineComposerTookFocus()   // nothing open: nothing to do
        #expect(app.side.inlineComposer == nil)
    }

    @Test func aComposerOverAnEarlierVersionOfItsFileCloses() {
        let app = makeState()
        func file(_ path: String, blob: String?) -> ChangedFile {
            var file = ChangedFile(path: path, oldPath: nil, status: .modified, added: 1, deleted: 1, isBinary: false)
            file.blob = blob
            return file
        }
        func snapshot(_ seq: Int, _ files: [ChangedFile]) -> ReviewState {
            var state = ReviewState.empty
            state.seq = seq
            state.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
            state.changedFiles = files
            return state
        }
        let anchor = SideAnchor(inlineAt: Self.path, line: 42, side: .new, blob: "b2")
        app.side.openInlineComposer(anchor)
        app.side.inlineDraft = "why three retries?"
        // This file as it was, another one changed: it stays.
        app.handle(.state(snapshot(1, [file(Self.path, blob: "b2"), file("web/src/App.tsx", blob: "x1")])))
        app.handle(.state(snapshot(2, [file(Self.path, blob: "b2"), file("web/src/App.tsx", blob: "x2")])))
        #expect(app.side.inlineComposer?.anchor == anchor)
        // A part reverted, a new turn collected: line 42 is other code now — it closes.
        app.handle(.state(snapshot(3, [file(Self.path, blob: "b3"), file("web/src/App.tsx", blob: "x2")])))
        #expect(app.side.inlineComposer == nil)
        #expect(app.side.inlineStaleCloses == 1)   // the window says so
        // What was typed is back in the next composer on that file (another file's starts empty, and takes it away).
        app.side.openInlineComposer(SideAnchor(inlineAt: Self.path, line: 44, side: .new, blob: "b3"))
        #expect(app.side.inlineDraft == "why three retries?")
        app.side.closeInlineComposer()
        #expect(app.side.inlineDraft.isEmpty)
        app.side.openInlineComposer(SideAnchor(inlineAt: Self.path, line: 44, side: .new, blob: "b3"))
        #expect(app.side.inlineDraft.isEmpty)
        // No way to tell (the file has no blob in B, or the composer none): it stays, as such a card does.
        app.side.openInlineComposer(SideAnchor(inlineAt: Self.path, line: 42, side: .new, blob: "b3"))
        app.handle(.state(snapshot(4, [file(Self.path, blob: nil)])))
        #expect(app.side.inlineComposer != nil)
        app.side.openInlineComposer(SideAnchor(inlineAt: Self.path, line: 42, side: .new, blob: nil))
        app.handle(.state(snapshot(5, [file(Self.path, blob: "b4")])))
        #expect(app.side.inlineComposer != nil)
    }

    @Test func cardsShowOnlyOnTheReviewDiffsLines() {
        let lines = [DiffLine(id: 0, kind: .hunkHeader, oldNo: nil, newNo: nil, text: "@@ -1 +1 @@"),
                     DiffLine(id: 1, kind: .add, oldNo: nil, newNo: 1, text: "stock.restore(order);")]
        let diff = FileDiff(oldPath: Self.path, newPath: Self.path, isBinary: false, hunks: [DiffHunk(id: 0, header: "@@ -1 +1 @@", lines: lines)])
        func shown(_ diff: FileDiff?, full: Bool = false, ws: Bool = false, unavailable: Bool = false) -> Bool {
            InlineCards.areShown(diff: diff, fullFile: full, ignoreWhitespace: ws, diffUnavailable: unavailable)
        }
        #expect(shown(diff))
        #expect(!shown(diff, full: true))   // the full file
        #expect(!shown(diff, ws: true))   // "공백 무시"
        #expect(!shown(diff, unavailable: true))   // no diff during the turn
        #expect(!shown(nil))   // still loading
        #expect(!shown(FileDiff(oldPath: Self.path, newPath: Self.path, isBinary: true, hunks: [])))
        #expect(!shown(FileDiff(oldPath: Self.path, newPath: Self.path, isBinary: false, hunks: [])))   // a rename, a mode change
    }

    @Test func aSummaryWhereTheDiffDrawsNoCardsOpensTheSidePanel() async {
        let app = makeState()
        let anchor = SideAnchor(inlineAt: Self.path, blob: "b2")
        let question = SideQuestionText.summaryQuestion(path: Self.path)
        var commands: [EngineCommand] = []
        app.replySink = { command in
            commands.append(command)
            return .sideThread(id: "r", thread: self.thread("t\(commands.count)", anchor, created: "\(commands.count)", status: .running))
        }
        // The diff's lines: the card under the file header, the side panel stays where it was.
        await app.side.askSummary(path: Self.path, blob: "b2", cardsShown: true)
        #expect(commands == [.sideAsk(threadId: nil, anchor: anchor, question: question)])
        #expect(app.side.presentTick == 0)
        // The full file, the -w view, a binary…: the side panel opens on it; the thread keeps its inline anchor (a card later).
        await app.side.askSummary(path: Self.path, blob: "b2", cardsShown: false)
        #expect(app.side.presentTick == 1)
        for _ in 0..<200 where commands.count < 2 { await Task.yield() }
        #expect(commands.last == .sideAsk(threadId: nil, anchor: anchor, question: question))
        #expect(app.side.thread("t2")?.anchor?.inline == true)
    }

    @Test func aClosedCardStaysClosedAndAStaleOneStartsFolded() {
        let memory = InlineCardMemory()
        let fresh = InlineCard(thread: thread("t1", nil, created: "1"), place: .file, stale: false)
        let stale = InlineCard(thread: thread("t2", nil, created: "1"), place: .file, stale: true)
        #expect(!memory.isFolded(fresh) && memory.isFolded(stale))
        memory.toggleFold(fresh)
        memory.toggleFold(stale)
        #expect(memory.isFolded(fresh) && !memory.isFolded(stale))
        memory.hide("t1")
        #expect(memory.hidden == ["t1"])
    }

    // MARK: The composer

    @Test func aChipAsksAtOnceAndTheCardTakesThePlaceAndTheSidePanelStays() async {
        let app = makeState()
        var commands: [EngineCommand] = []
        let anchor = SideAnchor(inlineAt: Self.path, line: 42, side: .new, blob: "b2")
        app.replySink = { command in
            commands.append(command)
            return .sideThread(id: "r", thread: self.thread("t1", anchor, created: "1", status: .running))
        }
        app.side.selectedThreadId = "panel-thread"
        app.side.openInlineComposer(anchor, lineCode: "stock.restore(order);")
        #expect(app.side.inlineComposer?.place == .line(.new, 42))
        #expect(await app.side.sendInline(.what))
        #expect(app.side.inlineComposer == nil)
        #expect(commands == [.sideAsk(threadId: nil, anchor: anchor, question: SideQuestionText.inlineQuestion(.what, path: Self.path, line: 42))])
        #expect(app.side.thread("t1")?.anchor?.inline == true)
        #expect(app.side.live["t1"] != nil)   // its answer streams into the card
        #expect(app.side.selectedThreadId == "panel-thread")   // the side panel neither opens nor changes
        #expect(app.side.presentTick == 0)
        // "이어서 묻기" on the card: a follow-up of that thread.
        #expect(await app.side.askInline("더 짧게", threadId: "t1") == nil)
        #expect(commands.last == .sideAsk(threadId: "t1", anchor: nil, question: "더 짧게"))
    }

    @Test func aRefusalStaysInTheOpenComposer() async {
        let app = makeState()
        let anchor = SideAnchor(inlineAt: Self.path, hunkId: 0, blob: "b2")
        app.replySink = { _ in throw EngineClientError.refused("side_limit", code: "side_limit") }
        app.side.openInlineComposer(anchor)
        #expect(await app.side.sendInline(question: "여기 왜 바꿨어?") == false)
        #expect(app.side.inlineComposer?.anchor == anchor)
        #expect(app.side.inlineComposer?.refusal?.isEmpty == false)
        #expect(app.side.inlineComposer?.isSending == false)
        #expect(await app.side.sendInline(question: "   ") == false)   // nothing typed: says so, stays open
        #expect(app.side.inlineComposer?.refusal?.isEmpty == false)
        // §77 at the code ("변경 요약") refused: the composer opens at the file with the reason.
        app.side.closeInlineComposer()
        let file = SideAnchor(inlineAt: Self.path, blob: "b2")
        #expect(await app.side.askInlineNow(SideQuestionText.summaryQuestion(path: Self.path), anchor: file) == false)
        #expect(app.side.inlineComposer?.anchor == file)
        #expect(app.side.inlineComposer?.place == .file)
        #expect(app.side.inlineComposer?.refusal?.isEmpty == false)
    }
}
