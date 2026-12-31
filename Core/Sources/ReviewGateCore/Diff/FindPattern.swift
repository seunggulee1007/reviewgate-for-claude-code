import Foundation

/// The three switches of a find bar: "Aa", "W" and ".*". All off = the bar's plain search.
public struct FindOptions: Sendable, Equatable {
    public var caseSensitive: Bool
    public var wholeWord: Bool
    public var regex: Bool

    public init(caseSensitive: Bool = false, wholeWord: Bool = false, regex: Bool = false) {
        self.caseSensitive = caseSensitive
        self.wholeWord = wholeWord
        self.regex = regex
    }
}

/// A query and its options, ready to search many texts (the regular expression is compiled once).
public struct FindPattern: Sendable, Equatable {
    /// The query as searched: trimmed, but a regular expression is kept as written. Empty = no search.
    public let query: String
    public let options: FindOptions
    /// Why the regular expression is not valid; then nothing matches.
    public let error: String?
    private let expression: NSRegularExpression?
    private let plain: String.CompareOptions

    public static let none = FindPattern("")

    /// `foldsDiacritics`: the chat's plain search also ignores accents while case is ignored; code is searched as written.
    public init(_ raw: String, options: FindOptions = FindOptions(), foldsDiacritics: Bool = false) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        query = trimmed.isEmpty ? "" : (options.regex ? raw : trimmed)
        self.options = options
        plain = options.caseSensitive ? [] : (foldsDiacritics ? [.caseInsensitive, .diacriticInsensitive] : [.caseInsensitive])
        var expression: NSRegularExpression?
        var error: String?
        if !query.isEmpty, options.regex || options.wholeWord {
            var flags: NSRegularExpression.Options = [.anchorsMatchLines]
            if !options.caseSensitive { flags.insert(.caseInsensitive) }
            var source = options.regex ? query : NSRegularExpression.escapedPattern(for: query)
            do {
                // The query alone first: wrapped, "a)(b" would pass as a valid pattern.
                expression = try NSRegularExpression(pattern: source, options: flags)
                if options.wholeWord {
                    source = #"\b(?:"# + Self.closingQuote(source) + #")\b"#
                    expression = try NSRegularExpression(pattern: source, options: flags)
                }
            } catch let failure {
                expression = nil
                error = failure.localizedDescription
            }
        }
        self.expression = expression
        self.error = error
    }

    /// `source` with the `\E` its last `\Q` lacks: unterminated, ICU (and PCRE) quote to the pattern's end, so a whole-word
    /// wrapper's closing part would be quoted too (`\Qa.c` → invalid). Quoted, only `\E` is an escape. A `\E` with no `\Q`
    /// is not added: ICU reads it as a literal "E". Read by Unicode scalars, as ICU does: a combining mark after `\Q` would
    /// make one Character with the Q. (A `\Q` left open inside a character class never gets here: ICU refuses the query
    /// alone, checked first.)
    static func closingQuote(_ source: String) -> String {
        let scalars = Array(source.unicodeScalars)
        var quoted = false
        var i = 0
        while i < scalars.count {
            if scalars[i] == "\\" {
                let next = i + 1 < scalars.count ? scalars[i + 1] : nil
                if !quoted {
                    quoted = next == "Q"
                    i += 1
                } else if next == "E" {
                    quoted = false
                    i += 1
                }
            }
            i += 1
        }
        return quoted ? source + #"\E"# : source
    }

    public var isEmpty: Bool { query.isEmpty }
    /// A plain case-insensitive substring search — no switch on.
    var isPlainDefault: Bool { options == FindOptions() }

    public static func == (a: FindPattern, b: FindPattern) -> Bool {
        a.query == b.query && a.options == b.options && a.plain == b.plain
    }

    /// Every non-empty occurrence in `text`, in order.
    public func ranges(in text: String) -> [Range<String.Index>] {
        guard !query.isEmpty, error == nil else { return [] }
        if let expression {
            return expression.matches(in: text, range: NSRange(text.startIndex..., in: text))
                .compactMap { $0.range.length > 0 ? Range($0.range, in: text) : nil }
        }
        var out: [Range<String.Index>] = []
        var start = text.startIndex
        while start < text.endIndex, let r = text.range(of: query, options: plain, range: start..<text.endIndex) {
            out.append(r)
            start = r.upperBound > r.lowerBound ? r.upperBound : text.index(after: r.lowerBound)
        }
        return out
    }

    /// `text` has at least one occurrence.
    public func matches(_ text: String) -> Bool {
        guard !query.isEmpty, error == nil else { return false }
        guard let expression else { return text.range(of: query, options: plain) != nil }
        var found = false
        expression.enumerateMatches(in: text, range: NSRange(text.startIndex..., in: text)) { match, _, stop in
            if let match, match.range.length > 0 {
                found = true
                stop.pointee = true
            }
        }
        return found
    }
}

