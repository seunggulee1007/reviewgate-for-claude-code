import Foundation

// MARK: guide — docs/PROTOCOL.md §79.7: where the guide's rows and marks go in a review diff. Pure; the same rule and
// vectors as Electron's (GuidePlacementTests).

public enum GuidePlacement {
    /// The blocks whose row goes above each plan item, by the item's id, in block order. A block's row goes above the first
    /// shown added or unchanged line whose new number is in [`start`, `end`] — moved up above the removed lines directly
    /// before that line (the same hunk: a header or a fold ends the run); nothing of the range shown (a fold, another range):
    /// no row.
    public static func rows(items: [DiffDisplayItem], blocks: [GuideBlock]) -> [String: [GuideBlock]] {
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
        var out: [String: [GuideBlock]] = [:]
        for block in blocks.sorted(by: { $0.start < $1.start }) {
            guard var anchor = shown.first(where: { block.lines.contains($0.number) })?.index else { continue }
            while anchor > 0, case let .line(line) = items[anchor - 1].kind, line.kind == .del { anchor -= 1 }
            out[items[anchor].id, default: []].append(block)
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
