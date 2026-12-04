import SwiftUI
import AppKit
import ReviewGateCore

// MARK: task-rules — docs/PROTOCOL.md §75.4: "업무로 시작" in one step, from the window with no project and from a project's
// start screen alike. One field; the rule that matches (or today's settings), the base project and the branch / folder
// show at once; Start reads the task, gets the latest code, makes the workbench (or branch), runs the setup and opens it —
// the steps listed with a check each. The base project's engine does the work: this window's, the window that has it open,
// or one opened in the background just for this — or, for a task whose repository no recent project has, the clone of it
// (the first step, "Cloning the repository…"). The end is ONE window on the new work: no second task sheet, ever.
// Core `TaskStartPlan` / `TaskRun` decide; this view shows them.

/// The fixed states the screenshot tour shows (nil: the live sheet).
struct TaskRunSheetShot {
    var run: TaskRun?
    var values: [String: String] = [:]
    /// The rules matched (nil: the stored ones).
    var rules: [TaskRule]?
    /// The repository the base row clones (nil: a project on this Mac).
    var cloneRepo: String?
}

struct TaskRunSheet: View {
    /// What the window that presented the sheet does once it is done.
    enum Outcome {
        /// The work is in this window (a branch here) or in another window already brought forward.
        case done
        /// This window (it had no project) opens `URL`.
        case switchTo(URL)
        /// `URL` opens in a window of its own (or the one that has it comes forward).
        case openWindow(URL)
    }

