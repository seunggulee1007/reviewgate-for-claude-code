import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §75.4: the one-step task start — the plan a pasted task becomes, its steps, where it pauses, what it asks
/// the engine (and how an engine before §75 degrades) and the first prompt sent when the rule says so.
@Suite @MainActor struct TaskRunTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "TaskRunTests.\(UUID().uuidString)")! }
    private func settle() async { for _ in 0..<40 { await Task.yield() } }

    private let tracker = TaskRule(id: "t", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: .mcp,
                                   mcpServer: "tracker", fieldHints: ["project": "the task's project code"], base: "develop",
                                   branch: "feature/{project}/{taskId}", folder: "{repoParent}/{repo}-wt/{branch}", prompt: "Do {title} ({project})\n\n{summary}")

    // MARK: The plan

    @Test func aRuleMakesThePlan() throws {
        let plan = try #require(TaskStartPlan.make(input: "see https://tasks.example.com/task/12/34 please", rules: [tracker], settings: .default))
        #expect(plan.match?.rule.id == "t" && plan.input == "https://tasks.example.com/task/12/34")
        #expect(plan.read == .mcp(server: "tracker", fields: [TaskReadField(name: "project", hint: "the task's project code")]))
        #expect(plan.location == .workbench && plan.base == "develop" && plan.autoSend)

        var values = plan.values(task: nil, repoPath: "/work/acme")
        #expect(plan.missing(values) == ["project"])
        #expect(plan.branch(values) == "feature/{project}/34")
        values.fields = ["project": "acme web"]
        #expect(plan.missing(values).isEmpty)
        let branch = plan.branch(values)
        #expect(branch == "feature/acme-web/34")
        #expect(plan.folder(values, branch: branch) == "/work/acme-wt/feature/acme-web/34")
        values.summary = "Fix the cart total."
        let prompt = plan.prompt(values, task: FetchedTask(id: "34", title: "Cart total", url: plan.input))
        #expect(prompt == "Do Cart total (acme web)\n\nFix the cart total.")
    }

    @Test func noRuleFallsBackToTheTaskSettings() throws {
        var settings = TaskStartSettings(platform: .github, branchPrefix: "fix/", location: .branch)
        settings.promptTemplate = "Task {id}: {title}\n\n{summary}\n\n{body}"
        let plan = try #require(TaskStartPlan.make(input: "https://github.com/acme/widgets/issues/42", rules: [tracker], settings: settings))
        #expect(plan.match == nil && plan.location == .branch && !plan.autoSend && plan.base == nil)
        #expect(plan.read == .github(ref: "https://github.com/acme/widgets/issues/42"))
        let task = FetchedTask(id: "42", number: 42, title: "Cart total", body: "Steps", url: "https://github.com/acme/widgets/issues/42")
        let values = plan.values(task: task, repoPath: "/work/acme")
        #expect(plan.branch(values) == "fix/42-cart-total" && plan.folder(values, branch: "x") == nil && plan.missing(values).isEmpty)
        #expect(plan.prompt(values, task: task) == "Task 42: Cart total\n\nSteps")
        // A key with no tracker: no read.
        #expect(TaskStartPlan.make(input: "ACME-7", rules: [], settings: .default)?.read == TaskStartRead.none)
        // Nothing usable: no plan.
        #expect(TaskStartPlan.make(input: "  ", rules: [tracker], settings: .default) == nil)
        #expect(TaskStartPlan.make(input: "한글만", rules: [], settings: .default) == nil)
    }

    @Test func theBaseItStartsFrom() throws {
        let plan = try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/1/2", rules: [tracker], settings: .default))
        #expect(plan.from(remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"]) == ("origin/develop", true))
        #expect(plan.from(remoteDefault: "origin/main", remotes: nil) == ("origin/develop", true))
        #expect(plan.from(remoteDefault: "origin/main", remotes: ["origin/main"]) == ("develop", false))
        #expect(plan.from(remoteDefault: nil, remotes: []) == ("develop", false))
        #expect(plan.from(remoteDefault: "origin/main", remotes: []) == ("origin/develop", true))   // not listed yet
        var noBase = plan
        noBase.base = nil
        #expect(noBase.from(remoteDefault: "upstream/trunk", remotes: nil) == ("upstream/trunk", true))
        #expect(noBase.from(remoteDefault: nil, remotes: nil) == (nil, false))   // the current branch
        var remoteBase = plan
        remoteBase.base = "origin/release"
        #expect(remoteBase.from(remoteDefault: "origin/main", remotes: []) == ("origin/release", true))
        #expect(TaskStartPlan.baseProject(rule: "/work/rule", guess: "/work/guess", window: "/work/w", recent: ["/work/r"]) == "/work/rule")
        #expect(TaskStartPlan.baseProject(rule: " ", guess: "/work/guess", window: "/work/w", recent: ["/work/r"]) == "/work/guess")
        #expect(TaskStartPlan.baseProject(rule: nil, guess: nil, window: "/work/w", recent: ["/work/r"]) == "/work/w")
        #expect(TaskStartPlan.baseProject(rule: nil, guess: nil, window: nil, recent: ["/work/r"]) == "/work/r")
    }

    // MARK: The steps

    @Test func theStepsWithACheckEach() {
        var run = TaskRun(read: true, fetch: "origin/develop", location: .workbench, setup: true)
        #expect(run.steps == [.read, .fetch, .create, .setup, .open] && run.running == nil)
        #expect(run.label(.fetch).contains("origin/develop"))
        run.begin(.read)
        #expect(run.running == .read)
        run.apply(.fetch)
        #expect(run.state(.read) == .done && run.running == .fetch)
        run.apply(.create)
        run.apply(.copy)
        #expect(run.running == .setup && run.state(.create) == .done && run.created)
        run.apply(.done)
        #expect(run.state(.setup) == .done && run.running == nil && !run.finished)
        run.begin(.open)
        run.complete(.open)
        #expect(run.finished)

        let branch = TaskRun(read: false, fetch: nil, location: .branch, setup: true)
        #expect(branch.steps == [.create, .open])   // no setup for a branch, no fetch without a remote base
        #expect(branch.label(.create) != TaskRun(read: false, fetch: nil, location: .workbench, setup: false).label(.create))
        var skipped = TaskRun(read: true, fetch: nil, location: .workbench, setup: false)
        skipped.stop = .readFailed("timeout")
        skipped.skipRead()
        skipped.begin(.create)
        #expect(skipped.state(.read) == .done && skipped.stop == nil)
        for step in TaskRunStep.allCases { #expect(!TaskRun(read: true, fetch: "o/x", location: .workbench, setup: true).label(step).isEmpty) }
    }

    /// §75.4 / §74.4: the task's repository is not on this Mac — the clone is the first step of the same run, not a second sheet.
    @Test func theCloneIsTheFirstStep() {
        var run = TaskRun(clone: true, read: true, fetch: nil, location: .workbench, setup: false)
        #expect(run.steps == [.clone, .read, .create, .open])
        #expect(!run.label(.clone).isEmpty && run.label(.clone) != run.label(.read))
        let receiving = ProjectCloneProgress(path: "/work/acme/widgets", phase: .receiving, percent: 43)
        run.apply(receiving)
        #expect(run.cloneProgress == nil && run.detail(.clone) == nil)   // not running yet
        run.begin(.clone)
        run.apply(receiving)
        #expect(run.running == .clone && run.detail(.clone)?.hasSuffix("43%") == true && run.detail(.read) == nil)
        run.stop = .cloneFailed("Repository not found")
        #expect(run.detail(.clone) == nil && run.state(.clone) == .failed && !run.created)   // ✕ on it (§82.4.4), Try Again begins it again
        run.begin(.clone)
        #expect(run.stop == nil)
        run.begin(.read)
        #expect(run.state(.clone) == .done && run.detail(.clone) == nil)
        run.apply(ProjectCloneProgress(path: "/work/acme/widgets", phase: .checkout, percent: 100))
        #expect(run.cloneProgress == receiving)   // over: late progress is ignored
        // The run rebuilt after the read (the base's branches known): the clone stays checked.
        var rebuilt = TaskRun(clone: true, read: false, fetch: "origin/main", location: .branch, setup: false)
        rebuilt.begin(.fetch)
        #expect(rebuilt.state(.clone) == .done && rebuilt.steps == [.clone, .fetch, .create, .open])
        #expect(!TaskRun(read: false, fetch: nil, location: .workbench, setup: false).steps.contains(.clone))
    }

    // MARK: The engine

    private func snapshot(kind: SessionKind = .chat, turns: Int = 0, canSend: Bool = true) -> ReviewState {
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.session = SessionInfo(open: true, starting: false, sessionId: "s1", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
        s.gate = GateInfo(phase: .idle, canSend: canSend, canRequestChanges: false, blockedReason: nil, collectError: nil, pendingCount: 0,
                          changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: nil, turnEndTree: nil, lastReviewSummary: nil,
                          changedOutside: [], ignoredTouched: [], filteredByPattern: [], restored: false)
        var meta = SessionMeta(id: "s1", title: "Earlier", turns: turns)
        meta.kind = kind
        s.sessions = SessionsInfo(list: [meta], currentId: "s1", openTabIds: ["s1"])
        return s
    }

    @Test func readingTheTask() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        let ref = TaskReference.parse("https://tasks.example.com/task/12/34")
        let read = TaskStartRead.mcp(server: "tracker", fields: [TaskReadField(name: "project")])
        var asked: [EngineCommand] = []
        store.replySink = { command in
            asked.append(command)
            return .taskRead(TaskReadReply(title: "Cart total", fields: ["project": "acme"], summary: "Fix it."))
        }
        #expect(await store.readTask(read, reference: ref) == .read(FetchedTask(id: "34", title: "Cart total", url: "https://tasks.example.com/task/12/34"),
                                                                     fields: ["project": "acme"], summary: "Fix it."))
        #expect(asked == [.taskRead(ref: "https://tasks.example.com/task/12/34", server: "tracker", fields: [TaskReadField(name: "project")])])
        // An engine before §75: the values are asked inline.
        store.replySink = { _ in throw EngineClientError.refused("unknown command: task_read", code: "unknown_command") }
        #expect(await store.readTask(read, reference: ref) == .unsupported)
        store.replySink = { _ in throw EngineClientError.refused("task_read_failed:mcp_server_missing:tracker", code: "task_read_failed") }
        guard case let .failed(missing) = await store.readTask(read, reference: ref) else { Issue.record("not failed"); return }
        #expect(missing.contains("tracker"))
        store.replySink = { _ in throw EngineClientError.refused("task_read_failed:timeout", code: "task_read_failed") }
        guard case let .failed(timeout) = await store.readTask(read, reference: ref) else { Issue.record("not failed"); return }
        #expect(timeout.contains("2"))
        // Nothing to read: the reference alone.
        #expect(await store.readTask(.none, reference: ref) == .read(FetchedTask(id: "34", url: "https://tasks.example.com/task/12/34"), fields: [:], summary: ""))
    }

    @Test func creatingTheWorkbenchOrBranch() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        store.handle(.state(snapshot()))
        var asked: [EngineCommand] = []
        store.replySink = { command in
            asked.append(command)
            return .result(id: "r", ok: true, error: nil, extras: ResultExtras(existingBranch: true))
        }
        let made = await store.createTaskWorkbench(branch: "feature/acme/7", from: "origin/develop", fetch: true, path: "/work/acme-wt/feature/acme/7", prompt: "Do it")
        #expect(made == .created(URL(fileURLWithPath: "/work/acme-wt/feature/acme/7"), existingBranch: true))
        #expect(asked.first == .workbenchCreate(branch: "feature/acme/7", from: "origin/develop", path: "/work/acme-wt/feature/acme/7",
                                                options: WorkbenchCreateOptions(fetch: true, task: WorkbenchTask(text: "Do it", draft: true))))
        store.replySink = { _ in throw EngineClientError.refused("branch_in_use:/work/acme-wt/feature/acme/7", code: "branch_in_use") }
        #expect(await store.createTaskWorkbench(branch: "feature/acme/7", from: nil, fetch: false, path: nil, prompt: "") == .exists("/work/acme-wt/feature/acme/7"))
        store.replySink = { _ in throw EngineClientError.refused("fetch_failed:could not read from remote", code: "fetch_failed") }
        guard case .refused = await store.createTaskWorkbench(branch: "x", from: "origin/x", fetch: true, path: nil, prompt: "") else { Issue.record("not refused"); return }

        asked = []
        store.replySink = { command in asked.append(command); return .result(id: "r", ok: true, error: nil) }
        #expect(await store.createTaskBranch("feature/acme/7", from: "origin/develop", fetch: true) == .created(nil))
        #expect(asked == [.createBranch(name: "feature/acme/7", from: "origin/develop", fetch: true)])
    }

    @Test func cloningTheTasksRepository() async {
        let d = defaults()
        AppSettings.setNewProjectParent("/work/acme", defaults: d)
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: d)
        var asked: [EngineCommand] = []
        var preview = ProjectClonePreviewReply(url: "https://git.example.com/acme/widgets.git", repo: "acme/widgets", host: "git.example.com",
                                               name: "widgets-2", parent: "/work/acme", path: "/work/acme/widgets-2")
        store.replySink = { command in
            asked.append(command)
            if case .projectClonePreview = command { return .projectClonePreview(preview) }
            return .projectCloned(ProjectClonedReply(path: "/work/acme/widgets-2"))
        }
        let url = "https://git.example.com/acme/widgets.git"
        #expect(await store.cloneForTask(url: url, paths: ["/work/acme/old"]) == .cloned(URL(fileURLWithPath: "/work/acme/widgets-2")))
        // The preview's folder (a taken name gets -2), the repository's default branch.
        #expect(asked == [.projectClonePreview(url: url, name: nil, parent: "/work/acme", paths: ["/work/acme/old"]),
                          .projectClone(url: url, name: nil, parent: "/work/acme", branch: nil)])
        // A recent project has it after all: nothing is cloned.
        asked = []
        preview.matches = ["/work/acme/widgets"]
        #expect(await store.cloneForTask(url: url, paths: ["/work/acme/widgets"]) == .existing(URL(fileURLWithPath: "/work/acme/widgets")))
        #expect(asked.count == 1)
        preview.matches = []
        // git's refusal in the user's words (shown in the sheet with Try Again), the user's Cancel, an engine before §74.
        store.replySink = { command in
            if case .projectClonePreview = command { return .projectClonePreview(preview) }
            throw EngineClientError.refused("clone_not_found:Repository not found.", code: "clone_not_found")
        }
        guard case let .failed(why) = await store.cloneForTask(url: url, paths: []) else { Issue.record("not failed"); return }
        #expect(why.contains("Repository not found"))
        store.replySink = { command in
            if case .projectClonePreview = command { return .projectClonePreview(preview) }
            throw EngineClientError.refused("clone_cancelled", code: "clone_cancelled")
        }
        #expect(await store.cloneForTask(url: url, paths: []) == .cancelled)
        store.replySink = { _ in throw EngineClientError.refused("unknown command: project_clone_preview", code: "unknown_command") }
        guard case let .failed(old) = await store.cloneForTask(url: url, paths: []) else { Issue.record("not failed"); return }
        #expect(old.contains("update ReviewGate"))
    }

    @Test func aRuleThatSendsSendsOnceTheChatIsReady() async {
        let d = defaults()
        AppSettings.setNewChatKind(.chat, defaults: d)
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: d)
        store.handle(.state(snapshot(canSend: false)))
        var fired: [EngineCommand] = []
        store.commandSink = { fired.append($0) }
        store.replySink = { _ in .result(id: "r", ok: true, error: nil) }
        store.deliverFirstPrompt("Do it", terminal: false, send: true)
        await settle()
        #expect(!fired.contains { if case .send = $0 { return true }; return false })   // not ready yet
        store.handle(.state({ var s = snapshot(canSend: true); s.seq = 2; return s }()))
        for _ in 0..<20 where !fired.contains(where: { if case .send = $0 { return true }; return false }) { try? await Task.sleep(for: .milliseconds(100)) }
        #expect(fired.contains { if case let .send(text, _, _, _) = $0 { return text == "Do it" }; return false })
        #expect(store.taskForComposer == nil)   // sent, not left as a draft
    }

    @Test func aTerminalChatGetsItPastedThenEnter() async {
        let store = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults())
        store.handle(.state(snapshot(kind: .terminal)))
        store.commandSink = { _ in }
        var submitted: [String] = []
        var pasted: [String] = []
        var ready = false
        store.onTerminalPaste = { pasted.append($0); return nil }
        store.onTerminalSubmit = { submitted.append($0); return nil }
        store.terminalInputBlocker = { ready ? nil : "not yet" }
        store.deliverFirstPrompt("Do it", terminal: true, send: true)
        await settle()
        #expect(submitted.isEmpty)
        ready = true
        for _ in 0..<20 where submitted.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
        #expect(submitted == ["Do it"] && pasted.isEmpty)
    }

    @Test func theHandoffToTheWindowThatOpens() {
        let handoff = TaskStartHandoff()
        let folder = URL(fileURLWithPath: "/work/acme-wt/feature/acme/7")
        let now = Date()
        #expect(!handoff.takeSendDraft(for: folder, now: now))
        handoff.sendDraft(for: folder, now: now)
        #expect(handoff.takeSendDraft(for: URL(fileURLWithPath: "/work/acme-wt/feature/acme/7/"), now: now))
        #expect(!handoff.takeSendDraft(for: folder, now: now))   // once
        handoff.post("Do it", send: true, for: folder, now: now)
        #expect(handoff.takePrompt(for: folder, now: now.addingTimeInterval(16 * 60)) == nil)   // too late
        handoff.post("Do it", send: false, for: folder, now: now)
        let taken = handoff.takePrompt(for: folder, now: now)
        #expect(taken?.text == "Do it" && taken?.send == false)
    }
}
