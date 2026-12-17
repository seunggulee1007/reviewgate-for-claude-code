import Foundation

// MARK: file-edit — docs/PROTOCOL.md §83: what the editor does with text, without a window: the file's own indentation, the
// line a caret is on, and which lines of the version on disk differ from the user's.

/// Where each line of a text starts (UTF-16 offsets), kept up to date edit by edit: the editor's line numbers.
public struct TextLineIndex: Sendable, Equatable {
    /// Ascending; the first is always 0.
    public private(set) var starts: [Int] = [0]
    public private(set) var length = 0

    public init(_ text: NSString = "") { reset(text) }

    public var count: Int { starts.count }

    public mutating func reset(_ text: NSString) {
        starts = [0] + Self.newlineEnds(text, NSRange(location: 0, length: text.length))
        length = text.length
    }

    /// `text` is the text after an edit; `edited` the range the new characters have in it, `delta` how much longer it got.
    public mutating func edit(_ text: NSString, edited: NSRange, delta: Int) {
        let oldEnd = edited.location + edited.length - delta
        // The starts an edit can touch: those after its location, up to its old end (a line starts after its newline).
        let first = firstStart(after: edited.location)
        let last = firstStart(after: oldEnd)
        let tail = starts[last...].map { $0 + delta }
        starts.replaceSubrange(first..., with: Self.newlineEnds(text, edited) + tail)
        length = text.length
    }

    /// The 1-based line the character at `offset` is on.
    public func line(at offset: Int) -> Int { firstStart(after: max(0, offset)) }

    /// The UTF-16 offset line `line` (1-based, kept in range) starts at.
    public func start(ofLine line: Int) -> Int { starts[min(max(line, 1), starts.count) - 1] }

    /// The index of the first start greater than `offset`.
    private func firstStart(after offset: Int) -> Int {
        var low = 0, high = starts.count
        while low < high {
            let mid = (low + high) / 2
            if starts[mid] <= offset { low = mid + 1 } else { high = mid }
        }
        return low
    }

    private static func newlineEnds(_ text: NSString, _ range: NSRange) -> [Int] {
        var out: [Int] = []
        var at = range.location
        let end = range.location + range.length
        while at < end {
            let hit = text.range(of: "\n", options: .literal, range: NSRange(location: at, length: end - at))
            guard hit.location != NSNotFound else { break }
            at = hit.location + 1
            out.append(at)
        }
        return out
    }
}

public enum FileEditText {
    /// The editor's text: every `\r\n` and every lone `\r` as `\n`, in one pass, so it has the lines the engine counts and the engine
    /// writes the file's own endings back (§83.2). `\r\r\n` is two endings.
    public static func editorText(_ text: String) -> String {
        text.replacingOccurrences(of: "\\r\\n?", with: "\n", options: .regularExpression)
    }

    /// The part of `old` to replace, and with what, to get `new`: never half an emoji or half a `\r\n`.
    public static func difference(_ old: NSString, _ new: NSString) -> (range: NSRange, text: String)? {
        var start = 0
        let shorter = min(old.length, new.length)
        while start < shorter, old.character(at: start) == new.character(at: start) { start += 1 }
        var end = 0
        while end < shorter - start, old.character(at: old.length - 1 - end) == new.character(at: new.length - 1 - end) { end += 1 }
        guard start + end < max(old.length, new.length) else { return nil }
        func splits(_ text: NSString, _ at: Int) -> Bool {
            guard at > 0, at < text.length else { return false }
            let before = text.character(at: at - 1), after = text.character(at: at)
            return UTF16.isLeadSurrogate(before) && UTF16.isTrailSurrogate(after) || before == 0x0D && after == 0x0A
        }
        while splits(old, start) || splits(new, start) { start -= 1 }
        while splits(old, old.length - end) || splits(new, new.length - end) { end -= 1 }
        return (NSRange(location: start, length: old.length - end - start),
                new.substring(with: NSRange(location: start, length: new.length - end - start)))
    }

    // MARK: Indentation

    /// What Tab inserts: a tab, or `n` spaces.
    public enum Indent: Sendable, Equatable {
        case tab
        case spaces(Int)

        public var text: String {
            switch self {
            case .tab: "\t"
            case let .spaces(n): String(repeating: " ", count: n)
            }
        }
    }

