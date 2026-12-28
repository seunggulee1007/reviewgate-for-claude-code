import SwiftUI
import ReviewGateCore

// MARK: wave7 w7-state — §45.2: the review diff's list. Exactly one List row per plan item (`DiffDisplayItem`): a line row
// stacks its line, its notes, its AI pre-review findings and the open note composer, so the List knows its row count from
// the items alone and evaluates only the rows on screen. The list and each row compare their inputs (`Equatable`), so a
// state change that leaves the diff alone re-runs neither; the notes and findings come keyed by line, looked up per row.

/// What the rows do (closures, never compared). They act on the pane's state and the store, and captured the file and the
/// diff they were drawn with: the rows compare those instead (`DiffPlanRow.file`, `generation`).
struct DiffRowActions {
    var openComposer: (DiffLine) -> Void
    /// A click on a line (`true`: with ⇧, extending the pick).
    var clickLine: (DiffLine, Bool) -> Void
    /// A drag over the rows reached the List row at this index (`diffLinePicking`).
    var dragTo: (Int) -> Void
    /// §34.11: a drag reached the row of this line key (a split list maps its row indices to their lines).
    var pickKey: (String) -> Void
    /// The picked lines' code (`DiffLineSelection.copyText`); nil when nothing is picked.
    var copySelection: () -> String?
    /// The note being written on this line, put aside with its file (the composer opens with it; "" for none), and every
    /// change of the composer's text.
    var draftText: (DiffLine) -> String
    var draftChanged: (DiffLine, String) -> Void
    var submitNote: (DiffLine, String) -> Void
    var cancelNote: () -> Void
    var setHunk: (Int, Bool) -> Void
    var revertHunk: (Int) -> Void
    var reveal: (Int, ContextDirection) -> Void
    /// "Collapse N lines" on a gap; "Collapse All Shown Lines".
    var collapse: (Int) -> Void
    var collapseAll: () -> Void
    var toggleFoldedHunk: (Int) -> Void
    var toggleFile: () -> Void
    var toggleLarge: () -> Void
    /// MARK: guide — §81.2: a mechanical hunk (imports / whitespace only) opens or folds again.
    var toggleMechanical: (Int) -> Void
    /// MARK: guide — §80.1 "여기에 묻기" on a line: the composer under it (a pick of several lines: their first, with their code).
    var askHere: (DiffLine) -> Void = { _ in }
}

/// MARK: guide — §79.7 / §80: what the guide and the questions asked at the code add to the list (`DiffView` builds it).
struct DiffGuideLayer: Equatable {
    /// The guide's rows above each item — a block's, or its notes at their line (`GuidePlacement.rows`); none while the
    /// diff hides the guide.
    var rows: [String: [GuideRow]] = [:]
    /// A new-side line → the risks naming it (the ▲ beside it).
    var riskLines: [Int: [String]] = [:]
    /// The file is in a language the user knows: a block row shows its first risk.
    var known = false
    /// The cards by the item they go under, and those under the file header.
    var cards = InlineCards.Plan()
    /// The open composer and the item it is under (nil: under the file header).
    var composer: InlineComposer?
    var composerItem: String?
}

/// MARK: guide — what one row shows around its item: the guide's rows above it (a block's, or a block's notes on its line),
/// cards and the composer under it; the list's first row also the file header's cards and composer, above everything.
struct DiffRowGuide: Equatable {
    var rows: [GuideRow] = []
    var cards: [InlineCard] = []
    var composer: InlineComposer?
    var fileCards: [InlineCard] = []
    var fileComposer: InlineComposer?

    var hasTop: Bool { !rows.isEmpty || !fileCards.isEmpty || fileComposer != nil }
    var hasBottom: Bool { !cards.isEmpty || composer != nil }

    /// A split pair shows both sides' at full width.
    mutating func merge(_ other: DiffRowGuide) {
        rows += other.rows
        cards += other.cards
        composer = composer ?? other.composer
        fileCards += other.fileCards
        fileComposer = fileComposer ?? other.fileComposer
    }
}

