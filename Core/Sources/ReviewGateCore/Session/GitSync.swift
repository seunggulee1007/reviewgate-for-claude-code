import Foundation

// MARK: git-sync — docs/PROTOCOL.md §68: Fetch and Pull where the branch is shown (the branch menu and its chip),
// ahead / behind, why each is off, and what the last one came to. The automatic fetch (§68.4) runs when the project opens
// and when the window comes back to the front, unless turned off in Settings › Git.

/// What the last Fetch / Pull the user asked for came to: a line under the branch chip until dismissed or the next one.
public struct GitSyncNotice: Equatable, Sendable {
    public enum Kind: Sendable, Equatable { case success, info, error }

    public var kind: Kind
    public var text: String
    /// The files a refused pull would have replaced (`pull_would_overwrite`), or those a pull changed (≤ 200).
    public var paths: [String]
    /// The refusal's code (a refused Fetch / Pull / Push): which way out the notice offers (`offersCommit`, …).
    public var code: String?

    public init(kind: Kind, text: String, paths: [String] = [], code: String? = nil) {
        self.kind = kind
        self.text = text
        self.paths = paths
        self.code = code
    }

    /// A refused Fetch / Pull. `pull_would_overwrite` with its files counts them in the sentence and leaves the names to a
    /// line of their own (`listsPaths`): inside a wrapped Korean sentence SwiftUI broke a name in two ("src/cart." / "ts")
    /// whatever joiners it carried.
    /// Sweep 2 d.2: `pull_conflict` (`error` = `pull_conflict:<rebase|merge>`) names the conflicted files the same way.
    public static func refusal(code: String?, text: String, paths: [String], error: String = "") -> GitSyncNotice {
        if code == "pull_conflict", !paths.isEmpty {
            let operation = error.split(separator: ":", maxSplits: 1).dropFirst().first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? ""
            return GitSyncNotice(kind: .error, text: GitSyncText.conflictNotice(operation: operation, paths: paths), paths: paths, code: code)
        }
        guard code == "pull_would_overwrite", !paths.isEmpty else { return GitSyncNotice(kind: .error, text: text, paths: paths, code: code) }
        return GitSyncNotice(kind: .error, text: GitSyncText.overwriteNotice(paths: paths), paths: paths, code: code)
    }

    /// The files go on a line of their own under the text (a refusal naming them), not only in the tooltip.
    public var listsPaths: Bool { kind == .error && !paths.isEmpty }

    /// A pull refused over uncommitted files offers the way out where it is said: "Commit…" on the notice (sweep 4.1) —
    /// only that refusal (a conflict's files are committed already).
    public var offersCommit: Bool { listsPaths && code == "pull_would_overwrite" }

    /// Sweep 2 d.2: a merge / rebase that stopped on a conflict — the terminal is where it can be merged and resolved.
    public var offersTerminal: Bool { kind == .error && code == "pull_conflict" }

    /// Sweep 2 d.1: a push the remote rejected (`push_behind`) — its way out is a pull.
    public var offersPull: Bool { kind == .error && code == "push_behind" }

    /// That line: the names, one after another (one line, cut at its end; every name in the tooltip).
    public var pathsLine: String { paths.joined(separator: ", ") }
}