// MARK: - Bounded matching (regular expressions)

/// The time one search may spend on a regular expression. A pattern that backtracks without end — `(\w+\s?)*$` on a long
/// line — would otherwise never return: ICU reports progress while it matches, and the search stops there, when the
/// surrounding task is cancelled, or between texts. Only ".*" searches are bounded; the others are linear.
public struct FindBudget: Sendable {
    /// A search off the main thread (the diff's): long enough for any honest expression over a large diff.
    public static let searchLimit: Duration = .seconds(1)
    /// A search on the main thread (the chat's), per keystroke.
    public static let mainThreadLimit: Duration = .milliseconds(200)
    /// Marking one row's matches while it draws.
    public static let rowLimit: Duration = .milliseconds(50)

    private let deadline: ContinuousClock.Instant
    /// The search stopped early (time, cancellation or ICU's own stack limit): its results are not complete.
    public private(set) var gaveUp = false

    public init(_ limit: Duration) { deadline = ContinuousClock.now + limit }

    fileprivate var isOver: Bool { Task.isCancelled || ContinuousClock.now >= deadline }
    fileprivate mutating func giveUp() { gaveUp = true }
}

extension FindPattern {
    /// `matches(_:)` within `budget`; false once it gave up.
    public func matches(_ text: String, budget: inout FindBudget) -> Bool {
        guard options.regex else { return matches(text) }
        var found = false
        scan(text, budget: &budget) { _ in
            found = true
            return true
        }
        return found && !budget.gaveUp
    }

    /// `ranges(in:)` within `budget`; what was found before it gave up.
    public func ranges(in text: String, budget: inout FindBudget) -> [Range<String.Index>] {
        guard options.regex else { return ranges(in: text) }
        var out: [Range<String.Index>] = []
        scan(text, budget: &budget) { range in
            if let r = Range(range, in: text) { out.append(r) }
            return false
        }
        return out
    }

    /// The ranges a row marks as it draws (main thread): a regular expression gets `FindBudget.rowLimit`.
    public func markRanges(in text: String) -> [Range<String.Index>] {
        guard options.regex else { return ranges(in: text) }
        var budget = FindBudget(FindBudget.rowLimit)
        return ranges(in: text, budget: &budget)
    }

    /// Every non-empty match of the regular expression until `found` returns true or the budget is spent.
    private func scan(_ text: String, budget: inout FindBudget, found: (NSRange) -> Bool) {
        guard let expression, !budget.gaveUp else { return }
        guard !budget.isOver else { return budget.giveUp() }
        var spent = budget
        expression.enumerateMatches(in: text, options: [.reportProgress], range: NSRange(text.startIndex..., in: text)) { match, flags, stop in
            if flags.contains(.internalError) {
                spent.giveUp()
                stop.pointee = true
            } else if let match, match.range.length > 0, found(match.range) {
                stop.pointee = true
            } else if spent.isOver {
                spent.giveUp()
                stop.pointee = true
            }
        }
        budget = spent
    }
}
