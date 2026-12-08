import Foundation

/// MARK: guide — docs/PROTOCOL.md §81.1: a hunk header's words on screen. The engine's label (`DiffHunk.label`, the
/// declaration the hunk changes) takes the place of git's function context — "OrderService › cancelOrder()", " · 새로 추가" /
/// " · 삭제", " 외 N개" — and the range may shrink to the new side's start ("+18") so the label stays visible in a narrow
/// pane; the whole header, git's context with it, is the tooltip.
public enum HunkHeaderText {
    /// "@@ -8,7 +8,9 @@" of "@@ -8,7 +8,9 @@ public class OrderService {" (the whole text when it has no closing "@@").
    public static func range(_ header: String) -> String {
        guard let close = closingMarks(header) else { return header }
        return String(header[..<close.upperBound])
    }

    /// git's function context after the range ("public class OrderService {"); "" when there is none.
    public static func context(_ header: String) -> String {
        guard let close = closingMarks(header) else { return "" }
        return header[close.upperBound...].trimmingCharacters(in: .whitespaces)
    }

    /// "+18": the new side's start line ("+18,7" of the range); nil when the header has none.
    public static func shortRange(_ header: String) -> String? {
        let range = range(header)
        guard let plus = range.split(separator: " ").first(where: { $0.hasPrefix("+") }) else { return nil }
        let digits = plus.dropFirst().prefix { $0.isNumber }
        return digits.isEmpty ? nil : "+" + digits
    }

    /// "OrderService › cancelOrder()": `()` after a function, method or constructor; `container: false` leaves the type out.
    public static func name(_ label: HunkLabel, container: Bool = true) -> String {
        let call = ["function", "method", "constructor"].contains(label.kind.rawValue) ? "()" : ""
        let base = label.name + call
        guard container, let type = label.container, !type.isEmpty else { return base }
        return "\(type) › \(base)"
    }

    /// The label as the header shows it: the name, then " · 새로 추가" / " · 삭제" and " 외 N개" (en "New", "Removed",
    /// "+N more").
    public static func label(_ label: HunkLabel) -> String {
        var text = name(label)
        switch label.change {
        case .added: text += " · " + String(localized: "New", bundle: .module, comment: "A hunk label: the hunk adds the declaration")
        case .removed: text += " · " + String(localized: "Removed", bundle: .module, comment: "A hunk label: the hunk removes the declaration")
        case nil: break
        }
        if label.more > 0 {
            // Keyed: "+%lld more" is another string's key (its Korean "+N개 더"); this one reads "외 N개".
            let format = String(localized: "hunk.label.more", defaultValue: "+%lld more", bundle: .module,
                                comment: "A hunk label: how many other declarations the hunk touches")
            text += " " + String(format: format, label.more)
        }
        return text
    }

    /// The tooltip of a labelled header: the whole `@@ -a,b +c,d @@` line, git's own context with it.
    public static func tooltip(_ header: String) -> String { header }

    /// Each labelled hunk's label by its header line's id — for a list of a diff's lines without its plan (the "공백 무시"
    /// view: the engine labels its `-w` hunks too).
    public static func labels(of diff: FileDiff) -> [Int: HunkLabel] {
        var out: [Int: HunkLabel] = [:]
        for hunk in diff.hunks {
            guard let label = hunk.label, let header = hunk.lines.first(where: { $0.kind == .hunkHeader }) else { continue }
            out[header.id] = label
        }
        return out
    }

    /// The "@@" that closes the range (after the opening one).
    private static func closingMarks(_ header: String) -> Range<String.Index>? {
        guard header.hasPrefix("@@"), header.count > 2 else { return nil }
        return header.range(of: "@@", range: header.index(header.startIndex, offsetBy: 2)..<header.endIndex)
    }
}