/// The diff pane's list: the plan's items, one row each.
struct DiffPlanList: View, Equatable {
    let file: ChangedFile
    let diff: FileDiff
    /// `DiffPlanCache.generation(of: diff)`: another diff draws every row again (their actions captured this one).
    let generation: Int
    let items: [DiffDisplayItem]
    let wrap: Bool
    let maxColumns: Int
    /// Per-line syntax colours by `DiffLine.id`, and those of the lines revealed from the full file by new line number.
    let highlighted: [AttributedString]?
    let contextHighlighted: [Int: AttributedString]
    let notes: [NotePlacement.LineKey: [ReviewNote]]
    let findings: [Int: [PreReviewItem]]
    let composerLineId: Int?
    /// Hunk header line id → its `DiffHunk.id` (`reject_hunks`' id).
    let hunkByHeader: [Int: Int]
    let selectedHunks: Set<Int>
    let showsHunkControls: Bool
    let canRejectHunks: Bool
    /// The diff on screen is the whole review (§34.1): old-side lines take notes and side questions.
    let wholeReview: Bool
    let contextLoading: Bool
    let contextBlocked: String?
    /// Some gap shows lines from the full file (`DiffFoldState.hasRevealed`): the expanders' menu collapses them all.
    let anyRevealed: Bool
    /// Find in diff: the marked query, the row it scrolls to (and its tick / column), the current match while the bar is open.
    let findQuery: FindPattern
    let scrollTarget: String?
    let scrollTick: Int
    let scrollColumn: Int?
    let currentMatch: String?
    /// The lines picked for copying.
    let selection: DiffLineSelection
    /// MARK: guide — §79.7 / §80: block rows, risk marks, the cards and the composer asked at the code.
    var guide = DiffGuideLayer()
    let actions: DiffRowActions
    // §34.11: split when it was chosen and the pane fits it; its rows are built only then, from `items`.
    @AppStorage(DiffPrefsKeys.diffLayout) private var layoutMode = DiffLayoutMode.unified
    @Environment(\.diffSplitFits) private var splitFits
    @State private var splitCache = DiffSplitCache()
    /// MARK: guide — §81.3: only its `reviewRowsOnScreen` (never observed: scrolling redraws nothing).
    @Environment(AppState.self) private var store

    /// Every input but `actions` (Sendable values only: SwiftUI may compare off the body's isolation).
    nonisolated static func == (a: DiffPlanList, b: DiffPlanList) -> Bool {
        a.file == b.file && a.generation == b.generation && a.diff == b.diff && a.items == b.items && a.wrap == b.wrap
            && a.maxColumns == b.maxColumns
            && a.highlighted == b.highlighted && a.contextHighlighted == b.contextHighlighted && a.notes == b.notes
            && a.findings == b.findings && a.composerLineId == b.composerLineId && a.hunkByHeader == b.hunkByHeader
            && a.selectedHunks == b.selectedHunks && a.showsHunkControls == b.showsHunkControls && a.canRejectHunks == b.canRejectHunks
            && a.wholeReview == b.wholeReview && a.contextLoading == b.contextLoading && a.contextBlocked == b.contextBlocked
            && a.anyRevealed == b.anyRevealed
            && a.findQuery == b.findQuery && a.scrollTarget == b.scrollTarget && a.scrollTick == b.scrollTick
            && a.scrollColumn == b.scrollColumn && a.currentMatch == b.currentMatch && a.selection == b.selection
            && a.guide == b.guide   // MARK: guide
    }

    var body: some View {
        let picked = selection.isEmpty ? [] : selection.keys(in: items.map(Self.rowKey))
        let split = layoutMode == .split && splitFits ? splitCache.layout(items) : nil
        // §81.3: each row says when it comes on screen and leaves, with its new-side line — a link's Back returns there.
        let onScreen = store.reviewRowsOnScreen
        let path = file.path
        DiffLinesList(wrap: wrap, maxColumns: maxColumns, gutter: split == nil ? DiffCodeMetrics.diffGutter : DiffCodeMetrics.splitGutter,
                      resetKey: AnyHashable(file.path), scrollTarget: split?.rowId(forLineKey: scrollTarget) ?? scrollTarget,
                      scrollTick: scrollTick, scrollColumn: scrollColumn, split: split != nil) {
            if let split {
                // One List row per split row: a pair's two sides (each with its own notes), or a full-width item.
                let actions = splitActions(split)
                ForEach(split.rows) { splitRow in
                    self.splitRow(splitRow, picked: picked, actions: actions)
                        .equatable()
                        .listRowInsets(EdgeInsets())
                        .listRowSeparator(.hidden)
                        .onAppear { onScreen.appeared(splitRow.id, line: Self.newLine(splitRow), path: path) }   // MARK: guide (§81.3)
                        .onDisappear { onScreen.disappeared(splitRow.id, path: path) }
                }
            } else {
                // The item's id is the row's key (what find in diff scrolls to): no `.id()` on the row, which would make the
                // List build every row on each pick (a click, each row a drag crosses).
                ForEach(items) { item in
                    row(item, picked: picked)
                        .equatable()
                        .listRowInsets(EdgeInsets())
                        .listRowSeparator(.hidden)
                        .onAppear { onScreen.appeared(item.id, line: Self.newLine(item), path: path) }   // MARK: guide (§81.3)
                        .onDisappear { onScreen.disappeared(item.id, path: path) }
                }
            }
        }
        .diffLineCopying(revision: selection.revision, copy: actions.copySelection)
        .codeNavigation(path: file.status == .deleted ? nil : file.path, view: .review)   // MARK: code-nav (§62)
    }

