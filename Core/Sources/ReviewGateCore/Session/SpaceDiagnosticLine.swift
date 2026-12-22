import Foundation

/// §78 Diagnostics: one line per desktop (Space) / activation event, and the limiter that keeps a flip loop from flooding
/// the log. Pure; the App's `SpaceDiagnostics` feeds it. Only numbers, booleans and short static words go in — never a path,
/// title or project name.
public enum SpaceDiagnosticLine {
    /// `event key=value key=value` — keys and values are made of letters, digits and `-_>.` only (anything else becomes `_`).
    public static func format(_ event: String, _ fields: [(String, String)] = []) -> String {
        ([clean(event)] + fields.map { "\(clean($0.0))=\(clean($0.1))" }).joined(separator: " ")
    }

    private static func clean(_ text: String) -> String {
        String(text.unicodeScalars.prefix(48).map { s -> Character in
            (s.isASCII && (CharacterSet.alphanumerics.contains(s) || "-_>.".unicodeScalars.contains(s))) ? Character(s) : "_"
        })
    }
}

/// At most `perSecond` lines in any one-second bucket; the first line of the next bucket reports how many were dropped.
public struct SpaceDiagnosticLimiter: Sendable {
    public let perSecond: Int
    private var bucket: Int = Int.min
    private var count = 0
    private var suppressed = 0

    public init(perSecond: Int = 50) { self.perSecond = perSecond }

    /// `allowed`: write the line; `suppressedBefore`: drop-count to write as a "suppressed N" line first (0: none).
    public mutating func admit(at date: Date) -> (allowed: Bool, suppressedBefore: Int) {
        let second = Int(date.timeIntervalSince1970.rounded(.down))
        var report = 0
        if second != bucket {
            bucket = second
            count = 0
            report = suppressed
            suppressed = 0
        }
        if count < perSecond {
            count += 1
            return (true, report)
        }
        suppressed += 1
        return (false, report)
    }
}
