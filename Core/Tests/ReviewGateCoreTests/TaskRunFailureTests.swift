import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82.4.4: a run marks the step that failed — never the one before it — with its fix right under it: a
/// failed fetch (다시 시도 / 가지고 있는 <base>로 시작), changes that cannot come along, a stash that failed, a folder that
/// slipped through, this task's workbench, anything else (다시 시도). The current branch makes nothing; the commands the run
/// sends carry the sheet's choice and require their fetch.
@Suite @MainActor struct TaskRunFailureTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "TaskRunFailureTests.\(UUID().uuidString)")! }
    private func refused(_ message: String, code: String? = nil, paths: [String] = []) -> EngineClientError {
        .refused(message, code: code, paths: paths)
    }

    private func snapshot() -> ReviewState {
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        return s
    }

    // MARK: The steps

    @Test func theCurrentBranchMakesNothing() {
        let run = TaskRun(clone: true, read: true, fetch: "origin/develop", mode: .current, setup: true)
        #expect(run.steps == [.clone, .read, .open] && run.base == nil && run.mode == .current && run.location == .branch)
        #expect(TaskRun(read: false, fetch: nil, mode: .current, setup: false).steps == [.open])
        #expect(TaskRun(read: false, fetch: "origin/develop", mode: .workbench, setup: true).steps == [.fetch, .create, .setup, .open])
        var opening = TaskRun(read: false, fetch: nil, mode: .branch, setup: false)
        let creating = opening.label(.create)
        opening.opensExisting = true
        #expect(opening.label(.create) != creating && !opening.label(.create).isEmpty)
    }

    @Test func theFailedStepIsMarkedAndAFixStartsItAgain() {
        var run = TaskRun(read: true, fetch: "origin/develop", mode: .branch, setup: false)
        run.begin(.read)
        run.begin(.fetch)
        let failure = TaskRunFailure(step: .fetch, why: "offline", fixes: [.retry, .withoutFetch("origin/develop")])
        run.stop = .failed(failure)
        #expect(run.state(.read) == .done && run.state(.fetch) == .failed && run.state(.create) == .waiting && run.running == nil)
        #expect(run.stop?.failedStep == .fetch && !run.created)
        // The create step failed while the fetch it covers ran: the create is marked, the fetch is done.
        run.stop = .failed(TaskRunFailure(step: .create, why: "conflict"))
        #expect(run.state(.fetch) == .done && run.state(.create) == .failed)
        // Refused before the fetch it asked for (§82.1's order): the fetch never ran — it waits, never ✓.
        for refusal in ["path_exists:/work/acme-1", "branch_in_use:/work/acme-T-1", "invalid_branch_name:x..y", "switch_blocked:running"] {
            var early = TaskRun(read: true, fetch: "origin/develop", mode: .workbench, setup: false)
            early.begin(.fetch)
            early.stop = .failed(TaskRunFailure.make(refused(refusal), TaskRunFailureContext(mode: .workbench, from: "origin/develop", fetched: true)))
            #expect(early.state(.read) == .done && early.state(.fetch) == .waiting && early.state(.create) == .failed, "\(refusal)")
        }
        // A fix starts the step again: the ✕ goes, what follows waits.
        run.begin(.fetch)
        #expect(run.state(.fetch) == .running && run.state(.create) == .waiting && run.stop == nil)
        run.complete(.create)
        #expect(run.created)
        // A read that failed is ✕ too; a missing value is a pause, not a failure.
        var read = TaskRun(read: true, fetch: nil, mode: .workbench, setup: false)
        read.begin(.read)
        read.stop = .readFailed("timeout")
        #expect(read.state(.read) == .failed)
        read.stop = .missing(["project"])
        #expect(TaskRunStop.missing(["project"]).failedStep == nil && TaskRunStop.cancelled(created: true).failedStep == nil)
    }

    @Test func notesUnderTheCreateStep() {
        var run = TaskRun(read: false, fetch: nil, mode: .branch, setup: false)
        run.changed = .left(on: "main", stash: "abc")
        #expect(run.note(.create) == nil)   // not done yet
        run.complete(.create)
        #expect(run.note(.create)?.contains("main") == true && run.note(.open) == nil)
        run.changed = .brought
        #expect(run.note(.create) == TaskBranchChanged.brought.note)
        var made = TaskRun(read: false, fetch: nil, mode: .workbench, setup: false)
        made.freeFolder = "/work/acme-7-ACME-7"
        made.complete(.create)
        #expect(made.note(.create)?.contains("acme-7-ACME-7") == true)
    }

    // MARK: Which step, which fix

    @Test func aFailedFetchIsTheFetchSteps() {
        let context = TaskRunFailureContext(mode: .branch, from: "origin/develop", fetched: true, hasBase: true, current: "main")
        let fetch = TaskRunFailure.make(refused("fetch_failed:could not read from remote", code: "fetch_failed"), context)
        #expect(fetch.step == .fetch && fetch.why.contains("could not read from remote"))
        #expect(fetch.fixes == [.retry, .withoutFetch("origin/develop")])
        // No copy of the base to start from: only again.
        var noCopy = context
        noCopy.hasBase = false
        #expect(TaskRunFailure.make(refused("fetch_failed", code: "fetch_failed"), noCopy).fixes == [.retry])
        #expect(!TaskRunFailure.make(refused("fetch_failed", code: "fetch_failed"), noCopy).why.isEmpty)
        // Anything else while the fetch step showed is the create step's.
        #expect(TaskRunFailure.make(refused("fatal: a branch named 'x' already exists", code: "branch_failed"), context).step == .create)
    }

    @Test func changesThatCannotComeAlong() {
        let context = TaskRunFailureContext(mode: .branch, from: "origin/develop", fetched: true, current: "main", changes: .bring)
        let conflict = TaskRunFailure.make(refused("changes_conflict:dev.txt, new.txt", code: "changes_conflict", paths: ["dev.txt", "new.txt"]), context)
        #expect(conflict.step == .create && conflict.paths == ["dev.txt", "new.txt"])
        #expect(conflict.fixes == [.leave(on: "main"), .newFolder])
        #expect(conflict.why.replacingOccurrences(of: "\u{2060}", with: "").contains("dev.txt"))
        // Leaving failed on a file the ignore patterns keep: so would bringing — only a new folder.
        var leaving = context
        leaving.changes = .leave
        #expect(TaskRunFailure.make(refused("changes_conflict:.omc/x", code: "changes_conflict", paths: [".omc/x"]), leaving).fixes == [.newFolder])
        let stash = TaskRunFailure.make(refused("stash_failed:boom", code: "stash_failed"), leaving)
        #expect(stash.fixes == [.bring, .newFolder] && stash.why.contains("boom"))
        // A workbench is offered no new folder: it is one.
        #expect(TaskRunFailure.make(refused("switch_blocked:pendingReview", code: "switch_blocked"), TaskRunFailureContext(mode: .workbench)).fixes == [.retry])
        #expect(TaskRunFailure.make(refused("switch_blocked:pendingReview", code: "switch_blocked"), context).fixes == [.retry, .newFolder])
    }

    @Test func aFolderOrAWorkbenchThatIsThere() {
        let slipped = TaskRunFailure.make(refused("path_exists:/work/acme-7", code: "path_exists"),
                                          TaskRunFailureContext(mode: .workbench, free: "/work/acme-7-2"))
        #expect(slipped.step == .create && slipped.fixes == [.folder("/work/acme-7-2")] && slipped.why.contains("/work/acme-7"))
        #expect(TaskRunFailure.make(refused("path_exists:/work/acme-7", code: "path_exists"), TaskRunFailureContext(mode: .workbench)).fixes == [.retry])
        let inUse = TaskRunFailure.make(refused("branch_in_use:/work/acme-wt/7", code: "branch_in_use"), TaskRunFailureContext(mode: .workbench))
        #expect(inUse.fixes == [.open("/work/acme-wt/7")] && inUse.why == TaskStartNotice.workbenchExists("").text)
        let other = TaskRunFailure.make(refused("invalid_branch_name:a b"), TaskRunFailureContext(mode: .branch))
        #expect(other.step == .create && other.fixes == [.retry] && !other.why.isEmpty)
    }

    @Test func whatTheCheckFoundAtStart() {
        #expect(TaskRunFailure.make(.branchExists(name: "x", free: "x-2"))?.fixes == [.openExisting, .otherName("x-2")])
        #expect(TaskRunFailure.make(.branchOnRemote(name: "x", remote: "origin/x", free: "x-2"))?.fixes == [.fromRemote("origin/x"), .otherName("x-2")])
        #expect(TaskRunFailure.make(.startsFromRemote("origin/x")) == nil)
        #expect(TaskRunFix.fromRemote("origin/x").label.contains("origin/x") && TaskRunFix.fromRemote("origin/x").help.contains("origin/x"))
        #expect(TaskRunFailure.make(.branchIsCurrent("main"))?.fixes == [.currentBranch])
        #expect(TaskRunFailure.make(.branchElsewhere(name: "x", path: "/work/x", free: "x-2"))?.fixes == [.open("/work/x"), .otherName("x-2")])
        #expect(TaskRunFailure.make(.workbenchExists("/work/x"))?.fixes == [.open("/work/x")])
        #expect(TaskRunFailure.make(.reviewPending(2))?.fixes == [.retry, .newFolder])
        #expect(TaskRunFailure.make(.folderUnusable("/x"))?.fixes == [])
        #expect(TaskRunFailure.make(.uncommitted(count: 1, current: "main")) == nil && TaskRunFailure.make(.freeFolder(taken: "/a", free: "/b")) == nil)
        for fix: TaskRunFix in [.retry, .withoutFetch("origin/develop"), .leave(on: "main"), .bring, .newFolder, .currentBranch, .folder("/work/acme-7-2"),
                                .open("/work/x"), .openExisting, .otherName("x-2")] {
            #expect(!fix.label.isEmpty && !fix.help.isEmpty, "\(fix)")
        }
        #expect(TaskRunFix.withoutFetch("origin/develop").label.contains("origin/develop") && TaskRunFix.folder("/work/acme-7-2").label.contains("acme-7-2"))
    }

    // MARK: What the run sends

    @Test func theCommandsCarryTheChoice() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        store.handle(.state(snapshot()))
        var asked: [EngineCommand] = []
        store.replySink = { command in
            asked.append(command)
            return .result(id: "r", ok: true, error: nil, extras: ResultExtras(changes: "left", stash: "abc"))
        }
        #expect(await store.createTaskBranch("feature/acme/7", from: "origin/develop", fetch: true, requireFetch: true, changes: .leave)
            == .created(.left(on: "main", stash: "abc")))
        #expect(asked == [.createBranch(name: "feature/acme/7", from: "origin/develop", fetch: true, changes: .leave, requireFetch: true)])
        asked = []
        // Without a fetch there is nothing to require.
        store.replySink = { command in asked.append(command); return .result(id: "r", ok: true, error: nil, extras: ResultExtras(changes: "brought")) }
        #expect(await store.createTaskBranch("x", from: "develop", fetch: false, requireFetch: true, changes: .bring) == .created(.brought))
        #expect(asked == [.createBranch(name: "x", from: "develop", fetch: nil, changes: .bring, requireFetch: nil)])
        asked = []
        // "그 브랜치 열기": switch_branch with the choice.
        store.replySink = { command in asked.append(command); return .result(id: "r", ok: true, error: nil) }
        #expect(await store.switchTaskBranch("feature/acme/7", changes: .leave) == .created(nil))
        #expect(asked == [.switchBranch(name: "feature/acme/7", changes: .leave)])
        // A refusal comes back whole, for TaskRunFailure.
        let conflict = EngineClientError.refused("changes_conflict:dev.txt", code: "changes_conflict", paths: ["dev.txt"])
        store.replySink = { _ in throw conflict }
        #expect(await store.createTaskBranch("x", from: "origin/develop", fetch: true, changes: .bring) == .refused(conflict))
        #expect(await store.switchTaskBranch("x", changes: .bring) == .refused(conflict))

        asked = []
        store.replySink = { command in asked.append(command); return .result(id: "r", ok: true, error: nil) }
        _ = await store.createTaskWorkbench(branch: "feature/acme/7", from: "origin/develop", fetch: true, requireFetch: true, path: "/work/acme-7", prompt: "")
        #expect(asked.first == .workbenchCreate(branch: "feature/acme/7", from: "origin/develop", path: "/work/acme-7",
                                                options: WorkbenchCreateOptions(fetch: true, requireFetch: true)))
        let fetch = EngineClientError.refused("fetch_failed:offline", code: "fetch_failed")
        store.replySink = { _ in throw fetch }
        #expect(await store.createTaskWorkbench(branch: "x", from: "origin/x", fetch: true, requireFetch: true, path: nil, prompt: "") == .refused(fetch))
    }
}