    var initialRef: String = ""
    var shot: TaskRunSheetShot?
    let onFinished: (Outcome) -> Void

    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openSettings) private var openSettings

    @State private var refText = ""
    /// What the rules were matched against (a paste at once, typing 0.3 s after it stops).
    @State private var matchedText = ""
    @State private var rules: [TaskRule] = []
    @State private var recent: [URL] = []
    @State private var matches = ProjectMatchesReply()
    @State private var matching = false
    @State private var chosenBase: URL?
    /// "<owner/repo> 클론…": the base project is this repository, cloned as the run's first step (§74.4).
    @State private var cloneRepo: String?

    @State private var run: TaskRun?
    /// The plan and base frozen when Start was pressed (base nil: cloned first).
    @State private var started: (plan: TaskStartPlan, base: URL?)?
    @State private var task: FetchedTask?
    @State private var readFields: [String: String] = [:]
    @State private var summary = ""
    @State private var readDone = false
    @State private var inline: [String: String] = [:]
    @State private var cancelled = false
    @State private var worker: Task<Void, Never>?
    @State private var engine: TaskRunEngine?
    @State private var createdURL: URL?
    @FocusState private var refFocused: Bool
    /// §75.11: this sheet among the task sheets on screen (`TaskLinkInbox`).
    @State private var sheetId = UUID()

    // MARK: What the field says

    /// The window's own repository (its main worktree), nil without a project.
    private var windowRoot: String? { store.projectURL == nil ? nil : store.flowSettingsRoot ?? store.projectURL?.path }

    private func settings(for base: String?) -> TaskStartSettings {
        if let base, base == windowRoot { return store.taskStartSettings }
        return AppSettings.taskStartSettings(root: base)
    }

    private var preliminary: TaskStartPlan? {
        TaskStartPlan.make(input: matchedText, rules: rules, settings: settings(for: windowRoot))
    }

    private var basePath: String? {
        if let chosenBase { return chosenBase.path }
        if cloneRepo != nil { return nil }
        return TaskStartPlan.baseProject(rule: preliminary?.match?.rule.project, guess: matches.guess, window: windowRoot, recent: recent.map(\.path))
    }

    /// The plan with the base project's own settings (the fallback's prefix and template are per project).
    private var plan: TaskStartPlan? {
        started?.plan ?? TaskStartPlan.make(input: matchedText, rules: rules, settings: settings(for: basePath))
    }

    private var busy: Bool { run != nil && run?.stop == nil && !(run?.finished ?? false) }

    private var values: TaskRuleValues {
        guard let plan else { return TaskRuleValues() }
        var fields = readFields
        for (k, v) in inline where !v.trimmingCharacters(in: .whitespaces).isEmpty { fields[k] = v }
        if let shot { for (k, v) in shot.values { fields[k] = v } }
        return plan.values(task: task, fields: fields, repoPath: started?.base?.path ?? basePath, summary: summary)
    }

    private var startBlocker: String? {
        if busy { return String(localized: "Starting…") }
        guard plan != nil else { return String(localized: "Enter a task id or link") }
        if basePath == nil, cloneRepo == nil { return String(localized: "Choose the project the task belongs to") }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Start from a task").font(.headline)
            TextField("Paste a task link or number", text: $refText, prompt: Text("Paste a task link or number"))
                .textFieldStyle(.roundedBorder)
                .focused($refFocused)
                .disabled(run != nil)
                .onSubmit { if startBlocker == nil, run == nil { start() } }
                .help(run != nil ? String(localized: "Starting…") : String(localized: "A task link, key or number — the first rule that matches it says what happens"))
                .accessibilityIdentifier("Task run reference")
            ruleLine
            if plan != nil {
                baseRow
                previewLine
            }
            if let run {
                stepsList(run)
            }
            stopSection
            buttons
        }
        .padding(20)
        .frame(width: 540)
        .interactiveDismissDisabled(busy)
        .onAppear {
            rules = shot?.rules ?? AppSettings.taskRules()
            recent = RecentProjects.entries().filter(\.exists).map(\.url)
            if refText.isEmpty, !initialRef.isEmpty {
                refText = initialRef
                matchedText = initialRef
            }
            if let shot { run = shot.run; inline = shot.values; cloneRepo = shot.cloneRepo }
            refFocused = true
            TaskLinkInbox.shared.sheets.append(sheetId)
        }
        .onDisappear {
            TaskLinkInbox.shared.sheets.removeAll { $0 == sheetId }
            releaseEngine()
        }
        // §75.11: a task link while this sheet is open fills its field — never a second sheet; once started, it is dropped.
        .onChange(of: TaskLinkInbox.shared.replacement) { _, link in
            guard let link, link.sheet == sheetId else { return }
            TaskLinkInbox.shared.replacement = nil
            if run == nil {
                refText = link.ref
            } else {
                FolderHandoffRouter.logTaskLink("dropped: the task sheet has already started")
            }
        }
        .task(id: refText) { await follow() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Task run sheet")
    }

    // MARK: Rows

    @ViewBuilder
    private var ruleLine: some View {
        if let plan {
            if let match = plan.match {
                Label(String(localized: "Rule: \(match.rule.displayName)"), systemImage: "checkmark.seal.fill")
                    .font(.caption).foregroundStyle(.green)
                    .lineLimit(1).truncationMode(.middle)
                    .help(match.rule.patterns.joined(separator: "\n"))
                    .accessibilityIdentifier("Task run rule")
            } else {
                HStack(spacing: 8) {
                    Label("No rule matches — starting with the default settings", systemImage: "info.circle")
                        .font(.caption).foregroundStyle(.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("Task run no rule")
                    Spacer(minLength: 4)
                    Button("Make a Rule…") { makeRule() }
                        .controlSize(.small)
                        .disabled(run != nil)
                        .help(run != nil ? String(localized: "Starting…") : String(localized: "Settings › Tasks › Rules, with a pattern made from this link"))
                        .accessibilityIdentifier("Task run make rule")
                }
            }
        } else if !refText.trimmingCharacters(in: .whitespaces).isEmpty {
            Text("No task id in this — use a key (ACME-123), a number or a link")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    private var baseRow: some View {
        HStack(spacing: 6) {
            Text("Base project").font(.subheadline.weight(.semibold))
            if let cloneRepo, basePath == nil {
                Text(verbatim: cloneRepo)
                    .lineLimit(1).truncationMode(.middle)
                    .help(String(localized: "Clones \(cloneRepo) with your own git sign-in, then continues with this task"))
                    .accessibilityIdentifier("Task run base project")
                Text("Clones into \(AppSettings.newProjectParentForDisplay) first")
                    .font(.caption).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                    .help(AppSettings.newProjectParentForDisplay)
            } else {
                Text(verbatim: basePath.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "—")
                    .lineLimit(1).truncationMode(.middle)
                    .help(basePath ?? String(localized: "Choose the project the task belongs to"))
                    .accessibilityIdentifier("Task run base project")
            }
            if matching { ProgressView().controlSize(.mini) }
            if let repo = matches.repo, let basePath, matches.matches.contains(basePath) {
                Text("Matches \(repo)").font(.caption).foregroundStyle(.green)
            }
            Text(verbatim: "·").foregroundStyle(.secondary)
            Menu("Change…") {
                ForEach(recent, id: \.self) { url in
                    Button {
                        chosenBase = url
                        cloneRepo = nil
                    } label: {
                        if matches.matches.contains(url.path), let repo = matches.repo {
                            Text(verbatim: "\(url.lastPathComponent) — \(repo)")
                        } else {
                            Text(verbatim: url.lastPathComponent)
                        }
                    }
                    .help(url.path)
                }
                if !recent.isEmpty { Divider() }
                Button("Other Folder…") { chooseOther() }
                if let repo = matches.repo, matches.matches.isEmpty {
                    Button(String(localized: "Clone \(repo)…")) {
                        chosenBase = nil
                        cloneRepo = repo
                    }
                        .help(String(localized: "Clones \(repo) with your own git sign-in, then continues with this task"))
                }
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(run != nil)
            .help(run != nil ? String(localized: "Starting…") : String(localized: "The project the branch or workbench is made from"))
            .accessibilityIdentifier("Task run change base")
            Spacer(minLength: 0)
        }
        .font(.callout)
    }

    private var previewLine: some View {
        let plan = self.plan
        let branch = plan.map { $0.branch(values, labels: task?.labels ?? []) } ?? ""
        let folder = plan?.location == .workbench ? plan?.folder(values, branch: branch) : nil
        return VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("Branch").foregroundStyle(.secondary).frame(width: 64, alignment: .leading)
                Text(verbatim: branch).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    .help(branch)
                    .accessibilityIdentifier("Task run branch")
            }
            if let folder {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("Folder").foregroundStyle(.secondary).frame(width: 64, alignment: .leading)
                    Text(verbatim: (folder as NSString).abbreviatingWithTildeInPath).font(.callout.monospaced())
                        .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                        .help(folder)
                        .accessibilityIdentifier("Task run folder")
                }
            }
            HStack(spacing: 6) {
                Image(systemName: plan?.location == .workbench ? "square.stack.3d.up" : "arrow.triangle.branch").foregroundStyle(.secondary)
                Text(plan?.location == .workbench ? "A new workbench" : "A new branch in this window")
                Text(verbatim: "·").foregroundStyle(.secondary)
                Text(plan?.autoSend == true ? "Sent once the chat opens" : "Goes into the message box — you send it")
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .font(.callout)
    }

    private func stepsList(_ run: TaskRun) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(run.steps, id: \.self) { step in
                HStack(spacing: 8) {
                    switch run.state(step) {
                    case .done:
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    case .running where run.stop == nil:
                        ProgressView().controlSize(.small)
                    case .running:
                        Image(systemName: "pause.circle").foregroundStyle(.orange)
                    case .waiting:
                        Image(systemName: "circle").foregroundStyle(.tertiary)
                    }
                    Text(verbatim: run.label(step))
                        .foregroundStyle(run.state(step) == .waiting ? .secondary : .primary)
                    if let detail = run.detail(step) {
                        Text(verbatim: detail).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                    }
                }
                .frame(height: 18)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("Task run step \(step.rawValue)")
            }
            if run.existingBranch {
                Label("Opened the existing branch", systemImage: "arrow.uturn.backward.circle")
                    .font(.caption).foregroundStyle(.secondary)
                    .accessibilityIdentifier("Task run existing branch")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color(nsColor: .controlBackgroundColor)))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.2)))
    }

    @ViewBuilder
    private var stopSection: some View {
        switch run?.stop {
        case let .missing(names)?:
            VStack(alignment: .leading, spacing: 6) {
                ForEach(names, id: \.self) { name in
                    HStack {
                        Text(verbatim: name).font(.callout.monospaced()).frame(width: 110, alignment: .leading)
                        TextField(name, text: Binding(get: { inline[name] ?? "" }, set: { inline[name] = $0 }),
                                  prompt: Text(verbatim: plan?.match?.rule.fieldHints[name] ?? name))
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { if missingNow.isEmpty { resume() } }
                            .help(plan?.match?.rule.fieldHints[name] ?? String(localized: "Fill in \(name) first"))
                            .accessibilityIdentifier("Task run value \(name)")
                    }
                }
                HStack {
                    Spacer()
                    Button("Continue") { resume() }
                        .disabled(!missingNow.isEmpty)
                        .help(missingNow.first.map { String(localized: "Fill in \($0) first") } ?? String(localized: "Goes on with these values"))
                        .accessibilityIdentifier("Task run continue")
                }
            }
        case let .readFailed(why)?:
            HStack(alignment: .top, spacing: 8) {
                Label(String(localized: "Couldn't read the task: \(why)"), systemImage: "exclamationmark.triangle.fill")
                    .font(.caption).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("Task run read failed")
                Spacer(minLength: 4)
                Button("Try Again") { retryRead() }
                    .controlSize(.small)
                    .help(String(localized: "Reads the task again"))
                    .accessibilityIdentifier("Task run retry")
                Button("Enter by Hand") { enterByHand() }
                    .controlSize(.small)
                    .help(String(localized: "Starts without the read — type the values yourself"))
                    .accessibilityIdentifier("Task run by hand")
            }
        case let .cloneFailed(why)?:
            HStack(alignment: .top, spacing: 8) {
                Label(String(localized: "Couldn't clone the repository: \(why)"), systemImage: "exclamationmark.triangle.fill")
                    .font(.caption).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("Task run clone failed")
                Spacer(minLength: 4)
                // Sweep 1.6 as in the clone sheet: the command the reason names, ready to paste into Terminal.
                if let command = CloneProjectText.command(in: why) {
                    Button("Copy Command") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(command, forType: .string)
                    }
                    .controlSize(.small)
                    .help(String(localized: "Copies \(command) — paste it into Terminal, then try again"))
                    .accessibilityIdentifier("Task run copy command")
                }
                Button("Try Again") { retryClone() }
                    .controlSize(.small)
                    .help(String(localized: "Clones the repository again"))
                    .accessibilityIdentifier("Task run retry clone")
            }
        case let .exists(path)?:
            HStack(spacing: 8) {
                Label("This task already has a workbench", systemImage: "square.stack.3d.up.fill")
                    .font(.callout)
                    .help(path)
                    .accessibilityIdentifier("Task run exists")
                Spacer()
                Button("Open") { openExisting(URL(fileURLWithPath: path)) }
                    .help(String(localized: "Opens this task's workbench"))
                    .accessibilityIdentifier("Task run open existing")
            }
        case let .failed(why)?:
            Text(verbatim: why).font(.caption).foregroundStyle(.red).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("Task run error")
        case let .cancelled(created)?:
            if created, let createdURL {
                HStack(spacing: 8) {
                    Label("The workbench was created", systemImage: "info.circle").font(.callout)
                        .help(createdURL.path)
                    Spacer()
                    Button("Open") { openExisting(createdURL) }
                        .help(String(localized: "Opens this task's workbench"))
                        .accessibilityIdentifier("Task run open created")
                }
            }
        case nil:
            EmptyView()
        }
    }

    private var buttons: some View {
        HStack {
            SettingsJumpButton("Task Settings…", to: "taskRules")
                .disabled(busy)
                .help(busy ? String(localized: "Starting…") : String(localized: "Settings › Tasks: rules and the default settings"))
                .accessibilityIdentifier("Task run settings")
            Spacer()
            Button("Cancel", role: .cancel) { cancel() }
                .keyboardShortcut(.cancelAction)
                .help(!busy ? "" : run?.running == .clone ? String(localized: "Stops git clone and removes the folder it was cloning into")
                      : String(localized: "Stops after the step that runs now — a workbench already made stays"))
                .accessibilityIdentifier("Task run cancel")
            Button("Start") { start() }
                .keyboardShortcut(.defaultAction)
                .disabled(startBlocker != nil || (run != nil && !canRestart))
                .help(startBlocker ?? (run != nil && !canRestart ? String(localized: "Starting…")
                                       : String(localized: "Reads the task, gets the latest code, makes the branch or workbench and opens it")))
                .accessibilityIdentifier("Task run start")
        }
    }

    /// After a refusal the run can start over.
    private var canRestart: Bool {
        if case .failed? = run?.stop { return true }
        return false
    }

    private var missingNow: [String] {
        guard let plan else { return [] }
        return plan.missing(values)
    }

    // MARK: Following the field

    private func follow() async {
        let text = refText
        let pasted = abs(text.count - matchedText.count) > 3
        if !pasted { try? await Task.sleep(for: .milliseconds(300)) }
        guard !Task.isCancelled else { return }
        matchedText = text
        guard TaskReference.parse(text) != nil, run == nil else {
            if run == nil, shot == nil { cloneRepo = nil }
            matches = ProjectMatchesReply()
            return
        }
        matching = true
        defer { matching = false }
        let reply = await store.matchProjects(ref: text.trimmingCharacters(in: .whitespacesAndNewlines), paths: recent.map(\.path))
        guard !Task.isCancelled else { return }
        matches = reply
        // Another task (or one a recent project has): the repository picked to clone no longer goes with it.
        if shot == nil, cloneRepo != nil, reply.repo != cloneRepo || !reply.matches.isEmpty { cloneRepo = nil }
    }

    private func chooseOther() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = String(localized: "Choose")
        panel.message = String(localized: "Choose the project the task belongs to")
        guard panel.runModal() == .OK, let url = panel.url else { return }
        if !recent.contains(url) { recent.insert(url, at: 0) }
        chosenBase = url
    }

    private func makeRule() {
        TaskRuleInbox.shared.pendingPattern = TaskRulePattern.guess(from: matchedText.isEmpty ? refText : matchedText)
        SettingsNavigation.shared.open("taskRules", with: openSettings)
    }

    // MARK: Running

    private func start() {
        guard startBlocker == nil || canRestart, let plan, basePath != nil || cloneRepo != nil else { return }
        let base = basePath.map { URL(fileURLWithPath: $0) }
        started = (plan, base)
        task = nil
        readFields = [:]
        summary = ""
        readDone = false
        cancelled = false
        createdURL = nil
        run = TaskRun(clone: base == nil, read: plan.read != .none, fetch: nil, location: plan.location, setup: false)
        run?.begin(run?.steps.first ?? .create)
        worker = Task { await perform() }
    }

    private func resume() {
        guard run != nil else { return }
        worker = Task { await perform() }
    }

    private func retryRead() {
        readDone = false
        resume()
    }

    private func retryClone() {
        run?.begin(.clone)
        resume()
    }

    private func enterByHand() {
        guard let started else { return }
        readDone = true
        task = task ?? FetchedTask(id: started.plan.reference?.id ?? "", url: started.plan.reference?.url ?? "")
        run?.skipRead()
        resume()
    }

    private func cancel() {
        guard busy else {
            releaseEngine()
            dismiss()
            return
        }
        cancelled = true
        // Before anything is made the rest simply does not happen; a clone on its way is stopped and its folder removed.
        if run?.created != true, [nil, .clone, .read].contains(run?.running) {
            worker?.cancel()
            if run?.running == .clone, let engine {
                self.engine = nil
                Task {
                    await engine.store.cancelClone()
                    await engine.store.closeProject()
                    await engine.store.shutdown()
                }
            } else {
                releaseEngine()
            }
            dismiss()
        }
    }

    /// The run from where it stands: the engine, the read, the values, the create, the open.
    private func perform() async {
        guard let (plan, startBase) = started else { return }
        var base = startBase
        if base == nil {
            base = await cloneRepository()
            if let base { started = (plan, base) }
        }
        guard let base, let engine = await acquireEngine(base) else { return }
        if Task.isCancelled || cancelled { return }
        // The read.
        if plan.read != .none, !readDone {
            run?.begin(.read)
            switch await engine.store.readTask(plan.read, reference: plan.reference) {
            case let .read(t, fields, s):
                task = t
                readFields = fields
                summary = s
            case .unsupported:
                task = FetchedTask(id: plan.reference?.id ?? "", url: plan.reference?.url ?? "")
            case let .failed(why):
                if Task.isCancelled || cancelled { return }
                run?.stop = .readFailed(why)
                return
            }
            readDone = true
            if Task.isCancelled || cancelled { return }
        }
        if task == nil { task = FetchedTask(id: plan.reference?.id ?? "", url: plan.reference?.url ?? "") }
        // The values the branch and folder still need: asked inline.
        let missing = plan.missing(values)
        if !missing.isEmpty {
            run?.stop = .missing(missing)
            return
        }
        // Where it starts, on the base project's freshest branch list.
        await engine.store.refreshBranches()
        let from = plan.from(remoteDefault: engine.store.branchesInfo.remoteDefault, remotes: engine.store.branchesInfo.remotes?.branches.map(\.name))
        let setup = plan.location == .workbench && !AppSettings.workbenchSetup(root: engine.store.flowSettingsRoot ?? base.path).setupCommand
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        var steps = TaskRun(clone: run?.steps.contains(.clone) == true, read: plan.read != .none, fetch: from.fetch ? from.from : nil,
                            location: plan.location, setup: setup)
        if plan.read != .none { steps.complete(.read) }
        steps.begin(from.fetch ? .fetch : .create)
        run = steps
        let v = values
        let branch = plan.branch(v, labels: task?.labels ?? [])
        let prompt = plan.prompt(v, task: task ?? FetchedTask(id: v.id), readFailed: summary.isEmpty && plan.read != .none)
        switch plan.location {
        case .workbench:
            let folder = plan.folder(v, branch: branch)
            let watch = Task { @MainActor in
                while !Task.isCancelled {
                    if let last = engine.store.flow.progress.map(\.step).max() { run?.apply(last) }
                    try? await Task.sleep(for: .milliseconds(150))
                }
            }
            let outcome = await engine.store.createTaskWorkbench(branch: branch, from: from.from, fetch: from.fetch, path: folder, prompt: prompt)
            watch.cancel()
            switch outcome {
            case let .exists(path):
                run?.stop = .exists(path: path)
                return
            case let .failed(why):
                run?.stop = .failed(why)
                return
            case let .created(url, existing):
                createdURL = url
                run?.complete(setup ? .setup : .create)
                run?.existingBranch = existing
                if plan.autoSend { TaskStartHandoff.shared.sendDraft(for: url) }
                if cancelled {
                    run?.stop = .cancelled(created: true)
                    return
                }
                run?.begin(.open)
                if existing { try? await Task.sleep(for: .milliseconds(1200)) }   // "있던 브랜치를 열었어요" stays readable
                finish(model.isEmptyWindow(store) ? .switchTo(url) : .openWindow(url))
            }
        case .branch:
            if let why = await engine.store.createTaskBranch(branch, from: from.from, fetch: from.fetch) {
                run?.stop = .failed(why)
                return
            }
            run?.complete(.create)
            run?.begin(.open)
            switch engine.kind {
            case .thisWindow, .otherWindow:
                _ = await engine.store.startTaskChat(prompt: prompt, send: plan.autoSend)
                if case let .otherWindow(entry) = engine.kind { entry.focus() }
                finish(.done)
            case .background:
                // The project opens in a window on its new branch; that window takes the prompt (`AppState.open`).
                TaskStartHandoff.shared.post(prompt, send: plan.autoSend, for: base)
                finish(model.isEmptyWindow(store) ? .switchTo(base) : .openWindow(base))
            }
        }
    }

    private func finish(_ outcome: Outcome) {
        run?.complete(.open)
        releaseEngine()
        dismiss()
        onFinished(outcome)
    }

    private func openExisting(_ url: URL) {
        releaseEngine()
        dismiss()
        onFinished(model.isEmptyWindow(store) ? .switchTo(url) : .openWindow(url))
    }

    /// The clone of the task's repository, in an engine opened in the background for the run; the run goes on from the
    /// project it opens (nil: it failed — the reason and Try Again — or was cancelled).
    private func cloneRepository() async -> URL? {
        guard let repo = cloneRepo else { return nil }
        run?.begin(.clone)
        let background: AppState
        if let engine, engine.kind == .background {
            background = engine.store   // Try Again: the same engine
        } else {
            background = AppState(engineScript: ReviewGateApp.resolveSidecarScript())
            background.fileLog = EngineLogFile.shared
            engine = TaskRunEngine(store: background, kind: .background)
        }
        let watch = Task { @MainActor in
            while !Task.isCancelled {
                run?.apply(background.cloneProgress)
                try? await Task.sleep(for: .milliseconds(150))
            }
        }
        let outcome = await background.cloneForTask(url: CloneProjectText.cloneURL(forTask: refText, repo: repo), paths: recent.map(\.path))
        watch.cancel()
        if Task.isCancelled || cancelled { return nil }
        switch outcome {
        case let .cloned(url), let .existing(url):
            // A project that had it after all opens as any base does (the window that has it, or the background).
            if case .existing = outcome { releaseEngine() }
            if !recent.contains(url) { recent.insert(url, at: 0) }
            chosenBase = url
            cloneRepo = nil
            run?.complete(.clone)
            return url
        case .cancelled:
            return nil
        case let .failed(why):
            run?.stop = .cloneFailed(why)
            return nil
        }
    }

    // MARK: The engine that does the work

    /// The base project's engine: this window's, the window that has it open, or one opened in the background.
    private func acquireEngine(_ base: URL) async -> TaskRunEngine? {
        if let engine { return engine }
        let key = AppSettings.projectKey(base)
        if store.projectURL != nil, key == windowRoot.map({ AppSettings.projectKey(URL(fileURLWithPath: $0)) }) || store.projectURL.map(AppSettings.projectKey) == key {
            engine = TaskRunEngine(store: store, kind: .thisWindow)
            return engine
        }
        if let entry = WorkbenchRegistry.shared.entry(for: base), entry.store.projectInfo != nil {
            engine = TaskRunEngine(store: entry.store, kind: .otherWindow(entry))
            return engine
        }
        let background = AppState(engineScript: ReviewGateApp.resolveSidecarScript())
        background.fileLog = EngineLogFile.shared
        let made = TaskRunEngine(store: background, kind: .background)
        engine = made
        await background.openProject(base)
        for _ in 0..<50 where background.projectInfo == nil && background.lockConflict == nil {
            try? await Task.sleep(for: .milliseconds(100))
        }
        guard background.projectInfo != nil else {
            let name = base.lastPathComponent
            let why = background.lockConflict != nil ? String(localized: "\(name) is open in another Claude session")
                : String(localized: "Could not open \(name) in the background: \(background.lastError ?? background.errorBanner?.message ?? "")")
            run?.stop = .failed(why)
            releaseEngine()
            return nil
        }
        return made
    }

    private func releaseEngine() {
        guard let engine else { return }
        self.engine = nil
        guard engine.kind == .background else { return }
        Task {
            await engine.store.closeProject()
            await engine.store.shutdown()
        }
    }
}

