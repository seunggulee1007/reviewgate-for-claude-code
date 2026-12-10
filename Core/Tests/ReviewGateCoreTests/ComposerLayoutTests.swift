import Foundation
import Testing
@testable import ReviewGateCore

/// r1-composer M11 (docs/PROTOCOL.md §49.2): Send stays in the window at the user's 1000 × 637 — the composer's secondary
/// controls fold before the send button is pushed out, the split keeps the chat 380 pt wide, and "Request changes (N)"
/// shows only with notes to send.
@Suite @MainActor struct ComposerLayoutTests {
    @Test func theSecondaryControlsFoldBeforeTheSendButtonIsPushedOut() {
        // The report: a 311 pt chat (287 pt for the row) with Accept 2 & Send, the model and the mode (~260 pt) and Send.
        #expect(ComposerBarFit.compact(rowWidth: 287, secondary: 260, trailing: 70))
        // While Claude works Stop sits there too.
        #expect(ComposerBarFit.compact(rowWidth: 356, secondary: 260, trailing: 70 + 64))
        // The chat beside a closed diff pane has room for all of it.
        #expect(!ComposerBarFit.compact(rowWidth: 952, secondary: 380, trailing: 70 + 64))
        // At the edge: the hint keeps its 60 pt.
        let edge = 260.0 + 70 + ComposerBarFit.minStatus + 3 * ComposerBarFit.spacing
        #expect(!ComposerBarFit.compact(rowWidth: edge, secondary: 260, trailing: 70))
        #expect(ComposerBarFit.compact(rowWidth: edge - 1, secondary: 260, trailing: 70))
        // Not measured yet: drawn as it is.
        #expect(!ComposerBarFit.compact(rowWidth: 0, secondary: 260, trailing: 70))
        #expect(!ComposerBarFit.compact(rowWidth: 287, secondary: 0, trailing: 70))
    }

    @Test func theChatKeepsItsMinimumBesideTheDiffInALaptopWindow() {
        // 1000 pt window, 300 pt sidebar: 677 pt for the diff and the chat. The chat keeps 380, the diff gets the rest.
        let diff = PaneSplit.leadingWidth(338, total: 677, minLeading: 420, minTrailing: 380, leadingFloor: 240)
        #expect(diff == 297 && 677 - diff == 380)
        // Without a floor (or below it) the two share the room in proportion, as before.
        #expect(PaneSplit.leadingWidth(338, total: 677, minLeading: 420, minTrailing: 360) == 365)
        #expect(PaneSplit.leadingWidth(278, total: 557, minLeading: 420, minTrailing: 380, leadingFloor: 240) == 292)
        // A wide window: the divider where the user put it, within the minimums.
        #expect(PaneSplit.leadingWidth(558, total: 1117, minLeading: 420, minTrailing: 380, leadingFloor: 240) == 558)
        #expect(PaneSplit.leadingWidth(900, total: 1117, minLeading: 420, minTrailing: 380, leadingFloor: 240) == 737)
        #expect(PaneSplit.leadingWidth(100, total: 1117, minLeading: 420, minTrailing: 380, leadingFloor: 240) == 420)
    }

    /// §57.5: the review panel moves the file list away exactly when beside it the panel would be a drawer — real numbers of
    /// the terminal tour: 8 pt cells (80 columns = 640 pt), a 301 pt sidebar, the edge tab's 23 pt.
    @Test func theReviewPanelHidesTheSidebarOnlyWhenItWouldBeADrawer() {
        func hides(_ area: Double, hidden: Bool = false) -> Bool {
            PaneSplit.reviewHidesSidebar(area: area, sidebar: 301, sidebarHidden: hidden, minTerminal: 640, reviewFloor: 360)
        }
        func layout(_ total: Double) -> TerminalReviewLayout {
            PaneSplit.terminalReviewLayout(total: total, minTerminal: 640, reviewFloor: 360)
        }
        // 1000 × 637: 676 pt beside the sidebar — hidden; 977 pt then is still a drawer, a wider one (360 → 440 pt).
        #expect(hides(676) && hides(977, hidden: true))
        #expect(layout(977) == .overlay)
        #expect(PaneSplit.reviewDrawerWidth(total: 676, reviewFloor: 360) == 360)
        #expect(PaneSplit.reviewDrawerWidth(total: 977, reviewFloor: 360) == 440)
        // Sweep 2 m.1: the terminal moves right of the open drawer (537 pt of 977 beside a 440 pt drawer; 316 of 676).
        func inset(_ total: Double, _ layout: TerminalReviewLayout = .overlay, open: Bool = true) -> Double {
            PaneSplit.terminalDrawerInset(total: total, layout: layout, open: open, reviewFloor: 360)
        }
        #expect(inset(977) == 440 && inset(676) == 360)
        #expect(inset(977, open: false) == 0 && inset(1257, .sideBySide) == 0)
        #expect(inset(480) == 360 && inset(479) == 0 && inset(300) == 0)   // under 120 pt left: the drawer lies over it
        // 1280 × 800: 956 pt beside the sidebar — hidden, and 1257 pt fits side by side.
        #expect(hides(956) && hides(1257, hidden: true) && layout(1257) == .sideBySide)
        // 1440 × 900: 1116 pt beside the sidebar fits — the sidebar stays (and comes back once the window is that wide).
        #expect(!hides(1116))
        #expect(!hides(1417, hidden: true))
        #expect(hides(1300, hidden: true))   // 999 pt beside the sidebar: still a drawer there
        #expect(!hides(1301, hidden: true))
    }

