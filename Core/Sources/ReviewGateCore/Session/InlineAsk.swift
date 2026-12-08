import Foundation
import Observation

// MARK: guide — docs/PROTOCOL.md §80 on the Mac: ask at the code. A question asked at a line, a selection, a hunk or a guide
// row of the review diff is a side thread (§21) whose anchor says `inline`; its answer streams in a card under that place.
// Here: the composer's one-click questions, the composer's state, which cards a file shows and where they go, and what the
// user folded or closed. Tested in `InlineAskTests` and (the questions) `SideQuestionsTests`.

/// §80.1: the composer's one-click questions.
public enum InlineQuestion: String, CaseIterable, Sendable, Identifiable {
    case what, why, risky, syntax

    public var id: String { rawValue }
}

public extension SideQuestionText {
    /// `OrderService.java:42`, `OrderService.java:40–52` (a selection), `OrderService.java` (a hunk, the file).
    static func inlinePlace(path: String, line: Int?, lastLine: Int? = nil) -> String {
        let file = path.split(separator: "/").last.map(String.init) ?? path
        guard let line else { return file }
        if let lastLine, lastLine != line { return "\(file):\(min(line, lastLine))–\(max(line, lastLine))" }
        return "\(file):\(line)"
    }

    /// A chip's question: its first line with the place, a blank line, what to answer, then a selection's code fenced as §77.
    /// "문법 설명해 줘" is §77's syntax question unchanged (`code`: the selection's, else the line's own text).
    static func inlineQuestion(_ question: InlineQuestion, path: String, line: Int?, lastLine: Int? = nil, code: String? = nil) -> String {
        let place = inlinePlace(path: path, line: line, lastLine: lastLine)
        let head: String
        let body: String
        switch question {
        case .what:
            head = String(localized: "What does this do? \(place)", bundle: .module)
            body = String(localized: "Explain in a few short lines what this code does and what it is for in this change. No headings.", bundle: .module)
        case .why:
            head = String(localized: "Why this change? \(place)", bundle: .module)
            body = String(localized: "Why was it changed this way? Answer from this conversation when it says so; otherwise say that it is a guess. A few short lines.", bundle: .module)
        case .risky:
            head = String(localized: "Anything risky? \(place)", bundle: .module)
            body = String(localized: "Could anything here break — a bug, lost data, security, behaviour callers rely on? Name the line for each. If nothing stands out, say so. A few short lines.", bundle: .module)
        case .syntax:
            return syntaxQuestion(path: path, line: line, code: code)
        }
        guard let fenced = fencedCode(code, path: path) else { return head + "\n\n" + body }
        return head + "\n\n" + body + "\n\n" + fenced
    }
}

/// §80.1: the composer open under a place of the review diff.
public struct InlineComposer: Equatable, Sendable {
    /// Where it asks: `SideAnchor(inlineAt:)` with the file's blob.
    public var anchor: SideAnchor
    /// A selection: its last line (the place reads 40–52) and its code (the chips' questions carry it).
    public var lastLine: Int?
    public var code: String?
    /// The line's own text, for "문법 설명해 줘" without a selection (§77 sends it).
    public var lineCode: String?
    /// Why the last question was not asked (the composer stays open with it).
    public var refusal: String?
    public var isSending = false
    /// Its field takes the keyboard once, as it opens (the user asked here). Drawn again later — the list scrolled, the
    /// terminal's drawer opened again by itself — it leaves the keyboard where it is (the terminal's, typing to Claude).
    public var takesFocus = true

    public init(anchor: SideAnchor, lastLine: Int? = nil, code: String? = nil, lineCode: String? = nil) {
        self.anchor = anchor
        self.lastLine = lastLine
        self.code = code
        self.lineCode = lineCode
    }

    /// Where it shows: the same place as the card its question makes.
    public var place: InlineCard.Place { InlineCard.place(of: anchor, stale: false) }

    /// A chip's question for this place.
    public func question(_ chip: InlineQuestion) -> String {
        let path = anchor.path ?? ""
        return SideQuestionText.inlineQuestion(chip, path: path, line: anchor.line, lastLine: lastLine,
                                               code: chip == .syntax ? (code ?? lineCode) : code)
    }
}

/// §80.2: a thread asked at the code, as a card under its place in the diff.
public struct InlineCard: Identifiable, Equatable, Sendable {
    public enum Place: Hashable, Sendable {
        /// Under this line on its side.
        case line(DiffSide, Int)
        /// Under this hunk's header (`DiffHunk.id` of the whole review).
        case hunk(Int)
        /// Under the file header.
        case file
    }