/// The engine a run works through.
@MainActor
final class TaskRunEngine {
    enum Kind: Equatable {
        case thisWindow
        case otherWindow(WorkbenchWindowEntry)
        /// Opened for the run and stopped after it.
        case background

        static func == (a: Kind, b: Kind) -> Bool {
            switch (a, b) {
            case (.thisWindow, .thisWindow), (.background, .background): true
            case let (.otherWindow(x), .otherWindow(y)): x === y
            default: false
            }
        }
    }

    let store: AppState
    let kind: Kind

    init(store: AppState, kind: Kind) {
        self.store = store
        self.kind = kind
    }
}

/// "규칙 만들기…": the pattern the rules editor starts a new rule with, taken once.
@MainActor
@Observable
final class TaskRuleInbox {
    static let shared = TaskRuleInbox()
    var pendingPattern: String?

    func take() -> String? {
        defer { pendingPattern = nil }
        return pendingPattern
    }
}

extension WindowModel {
    /// The window has no project (the no-project cards): the run's end opens the work in this window.
    func isEmptyWindow(_ store: AppState) -> Bool { store.projectURL == nil }
}

// MARK: task-link (§75.11)

/// The task sheet a `reviewgate://task?ref=…` link opens in this window (`WindowModel.taskLink`). It ends as the window's
/// own card does: a window with no project becomes the work (as `NoProjectStartCards`), a project window opens a workbench
/// in a window of its own (as `StartScreenView`).
struct TaskLinkSheet: ViewModifier {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
        @Bindable var model = model
        content.sheet(item: $model.taskLink) { link in
            TaskRunSheet(initialRef: link.ref) { finished($0) }
        }
    }

    private func finished(_ outcome: TaskRunSheet.Outcome) {
        model.showStartScreen = false
        switch outcome {
        case .done:
            break
        case let .switchTo(url):
            if store.projectURL == nil { model.suppressNextStartScreen = true }
            ProjectOpener.open(url, store: store)
        case let .openWindow(url):
            if store.projectURL == nil {
                model.suppressNextStartScreen = true
                ProjectOpener.open(url, store: store)
            } else {
                WorkbenchRegistry.shared.suppressStartScreen(for: url)
                if !WorkbenchRegistry.shared.focusWindow(for: url) {
                    openWindow(id: "workbench", value: ProjectOpener.newWindowValue(url))
                }
            }
        }
    }
}
