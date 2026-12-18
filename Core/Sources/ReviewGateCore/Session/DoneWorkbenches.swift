import Foundation

// MARK: task-rules — docs/PROTOCOL.md §75.5: finished workbenches. The engine finds them (`workbench_done_scan`: PR merged,
// merged into the base, upstream gone — with what would be lost); this is which rows the cleanup sheet ticks, which ones
// the automatic clean-up may remove (never one with a warning, never one open in a window), the words, and the store's
// scan and removes. An engine before §75 answers `unknown_command`: no notice, nothing removed.

public extension AppSettings.Key {
    /// §75.5 (Bool, default on): "끝난 워크벤치 자동 정리".
    static let autoCleanDoneWorkbenches = "autoCleanDoneWorkbenches"
}

public extension AppSettings {
    static func autoCleanDoneWorkbenches(defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: Key.autoCleanDoneWorkbenches) as? Bool ?? true
    }

    static func setAutoCleanDoneWorkbenches(_ on: Bool, defaults: UserDefaults = .standard) {
        defaults.set(on, forKey: Key.autoCleanDoneWorkbenches)
    }
}

/// Which finished workbenches are ticked, which can be, and which go by themselves.
public enum DoneWorkbenchRules {
    /// What removing it would lose or disturb, in the user's words. `openHere`: a window of this app shows it.
    public static func warnings(_ item: WorkbenchDone, openHere: Bool) -> [String] {
        var out: [String] = []
        if item.dirty { out.append(String(localized: "Has uncommitted changes", bundle: .module)) }
        if item.unpushed > 0 { out.append(String(localized: "\(item.unpushed) commits not pushed", bundle: .module)) }
        if item.locked || openHere { out.append(String(localized: "Open in another window", bundle: .module)) }
        return out
    }

    /// The warnings of `now` (a new scan) that `ticked`, the row the user ticked, did not have; more commits count as new.
    static func newSinceTicked(_ ticked: WorkbenchDone, now: WorkbenchDone) -> [String] {
        var fresh = now
        fresh.dirty = now.dirty && !ticked.dirty
        fresh.unpushed = now.unpushed > ticked.unpushed ? now.unpushed : 0
        fresh.locked = now.locked && !ticked.locked
        return warnings(fresh, openHere: false)
    }

    /// Why it cannot be ticked: another session (not a window of this app) holds it.
    public static func blocked(_ item: WorkbenchDone, openHere: Bool) -> String? {
        item.locked && !openHere ? String(localized: "Another Claude session holds it — close it there first", bundle: .module) : nil
    }

    /// Ticked when the sheet opens: rows without a warning.
    public static func tickedAtFirst(_ item: WorkbenchDone, openHere: Bool) -> Bool {
        warnings(item, openHere: openHere).isEmpty
    }

    /// `workbench_remove {force}`: a ticked row that would lose something (the user ticked it knowing). Only open in a window of
    /// this app is no reason: that window closes first, and the engine then looks for uncommitted changes once more.
    public static func force(_ item: WorkbenchDone, openHere: Bool) -> Bool {
        item.dirty || item.unpushed > 0 || item.locked && !openHere
    }

    /// The automatic clean-up: only a row without any warning that no window shows.
    public static func autoRemovable(_ item: WorkbenchDone, openHere: Bool) -> Bool {
        warnings(item, openHere: openHere).isEmpty
    }

    /// Why it is finished.
    public static func reason(_ item: WorkbenchDone) -> String {
        switch item.reason {
        case .prMerged:
            item.pr.map { String(localized: "PR #\($0) merged", bundle: .module) } ?? String(localized: "Merged into the base branch", bundle: .module)
        case .merged: String(localized: "Merged into the base branch", bundle: .module)
        case .gone: String(localized: "Remote branch deleted", bundle: .module)
        }
    }
}

/// §75.5 the notices' words.
public enum DoneWorkbenchText {
    public static func found(_ count: Int) -> String { String(localized: "\(count) finished workbenches", bundle: .module) }
    public static func cleaned(_ count: Int) -> String { String(localized: "Cleaned up \(count) finished workbenches", bundle: .module) }
}

/// How removing one finished workbench went.
public enum DoneRemoveOutcome: Equatable, Sendable {
    /// Removed; `branchKept`: why its branch stayed (nil: it went too, or was not asked to).
    case removed(branchKept: String?)
    case failed(String)
}

