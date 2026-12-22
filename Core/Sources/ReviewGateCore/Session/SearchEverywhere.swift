import Foundation

// MARK: search-everywhere — docs/PROTOCOL.md §65.9: IntelliJ's Search Everywhere on the Mac. Shift pressed twice opens one
// palette with the tabs 전체 / 클래스 / 파일 / 심볼 (Tab / ⇧Tab switch them; ⌘P opens 파일, ⌥⌘⇧C 클래스, ⌥⌘⇧N 심볼); an empty
// field lists the files opened lately in this project. The counting of the double Shift, the tabs, the Classes tab's kinds,
// the All tab's groups and the recent files' keeping are here; App `SearchEverywhereSheet` shows them.

/// Search Everywhere's tabs, in IntelliJ's order.
public enum SearchEverywhereTab: String, CaseIterable, Sendable, Identifiable {
    case all, classes, files, symbols

    public var id: String { rawValue }

    /// Tab / ⇧Tab: the next / previous tab, round the ends.
    public func step(_ delta: Int) -> SearchEverywhereTab {
        let all = Self.allCases
        let i = all.firstIndex(of: self) ?? 0
        return all[((i + delta) % all.count + all.count) % all.count]
    }
}

public enum SearchEverywhere {
    /// The declarations the Classes tab asks for (`workspace_symbols.kinds`; the reply is filtered to them too, for an older engine).
    public static let classKinds: [DefinitionKind] = ["class", "interface", "enum", "record", "annotation", "object", "type", "component"].map(DefinitionKind.init(rawValue:))
    /// The All tab shows at most this many of each group.
    public static let allGroupMax = 8

    public static func isClass(_ kind: DefinitionKind) -> Bool { classKinds.contains(kind) }

    /// The All tab: the classes, the files and the other symbols, at most `allGroupMax` each, in the engine's order.
    public static func allGroups(symbols: [WorkspaceSymbol], files: [FileItem]) -> (classes: [WorkspaceSymbol], files: [FileItem], symbols: [WorkspaceSymbol]) {
        (Array(symbols.filter { isClass($0.symbol.kind) }.prefix(allGroupMax)),
         Array(files.filter { !$0.isDirectory }.prefix(allGroupMax)),
         Array(symbols.filter { !isClass($0.symbol.kind) }.prefix(allGroupMax)))
    }
}

/// IntelliJ's Double Shift: Shift pressed and released twice within `interval`, nothing else pressed in between (typing a
/// capital is Shift + a letter — never a tap) and each press shorter than that. Another key, another modifier, a click, a
/// marked text (an IME composing — Korean's Shift jamo ㅃ ㅉ ㄸ ㄲ ㅆ) start over: the window's monitor calls `reset()` then.
public struct DoubleShiftDetector: Sendable {
    public static let interval: TimeInterval = 0.4
    private var downAt: TimeInterval?
    private var lastTap = -TimeInterval.infinity

    public init() {}

    /// Shift alone went down (`down`) or came up at `time` (seconds, the event's timestamp); true when this completes a
    /// double Shift.
    public mutating func shift(down: Bool, at time: TimeInterval) -> Bool {
        if down {
            downAt = time
            return false
        }
        let tap = downAt.map { time - $0 <= Self.interval } ?? false
        downAt = nil
        guard tap else {
            lastTap = -.infinity
            return false
        }
        if time - lastTap <= Self.interval {
            lastTap = -.infinity
            return true
        }
        lastTap = time
        return false
    }

    /// Another key or modifier, a click, an IME composing, the window losing the keyboard: start over.
    public mutating func reset() {
        downAt = nil
        lastTap = -.infinity
    }
}

/// The files opened lately in a project, newest first, kept per project (`AppSettings.projectKey`) in the user defaults.
public enum RecentFiles {
    /// At most this many are kept.
    public static let limit = 20

    static func key(project: String) -> String { "recentFiles.\(project)" }

    public static func load(project: String, defaults: UserDefaults) -> [String] {
        Array((defaults.stringArray(forKey: key(project: project)) ?? []).filter { !$0.isEmpty }.prefix(limit))
    }

    public static func save(_ paths: [String], project: String, defaults: UserDefaults) {
        defaults.set(Array(paths.prefix(limit)), forKey: key(project: project))
    }

    /// `path` first, an older entry of it dropped, cut at `limit`.
    public static func adding(_ path: String, to paths: [String]) -> [String] {
        Array(([path] + paths.filter { $0 != path }).prefix(limit))
    }
}
