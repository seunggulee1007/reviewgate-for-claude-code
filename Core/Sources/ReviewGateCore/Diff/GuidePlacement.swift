import Foundation

// MARK: guide — docs/PROTOCOL.md §79.7: where the guide's rows (a block's, its notes moved to their lines) and marks go
// in a review diff. Pure; the same rule and vectors as Electron's (GuidePlacementTests).

/// §79.7: one row the guide draws above a plan item — a block's own row, or the notes of a block moved right above the
/// line they name.
public struct GuideRow: Sendable, Hashable {
    /// The block the row belongs to: its level, `does` and chips (counting all its notes), and whether it is open.
    public var block: GuideBlock
    /// nil: the block's own row; a line: the row of the block's notes on that line, drawn right above it.
    public var line: Int?
    /// The notes this row shows when its block is open (the block's own row: those that did not move).
    public var risks: [GuideRisk]
    public var syntax: [GuideSyntax]

    public init(block: GuideBlock, line: Int? = nil, risks: [GuideRisk] = [], syntax: [GuideSyntax] = []) {
        self.block = block
        self.line = line
        self.risks = risks
        self.syntax = syntax
    }
}

public enum GuidePlacement {
    /// The guide's rows above each plan item, by the item's id, in block order. A block's row goes above the first shown
    /// added or unchanged line whose new number is in [`start`, `end`] — moved up above the removed lines directly before
    /// that line (the same hunk: a header or a fold ends the run); nothing of the range shown (a fold, another range): no
    /// row. A risk or syntax note naming another shown line of its block gets a row of its own right above that line (the
    /// same move above the removed lines before it), one per line; the rest — no line, the block row's own line, a line not
    /// shown — stay in the block's row.
    public static func rows(items: [DiffDisplayItem], blocks: [GuideBlock]) -> [String: [GuideRow]] {
        guard !blocks.isEmpty, !items.isEmpty else { return [:] }
        // The shown new-side lines in display order (removed lines and hunk headers have no new number).
        var shown: [(number: Int, index: Int)] = []
        shown.reserveCapacity(items.count)
        for (index, item) in items.enumerated() {
            switch item.kind {
            case let .line(line), let .context(line):
                guard line.kind == .add || line.kind == .context, let number = line.newNo else { continue }
                shown.append((number, index))
            default:
                continue
            }
        }
        // A diff's new side runs in order: the first shown line at or after `start` by halving (a 20 000-line diff is drawn
        // again often; its blocks are found without walking it once each).
        func firstShown(from start: Int) -> Int? {
            var low = 0, high = shown.count
            while low < high {
                let mid = (low + high) / 2
                if shown[mid].number < start { low = mid + 1 } else { high = mid }
            }
            return low < shown.count ? low : nil
        }
        // The item a row above the shown line at `index` goes above: moved up over the removed lines right before it.
        func anchor(_ index: Int) -> String {
            var at = index
            while at > 0, case let .line(line) = items[at - 1].kind, line.kind == .del { at -= 1 }
            return items[at].id
        }
        var out: [String: [GuideRow]] = [:]
        for block in blocks.sorted(by: { $0.start < $1.start }) {
            guard let found = firstShown(from: block.start), shown[found].number <= block.end else { continue }
            let first = shown[found].number
            // The item of a note's line when the note moves: inside the block, not the block row's line, and shown.
            func moved(_ line: Int?) -> Int? {
                guard let line, line != first, block.lines.contains(line), let at = firstShown(from: line), shown[at].number == line else { return nil }
                return shown[at].index
            }
            var own = GuideRow(block: block)
            var byLine: [Int: GuideRow] = [:]
            var itemOf: [Int: Int] = [:]
            for risk in block.risks {
                guard let index = moved(risk.line), let line = risk.line else { own.risks.append(risk); continue }
                byLine[line, default: GuideRow(block: block, line: line)].risks.append(risk)
                itemOf[line] = index
            }
            for note in block.syntax {
                guard let index = moved(note.line), let line = note.line else { own.syntax.append(note); continue }
                byLine[line, default: GuideRow(block: block, line: line)].syntax.append(note)
                itemOf[line] = index
            }
            out[anchor(shown[found].index), default: []].append(own)
            for line in byLine.keys.sorted() { out[anchor(itemOf[line]!), default: []].append(byLine[line]!) }
        }
        return out
    }

    /// The risks that name a line, by that new-side line (the gutter's ▲ and its tooltip); a line outside its block is left out.
    public static func riskLines(_ blocks: [GuideBlock]) -> [Int: [String]] {
        var out: [Int: [String]] = [:]
        for block in blocks {
            for risk in block.risks {
                guard let line = risk.line, block.lines.contains(line) else { continue }
                out[line, default: []].append(risk.text)
            }
        }
        return out
    }
}