/// The words of §68: refusals, blockers and outcomes.
public enum GitSyncText {
    /// The §68 refusal codes (`EngineMessages.refusal` asks here first); nil for any other code.
    static func refusal(code: String, detail: String) -> String? {
        switch code {
        case "pull_blocked": return blockedText(detail)
        case "pull_no_upstream":
            return detail.isEmpty ? String(localized: "This branch has no upstream — push it first (git push -u) to pull into it", bundle: .module)
                : String(localized: "\(detail) has no upstream — push it first (git push -u) to pull into it", bundle: .module)
        case "pull_in_progress":
            return String(localized: "A \(operationName(detail)) is in progress — finish or abort it in a terminal, then pull", bundle: .module)
        case "pull_diverged":
            let counts = detail.split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
            if counts.count == 2 {
                return String(localized: "This branch and its upstream have diverged (\(counts[0]) local, \(counts[1]) incoming commits) — a fast-forward is not possible. Merge or rebase it from the branch menu.", bundle: .module)
            }
            return String(localized: "This branch and its upstream have diverged — a fast-forward is not possible. Merge or rebase it from the branch menu.", bundle: .module)
        case "pull_would_overwrite":
            return overwriteNotice(paths: detail.components(separatedBy: ", ").filter { !$0.isEmpty })
        case "pull_rebase_blocked":
            return detail == "review" ? String(localized: "Finish the review before rebasing — a rebase rewrites the files under review", bundle: .module)
                : String(localized: "Commit your changes before rebasing", bundle: .module)
        case "pull_rebase_failed":
            return String(localized: "The rebase stopped and was undone — nothing changed: \(detail)", bundle: .module)
        case "pull_conflict":   // sweep 2 d.2 — the files come with the refusal (`GitSyncNotice.refusal` names them)
            return String(localized: "The \(detail == "rebase" ? "rebase" : "merge") stopped on a conflict — it was undone and nothing changed", bundle: .module)
        case "pull_failed": return String(localized: "Pull failed: \(detail)", bundle: .module)
        case "push_behind":   // sweep 2 d.1: git's "rejected (fetch first)" / "(non-fast-forward)" — the way out is a pull
            return String(localized: "The remote has new commits, so the push didn't go through — pull first", bundle: .module)
        case "fetch_failed":
            return detail.isEmpty ? String(localized: "Fetch failed", bundle: .module) : String(localized: "Fetch failed: \(detail)", bundle: .module)
        case "invalid_extra":   // §68.5: a file outside the review that is not one any more (in the review now, or unchanged)
            return String(localized: "\(detail) is no longer a change outside the review — reopen the commit sheet", bundle: .module)
        default: return nil
        }
    }

    /// `pull_would_overwrite`: the first file named (never broken across lines) and how many more — one sentence on both
    /// platforms (sweep 4.7); the notice lists every name on the line under it.
    public static func overwriteNotice(paths: [String]) -> String {
        guard let name = paths.first else {
            return String(localized: "Didn't pull: it would overwrite uncommitted changes. Nothing changed.", bundle: .module)
        }
        let first = unbrokenPaths(name)
        let more = paths.count - 1
        return more > 0
            ? String(localized: "Didn't pull: it would overwrite uncommitted changes in \(first) and \(more) more. Nothing changed.", bundle: .module)
            : String(localized: "Didn't pull: it would overwrite uncommitted changes in \(first). Nothing changed.", bundle: .module)
    }

    /// Sweep 2 d.2 — a rebase / merge that stopped on a conflict, undone by the engine: the first file named (unbroken), the
    /// rest counted, "nothing changed" (Windows `pullConflictText`).
    public static func conflictNotice(operation: String, paths: [String]) -> String {
        let op = operation == "rebase" ? "rebase" : "merge"
        let first = unbrokenPaths(paths.first ?? "")
        let more = paths.count - 1
        return more > 0
            ? String(localized: "\(first) and \(more) more files changed on both sides, so the \(op) stopped — it was undone and nothing changed", bundle: .module)
            : String(localized: "\(first) changed on both sides, so the \(op) stopped — it was undone and nothing changed", bundle: .module)
    }

    /// A list of paths ("src/cart.ts, README.md") whose names never break across lines: a word joiner (U+2060) after each
    /// "/", ".", "-" and "_" inside a path, so a line ends only between two paths ("src/cart.\nts" read as two names).
    public static func unbrokenPaths(_ list: String) -> String {
        list.components(separatedBy: ", ").map { path in
            var out = ""
            for (i, ch) in path.enumerated() {
                out.append(ch)
                if "/.-_".contains(ch), i < path.count - 1 { out.append("\u{2060}") }
            }
            return out
        }.joined(separator: ", ")
    }

    static func blockedText(_ kind: String) -> String {
        switch kind {
        case "running": String(localized: "Claude is working — pull when the turn ends", bundle: .module)
        case "busy": String(localized: "A fetch or pull is already running", bundle: .module)
        case "detached": String(localized: "Check out a branch first (HEAD is detached)", bundle: .module)
        default: String(localized: "Pull is not possible right now", bundle: .module)
        }
    }

    /// `merge` → "merge", `cherry-pick` → "cherry-pick": git's words, kept in English.
    static func operationName(_ raw: String) -> String {
        switch raw {
        case "rebase": "rebase"
        case "cherry-pick": "cherry-pick"
        case "revert": "revert"
        default: "merge"
        }
    }

    /// Why Pull is off (the menu item's tooltip).
    public static func pullBlocker(_ blocker: PullBlocker) -> String {
        switch blocker {
        case .running: blockedText("running")
        case .busy: blockedText("busy")
        case .detached: blockedText("detached")
        case .noUpstream: String(localized: "This branch has no upstream — push it first (git push -u) to pull into it", bundle: .module)
        case .operation(let op): String(localized: "A \(operationName(op.rawValue)) is in progress — finish or abort it in a terminal, then pull", bundle: .module)
        }
    }