    /// §57.5: the area's width the window body reads moves in whole points, and only once it moved one — a half-point
    /// wobble (a 314.5 pt sidebar on a 2× screen) leaves it as it is, so the body (the split view, its inspector) is not
    /// rebuilt for it.
    @Test func theAreaWidthIgnoresHalfPointWobbles() {
        #expect(PaneSplit.settledWidth(1880.3, kept: 0) == 1880)   // the first measure
        #expect(PaneSplit.settledWidth(1880.5, kept: 1880) == 1880)
        #expect(PaneSplit.settledWidth(1879.5, kept: 1880) == 1880)
        #expect(PaneSplit.settledWidth(1880.99, kept: 1880) == 1880)
        // A wobble around x.5 (where rounding alone would flip between two values) stays put either way.
        for measured in [999.4, 999.6, 999.4, 999.6] { #expect(PaneSplit.settledWidth(measured, kept: 1000) == 1000) }
        for measured in [999.4, 999.6, 999.4, 999.6] { #expect(PaneSplit.settledWidth(measured, kept: 999) == 999) }
        // A real move: the new width, whole.
        #expect(PaneSplit.settledWidth(1881, kept: 1880) == 1881)
        #expect(PaneSplit.settledWidth(1565.5, kept: 1880) == 1566)
        #expect(PaneSplit.settledWidth(0, kept: 1880) == 0)
        // Settled twice, the same value: no second write.
        let once = PaneSplit.settledWidth(1565.5, kept: 1880)
        #expect(PaneSplit.settledWidth(1565.5, kept: once) == once)
    }

    /// §57.5: the strip says where the review is in the first three terminal chats, or until closed; the third keeps it.
    @Test func theReviewedHintShowsTheFirstFewTimes() {
        #expect(TerminalReviewedHint.shows(count: 0, dismissed: false, countedHere: false))
        #expect(TerminalReviewedHint.counts(count: 0, dismissed: false, countedHere: false))
        #expect(!TerminalReviewedHint.counts(count: 1, dismissed: false, countedHere: true))   // once per chat
        #expect(TerminalReviewedHint.shows(count: 3, dismissed: false, countedHere: true))    // the third stays while shown
        #expect(!TerminalReviewedHint.shows(count: 3, dismissed: false, countedHere: false))  // a fourth chat: the shield only
        #expect(!TerminalReviewedHint.counts(count: 3, dismissed: false, countedHere: false))
        #expect(!TerminalReviewedHint.shows(count: 1, dismissed: true, countedHere: true))    // closed: never again
        #expect(!TerminalReviewedHint.counts(count: 0, dismissed: true, countedHere: false))
    }

    /// terminal-chat (§57.5): a terminal chat's terminal never goes below 80 columns (627 pt). Side by side (the review
    /// panel next to the file list, the terminal on its right) only where 80
    /// columns and the review's 360 pt fit (987 pt); there the divider moves between the two; below it the review is a drawer
    /// over the terminal — 45 % of the area, at least 360 pt, a strip of the terminal left — and the terminal keeps its width.
    @Test func theTerminalNeverGoesBelowEightyColumns() {
        func width(_ want: Double, _ total: Double) -> Double {
            PaneSplit.terminalWidth(want, total: total, minTerminal: 627, reviewFloor: 360)
        }
        func layout(_ total: Double) -> TerminalReviewLayout {
            PaneSplit.terminalReviewLayout(total: total, minTerminal: 627, reviewFloor: 360)
        }
        // A wide window (1440 × 900 beside the sidebar: ~1094 pt): where the user put the divider, within both minimums.
        #expect(layout(1094) == .sideBySide)
        #expect(width(600, 1094) == 627)
        #expect(width(700, 1094) == 700)
        #expect(width(1000, 1094) == 734)
        #expect(layout(987) == .sideBySide && width(0, 987) == 627 && width(900, 987) == 627)
        // Narrower: a drawer; the laptop window (676 pt beside the sidebar), 1280 × 800 (~934 pt), no sidebar (~954 pt).
        for total in [986.9, 954, 934, 676, 400] { #expect(layout(total) == .overlay) }
        for total in stride(from: 987.0, through: 2000, by: 7) { #expect(width(0.55 * total, total) >= 627) }
        #expect(PaneSplit.reviewDrawerWidth(total: 676, reviewFloor: 360) == 360)
        #expect(PaneSplit.reviewDrawerWidth(total: 934, reviewFloor: 360) == 420)
        #expect(PaneSplit.reviewDrawerWidth(total: 450, reviewFloor: 360) == 360)   // the floor wins over the strip
        #expect(PaneSplit.reviewDrawerWidth(total: 300, reviewFloor: 360) == 300)
        #expect(width(300, 200) == 200)
        // The review panel leads (sidebar | diff | terminal): its width is what the terminal leaves, so the divider moves it
        // between the review's floor and 80 columns of terminal.
        func panel(_ want: Double, _ total: Double) -> Double {
            PaneSplit.reviewPanelWidth(want, total: total, minTerminal: 627, reviewFloor: 360)
        }
        #expect(panel(400, 1094) == 400)
        #expect(panel(100, 1094) == 360)
        #expect(panel(900, 1094) == 467)
        #expect(panel(0.45 * 1094, 1094) + width(0.55 * 1094, 1094) == 1094)
        for total in stride(from: 987.0, through: 2000, by: 7) {
            for want in [0, 0.3 * total, 0.7 * total, total] { #expect(total - panel(want, total) >= 627 && panel(want, total) >= 360) }
        }
    }

    @Test func requestChangesShowsOnlyWithNotesToSend() {
        let app = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "ComposerLayoutTests.\(UUID().uuidString)")!)
        func review(_ notes: [ReviewNote]) -> ReviewState {
            var s = ReviewState.empty
            s.seq = notes.count + 1
            s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
            s.session = SessionInfo(open: true, starting: false, sessionId: "s", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
            s.gate = GateInfo(phase: .reviewing, canSend: true, canRequestChanges: notes.contains { $0.sent == nil }, blockedReason: nil,
                              collectError: nil, pendingCount: 2, changesRequestedCount: 0, isRequestingChanges: false,
                              turnStartTree: "A", turnEndTree: "B", lastReviewSummary: nil)
            s.reviewNotes = notes
            return s
        }
        let sent = ReviewNote(id: "n1", path: "src/cart.ts", line: 3, side: .new, excerpt: "x", body: "rename",
                              sent: NoteSent(at: "2026-11-06T00:00:00Z", turn: 1))
        app.handle(.state(review([])))
        #expect(!app.showsRequestChanges)   // files pending, no note: nothing to send
        app.handle(.state(review([sent])))
        #expect(!app.showsRequestChanges)   // a note already sent is never sent again
        app.handle(.state(review([sent, ReviewNote(id: "n2", path: "src/cart.ts", line: 9, side: .new, excerpt: "y", body: "a test")])))
        #expect(app.showsRequestChanges && app.unsentNotes.count == 1)
    }

    /// Flow sweep 3.1: with an engine that takes the typed text alone, Request changes shows while files wait, is on only once
    /// something is typed (its reason says so meanwhile), and sends the text as `extra`.
    @Test func requestChangesTakesTheTypedTextAlone() {
        let app = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "ComposerLayoutTests.\(UUID().uuidString)")!)
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.session = SessionInfo(open: true, starting: false, sessionId: "s", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
        s.gate = GateInfo(phase: .reviewing, canSend: true, canRequestChanges: false, blockedReason: nil,
                          collectError: nil, pendingCount: 2, changesRequestedCount: 0, isRequestingChanges: false,
                          turnStartTree: "A", turnEndTree: "B", lastReviewSummary: nil)
        app.handle(.state(s))
        #expect(!app.showsRequestChanges)   // an older engine: notes only
        s.seq = 2
        s.gate.canRequestChangesWithText = true
        app.handle(.state(s))
        #expect(app.showsRequestChanges)
        #expect(!app.canRequestChanges(text: "  \n"))
        #expect(app.requestChangesBlocker(text: "") == "Type what to change, or add a note in the diff")
        #expect(app.canRequestChanges(text: "Use a bullet list"))
        #expect(app.requestChangesBlocker(text: "Use a bullet list") == nil)
        var sent: [EngineCommand] = []
        app.commandSink = { sent.append($0) }
        app.requestChanges(extraMessage: "   ")
        #expect(sent.isEmpty)   // nothing typed, no note: nothing goes
        app.requestChanges(extraMessage: "Use a bullet list")
        #expect(sent == [.requestChanges(extra: "Use a bullet list", noteIds: nil)])
    }
}