extension AppState {
    /// `workbench_done_scan`: the finished workbenches into `doneWorkbenches`. False when the engine cannot tell (before
    /// §75, or it failed): the list is left empty, no notice.
    @discardableResult
    public func scanDoneWorkbenches(fetch: Bool = true) async -> Bool {
        guard projectInfo != nil, !isShadowProject else { return false }
        do {
            let reply = try await typedReply(.workbenchDoneScan(fetch: fetch ? nil : false))
            guard case let .workbenchDone(r) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            doneWorkbenches = r.items
            return true
        } catch {
            if (error as? EngineClientError)?.refusalCode != "unknown_command" { appendLog("[warn] workbench_done_scan: \(error.localizedDescription)") }
            doneWorkbenches = []
            return false
        }
    }

    /// `workbench_remove {path, deleteBranch, force}` for a finished workbench; it leaves `doneWorkbenches` once removed.
    /// `item`: the row as it was when ticked. With `force` a new scan comes first: not removed when it has a warning that
    /// row did not have, is no longer listed, or the scan fails. Its `head` and `branch` go along: the engine refuses one whose
    /// HEAD or branch changed since (`worktree_head_changed` — a commit made there while the sheet was open), forced or not.
    public func removeDoneWorkbench(_ item: WorkbenchDone, deleteBranch: Bool, force: Bool) async -> DoneRemoveOutcome {
        do {
            if force {
                guard let now = try await renewDoneWorkbenches().first(where: { $0.path == item.path && $0.branch == item.branch }) else {
                    return .failed(String(localized: "No longer listed as finished", bundle: .module))
                }
                let fresh = DoneWorkbenchRules.newSinceTicked(item, now: now)
                if !fresh.isEmpty { return .failed(fresh.joined(separator: " · ")) }
            }
            let reply = try await typedReply(.workbenchRemove(path: item.path, force: force, deleteBranch: deleteBranch, head: item.head,
                                                                    branch: item.branch.isEmpty ? nil : item.branch))
            doneWorkbenches.removeAll { $0.path == item.path }
            var kept: String?
            if case let .result(_, _, _, _, _, _, extras) = reply { kept = extras?.branchKept }
            return .removed(branchKept: kept)
        } catch let error as EngineClientError {
            // Changed since the scan: its row says so.
            if error.refusalCode == "worktree_dirty" || error.refusalCode == "worktree_head_changed" { _ = try? await renewDoneWorkbenches() }
            return .failed(error.userMessage)
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    /// Looks again without a fetch: the rows of `doneWorkbenches` as they are now. Returns what the engine lists.
    private func renewDoneWorkbenches() async throws -> [WorkbenchDone] {
        let scan = try await typedReply(.workbenchDoneScan(fetch: false))
        guard case let .workbenchDone(r) = scan else { throw EngineClientError.unexpectedReply(String(describing: scan)) }
        doneWorkbenches = doneWorkbenches.map { old in r.items.first { $0.path == old.path } ?? old }
        return r.items
    }

    /// "끝난 워크벤치 자동 정리": every finished workbench without a warning that no window of this app shows (`openPaths`)
    /// goes, its branch too; `doneCleaned` says how many. Returns that count.
    @discardableResult
    public func autoCleanDoneWorkbenches(openPaths: Set<String>) async -> Int {
        var removed = 0
        for item in doneWorkbenches where DoneWorkbenchRules.autoRemovable(item, openHere: openPaths.contains(AppSettings.projectKey(URL(fileURLWithPath: item.path)))) {
            if case .removed = await removeDoneWorkbench(item, deleteBranch: true, force: false) { removed += 1 }
        }
        if removed > 0 {
            doneCleaned = removed
            if replySink == nil { await refreshWorkbenches() }
        }
        return removed
    }

    /// The "끝난 워크벤치 N개를 정리했어요" notice was read.
    public func dismissDoneCleaned() { doneCleaned = nil }

    /// The finished workbench at `path` (the workbench list's "끝남" tag).
    public func doneWorkbench(at path: String) -> WorkbenchDone? {
        let key = AppSettings.projectKey(URL(fileURLWithPath: path))
        return doneWorkbenches.first { AppSettings.projectKey(URL(fileURLWithPath: $0.path)) == key }
    }
}