    /// The rows' actions in a split list: a drag picks by the split row under the pointer (the List's rows are those).
    private func splitActions(_ split: DiffSplitLayout) -> DiffRowActions {
        var actions = actions
        let rows = split.rows, pick = actions.pickKey
        actions.dragTo = { index in if rows.indices.contains(index) { pick(rows[index].id) } }
        return actions
    }

    private func splitRow(_ splitRow: DiffSplitRow, picked: Set<String>, actions: DiffRowActions) -> DiffSplitPlanRow {
        switch splitRow.kind {
        case let .item(item):
            return DiffSplitPlanRow(id: splitRow.id, full: row(item, picked: picked, actions: actions))
        case let .pair(left, right):
            func side(_ line: DiffLine?, _ side: DiffSide) -> DiffPlanRow? {
                guard let line else { return nil }
                var cell = row(DiffDisplayItem(id: DiffDisplayItem.key(line), kind: line.id < 0 ? .context(line) : .line(line)),
                               picked: picked, actions: actions)
                cell.splitSide = side
                // An unchanged line's notes, findings and composer are under its right (new-side) copy only.
                if DiffSplit.anchorSide(of: line) != side {
                    cell.showsExtras = false
                    cell.hasFindingMark = false
                    cell.riskTexts = []   // MARK: guide: the ▲ on the new-side copy only
                }
                return cell
            }
            var leftCell = side(left, .old)
            var rightCell = side(right, .new)
            // MARK: guide: the pair's block rows, cards and composer at full width (an unchanged line's once).
            var extras = leftCell?.guide ?? DiffRowGuide()
            if let rightCell, rightCell.item.id != leftCell?.item.id { extras.merge(rightCell.guide) }
            leftCell?.guide = DiffRowGuide()
            rightCell?.guide = DiffRowGuide()
            return DiffSplitPlanRow(id: splitRow.id, left: leftCell, right: rightCell, extras: extras)
        }
    }

    /// A row's key: the item's id, which for a line is its `DiffDisplayItem.key` (what find in diff scrolls to).
    static func rowKey(_ item: DiffDisplayItem) -> String { item.id }

    /// MARK: guide — §81.3: the new-side line a row shows (nil: a removed line, a hunk header, a fold, an expander).
    static func newLine(_ item: DiffDisplayItem) -> Int? {
        switch item.kind {
        case let .line(line), let .context(line): line.kind == .hunkHeader ? nil : line.newNo
        default: nil
        }
    }

    /// A split row's: its right side's line, or its full-width item's.
    static func newLine(_ row: DiffSplitRow) -> Int? {
        switch row.kind {
        case let .pair(_, right): right?.newNo
        case let .item(item): newLine(item)
        }
    }

