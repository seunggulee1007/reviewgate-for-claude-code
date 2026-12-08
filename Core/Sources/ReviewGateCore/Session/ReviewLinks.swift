import Foundation

// MARK: guide — docs/PROTOCOL.md §81.3 "Links keep your place" on the Mac: a link to another review file — a "↳ 쓰는 코드" /
// "↰ 쓰는 곳" chip, a turn-summary row, a guide risk, a file name in the guide's overview — opens it at the right line and
// records Back history (⌃-), as Go to Definition does; a line the diff does not show lands on the first shown row after it.

public extension FileUse {
    /// "↳ 쓰는 코드": the B line of `names[i]`'s declaration in `path` (nil: not sent, or no such name).
    func declarationLine(_ i: Int = 0) -> Int? {
        guard let lines, lines.indices.contains(i) else { return nil }
        return lines[i]
    }

    /// "↰ 쓰는 곳": the using file's first added line that uses `names[i]` (nil: not sent, or no such name).
    func usedAtLine(_ i: Int = 0) -> Int? {
        guard let usedAt, usedAt.indices.contains(i) else { return nil }
        return usedAt[i]
    }
}

/// §81.3: the file names in a line of the guide's overview that are links — one names exactly one review file: by its path
/// with a folder in it (first, whatever else ends with it), a tail of a path from a folder on ("order/OrderService.java"),
/// or a file name only one review file has (a root file's path is its name: two `README.md`, none); a click opens that file
/// at its first change. A name is a whole run of ASCII path characters (letters, digits, `_ - . / @`) with a "." or a "/",
/// a leading "./" dropped: the words around it — a Korean particle ("OrderService.java의"), a ":42" — and a sentence's
/// closing "." are not part of it; one that starts with "/" (a web address's "//host") is none. Exact case. Electron's
/// `guide.ts` `overviewParts` keeps the same rule: both read `engine/test/fixtures/overviewLinks.json` (`ReviewLinksTests`).
public enum GuideOverviewLinks {
    /// A piece of an overview line: text, or a name and the review file it opens.
    public struct Piece: Equatable, Sendable {
        public var text: String
        /// The review file the name opens (nil: plain text).
        public var path: String?

        public init(_ text: String, path: String? = nil) {
            self.text = text
            self.path = path
        }
    }

    /// `line` cut into text and names of `paths` (the review's files), in order; one piece of text when it names none.
    public static func pieces(_ line: String, paths: [String]) -> [Piece] {
        var out: [Piece] = []
        var cursor = line.startIndex
        var i = line.startIndex
        while i < line.endIndex {
            guard isNameCharacter(line[i]) else {
                i = line.index(after: i)
                continue
            }
            var runEnd = i
            while runEnd < line.endIndex, isNameCharacter(line[runEnd]) { runEnd = line.index(after: runEnd) }
            var end = runEnd
            while end > i, line[line.index(before: end)] == "." { end = line.index(before: end) }   // a closing "."
            if end > i, let path = file(named: String(line[i..<end]), among: paths) {
                if cursor < i { out.append(Piece(String(line[cursor..<i]))) }
                out.append(Piece(String(line[i..<end]), path: path))
                cursor = end
            }
            i = runEnd
        }
        if cursor < line.endIndex { out.append(Piece(String(line[cursor...]))) }
        return out
    }

    /// The review files the lines name, each once, in the order they are first named.
    public static func files(_ lines: [[Piece]]) -> [String] {
        var seen: Set<String> = []
        return lines.flatMap { $0.compactMap(\.path) }.filter { seen.insert($0).inserted }
    }

    /// The one review file `name` names (the rule above); nil when none or several do.
    public static func file(named name: String, among paths: [String]) -> String? {
        let key = name.hasPrefix("./") ? String(name.dropFirst(2)) : name
        guard !key.isEmpty, !key.hasPrefix("/"), key.contains(where: { $0 == "." || $0 == "/" }) else { return nil }
        let found: [String]
        if key.contains("/") {
            if paths.contains(key) { return key }
            found = paths.filter { $0.hasSuffix("/" + key) }
        } else {
            found = paths.filter { ($0.split(separator: "/").last.map(String.init) ?? $0) == key }
        }
        return found.count == 1 ? found[0] : nil
    }

    /// A character a name is made of: an ASCII letter or digit, or one of `_ - . / @`.
    private static func isNameCharacter(_ c: Character) -> Bool {
        guard let a = c.asciiValue, c.unicodeScalars.count == 1 else { return false }
        return (a >= 48 && a <= 57) || (a >= 65 && a <= 90) || (a >= 97 && a <= 122) || "_-./@".contains(c)
    }
}

