import Foundation

// MARK: task-left-changes — docs/PROTOCOL.md §82.2 / §82.4.6: the uncommitted changes a task start left on a branch (a
// ReviewGate stash) are said where the branch is — "이 브랜치에 두고 간 변경이 있어요 · 되돌리기" — and come back only when
// the user asks; a refusal (the files changed since, or have changes now) keeps them set aside and says why.

extension AppState {
    /// §82: puts the changes a task start left on this branch back (`restore_left_changes`). Returns why not (nil: done).
    public func restoreLeftChanges(_ left: LeftChanges) async -> String? {
        guard projectInfo != nil else { return EngineMessages.refusal(error: "no_project") }
        do {
            _ = try await typedReply(.restoreLeftChanges(stash: left.stash))
            if replySink == nil { await settle() }
            return nil
        } catch let error as EngineClientError {
            return error.userMessage
        } catch {
            return error.localizedDescription
        }
    }

    /// §82.2 (0.6.1): 버리기 — drops changes left on a branch that is gone (`drop_left_changes`). Returns why not (nil: done).
    public func dropLeftChanges(_ left: LeftChanges) async -> String? {
        guard projectInfo != nil else { return EngineMessages.refusal(error: "no_project") }
        do {
            _ = try await typedReply(.dropLeftChanges(stash: left.stash))
            if replySink == nil { await settle() }
            return nil
        } catch let error as EngineClientError {
            return error.userMessage
        } catch {
            return error.localizedDescription
        }
    }
}

public enum TaskChangesText {
    /// §82's refusals in the user's words.
    static func refusal(code: String, detail: String, paths: [String]) -> String? {
        switch code {
        case "changes_conflict":
            let files = paths.isEmpty ? detail.components(separatedBy: ", ").filter { !$0.isEmpty && $0 != "…" } : paths
            return conflict(files)
        case "stash_failed":
            return detail.isEmpty ? String(localized: "Couldn't set your changes aside — nothing changed", bundle: .module)
                : String(localized: "Couldn't set your changes aside — nothing changed: \(detail)", bundle: .module)
        case "stash_not_found":
            return String(localized: "Those changes are no longer set aside — they were put back or removed", bundle: .module)
        case "restore_conflict":
            let first = GitSyncText.unbrokenPaths(paths.first ?? "")
            let more = max(paths.count - 1, 0)
            if detail == "local" {
                return more > 0
                    ? String(localized: "\(first) and \(more) more files have changes here — commit them first. The changes stay set aside.", bundle: .module)
                    : String(localized: "\(first) has changes here — commit it first. The changes stay set aside.", bundle: .module)
            }
            return more > 0
                ? String(localized: "\(first) and \(more) more files changed on this branch since and don't merge cleanly. The changes stay set aside.", bundle: .module)
                : String(localized: "\(first) changed on this branch since and doesn't merge cleanly. The changes stay set aside.", bundle: .module)
        case "restore_failed":
            return String(localized: "Couldn't put the changes back — they stay set aside: \(detail)", bundle: .module)
        default:
            return nil
        }
    }

    /// `changes_conflict`: the first file (unbroken) and how many more.
    static func conflict(_ paths: [String]) -> String {
        guard let name = paths.first else {
            return String(localized: "Your changes can't come along — the new branch changes the same files. Nothing changed.", bundle: .module)
        }
        let first = GitSyncText.unbrokenPaths(name)
        let more = paths.count - 1
        return more > 0
            ? String(localized: "Your changes to \(first) and \(more) more can't come along — the new branch changes them too. Nothing changed.", bundle: .module)
            : String(localized: "Your changes to \(first) can't come along — the new branch changes it too. Nothing changed.", bundle: .module)
    }

    /// The branch area's notice (§82.4.6) and its button.
    public static var leftNotice: String { String(localized: "Changes were left on this branch", bundle: .module) }
    public static var restore: String { String(localized: "Restore", bundle: .module) }

    /// The notice's tooltip: when, then the files (at most 8, then how many more — of all its files, past the 50 listed).
    public static func leftHelp(_ left: LeftChanges) -> String {
        let shown = left.paths.prefix(8).joined(separator: "\n")
        let more = max(left.fileCount ?? left.paths.count, left.paths.count) - min(left.paths.count, 8)
        let files = more > 0 ? shown + "\n" + String(localized: "and \(more) more", bundle: .module) : shown
        let when = left.date.map { String(localized: "Left by a task start \($0.formatted(.relative(presentation: .named, unitsStyle: .wide)))", bundle: .module) }
            ?? String(localized: "Left by a task start", bundle: .module)
        return files.isEmpty ? when : when + "\n" + files
    }

    /// 0.6.1: the notice for changes left on a branch that is gone (renamed or deleted) — or at a commit, from a detached
    /// HEAD (no branch was ever there to be gone).
    public static func orphanNotice(_ left: LeftChanges) -> String {
        left.detached ? String(localized: "Changes were left at commit \(left.branch)", bundle: .module)
            : String(localized: "Changes were left on \(left.branch) — that branch is gone", bundle: .module)
    }

    /// 0.6.1: where they were left, as the sentences around it say it — the branch, or "commit <sha>" from a detached HEAD.
    static func leftOn(_ left: LeftChanges) -> String {
        left.detached ? String(localized: "commit \(left.branch)", bundle: .module) : left.branch
    }

    /// 0.6.1 버리기: the button, its tooltip and the confirmation before it.
    public static var discard: String { String(localized: "Discard", bundle: .module) }
    public static var discardHelp: String { String(localized: "Deletes them — this can't be undone", bundle: .module) }
    public static var discardTitle: String { String(localized: "Discard the Left Changes?", bundle: .module) }
    public static func discardMessage(_ left: LeftChanges) -> String {
        guard let count = fileCount(left) else {
            return String(localized: "Deletes the changes left on \(leftOn(left)). This can't be undone.", bundle: .module)
        }
        return String(localized: "Deletes the changes left on \(leftOn(left)) (\(count) files). This can't be undone.", bundle: .module)
    }

    /// 0.6.1: how many files an entry holds — the engine's `fileCount`; from an older engine `paths` when it was not cut at 50
    /// (nor empty: a list git could not read); nil when unknown, and then no number is said.
    static func fileCount(_ left: LeftChanges) -> Int? {
        if let count = left.fileCount { return count }
        return left.paths.isEmpty || left.paths.count >= 50 ? nil : left.paths.count
    }

    /// The restore button's tooltip.
    public static func restoreHelp(_ left: LeftChanges) -> String {
        String(localized: "Puts back the changes left on \(leftOn(left)) — never by itself", bundle: .module)
    }
}