    private func row(_ item: DiffDisplayItem, picked: Set<String>, actions: DiffRowActions? = nil) -> DiffPlanRow {
        var row = DiffPlanRow(item: item, file: file, generation: generation, wholeReview: wholeReview, actions: actions ?? self.actions)
        // MARK: guide — §79.7 / §80: the block rows above this item, the cards and the composer under it; the file header's
        // cards and composer above the list's first row (they scroll with the diff, never over it).
        row.known = guide.known
        row.guide.rows = guide.rows[item.id] ?? []
        row.guide.cards = guide.cards.byItem[item.id] ?? []
        if guide.composer != nil, guide.composerItem == item.id { row.guide.composer = guide.composer }
        if item.id == items.first?.id {
            row.guide.fileCards = guide.cards.file
            if guide.composerItem == nil { row.guide.fileComposer = guide.composer }
        }
        switch item.kind {
        case let .line(line), let .context(line):
            row.highlight = highlight(for: line)
            row.findQuery = findQuery
            row.isCurrentMatch = currentMatch == DiffDisplayItem.key(line)
            if line.kind != .hunkHeader, picked.contains(DiffDisplayItem.key(line)) {
                row.selected = true
                row.inMultiSelection = picked.count > 1
            }
            if line.kind != .hunkHeader {
                if let number = DiffView.noteLine(line) {
                    row.notes = notes[NotePlacement.LineKey(side: DiffView.noteSide(line), line: number)] ?? []
                }
                row.composerOpen = composerLineId == line.id
            }
            if line.kind != .del, let number = line.newNo, let found = findings[number] {
                row.hasFindingMark = true
                if line.kind != .hunkHeader { row.findings = found }
            }
            if line.kind == .add || line.kind == .context, let number = line.newNo, let risks = guide.riskLines[number] {
                row.riskTexts = risks   // MARK: guide (§79.7)
            }
            if line.kind == .hunkHeader, let hunkId = hunkByHeader[line.id] {
                row.hunk = DiffPlanRow.HunkHeader(id: hunkId, hunk: diff.hunks.first { $0.id == hunkId }, selected: selectedHunks.contains(hunkId),
                                                  showsControls: showsHunkControls, canReject: canRejectHunks)
            }
        case .expander:
            row.contextLoading = contextLoading
            row.contextBlocked = contextBlocked
            row.canCollapseAll = anyRevealed
        case .foldedHunk, .foldedFile, .largeDiff, .mechanicalHunk:
            break
        }
        return row
    }

    private func highlight(for line: DiffLine) -> AttributedString? {
        if line.id < 0 { return contextHighlighted[-line.id] }   // wave2 mac-diff: a line revealed from the full file
        guard let highlighted, highlighted.indices.contains(line.id) else { return nil }
        return highlighted[line.id]
    }
}

/// One plan item's row; equal inputs skip its body.
struct DiffPlanRow: View, Equatable {
    /// A hunk header's part: its id, the hunk (side-question threads anchored in it) and its revert controls.
    struct HunkHeader: Equatable {
        let id: Int
        let hunk: DiffHunk?
        let selected: Bool
        let showsControls: Bool
        let canReject: Bool
    }

    let item: DiffDisplayItem
    /// The file and the diff's generation the actions captured: an expander or a fold equal in a new diff still draws again,
    /// so "Show 20 more lines" checks the new diff, not the one it was first drawn with.
    let file: ChangedFile
    let generation: Int
    let wholeReview: Bool
    var highlight: AttributedString?
    var findQuery = FindPattern.none
    var isCurrentMatch = false
    var notes: [ReviewNote] = []
    var findings: [PreReviewItem] = []
    var hasFindingMark = false
    var composerOpen = false
    var hunk: HunkHeader?
    var contextLoading = false
    var contextBlocked: String?
    var canCollapseAll = false
    /// Picked for copying, and one of several picked rows (its menu offers "Copy selected lines").
    var selected = false
    var inMultiSelection = false
    /// §34.11: one side of a split row, and whether its notes / findings / composer show here (a line's anchor side).
    var splitSide: DiffSide?
    var showsExtras = true
    /// MARK: guide — §79.7 / §80: block rows, cards and the composer around this item; the risks naming its line (▲).
    var guide = DiffRowGuide()
    var riskTexts: [String] = []
    var known = false
    let actions: DiffRowActions

    init(item: DiffDisplayItem, file: ChangedFile, generation: Int, wholeReview: Bool, actions: DiffRowActions) {
        self.item = item
        self.file = file
        self.generation = generation
        self.wholeReview = wholeReview
        self.actions = actions
    }

    var path: String { file.path }