    public let thread: SideThread
    public let place: Place
    /// Asked about an earlier version of the file (its `blob` is not the file's now): folded, "이전 버전에 대한 질문이에요".
    public let stale: Bool

    public var id: String { thread.id }

    /// The anchor's place: its line, else its hunk (a stale one: the file — hunk ids belong to one diff), else the file.
    static func place(of anchor: SideAnchor?, stale: Bool) -> Place {
        if let line = anchor?.line { return .line(anchor?.side ?? .new, line) }
        if let hunk = anchor?.hunkId, !stale { return .hunk(hunk) }
        return .file
    }
}

/// §80.2: which cards a shown review file has and where they go.
public enum InlineCards {
    /// The diff on screen draws cards: the review diff's lines — not the full file, the "공백 무시" view, a binary or empty
    /// diff, the "no diff during the turn" screen or a diff still loading. Elsewhere a question asked at the file ("변경
    /// 요약") opens the side panel on its thread, or its answer would show nowhere (Electron's `cardsShown`).
    public static func areShown(diff: FileDiff?, fullFile: Bool, ignoreWhitespace: Bool, diffUnavailable: Bool) -> Bool {
        guard let diff, !fullFile, !ignoreWhitespace, !diffUnavailable else { return false }
        return !diff.isBinary && !diff.hunks.isEmpty
    }

    /// The current chat's threads asked at the code of `path` (`anchor.inline`; none of a past review, a PR or a quote),
    /// oldest first, each at its place. `blob`: the file's current `changedFiles[].blob`; `hidden`: the cards closed with ×.
    public static func cards(_ threads: [SideThread], path: String, blob: String?, hidden: Set<String> = []) -> [InlineCard] {
        threads
            .filter { thread in
                guard let anchor = thread.anchor, anchor.inline, anchor.path == path, anchor.entryId == nil, anchor.pr == nil,
                      anchor.quote == nil else { return false }
                return !hidden.contains(thread.id)
            }
            .sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt < $1.createdAt }
            .map { thread in
                let stale = blob != nil && thread.anchor?.blob != nil && thread.anchor?.blob != blob
                return InlineCard(thread: thread, place: InlineCard.place(of: thread.anchor, stale: stale), stale: stale)
            }
    }

    /// The cards by the shown item they go under; `file`: those under the file header.
    public struct Plan: Equatable, Sendable {
        public var byItem: [String: [InlineCard]] = [:]
        public var file: [InlineCard] = []

        public init() {}

        public var isEmpty: Bool { byItem.isEmpty && file.isEmpty }
    }

    /// Where each card goes among the shown `items`: under its line on its side, under its hunk's header, else under the file
    /// header — so is one whose place is not shown (folded, outside the range) or that this diff cannot name: an old-side
    /// line or a hunk outside the whole review (§34.1). `hunkByHeader`: a header line's id → its hunk id.
    public static func place(_ cards: [InlineCard], items: [DiffDisplayItem], hunkByHeader: [Int: Int], wholeReview: Bool) -> Plan {
        guard !cards.isEmpty else { return Plan() }
        let index = PlaceIndex(items: items, hunkByHeader: hunkByHeader, wholeReview: wholeReview)
        var plan = Plan()
        for card in cards {
            if let item = index.item(for: card.place) {
                plan.byItem[item, default: []].append(card)
            } else {
                plan.file.append(card)
            }
        }
        return plan
    }

    /// The shown item a place goes under; nil: the file header.
    public static func item(for place: InlineCard.Place, items: [DiffDisplayItem], hunkByHeader: [Int: Int], wholeReview: Bool) -> String? {
        PlaceIndex(items: items, hunkByHeader: hunkByHeader, wholeReview: wholeReview).item(for: place)
    }

    /// The shown lines by number on each side, and the hunk headers by hunk id.
    private struct PlaceIndex {
        var new: [Int: String] = [:]
        var old: [Int: String] = [:]
        var hunks: [Int: String] = [:]
        let wholeReview: Bool

        init(items: [DiffDisplayItem], hunkByHeader: [Int: Int], wholeReview: Bool) {
            self.wholeReview = wholeReview
            for item in items {
                switch item.kind {
                case let .line(line), let .context(line):
                    switch line.kind {
                    case .hunkHeader:
                        if let hunk = hunkByHeader[line.id], hunks[hunk] == nil { hunks[hunk] = item.id }
                    case .del:
                        if let number = line.oldNo, old[number] == nil { old[number] = item.id }
                    case .add, .context:
                        if let number = line.newNo, new[number] == nil { new[number] = item.id }
                    }
                default:
                    continue
                }
            }
        }

        func item(for place: InlineCard.Place) -> String? {
            switch place {
            case .line(.new, let number): return new[number]
            case .line(.old, let number): return wholeReview ? old[number] : nil
            case let .hunk(hunk): return wholeReview ? hunks[hunk] : nil
            case .file: return nil
            }
        }
    }
}

