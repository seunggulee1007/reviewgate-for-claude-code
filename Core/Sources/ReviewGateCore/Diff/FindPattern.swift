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
                    source = #"\b(?:"# + source + #")\b"#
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