    nonisolated static func == (a: DiffPlanRow, b: DiffPlanRow) -> Bool {
        a.item == b.item && a.generation == b.generation && a.file == b.file && a.wholeReview == b.wholeReview && a.highlight == b.highlight
            && a.findQuery == b.findQuery && a.isCurrentMatch == b.isCurrentMatch && a.notes == b.notes && a.findings == b.findings
            && a.hasFindingMark == b.hasFindingMark && a.composerOpen == b.composerOpen && a.hunk == b.hunk
            && a.contextLoading == b.contextLoading && a.contextBlocked == b.contextBlocked && a.canCollapseAll == b.canCollapseAll
            && a.selected == b.selected && a.inMultiSelection == b.inMultiSelection
            && a.splitSide == b.splitSide && a.showsExtras == b.showsExtras
            && a.guide == b.guide && a.riskTexts == b.riskTexts && a.known == b.known   // MARK: guide
    }

    static let bubbleInsets = EdgeInsets(top: 2, leading: DiffRow.gutterWidth * 2 + 20, bottom: 2, trailing: 12)
    /// Under one side of a split row: past that side's single gutter.
    static let splitBubbleInsets = EdgeInsets(top: 2, leading: DiffRow.gutterWidth + 20, bottom: 2, trailing: 8)

    var bubbleInsets: EdgeInsets { splitSide == nil ? Self.bubbleInsets : Self.splitBubbleInsets }

    /// MARK: guide — §79.7 / §80: under `DiffCodeMetrics.narrowWidth` of pane (the drawer, a classic diff beside the chat at
    /// about 1000 pt) the guide's rows, the answer cards and the composer start near the pane's edge: past the line numbers
    /// (108 pt of a 296 pt pane) a row kept two or three characters of what its block does.
    static func guideInsets(_ insets: EdgeInsets, narrow: Bool) -> EdgeInsets {
        guard narrow else { return insets }
        var near = insets
        near.leading = min(insets.leading, 12)
        return near
    }

    var body: some View {
        // One view, whatever the item: the List counts its rows without building them.
        VStack(alignment: .leading, spacing: 0) {
            if guide.hasTop { DiffRowGuideTop(file: file, guide: guide, known: known, insets: bubbleInsets) }   // MARK: guide
            switch item.kind {
            case let .line(line), let .context(line):
                DiffLineStack(row: self, line: line)
            case let .expander(gap, _, up, down, revealed):
                DiffContextExpanderRow(gap: gap, up: up, down: down, revealed: revealed, loading: contextLoading, blocked: contextBlocked,
                                       canCollapseAll: canCollapseAll,
                                       onReveal: { direction in actions.reveal(gap, direction) },
                                       onCollapse: { actions.collapse(gap) },
                                       onCollapseAll: { actions.collapseAll() })
            case let .foldedHunk(hunkId, lines, open):
                DiffFoldRow(kind: .hunk(lines: lines), open: open) { actions.toggleFoldedHunk(hunkId) }
            case let .foldedFile(lines, open):
                DiffFoldRow(kind: .generated(lines: lines), open: open) { actions.toggleFile() }
            case let .largeDiff(lines, open):
                DiffFoldRow(kind: .large(lines: lines), open: open) { actions.toggleLarge() }
            case let .mechanicalHunk(hunkId, kind, lines, open):   // MARK: guide — §81.2
                DiffFoldRow(kind: .mechanical(kind, lines: lines), open: open) { actions.toggleMechanical(hunkId) }
            }
            if guide.hasBottom {   // MARK: guide — §80.2: under the line or the hunk header
                InlineAskStack(file: file, cards: guide.cards, composer: guide.composer, insets: bubbleInsets)
            }
        }
    }
}

/// MARK: guide — above a row: the file header's cards and composer (the list's first row), then the guide's rows — a block's,
/// or a block's notes on this line (shown while their block is open).
private struct DiffRowGuideTop: View {
    @Environment(\.diffNarrow) private var narrow
    let file: ChangedFile
    let guide: DiffRowGuide
    let known: Bool
    let insets: EdgeInsets

    var body: some View {
        if !guide.fileCards.isEmpty || guide.fileComposer != nil {
            InlineAskStack(file: file, cards: guide.fileCards, composer: guide.fileComposer,
                           insets: EdgeInsets(top: 6, leading: 12, bottom: 4, trailing: 12))
        }
        ForEach(guide.rows, id: \.self) { row in
            if row.line == nil {
                GuideBlockRow(file: file, row: row, known: known, insets: DiffPlanRow.guideInsets(insets, narrow: narrow))
            } else {
                GuideLineNotesRow(file: file, row: row, known: known, insets: DiffPlanRow.guideInsets(insets, narrow: narrow))
            }
        }
    }
}