    /// Why "Rebase onto <upstream>" is off for the same blockers as Pull — in its own words: the rebase is what waits.
    public static func rebaseBlocker(_ blocker: PullBlocker) -> String {
        switch blocker {
        case .running: String(localized: "Claude is working — rebase when the turn ends", bundle: .module)
        case .busy: blockedText("busy")
        case .detached: String(localized: "Check out a branch to rebase it (HEAD is detached)", bundle: .module)
        case .noUpstream: String(localized: "This branch has no upstream to rebase onto", bundle: .module)
        case .operation(let op): String(localized: "A \(operationName(op.rawValue)) is in progress — finish or abort it in a terminal, then rebase", bundle: .module)
        }
    }

    /// Why Fetch is off.
    public static func fetchBlocker(_ blocker: FetchBlocker) -> String {
        switch blocker {
        case .noRemote: String(localized: "The repository has no remote", bundle: .module)
        case .busy: blockedText("busy")
        }
    }

    /// "Pulled 3 commits from origin/main · 5 files" / "Already up to date with origin/main" / "Rebased onto origin/main".
    public static func pulled(_ reply: PulledReply) -> String {
        switch reply.mode {
        case .upToDate: return String(localized: "Already up to date with \(reply.upstream)", bundle: .module)
        case .fastForward:
            return String(localized: "Pulled \(reply.commits) commit(s) from \(reply.upstream) · \(reply.fileCount) file(s) changed", bundle: .module)
        case .rebase:
            return String(localized: "Rebased onto \(reply.upstream): \(reply.commits) incoming commit(s) · \(reply.fileCount) file(s) changed", bundle: .module)
        case .merge:   // sweep 2 d.2
            return String(localized: "Merged \(reply.commits) commit(s) from \(reply.upstream) · \(reply.fileCount) file(s) changed", bundle: .module)
        }
    }

    /// Sweep 2 a.9: the branch menu's Push — "Push 2 commit(s)", or "Push to origin" for a branch with no upstream yet.
    public static func pushLabel(_ branch: BranchInfo) -> String {
        branch.upstream != nil ? String(localized: "Push \(branch.ahead) commit(s)", bundle: .module)
            : String(localized: "Push to origin", bundle: .module)
    }

    public static func pushHelp(_ branch: BranchInfo) -> String {
        if let upstream = branch.upstream {
            return String(localized: "git push: sends this branch's \(branch.ahead) commit(s) to \(upstream)", bundle: .module)
        }
        return String(localized: "git push -u origin \(branch.name): publishes this branch to origin and tracks it", bundle: .module)
    }

    /// The notice after a Push from the branch menu (`before`: the branch as it was when Push was chosen).
    public static func pushed(_ before: BranchInfo?) -> String {
        if let before, let upstream = before.upstream {
            return String(localized: "Pushed \(before.ahead) commit(s) to \(upstream)", bundle: .module)
        }
        return String(localized: "Pushed \(before?.name ?? "HEAD") to origin", bundle: .module)
    }

    /// After a manual fetch: "Fetched origin — 2 incoming commits" / "Fetched origin — up to date".
    public static func fetched(_ reply: FetchedReply) -> String {
        let remotes = reply.remotes.joined(separator: ", ")
        if let behind = reply.behind, behind > 0 { return String(localized: "Fetched \(remotes) — \(behind) incoming commit(s) to pull", bundle: .module) }
        if reply.behind == nil { return String(localized: "Fetched \(remotes)", bundle: .module) }
        return String(localized: "Fetched \(remotes) — up to date", bundle: .module)
    }

    /// "Fetched 3 min ago" — the branch menu's quiet footer; nil before the first fetch.
    public static func lastFetched(_ iso: String?, now: Date = Date()) -> String? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let iso, let date = fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return nil }
        let minutes = max(0, Int(now.timeIntervalSince(date) / 60))
        if minutes < 1 { return String(localized: "Fetched just now", bundle: .module) }
        if minutes < 60 { return String(localized: "Fetched \(minutes) min ago", bundle: .module) }
        return String(localized: "Fetched \(minutes / 60) h ago", bundle: .module)
    }
}

