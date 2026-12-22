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

/// At most `perSecond` lines in any one second of a monotonic clock (`ProcessInfo.systemUptime`, so a wall-clock jump cannot
/// reopen or freeze a bucket); the first line after a bucket that dropped lines reports how many, and the wall-clock second
/// that bucket started in.
public struct SpaceDiagnosticLimiter: Sendable {
    public let perSecond: Int
    private var bucketStart: TimeInterval?
    private var bucketEpoch = 0
    private var count = 0
    private var suppressed = 0
    private var suppressedEpoch = 0

    public init(perSecond: Int = 50) { self.perSecond = perSecond }

    /// `allowed`: write the line; `report`: a "suppressed N at=<epoch s>" line to write first (nil: none).
    public mutating func admit(uptime: TimeInterval, epoch: Date) -> (allowed: Bool, report: (count: Int, epochSecond: Int)?) {
        var report: (count: Int, epochSecond: Int)?
        if bucketStart == nil || uptime - bucketStart! >= 1 || uptime < bucketStart! {
            if suppressed > 0 { report = (suppressed, suppressedEpoch) }
            bucketStart = uptime
            bucketEpoch = Int(epoch.timeIntervalSince1970.rounded(.down))
            count = 0
            suppressed = 0
        }
        if count < perSecond {
            count += 1
            return (true, report)
        }
        if suppressed == 0 { suppressedEpoch = bucketEpoch }
        suppressed += 1
        return (false, report)
    }
}