/// §34.11: one row of a split list — a full-width item, or a pair's two sides (`DiffSplitPair`); equal inputs skip it.
struct DiffSplitPlanRow: View, Equatable {
    let id: String
    var full: DiffPlanRow?
    var left: DiffPlanRow?
    var right: DiffPlanRow?
    /// MARK: guide: the pair's block rows above it and its cards / composer under it, at full width.
    var extras = DiffRowGuide()

    init(id: String, full: DiffPlanRow) {
        self.id = id
        self.full = full
    }

    init(id: String, left: DiffPlanRow?, right: DiffPlanRow?, extras: DiffRowGuide = DiffRowGuide()) {
        self.id = id
        self.left = left
        self.right = right
        self.extras = extras
    }

    nonisolated static func == (a: DiffSplitPlanRow, b: DiffSplitPlanRow) -> Bool {
        a.id == b.id && a.full == b.full && a.left == b.left && a.right == b.right && a.extras == b.extras
    }

    var body: some View {
        if let full {
            full
        } else if let cell = left ?? right, extras.hasTop || extras.hasBottom {
            VStack(alignment: .leading, spacing: 0) {
                if extras.hasTop { DiffRowGuideTop(file: cell.file, guide: extras, known: cell.known, insets: DiffPlanRow.bubbleInsets) }
                pair
                if extras.hasBottom {
                    InlineAskStack(file: cell.file, cards: extras.cards, composer: extras.composer, insets: DiffPlanRow.bubbleInsets)
                }
            }
        } else {
            pair
        }
    }

    private var pair: some View {
        DiffSplitPair(left: left?.line, right: right?.line) { _, side in
            if let cell = side == .old ? left : right { cell }
        }
    }
}

private extension DiffPlanRow {
    /// The line of a line row (a split side's).
    var line: DiffLine? {
        switch item.kind {
        case let .line(line), let .context(line): line
        default: nil
        }
    }
}

/// A split list's rows, built again only when the plan's items change (a hover or a pick draws the list again, not this).
@MainActor
final class DiffSplitCache {
    private var items: [DiffDisplayItem]?
    private var value: DiffSplitLayout?

    func layout(_ items: [DiffDisplayItem]) -> DiffSplitLayout {
        if let value, self.items == items { return value }
        let layout = DiffSplit.layout(items)
        self.items = items
        value = layout
        return layout
    }
}

/// A line menu's "Add Note…", off while a change request's follow-up runs. A view of its own: only it reads the lock, so a
/// turn starting or ending does not draw every row again.
private struct AddNoteMenuItem: View {
    @Environment(AppState.self) private var store
    let action: () -> Void

    var body: some View {
        Button("Add Note…", systemImage: "text.bubble", action: action)
            .disabled(store.isNoteLocked)
            .help(store.noteLockReason ?? String(localized: "Add a review note on this line; send them with Request changes (⌘⇧C)"))
    }
}