/// Pure rules of the branch menu's sync items (testable without an engine).
public enum GitSyncRules {
    /// Why Pull is off: the engine's blocker, else nil. A folder without git / an older engine: nil (the item is hidden).
    public static func pullDisabledReason(sync: GitSyncState?) -> String? {
        guard let sync else { return nil }
        if sync.isBusy { return GitSyncText.pullBlocker(.busy) }
        return sync.pullBlocker.map(GitSyncText.pullBlocker)
    }

    public static func fetchDisabledReason(sync: GitSyncState?) -> String? {
        guard let sync else { return nil }
        if sync.isBusy { return GitSyncText.fetchBlocker(.busy) }
        return sync.fetchBlocker.map(GitSyncText.fetchBlocker)
    }

    /// The branch has commits the upstream lacks and the other way round: Pull refuses, "Rebase onto upstream" is offered.
    public static func isDiverged(_ branch: BranchInfo?) -> Bool {
        guard let branch, branch.upstream != nil else { return false }
        return branch.ahead > 0 && branch.behind > 0
    }

    /// Why "Rebase onto <upstream>" is off (§68.3): Pull's blockers in a rebase's words, then files under review, then
    /// uncommitted changes.
    public static func rebaseDisabledReason(sync: GitSyncState?, reviewFiles: Int, worktreeDirty: Bool) -> String? {
        if let sync {
            if sync.isBusy { return GitSyncText.rebaseBlocker(.busy) }
            if let blocker = sync.pullBlocker { return GitSyncText.rebaseBlocker(blocker) }
        }
        if reviewFiles > 0 { return String(localized: "Finish the review before rebasing — a rebase rewrites the files under review", bundle: .module) }
        if worktreeDirty { return String(localized: "Commit your changes before rebasing", bundle: .module) }
        return nil
    }

    /// Sweep 2 d.1: the commit's branch is behind its remote (`push_behind`, or ↓behind on that branch) — a push would only
    /// fail again, so the commit banner offers Pull (`git pull --no-rebase`) instead of Push now (Windows `commitNeedsPull`).
    public static func commitNeedsPull(_ commit: LastCommit, current: BranchInfo?) -> Bool {
        if commit.pushed { return false }
        if commit.pushError?.hasPrefix("push_behind:") == true { return true }
        guard let current else { return false }
        return current.name == commit.branch && current.behind > 0
    }

    /// Sweep 2 a.9: the branch menu offers Push whenever the branch is ahead of its upstream, or has none yet while `origin`
    /// exists (it is published: `git push -u origin <branch>`) — not only the commit banner, which a restart, a dismissal or
    /// a commit made in a terminal leaves out.
    public static func pushItemShown(sync: GitSyncState?, current: BranchInfo?, branch: String?) -> Bool {
        guard let sync, let current, branch != nil else { return false }
        return current.upstream != nil ? current.ahead > 0 : sync.remotes.contains("origin")
    }

    /// Why Push is off: one runs, a fetch / pull runs, or the remote has commits the branch lacks (it would be rejected).
    public static func pushDisabledReason(sync: GitSyncState?, current: BranchInfo?, pushing: Bool) -> String? {
        if pushing { return String(localized: "A push is already running", bundle: .module) }
        if sync?.isBusy == true { return GitSyncText.pullBlocker(.busy) }
        if (current?.behind ?? 0) > 0 { return String(localized: "The remote has new commits — pull first, then push", bundle: .module) }
        return nil
    }

    /// The chip's badge: "↑2 ↓3" (empty when level or without an upstream).
    public static func badge(_ branch: BranchInfo?) -> String {
        guard let branch, branch.upstream != nil else { return "" }
        var parts: [String] = []
        if branch.ahead > 0 { parts.append("↑\(branch.ahead)") }
        if branch.behind > 0 { parts.append("↓\(branch.behind)") }
        return parts.joined(separator: " ")
    }

    /// The badge's tooltip: "2 commits to push · 3 commits to pull from origin/main".
    public static func badgeHelp(_ branch: BranchInfo?) -> String? {
        guard let branch, let upstream = branch.upstream, branch.ahead > 0 || branch.behind > 0 else { return nil }
        var parts: [String] = []
        if branch.ahead > 0 { parts.append(String(localized: "\(branch.ahead) commit(s) to push", bundle: .module)) }
        if branch.behind > 0 { parts.append(String(localized: "\(branch.behind) commit(s) to pull", bundle: .module)) }
        return parts.joined(separator: " · ") + " — " + upstream
    }
}