/// The row of a review diff a link lands on.
public enum DiffLinkTarget {
    /// The row a link to new-side line `line` lands on: the row that shows it; else the first shown row after it — a closed
    /// fold (a large diff's hunk, a mechanical hunk, the generated file) stands for its hunk's lines; else the last line row.
    /// `line` nil: the file's first change (Next Change's first stop). Nil when there is nowhere to go (no rows, no change).
    public static func row(line: Int?, items: [DiffDisplayItem], diff: FileDiff) -> String? {
        guard let line else { return DiffChangeNavigation.entry(.next, in: DiffChangeNavigation.rows(items: items)) }
        var lastLine: String?
        for item in items {
            switch item.kind {
            case let .line(shown), let .context(shown):
                guard shown.kind != .hunkHeader, let number = shown.newNo else { continue }
                if number >= line { return item.id }
                lastLine = item.id
            case let .foldedHunk(hunkId, _, open) where !open, let .mechanicalHunk(hunkId, _, _, open) where !open:
                let last = diff.hunks.first { $0.id == hunkId }?.lines.compactMap(\.newNo).max()
                if let last, last >= line { return item.id }
            case let .foldedFile(_, open) where !open:
                return item.id
            default:
                continue
            }
        }
        return lastLine
    }
}

/// §81.3 on the Mac: the new-side lines of the review diff's rows on screen — its list reports each row as it comes and
/// goes — so a link's Back returns to where the user read, scrolled there without a click (Windows' `readingLine`).
/// Kept off observation: scrolling redraws nothing.
@MainActor
public final class ReviewRowsOnScreen {
    /// The review file whose rows these are.
    public private(set) var path: String?
    /// Row id → its new-side line (rows without one — a removed line, a fold — are not kept).
    private var lines: [String: Int] = [:]

    public init() {}

    /// A row of `path`'s diff came on screen; `line`: its new-side line (nil: none). Another file's row starts over.
    public func appeared(_ row: String, line: Int?, path: String) {
        if path != self.path {
            self.path = path
            lines = [:]
        }
        lines[row] = line
    }

    /// A row of `path`'s diff left the screen (a row of a file no longer shown changes nothing).
    public func disappeared(_ row: String, path: String) {
        guard path == self.path else { return }
        lines[row] = nil
    }

    /// The new-side lines on screen, first to last (nil: none).
    public var range: ClosedRange<Int>? {
        guard let low = lines.values.min(), let high = lines.values.max() else { return nil }
        return low...high
    }

    /// The line in the middle of the rows on screen: a link lands centred, so Back there shows what was on screen.
    public var middleLine: Int? {
        let sorted = lines.values.sorted()
        return sorted.isEmpty ? nil : sorted[sorted.count / 2]
    }
}

public extension AppState {
    /// Where the user reads now, for Back: the project file in front (at the caret's line when the caret is in it), else the
    /// review file on screen — at the caret's line while it is on screen, else at the middle of the rows on screen (scrolled
    /// there without a click), else at the caret's line, else at none (its first change) —, else the caret.
    var readingPlace: CodeNavLocation? {
        let caret = codeNav.caret
        if let shown = codeBrowser.selection {
            let line = caret?.view == .projectFile && caret?.path == shown.path ? caret?.line : shown.line
            return CodeNavLocation(view: .projectFile, path: shown.path, line: line)
        }
        guard let path = selectedPath else { return caret }
        let caretLine = caret?.view == .review && caret?.path == path ? caret?.line : nil
        if reviewRowsOnScreen.path == path, let shown = reviewRowsOnScreen.range, !(caretLine.map(shown.contains) ?? false) {
            return CodeNavLocation(view: .review, path: path, line: reviewRowsOnScreen.middleLine)
        }
        return CodeNavLocation(view: .review, path: path, line: caretLine)
    }

    /// A link to `path` at `line` (nil: its first change): a review file opens in its diff there — a line the diff does not
    /// show, at the first shown row after it — and Back (⌃-) returns to where the user read; any other file opens read-only
    /// at the line (as Go to File).
    func openReviewLink(path: String, line: Int?) {
        codeNav.dismissPopup()
        guard changedFile(path: path) != nil else {
            goToFile(path: path, line: line)
            return
        }
        codeNav.openLink(path, line: line, from: readingPlace)
    }

    /// A chip's ⌥-click (§65.5's peek): the lines of `path` (B) around `line`, for a look without leaving the diff.
    func linePreview(path: String, line: Int) async throws -> SymbolPreviewReply {
        let event = try await reply(.definitionPreview(path: path, line: line))
        guard case let .definitionPreview(preview) = event else { throw EngineClientError.unexpectedReply(String(describing: event)) }
        return preview
    }
}