/// §80.2: what the user did to the cards — closed with × (for the app's run; the thread stays in the side panel) and folded
/// or unfolded with a click on the head (a stale card starts folded).
@MainActor
@Observable
public final class InlineCardMemory {
    public static let shared = InlineCardMemory()

    public private(set) var hidden: Set<String> = []
    private var folds: [String: Bool] = [:]

    public init() {}

    public func hide(_ threadId: String) { hidden.insert(threadId) }

    public func isFolded(_ card: InlineCard) -> Bool { folds[card.id] ?? card.stale }

    public func toggleFold(_ card: InlineCard) { folds[card.id] = !isFolded(card) }
}

extension SideThreadStore {
    /// "여기에 묻기": the composer under `anchor` (a selection brings its last line and code; `lineCode` is the line's text).
    public func openInlineComposer(_ anchor: SideAnchor, lastLine: Int? = nil, code: String? = nil, lineCode: String? = nil) {
        // The text a snapshot's close left on this file comes back; another place starts empty.
        inlineDraft = inlineLeftover.flatMap { $0.path == anchor.path ? $0.text : nil } ?? ""
        inlineLeftover = nil
        inlineComposer = InlineComposer(anchor: anchor, lastLine: lastLine, code: code, lineCode: lineCode)
    }

    public func closeInlineComposer() {
        inlineComposer = nil
        inlineDraft = ""
    }

    /// A snapshot moved the open composer's file to new content (a part reverted, a new turn collected): the line it names
    /// is other code now and its question would go out about an earlier version (its card folded "이전 버전에 대한
    /// 질문이에요" at once) — it closes, keeps what was typed for the next composer on that file, and counts the close
    /// (the window's toast). Unknown on either side (no blob): it stays, as `InlineCards` keeps such a card.
    func closeStaleInlineComposer(files: [ChangedFile]) {
        guard let composer = inlineComposer, let path = composer.anchor.path, let asked = composer.anchor.blob,
              let now = files.first(where: { $0.path == path })?.blob, now != asked else { return }
        let typed = inlineDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : inlineDraft
        inlineLeftover = typed.map { (path: path, text: $0) }
        inlineDraft = ""
        inlineComposer = nil
        inlineStaleCloses += 1
    }

    /// The open composer's field took the keyboard: it does not take it again until a composer opens anew.
    public func inlineComposerTookFocus() {
        guard inlineComposer?.takesFocus == true else { return }
        inlineComposer?.takesFocus = false
    }

    /// A chip of the open composer (sent at once).
    @discardableResult
    public func sendInline(_ chip: InlineQuestion) async -> Bool {
        guard let composer = inlineComposer else { return false }
        return await sendInline(question: composer.question(chip))
    }

    /// What was typed in the open composer, as typed. Asked: the composer closes (its card opens there); refused: it stays
    /// open with the reason.
    @discardableResult
    public func sendInline(question: String) async -> Bool {
        guard var composer = inlineComposer, !composer.isSending else { return false }
        composer.isSending = true
        composer.refusal = nil
        inlineComposer = composer
        let refusal = await askInline(question, anchor: composer.anchor)
        guard inlineComposer?.anchor == composer.anchor else { return refusal == nil }   // another place opened meanwhile
        if let refusal {
            composer.isSending = false
            composer.refusal = refusal
            inlineComposer = composer
            return false
        }
        inlineComposer = nil
        inlineDraft = ""
        return true
    }

    /// §77 at the code ("문법 설명", "변경 요약"): asked at once, its card opens under the place; refused, the composer opens
    /// there with the reason.
    @discardableResult
    public func askInlineNow(_ question: String, anchor: SideAnchor) async -> Bool {
        guard let refusal = await askInline(question, anchor: anchor) else { return true }
        var composer = InlineComposer(anchor: anchor)
        composer.refusal = refusal
        inlineComposer = composer
        return false
    }

    /// §77 "변경 요약" of the file `path` (its `blob` now): its card under the file header when the diff on screen draws
    /// cards (`InlineCards.areShown`); else the side panel opens on the question — the thread keeps its inline anchor, so its
    /// card shows once the diff's lines are back.
    public func askSummary(path: String, blob: String?, cardsShown: Bool) async {
        let anchor = SideAnchor(inlineAt: path, blob: blob)
        let question = SideQuestionText.summaryQuestion(path: path)
        if cardsShown {
            await askInlineNow(question, anchor: anchor)
        } else {
            askNow(anchor: anchor, question: question)
        }
    }
}
