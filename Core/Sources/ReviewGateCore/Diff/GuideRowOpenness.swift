import Foundation

// MARK: guide — docs/PROTOCOL.md §79.7: whether a block row is open. Pure; the same rule as Windows'.

extension GuideBlock {
    /// §79.7: a row is open until the user closes it — what a block does and its risks are read without a click — except a
    /// routine block with no risks, which stays one quiet line.
    public var opensByDefault: Bool { level != .routine || !risks.isEmpty }
}

/// §79.7: the rows the user opened or closed (per file and block, keyed `path#start-end`); every other row follows
/// `GuideBlock.opensByDefault`. A click always flips what the row shows now, so a row open by default can be closed and
/// stays closed.
public struct GuideRowOpenness: Sendable, Hashable {
    private var picked: [String: Bool] = [:]

    public init() {}

    public func isOpen(_ path: String, _ block: GuideBlock) -> Bool {
        picked[Self.key(path, block)] ?? block.opensByDefault
    }

    public mutating func toggle(_ path: String, _ block: GuideBlock) {
        picked[Self.key(path, block)] = !isOpen(path, block)
    }

    static func key(_ path: String, _ block: GuideBlock) -> String { "\(path)#\(block.start)-\(block.end)" }
}