extension AppState {
    /// `state.branches.sync`; nil from an older engine or in a folder without git (Fetch / Pull hidden).
    public var gitSync: GitSyncState? { isShadowProject ? nil : branchesInfo.sync }
    /// The checked-out branch's entry (its upstream, ahead and behind).
    public var currentBranch: BranchInfo? { branchesInfo.list.first { $0.isCurrent } }
    public var pullDisabledReason: String? { GitSyncRules.pullDisabledReason(sync: gitSync) }
    public var fetchDisabledReason: String? { GitSyncRules.fetchDisabledReason(sync: gitSync) }
    public var isBranchDiverged: Bool { GitSyncRules.isDiverged(currentBranch) }
    /// Sweep 2 a.9: the branch menu's Push is offered / why it is off.
    public var pushItemShown: Bool { GitSyncRules.pushItemShown(sync: gitSync, current: currentBranch, branch: projectInfo?.branch) }
    public var pushDisabledReason: String? { GitSyncRules.pushDisabledReason(sync: gitSync, current: currentBranch, pushing: gitPushing) }
    public var rebaseDisabledReason: String? {
        GitSyncRules.rebaseDisabledReason(sync: gitSync, reviewFiles: changedFiles.count, worktreeDirty: branchesInfo.switchBlocker == .dirtyWorktree)
    }

    /// §68.1 Fetch (every remote with `all`); the outcome — or the reason — becomes `gitSyncNotice`.
    public func fetch(all: Bool = false) async {
        guard gitSync != nil, fetchDisabledReason == nil else { return }
        gitSyncNotice = nil
        do {
            let reply = try await typedReply(.gitFetch(all: all))
            await settle()
            guard case let .fetched(r) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            gitSyncNotice = GitSyncNotice(kind: .info, text: GitSyncText.fetched(r))
        } catch {
            await settle()
            gitSyncNotice = GitSyncNotice(kind: .error, text: syncErrorText(error))
        }
    }

    /// §68.2 Pull (§68.3 with `rebase`; sweep 2 d.2 a merge commit when diverged with `merge`); the outcome — or the refusal
    /// with its files — becomes `gitSyncNotice`.
    public func pull(rebase: Bool = false, merge: Bool = false) async {
        guard gitSync != nil, pullDisabledReason == nil else { return }
        gitSyncNotice = nil
        do {
            let reply = try await typedReply(.gitPull(rebase: rebase, merge: merge))
            await settle()
            guard case let .pulled(r) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            gitSyncNotice = GitSyncNotice(kind: r.mode == .upToDate ? .info : .success, text: GitSyncText.pulled(r), paths: r.files)
        } catch {
            await settle()
            if case let .refused(message, code, refusedPaths, _)? = error as? EngineClientError {
                gitSyncNotice = .refusal(code: code, text: syncErrorText(error), paths: refusedPaths, error: message)
            } else {
                gitSyncNotice = GitSyncNotice(kind: .error, text: syncErrorText(error))
            }
        }
    }

    /// Sweep 2 a.9: `push` of the current branch from the branch menu; what went up — or why not, a `push_behind` with Pull as
    /// its way out — becomes `gitSyncNotice`.
    public func pushBranch() async {
        guard pushItemShown, pushDisabledReason == nil else { return }
        let before = currentBranch
        gitSyncNotice = nil
        gitPushing = true
        defer { gitPushing = false }
        do {
            _ = try await typedReply(.push)
            await settle()
            gitSyncNotice = GitSyncNotice(kind: .success, text: GitSyncText.pushed(before))
        } catch {
            await settle()
            var code: String?
            if case let .refused(_, refusal, _, _)? = error as? EngineClientError { code = refusal }
            gitSyncNotice = GitSyncNotice(kind: .error, text: syncErrorText(error), code: code)
        }
    }

    /// §68.4: the quiet fetch on open / window focus — the engine throttles it; nothing is shown either way.
    public func autoFetch() async {
        guard gitSync != nil, AppSettings.autoFetch(defaults: defaults) else { return }
        _ = try? await typedReply(.gitFetch(auto: true))
    }

    public func dismissGitSyncNotice() { gitSyncNotice = nil }

    private func syncErrorText(_ error: Error) -> String {
        if case let .refused(message, code, paths, _)? = error as? EngineClientError {
            return EngineMessages.refusal(code: code, error: message, paths: paths)
        }
        return error.localizedDescription
    }
}

extension AppSettings {
    /// §68.4: the quiet fetch when a project opens and when its window comes to the front (default on).
    public static func autoFetch(defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: Key.autoFetch) == nil ? true : defaults.bool(forKey: Key.autoFetch)
    }
}