/// A diff line with its hunk controls (a header), then its notes, findings and the open composer.
private struct DiffLineStack: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    /// MARK: guide — §81.1: a narrow pane — the hunk header's controls show their icons, so its label keeps the room.
    @Environment(\.diffNarrow) private var narrow
    @Environment(\.codeNavContext) private var navContext
    let row: DiffPlanRow
    let line: DiffLine

    var body: some View {
        if line.kind == .hunkHeader, let hunk = row.hunk {
            // The controls sit beside the header (which truncates), never on top of its text.
            HStack(spacing: 0) {
                lineRow
                HStack(spacing: 6) {
                    sideHunkControls(hunk)
                    if hunk.showsControls { hunkControls(hunk) }
                }
                .padding(.horizontal, 8)
                .frame(maxHeight: .infinity)
                .background(Color.blue.wash(colorScheme, light: 0.08, dark: 0.16))
            }
            .contextMenu {
                let path = row.path
                // MARK: guide (§80): asked here and answered under the header — in the whole review, whose hunks the ids name.
                let inline = row.wholeReview ? SideAnchor(inlineAt: path, hunkId: hunk.id, blob: row.file.blob) : nil
                SideQuestionMenuItems(anchor: SideAnchor(path: path, hunkId: hunk.id), whyTitle: "Ask Why This Part Changed",
                                      explainTitle: "Explain the Syntax of This Part",
                                      explain: { SideQuestionText.syntaxQuestion(path: path, line: nil, code: nil) },   // §77: the hunk is the context
                                      askHere: inline.map { anchor -> () -> Void in { store.side.openInlineComposer(anchor) } },
                                      inlineAnchor: inline)
            }
        } else {
            lineRow
        }
        if line.kind != .hunkHeader, row.showsExtras {
            ForEach(row.notes) { note in
                ReviewNoteCard(note: note)   // wave2 mac-flow (§34.4): a sent note reads "요청함: …" with 반영 확인
                    .padding(row.bubbleInsets)
            }
            // wave3 mac-flow (§36.13): the AI pre-review's findings on this (new-side) line.
            ForEach(row.findings) { item in
                PreReviewFindingCard(item: item, excerpt: line.text)
                    .padding(row.bubbleInsets)
            }
            if row.composerOpen {
                CommentComposer(
                    submitTitle: String(localized: "Add note"),
                    submitID: "Submit note",
                    initialText: row.actions.draftText(line),
                    onTextChange: { row.actions.draftChanged(line, $0) },
                    onSubmit: { body in
                        guard !body.isEmpty else { return }
                        row.actions.submitNote(line, body)
                    },
                    onCancel: { row.actions.cancelNote() })
                    .padding(row.bubbleInsets)
            }
        }
    }

    /// The anchor of the line (its number on the side it lives on); none for an old-side line outside the whole review —
    /// its numbers are not A's there (wave2 mac-flow, §34.1).
    private var anchor: SideAnchor? {
        guard line.kind != .hunkHeader, line.kind != .del || row.wholeReview else { return nil }
        return SideAnchor(path: row.path, line: DiffView.noteLine(line), side: DiffView.noteSide(line))
    }

    /// The line with the hover-only gutter buttons — "+" (review note) and "?" (side question) — and a context menu.
    /// wave4d w4d-speed (polish-09): the hover is the row's own (`HoverRow`); VoiceOver gets the same two actions.
    private var lineRow: some View {
        HoverRow { hovered in
            DiffRow(line: line, highlighted: row.highlight, findQuery: row.findQuery, isCurrentMatch: row.isCurrentMatch,
                    selected: row.selected, splitSide: row.splitSide, hunkLabel: row.hunk?.hunk?.label)
                .accessibilityActions {
                    if let anchor {
                        Button("Add note on this line") { row.actions.openComposer(line) }
                        if store.side.isSupported { Button("Ask about this line") { store.side.compose(anchor: anchor) } }
                    }
                }
                // MARK: guide (§79.7): a risk's ▲ in the gutter's left edge (an added line has no old number there), beside the
                // line's first row when it wraps; the hover buttons below start right of it, so its tooltip still shows.
                .overlay(alignment: .topLeading) {
                    if !row.riskTexts.isEmpty { GuideRiskMark(texts: row.riskTexts).padding(.top, 4) }
                }
                .overlay(alignment: .leading) {
                    if anchor != nil, hovered {   // wave2 mac-flow: no old-side note outside the whole review
                        HStack(spacing: 2) {
                            Button {
                                row.actions.openComposer(line)
                            } label: {
                                Image(systemName: "plus")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(.white)
                                    .frame(width: 16, height: 16)
                                    .background(Color.orange, in: RoundedRectangle(cornerRadius: 3))
                            }
                            .buttonStyle(.plain)
                            // A change request's follow-up runs: the engine refuses notes until it ends.
                            .disabled(store.isNoteLocked)
                            .help(store.noteLockReason.map { Text(verbatim: $0) } ?? Text("Add note on this line"))
                            .accessibilityLabel("Add note on line")
                            .accessibilityIdentifier("Add note on line")
                            if store.side.isSupported, let anchor {
                                Button {
                                    store.side.compose(anchor: anchor)
                                } label: {
                                    Image(systemName: "questionmark")
                                        .font(.caption2.weight(.bold))
                                        .foregroundStyle(.white)
                                        .frame(width: 16, height: 16)
                                        .background(Color.teal, in: RoundedRectangle(cornerRadius: 3))
                                }
                                .buttonStyle(.plain)
                                .help("Ask about this line in a side question")
                                .accessibilityLabel("Ask about this line")
                                .accessibilityIdentifier("Ask about line")
                            }
                        }
                        .padding(.leading, row.riskTexts.isEmpty ? 2 : 14)   // §79.7: past the ▲ (x 3–11)
                    }
                }
                .overlay(alignment: .trailing) {
                    if row.hasFindingMark { PreReviewLineMarkIcon() }   // wave3 mac-flow (§36.13)
                }
                // A click picks the line (the "Add note" target too), ⇧-click / a drag the lines up to it, for ⌘C.
                .diffLinePicking(select: pick, dragTo: row.actions.dragTo)
                .contextMenu {
                    // MARK: file-edit (§83): the review's own diff, not a past one
                    if navContext?.view == .review { EditHereMenuItem(path: row.path, line: line.newNo, file: row.file) }
                    CodeNavMenuItems(line, side: row.splitSide)   // MARK: code-nav (§62)
                    if let anchor {
                        AddNoteMenuItem { row.actions.openComposer(line) }
                        Divider()
                        SideQuestionMenuItems(anchor: anchor, whyTitle: "Ask Why This Line Changed", composeTitle: "Ask About This Line…",
                                              explain: explainQuestion(anchor),
                                              askHere: { row.actions.askHere(line) },   // MARK: guide (§80)
                                              inlineAnchor: SideAnchor(inlineAt: row.path, line: anchor.line, side: anchor.side, blob: row.file.blob))
                        Divider()
                    }
                    if line.kind != .hunkHeader {   // wave2 mac-diff (comp-19); also an old-side line outside the whole review
                        DiffLineCopyMenuItems(line: line, path: row.path, copySelected: copySelected)
                    }
                }
        }
    }

    /// A click on the row (`extend`: with ⇧); a hunk header picks nothing.
    private func pick(_ extend: Bool) {
        if line.kind != .hunkHeader { row.actions.clickLine(line, extend) }
    }

    /// §77 "문법 설명": the picked lines when this row is one of several, else this line.
    private func explainQuestion(_ anchor: SideAnchor) -> () -> String {
        let path = row.path
        let text = line.text
        let selection = row.inMultiSelection ? row.actions.copySelection : nil
        return { SideQuestionText.syntaxQuestion(path: path, line: anchor.line, code: selection?() ?? text) }
    }

    /// "Copy selected lines" on a row of a several-line pick.
    private var copySelected: (() -> Void)? {
        guard row.inMultiSelection else { return nil }
        let actions = row.actions
        return { if let text = actions.copySelection() { DiffLineCopyMenuItems.copy(text) } }
    }

    /// §21 on a hunk header: the threads on this part and the one-click "Why?".
    @ViewBuilder
    private func sideHunkControls(_ header: DiffPlanRow.HunkHeader) -> some View {
        // wave2 mac-flow (§34.1): side-question hunk anchors name the whole review's hunks.
        if row.wholeReview {
            if let hunk = header.hunk {
                let threads = store.side.threads(onPath: row.path).filter { SideThreadStore.anchor($0.anchor, isIn: hunk) }
                SideBadge(threads: threads)
            }
            AskWhyButton(anchor: SideAnchor(path: row.path, hunkId: header.id), iconOnly: true)
        }
    }

    /// A hunk header's trailing controls: tick for "Revert selected", or revert just this part.
    private func hunkControls(_ header: DiffPlanRow.HunkHeader) -> some View {
        HStack(spacing: 6) {
            Toggle("Select", isOn: Binding(get: { header.selected }, set: { on in row.actions.setHunk(header.id, on) }))
                .toggleStyle(.checkbox)
                .labelsHidden()
                .controlSize(.small)
                .disabled(!header.canReject)
                .help("Select this part for “Revert selected”")
                .accessibilityIdentifier("Select hunk \(header.id)")
            Button("Revert this part", systemImage: "arrow.uturn.backward") { row.actions.revertHunk(header.id) }
                .labelStyle(IconOnlyIf(on: narrow))   // MARK: guide — §81.1: the label keeps the room in a narrow pane
                .controlSize(.small)
                .buttonStyle(.bordered)
                .accessibilityLabel(Text("Revert this part"))
                .disabled(!header.canReject)
                .help("Revert only this part to the start of the turn; the rest of the file stays under review")
                .accessibilityIdentifier("Revert hunk \(header.id)")
        }
        .font(.caption)
        .fixedSize()
    }
}
