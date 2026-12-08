import Foundation

// MARK: task-start-fields — docs/PROTOCOL.md §82.4.2: every value the sheet generates is a field — the base branch (the
// check's remote then local branches; a remote one is fetched first), the branch name (checked inline as
// `git check-ref-format --branch` does) and, for a workbench, the folder — prefilled with the suggestion, with a reset back to
// it. What the user typed is never overwritten by a later suggestion; the folder follows the branch until it is edited.

// MARK: - The branch name

/// Why a typed branch name is not one git takes (`git check-ref-format --branch`).
public enum TaskBranchNameProblem: Equatable, Sendable {
    case empty
    case space
    case control
    /// A character or sequence git refuses: `~ ^ : ? * [ \`, `..`, `@{`.
    case contains(String)
    case leadingDash
    /// Begins or ends with `/`, or has `//`.
    case slash
    /// A part begins with `.`.
    case dotPart
    /// A part ends with `.lock`.
    case lockPart
    case trailingDot
    /// `@` or `HEAD`.
    case reserved(String)

    public var localizedDescription: String {
        switch self {
        case .empty: String(localized: "Enter a branch name", bundle: .module)
        case .space: String(localized: "A branch name can't contain spaces", bundle: .module)
        case .control: String(localized: "A branch name can't contain control characters", bundle: .module)
        case let .contains(text): String(localized: "Not allowed in a branch name: \(text)", bundle: .module)
        case .leadingDash: String(localized: "A branch name can't start with -", bundle: .module)
        case .slash: String(localized: "A branch name can't start or end with / or contain //", bundle: .module)
        case .dotPart: String(localized: "No part of a branch name can start with .", bundle: .module)
        case .lockPart: String(localized: "No part of a branch name can end with .lock", bundle: .module)
        case .trailingDot: String(localized: "A branch name can't end with .", bundle: .module)
        case let .reserved(name): String(localized: "Can't be a branch name: \(name)", bundle: .module)
        }
    }
}

extension TaskBranchName {
    /// The name a field gives: its text without the spaces around it.
    public static func clean(_ raw: String) -> String { raw.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// nil when git takes `raw` (cleaned) as a branch name.
    public static func problem(_ raw: String) -> TaskBranchNameProblem? {
        let name = clean(raw)
        if name.isEmpty { return .empty }
        if name == "@" || name == "HEAD" { return .reserved(name) }
        if name.hasPrefix("-") { return .leadingDash }
        for scalar in name.unicodeScalars {
            if scalar.value < 0x20 || scalar.value == 0x7F { return .control }
            if scalar.properties.isWhitespace { return .space }
            if "~^:?*[\\".unicodeScalars.contains(scalar) { return .contains(String(scalar)) }
        }
        if name.contains("..") { return .contains("..") }
        if name.contains("@{") { return .contains("@{") }
        if name.hasPrefix("/") || name.hasSuffix("/") || name.contains("//") { return .slash }
        let parts = name.split(separator: "/", omittingEmptySubsequences: false)
        if parts.contains(where: { $0.hasPrefix(".") }) { return .dotPart }
        if parts.contains(where: { $0.hasSuffix(".lock") }) { return .lockPart }
        if name.hasSuffix(".") { return .trailingDot }
        return nil
    }

    /// "다른 이름 쓰기": the first of `<name>-2`, `-3` … that none of `taken` has.
    public static func free(_ name: String, taken: [String]) -> String {
        let base = clean(name)
        let used = Set(taken)
        var n = 2
        while used.contains("\(base)-\(n)") { n += 1 }
        return "\(base)-\(n)"
    }

    /// 0.6.1: the names the remote-tracking branches `remotes` stand for (`origin/feature/x` → `feature/x`) — a free name next
    /// to a branch only on the remote avoids them too, so it is not another remote-only branch.
    public static func remoteNames(_ remotes: [String]) -> [String] {
        remotes.compactMap { ref in
            guard let slash = ref.firstIndex(of: "/") else { return nil }
            let name = String(ref[ref.index(after: slash)...])
            return name.isEmpty ? nil : name
        }
    }
}

// MARK: - The plan's fields

public extension TaskStartPlan {
    /// §82.4.2: the base branch the field suggests — §75.9's `from(remoteDefault:remotes:)` with the check's lists; nil: the
    /// checked-out branch (a branch from HEAD).
    func suggestedBase(check: TaskStartCheckReply?) -> String? {
        from(remoteDefault: check?.remoteDefault, remotes: check?.remotes).from
    }

    /// The base branch picker: the check's remote branches, then its local ones; `keep` (the suggestion, the value shown)
    /// first when neither lists it.
    static func baseChoices(check: TaskStartCheckReply?, keep: [String?]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        let listed = (check?.remotes ?? []) + (check?.branches ?? [])
        for name in keep.compactMap({ $0 }) where !listed.contains(name) && seen.insert(name).inserted { out.append(name) }
        for name in listed where seen.insert(name).inserted { out.append(name) }
        return out
    }

    /// A base the start fetches first: one of the check's remote-tracking branches (`origin/develop`).
    static func fetchesFirst(_ base: String?, remotes: [String]) -> Bool {
        guard let base else { return false }
        return remotes.contains(base)
    }

    /// The folder field's suggestion for a workbench: the rule's folder rendered with `branch`, else the check's folder (the
    /// workbench location's, for the branch it was asked with).
    func suggestedFolder(_ values: TaskRuleValues, branch: String, check: TaskStartCheckReply?) -> String? {
        folder(values, branch: branch) ?? check?.folder?.path
    }

    /// "선택…": the folder picked plus the branch's last part.
    static func folder(picked: URL, branch: String) -> String {
        let last = branch.split(separator: "/").last.map(String.init).map(TaskRuleTemplate.clean) ?? ""
        return last.isEmpty ? picked.path : picked.appendingPathComponent(last).path
    }
}
