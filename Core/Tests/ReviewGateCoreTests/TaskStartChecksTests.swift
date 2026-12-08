import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82.4.3: what Start would run into, said before Start with its fix — uncommitted changes (the choice,
/// remembered per project), a review waiting or Claude working in the base project's window, the branch already there,
/// this task's workbench there, a taken folder (the free one is used) — and Start waiting only with a reason.
@Suite @MainActor struct TaskStartChecksTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "TaskStartChecksTests.\(UUID().uuidString)")! }

    private func check(uncommitted: Int = 0, branch: TaskStartCheckReply.Branch? = nil, folder: TaskStartCheckReply.Folder? = nil) -> TaskStartCheckReply {
        TaskStartCheckReply(path: "/work/acme", current: "main", uncommitted: uncommitted, branches: ["main", "develop", "feature/acme/7"],
                            remotes: ["origin/main"], remoteDefault: "origin/main", branch: branch, folder: folder)
    }

    private func evaluate(_ mode: TaskStartMode, _ check: TaskStartCheckReply?, branch: String = "feature/acme/7",
                          blocker: BranchSwitchBlocker? = nil, opensExisting: Bool = false, base: String? = nil) -> TaskStartReadiness {
        TaskStartChecks.evaluate(mode: mode, branch: branch, check: check, windowBlocker: blocker, opensExisting: opensExisting, base: base)
    }

    @Test func nothingInTheWay() {
        let ready = evaluate(.branch, check(branch: .init(name: "feature/acme/7")))
        #expect(ready == TaskStartReadiness())
        #expect(evaluate(.workbench, check(folder: .init(path: "/work/acme-7", state: .free))) == TaskStartReadiness())
        #expect(evaluate(.workbench, check(folder: .init(path: "/work/acme-7", state: .empty))) == TaskStartReadiness())
        #expect(evaluate(.branch, nil) == TaskStartReadiness())   // not asked yet
        // The current branch makes nothing: there is nothing to check.
        #expect(evaluate(.current, check(uncommitted: 4), branch: "") == TaskStartReadiness())
    }

    @Test func uncommittedChangesAreAChoiceNotABlock() {
        let ready = evaluate(.branch, check(uncommitted: 3, branch: .init(name: "feature/acme/7")))
        #expect(ready.notices == [.uncommitted(count: 3, current: "main")] && ready.blocker == nil)
        #expect(!TaskStartNotice.uncommitted(count: 3, current: "main").text.isEmpty)
        // A workbench leaves this folder's changes as they are: nothing to ask.
        #expect(evaluate(.workbench, check(uncommitted: 3)).notices.isEmpty)
        // The words of the choice, and the choice remembered per project (default: leave them).
        #expect(BranchChanges.leave.label(current: "main").contains("main") && !BranchChanges.bring.label(current: "main").isEmpty)
        #expect(BranchChanges.leave.help(current: "main").contains("main"))
        let d = defaults()
        #expect(AppSettings.taskStartChanges(root: "/work/acme", defaults: d) == .leave)
        AppSettings.setTaskStartChanges(.bring, root: "/work/acme/", defaults: d)
        #expect(AppSettings.taskStartChanges(root: "/work/acme", defaults: d) == .bring)
        #expect(AppSettings.taskStartChanges(root: "/work/widgets", defaults: d) == .leave)
        AppSettings.setTaskStartChanges(.bring, root: nil, defaults: d)
        #expect(AppSettings.taskStartChanges(root: nil, defaults: d) == .leave)
        d.set(try? JSONEncoder().encode(["/work/acme": "workbench"]), forKey: AppSettings.Key.projectTaskStartChanges)
        #expect(AppSettings.taskStartChanges(root: "/work/acme", defaults: d) == .leave)
    }

    @Test func aReviewOrClaudeInTheWindowWaits() {
        let review = evaluate(.branch, check(uncommitted: 2), blocker: .pendingReview(4))
        #expect(review.notices.contains(.reviewPending(4)) && review.blocker == TaskStartNotice.reviewPending(4).text)
        #expect(review.blocker?.contains("4") == true)
        let working = evaluate(.branch, check(), blocker: .running)
        #expect(working.notices == [.working] && working.blocker == TaskStartNotice.working.text)
        // A dirty tree is the changes' choice, not a block; a workbench does not care.
        #expect(evaluate(.branch, check(), blocker: .dirtyWorktree).blocker == nil)
        #expect(evaluate(.workbench, check(), blocker: .pendingReview(4)).blocker == nil)
    }

    @Test func theBranchIsThere() {
        let exists = evaluate(.branch, check(branch: .init(name: "feature/acme/7", exists: true)))
        #expect(exists.notices == [.branchExists(name: "feature/acme/7", free: "feature/acme/7-2")])
        #expect(exists.blocker == TaskStartNotice.branchExists(name: "", free: "").text)
        // "그 브랜치 열기": Start checks it out, nothing waits; the changes are asked about as for a new branch.
        let opening = evaluate(.branch, check(uncommitted: 1, branch: .init(name: "feature/acme/7", exists: true)), opensExisting: true)
        #expect(opening.notices == [.uncommitted(count: 1, current: "main"), .opensExisting("feature/acme/7")] && opening.blocker == nil)
        // The branch checked out here: the current branch as it is is the way.
        let here = evaluate(.branch, check(uncommitted: 2, branch: .init(name: "main", exists: true, worktree: "/work/acme")), branch: "main")
        #expect(here.notices == [.branchIsCurrent("main")] && here.blocker != nil)
        // Checked out in another folder: open that one, or another name.
        let elsewhere = evaluate(.branch, check(branch: .init(name: "feature/acme/7", exists: true, worktree: "/work/acme-wt/7")))
        #expect(elsewhere.notices == [.branchElsewhere(name: "feature/acme/7", path: "/work/acme-wt/7", free: "feature/acme/7-2")])
        #expect(elsewhere.blocker != nil)
        // A check for another name (the field changed since) says nothing about this one.
        #expect(evaluate(.branch, check(branch: .init(name: "feature/acme/7", exists: true)), branch: "feature/acme/8").notices.isEmpty)
        // A workbench checks out a branch that is there into its folder (§75.3): fine.
        #expect(evaluate(.workbench, check(branch: .init(name: "feature/acme/7", exists: true))).blocker == nil)
    }

    @Test func theBranchIsOnlyOnTheRemote() {
        // 0.6.1: a new branch of that name from another base would part from it — start from it, or another name.
        let remoteOnly = TaskStartCheckReply.Branch(name: "feature/acme/9", remote: "origin/feature/acme/9")
        for mode in [TaskStartMode.branch, .workbench] {
            let waits = evaluate(mode, check(branch: remoteOnly), branch: "feature/acme/9", base: "origin/main")
            #expect(waits.notices == [.branchOnRemote(name: "feature/acme/9", remote: "origin/feature/acme/9", free: "feature/acme/9-2")])
            #expect(waits.blocker == TaskStartNotice.branchOnRemote(name: "", remote: "", free: "").text)
            // From it: said, nothing waits.
            let from = evaluate(mode, check(branch: remoteOnly), branch: "feature/acme/9", base: "origin/feature/acme/9")
            #expect(from.notices == [.startsFromRemote("origin/feature/acme/9")] && from.blocker == nil)
            #expect(from.notices[0].text.contains("origin/feature/acme/9"))
        }
        // The changes are still asked about first; an older engine (no `remote`) says nothing.
        let dirty = evaluate(.branch, check(uncommitted: 2, branch: remoteOnly), branch: "feature/acme/9")
        #expect(dirty.notices.first == .uncommitted(count: 2, current: "main") && dirty.blocker != nil)
        #expect(evaluate(.branch, check(branch: .init(name: "feature/acme/9")), branch: "feature/acme/9").notices.isEmpty)
    }

    @Test func anotherNameNextToARemoteOnlyBranchIsNoRemoteBranchEither() {
        // 0.6.1: "다른 이름 쓰기" skips `<remote>/<name>` names too — never another branch only on the remote.
        let reply = TaskStartCheckReply(path: "/work/acme", current: "main", uncommitted: 0, branches: ["main"],
                                        remotes: ["origin/main", "origin/feature/acme/9-2", "upstream/feature/acme/9-3"], remoteDefault: "origin/main",
                                        branch: .init(name: "feature/acme/9", remote: "origin/feature/acme/9"))
        let waits = evaluate(.branch, reply, branch: "feature/acme/9", base: "origin/main")
        #expect(waits.notices == [.branchOnRemote(name: "feature/acme/9", remote: "origin/feature/acme/9", free: "feature/acme/9-4")])
        #expect(TaskBranchName.remoteNames(["origin/feature/x", "upstream/y", "nohost", "origin/"]) == ["feature/x", "y"])
    }

    @Test func startingFromTheRemoteCopyFetchesIt() {
        // 0.6.1: remote refs are as of the last fetch — from the task branch's copy on the remote, fetched first (the list
        // may not show it: `TaskStartPlan.from` would not know it is a remote branch).
        let reply = check(branch: .init(name: "feature/acme/9", remote: "upstream/feature/acme/9"))
        #expect(TaskStartChecks.startsFromRemoteCopy(from: "upstream/feature/acme/9", branch: "feature/acme/9", check: reply))
        #expect(!TaskStartChecks.startsFromRemoteCopy(from: "origin/main", branch: "feature/acme/9", check: reply))
        #expect(!TaskStartChecks.startsFromRemoteCopy(from: "upstream/feature/acme/9", branch: "feature/acme/10", check: reply))
        #expect(!TaskStartChecks.startsFromRemoteCopy(from: nil, branch: "feature/acme/9", check: reply))
        #expect(!TaskStartChecks.startsFromRemoteCopy(from: "upstream/feature/acme/9", branch: "feature/acme/9", check: nil))
    }

    @Test func theBranchIsOnlyOnAnotherRemote() {
        // 0.6.1: a fork's upstream — named in the notice, and the branch made from it does not track it (pushes go to origin).
        let upstream = TaskStartCheckReply.Branch(name: "feature/acme/9", remote: "upstream/feature/acme/9")
        let waits = evaluate(.branch, check(branch: upstream), branch: "feature/acme/9", base: "origin/main")
        let notice = TaskStartNotice.branchOnRemote(name: "feature/acme/9", remote: "upstream/feature/acme/9", free: "feature/acme/9-2")
        #expect(waits.notices == [notice])
        #expect(notice.text.contains("upstream") && notice.text != TaskStartNotice.branchOnRemote(name: "", remote: "origin/x", free: "").text)
        #expect(TaskStartNotice.otherRemote("upstream/feature/acme/9") == "upstream")
        #expect(TaskStartNotice.otherRemote("origin/feature/acme/9") == nil && TaskStartNotice.otherRemote("") == nil)
        #expect(TaskRunFix.fromRemote("upstream/x").help.contains("upstream/x"))
        #expect(TaskRunFix.fromRemote("upstream/x").help != TaskRunFix.fromRemote("origin/x").help.replacingOccurrences(of: "origin/x", with: "upstream/x"))
    }

    @Test func thisTasksWorkbenchIsThere() {
        let byBranch = evaluate(.workbench, check(branch: .init(name: "feature/acme/7", exists: true, worktree: "/work/acme-wt/7"),
                                                 folder: .init(path: "/work/acme-wt/7", state: .worktree, branch: "feature/acme/7")))
        #expect(byBranch.notices == [.workbenchExists("/work/acme-wt/7")] && byBranch.blocker == TaskStartNotice.workbenchExists("").text)
        // The branch checked out in the base folder itself is no workbench of this task's: it is this window's branch now.
        let base = evaluate(.workbench, check(branch: .init(name: "feature/acme/7", exists: true, worktree: "/work/acme/")))
        #expect(base.notices == [.branchIsCurrent("feature/acme/7")] && base.blocker != nil)
    }

    @Test func aTakenFolderIsNeverARefusalWhileAFreeOneExists() {
        for state in [TaskStartFolderState.taken, .file] {
            let ready = evaluate(.workbench, check(folder: .init(path: "/work/acme-7", state: state, free: "/work/acme-7-ACME-7")))
            #expect(ready.notices == [.freeFolder(taken: "/work/acme-7", free: "/work/acme-7-ACME-7")])
            #expect(ready.folder == "/work/acme-7-ACME-7" && ready.blocker == nil)
            #expect(ready.notices.first?.text.contains("acme-7-ACME-7") == true && ready.notices.first?.isFolder == true)
        }
        // A worktree of another branch there: the same.
        let other = evaluate(.workbench, check(branch: .init(name: "feature/acme/7"),
                                               folder: .init(path: "/work/acme-7", state: .worktree, branch: "feature/acme/1", free: "/work/acme-7-2")))
        #expect(other.folder == "/work/acme-7-2" && other.blocker == nil)
        // None free, or nowhere to make one: the reason, and Start waits with it.
        let none = evaluate(.workbench, check(folder: .init(path: "/work/acme-7", state: .taken)))
        #expect(none.notices == [.folderUnusable("/work/acme-7")] && none.blocker?.contains("/work/acme-7") == true)
        #expect(evaluate(.workbench, check(folder: .init(path: "/locked/x", state: .unwritable))).blocker != nil)
    }

    @Test func anInvalidNameOrNoGit() {
        let bad = evaluate(.branch, check(branch: nil), branch: "my branch")
        #expect(bad.branchProblem == TaskBranchNameProblem.space.localizedDescription && bad.blocker == bad.branchProblem)
        #expect(evaluate(.workbench, check(), branch: "").blocker == TaskBranchNameProblem.empty.localizedDescription)
        // A name that still waits for a value is checked once it has it.
        #expect(evaluate(.branch, check(), branch: "feature/{project}/7").blocker == nil)
        // A folder without git starts only on what is there.
        let plain = TaskStartCheckReply(path: "/work/notes", git: false)
        #expect(evaluate(.branch, plain).blocker == TaskStartModeText.notGit)
        #expect(evaluate(.current, plain, branch: "") == TaskStartReadiness())
    }

    @Test func askingTheEngine() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        var asked: [EngineCommand] = []
        let reply = check(uncommitted: 1)
        store.replySink = { command in asked.append(command); return .taskStartCheck(reply) }
        let outcome = await store.taskStartCheck(path: "/work/acme", branch: "feature/acme/7", folder: nil, location: .managed, taskId: "7")
        #expect(outcome == .checked(reply))
        #expect(asked == [.taskStartCheck(path: "/work/acme", branch: "feature/acme/7", folder: nil, location: .managed, taskId: "7")])
        // An engine before §82.3: no notices, the run's own refusals stay the guard.
        store.replySink = { _ in throw EngineClientError.refused("unknown command: task_start_check", code: "unknown_command") }
        guard case .unavailable = await store.taskStartCheck(path: "/work/acme", branch: nil, folder: nil, location: nil, taskId: nil) else {
            Issue.record("not unavailable"); return
        }
    }
}