    /// The file's own indentation, from how its lines step in (the first 2 000 indented lines): tabs when most lines start
    /// with one, else the commonest step. A file without any: a tab where the format needs one, else four spaces.
    public static func indent(of text: String, path: String) -> Indent {
        var tabs = 0, spaced = 0, previous = 0
        var steps: [Int: Int] = [:]
        for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
            if tabs + spaced >= 2000 { break }
            if line.first == "\t" { tabs += 1; previous = 0; continue }
            let spaces = line.prefix { $0 == " " }.count
            guard spaces < line.count else { continue }   // blank
            if line.dropFirst(spaces).first == "*" { continue }   // a block comment's own column
            if spaces > 0 { spaced += 1 }
            if spaces > previous, (2...8).contains(spaces - previous) { steps[spaces - previous, default: 0] += 1 }
            previous = spaces
        }
        if tabs > spaced { return .tab }
        if let best = steps.max(by: { ($0.value, -$0.key) < ($1.value, -$1.key) }) { return .spaces(best.key) }
        let name = (path as NSString).lastPathComponent.lowercased()
        return name == "makefile" || name == "gnumakefile" || name.hasSuffix(".mk") || name.hasSuffix(".go") ? .tab : .spaces(4)
    }

    /// Tab at a caret `column` characters into its line: up to the next stop.
    public static func tab(_ indent: Indent, column: Int) -> String {
        guard case let .spaces(n) = indent else { return "\t" }
        return String(repeating: " ", count: n - column % n)
    }

    /// Return at `offset`: a newline and the indentation of the line it leaves (what of it is before the caret).
    public static func newline(in text: NSString, at offset: Int) -> String {
        let start = text.lineRange(for: NSRange(location: offset, length: 0)).location
        var end = start
        while end < offset, [0x20, 0x09].contains(text.character(at: end)) { end += 1 }
        return "\n" + text.substring(with: NSRange(location: start, length: end - start))
    }

    /// One step in or out of every line `selection` touches: what replaces which range, and the lines' selection after it.
    /// nil when nothing would change.
    public static func shiftLines(_ text: NSString, selection: NSRange, indent: Indent, out: Bool) -> (range: NSRange, text: String, selection: NSRange)? {
        // A selection that ends at a line's start does not mean that line.
        var touched = selection
        if touched.length > 0, text.character(at: NSMaxRange(touched) - 1) == 0x0A { touched.length -= 1 }
        let range = text.lineRange(for: touched)
        var lines = text.substring(with: range).components(separatedBy: "\n")
        let trailing = lines.last == "" && lines.count > 1
        if trailing { lines.removeLast() }
        let width = if case let .spaces(n) = indent { n } else { 4 }
        let shifted = lines.map { line -> String in
            guard out else { return line.isEmpty ? line : indent.text + line }
            if line.hasPrefix("\t") { return String(line.dropFirst()) }
            return String(line.dropFirst(min(width, line.prefix { $0 == " " }.count)))
        }
        guard shifted != lines else { return nil }
        let replaced = shifted.joined(separator: "\n") + (trailing ? "\n" : "")
        let length = (replaced as NSString).length - (trailing ? 1 : 0)
        // A bare caret stays where it is in its line; a selection covers the lines.
        if selection.length == 0 {
            let moved = (shifted[0] as NSString).length - (lines[0] as NSString).length
            return (range, replaced, NSRange(location: max(range.location, selection.location + moved), length: 0))
        }
        return (range, replaced, NSRange(location: range.location, length: length))
    }

    // MARK: The version on disk

    /// The lines of `disk` (0-based) that `mine` does not have at their place, for the comparison's marks. Files that differ
    /// in more than `limit` lines between their first and last difference have that whole stretch marked.
    public static func changedLines(disk: String, mine: String, limit: Int = 2_000) -> IndexSet {
        let a = mine.split(separator: "\n", omittingEmptySubsequences: false)
        let b = disk.split(separator: "\n", omittingEmptySubsequences: false)
        var start = 0
        while start < a.count, start < b.count, a[start] == b[start] { start += 1 }
        var endA = a.count, endB = b.count
        while endA > start, endB > start, a[endA - 1] == b[endB - 1] { endA -= 1; endB -= 1 }
        guard endB > start else { return IndexSet() }
        guard endA - start <= limit, endB - start <= limit else { return IndexSet(integersIn: start..<endB) }
        var out = IndexSet()
        for change in Array(b[start..<endB]).difference(from: Array(a[start..<endA])) {
            if case let .insert(offset, _, _) = change { out.insert(start + offset) }
        }
        return out
    }
}

/// A text's colours as ranges, moved along with edits until the text is highlighted again (`SyntaxHighlighter.colorRuns`).
public struct SyntaxRuns: Sendable, Equatable {
    public struct Run: Sendable, Equatable {
        public var start: Int
        public var end: Int
        /// 0xRRGGBB.
        public var rgb: UInt32
    }

    /// In order, not overlapping.
    public private(set) var runs: [Run] = []

    public init(runs: [Run] = []) { self.runs = runs }

    /// The runs that touch `range`.
    public func runs(in range: NSRange) -> ArraySlice<Run> {
        let first = firstIndex { $0.end > range.location }
        let last = firstIndex { $0.start >= NSMaxRange(range) }
        return first < last ? runs[first..<last] : []
    }

    /// `edited` and `delta` as `TextLineIndex.edit`: what is typed inside a run takes its colour.
    public mutating func edit(edited: NSRange, delta: Int) {
        let oldEnd = NSMaxRange(edited) - delta
        let at = edited.location
        func moved(_ offset: Int) -> Int { offset <= at ? offset : offset >= oldEnd ? offset + delta : at }
        for i in firstIndex(where: { $0.end > at })..<runs.count {
            runs[i].start = moved(runs[i].start)
            runs[i].end = moved(runs[i].end)
        }
        if delta < 0 { runs.removeAll { $0.start >= $0.end } }
    }

    private func firstIndex(where matches: (Run) -> Bool) -> Int {
        var low = 0, high = runs.count
        while low < high {
            let mid = (low + high) / 2
            if matches(runs[mid]) { high = mid } else { low = mid + 1 }
        }
        return low
    }
}
