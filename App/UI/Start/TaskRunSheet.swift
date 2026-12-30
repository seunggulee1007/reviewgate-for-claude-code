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
    /// §82.4.3: what the check says (nil: no check shown).
    var check: TaskStartCheckReply?
    /// §82.4.1: the way to start shown (nil: as preselected).
    var mode: TaskStartMode?
}

/// The fields Tab and Enter move through (§82.4.5).
private enum TaskRunField: Hashable {
    case ref, branch, folder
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

    /// What Start was pressed with — the plan with the user's values, the base, and the choices the fixes change (§82.4).
    private struct Started {
        var plan: TaskStartPlan
        /// nil: cloned first.
        var base: URL?
        var mode: TaskStartMode
        var changes: BranchChanges
        var opensExisting: Bool
        /// 가지고 있는 <base>로 시작: the same start without the fetch.
        var withoutFetch = false
        /// §82.4.3: the free folder Start went with because the one asked for is taken (said under the create step).
        var free: String?
        /// The folder the create makes, once the run knows it (shown in the folder field while it runs).
        var folder: String?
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

    // §82.4.1 / §82.4.2: the way to start picked here (nil: preselected) and the values typed (nil: the suggestion).
    @State private var modeChoice: TaskStartMode?
    @State private var editedBase: String?
    @State private var editedBranch: String?
    @State private var editedFolder: String?
    /// §82.4.3: the base project's last check, what it was asked with and the base project it is about.
    @State private var lastCheck: TaskStartCheckReply?
    @State private var checkedKey: String?
    @State private var checkedBase: String?
    @State private var checking = false
    /// "그 브랜치 열기": Start checks the branch out (`switch_branch`).
    @State private var opensExisting = false
    /// The changes' choice made here (nil: the project's last one).
    @State private var changesChoice: BranchChanges?

    @State private var run: TaskRun?
    @State private var started: Started?
    @State private var task: FetchedTask?
    @State private var readFields: [String: String] = [:]
    @State private var summary = ""
    @State private var readDone = false
    /// §75.4: the task read as soon as its rule matches, before Start (one read per `TaskReadKey`).
    @State private var readAhead = TaskReadAhead()
    @State private var inline: [String: String] = [:]
    @State private var cancelled = false
    @State private var worker: Task<Void, Never>?
    @State private var engine: TaskRunEngine?
    @State private var createdURL: URL?
    /// The branch a cancelled run made before it stopped (said with the cancel).
    @State private var createdBranch: String?
    /// The create (`workbench_create`, `create_branch`, `switch_branch`) is on its way: Cancel waits for it.
    @State private var making = false
    @FocusState private var focus: TaskRunField?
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

    /// The plan with the base project's own settings (the fallback's prefix and template are per project), as suggested —
    /// the user's values are the sheet's until Start.
    private var plan: TaskStartPlan? {
        if run != nil, let started {
            var bare = started.plan
            bare.editedBranch = nil
            bare.editedBase = nil
            bare.editedFolder = nil
            return bare
        }
        return TaskStartPlan.make(input: matchedText, rules: rules, settings: settings(for: basePath))
    }

    private var busy: Bool { run != nil && run?.stop == nil && !(run?.finished ?? false) }

    /// Paused before the create — a value asked, the read failed: what the sheet says now is what Continue goes on with.
    private var paused: Bool {
        switch run?.stop {
        case .missing?, .readFailed?: true
        default: false
        }
    }

    /// Why the way, the base branch and the names cannot change now (nil: they can): a run on its way, or one cancelled after
    /// it made something.
    private var choicesLocked: String? {
        if busy { return String(localized: "Starting…") }
        if case .cancelled? = run?.stop { return String(localized: "Cancelled — what was made stays; close this sheet") }
        return nil
    }

    /// Why the task and the base project cannot change now (nil: they can) — a paused run goes on with its own.
    private var baseLocked: String? {
        guard run != nil, !canRestart else { return nil }
        return choicesLocked ?? (paused ? String(localized: "Continue or Cancel first — this start goes on with this task and project")
                                        : String(localized: "Starting…"))
    }

    /// What the read ahead is for: this task, its rule's read and the base project shown (nil: nothing to read ahead).
    private var readKey: TaskReadKey? { shot == nil ? TaskReadKey(plan: plan, base: basePath) : nil }

    /// What the last run read is this task's (another task typed after a refusal shows its own values); else, before Start,
    /// what the read ahead found for this task and base project (§75.4).
    private var runRead: Bool { run != nil || (plan != nil && started?.plan.input == plan?.input) }

    private var values: TaskRuleValues {
        guard let plan else { return TaskRuleValues() }
        let read = runRead
        let early = read ? nil : readAhead.found(for: readKey)
        var fields = read ? readFields : early?.fields ?? [:]
        for (k, v) in inline where !v.trimmingCharacters(in: .whitespaces).isEmpty { fields[k] = v }
        if let shot { for (k, v) in shot.values { fields[k] = v } }
        // {repo} / {repoParent}: the run's base project while it runs, else the one the sheet shows now.
        let repo = run != nil ? started?.base?.path ?? basePath : basePath
        return plan.values(task: read ? task : early?.task, fields: fields, repoPath: repo, summary: read ? summary : early?.summary ?? "")
    }

    // MARK: §82.4.1 How to start

    /// The base project is this window's.
    private func isThisWindow(_ path: String) -> Bool {
        guard store.projectURL != nil else { return false }
        let key = AppSettings.projectKey(URL(fileURLWithPath: path))
        return windowRoot.map { AppSettings.projectKey(URL(fileURLWithPath: $0)) } == key || store.projectURL.map(AppSettings.projectKey) == key
    }

    /// The folder the check asks about: this window's own when it shows the base project (a workbench window makes the
    /// branch in its workbench — the run's engine is this window's), else the base project.
    private func checkPath(_ base: String) -> String {
        isThisWindow(base) ? store.projectURL?.path ?? base : base
    }

    /// The way to start: the one picked here, else the rule's, the project's last, the settings'; only the current branch
    /// for a folder without git.
    private var mode: TaskStartMode {
        if check?.git == false { return .current }
        if let modeChoice { return modeChoice }
        if let shotMode = shot?.mode { return shotMode }
        return plan?.preselectedMode(last: AppSettings.taskStartMode(root: basePath)) ?? .branch
    }

    private func pick(_ picked: TaskStartMode) {
        guard picked.unavailable(git: check?.git) == nil else { return }
        modeChoice = picked
        AppSettings.setTaskStartMode(picked, root: basePath)
        opensExisting = false
        editedAfterFailure()
    }

    /// The checked-out branch of the base project (the check's, else this window's).
    private var currentBranch: String? {
        check?.current ?? (basePath.map(isThisWindow) == true ? store.projectInfo?.branch : nil)
    }

    // MARK: §82.4.2 The fields

    private var suggestedBranch: String {
        plan?.suggestedBranch(values, labels: (runRead ? task : readAhead.found(for: readKey)?.task)?.labels ?? []) ?? ""
    }
    private var branchText: String { editedBranch ?? suggestedBranch }

    private var suggestedBase: String? { plan?.suggestedBase(check: check) }
    /// The base shown: picked, else suggested, else the checked-out branch (a branch from HEAD).
    private var baseText: String? { editedBase ?? suggestedBase ?? currentBranch }

    private var suggestedFolder: String? { plan?.suggestedFolder(values, branch: branchText, check: check) }
    private var folderText: String {
        // While it runs (or after a Cancel): the folder it makes — the free one Start went with, not the taken suggestion.
        if choicesLocked != nil, let folder = started?.folder ?? started?.plan.editedFolder, !folder.isEmpty {
            return (folder as NSString).abbreviatingWithTildeInPath
        }
        return editedFolder ?? suggestedFolder.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? ""
    }

    /// The folder the rule or the user gives, as typed (nil: none — the location setting's default for the branch).
    private var givenFolder: String? {
        let raw = (editedFolder ?? plan?.ruleFolder(values, branch: branchText))?.trimmingCharacters(in: .whitespacesAndNewlines)
        return raw?.isEmpty == false ? raw : nil
    }

    /// The folder the rule or the user gives, as asked of the check (nil: the location setting's default for the branch, or
    /// a folder that still waits for a value).
    private var explicitFolder: String? {
        guard let raw = givenFolder, !TaskRuleTemplate.hasUnknown(raw) else { return nil }
        return (raw as NSString).expandingTildeInPath
    }

    private var baseBinding: Binding<String> {
        Binding(get: { baseText ?? "" }, set: { value in
            guard value != baseText else { return }
            // The suggestion picked again is no edit: later suggestions go on showing.
            editedBase = value == (suggestedBase ?? currentBranch) ? nil : value
            editedAfterFailure()
        })
    }

    private var branchBinding: Binding<String> {
        Binding(get: { branchText }, set: { value in
            guard value != branchText else { return }
            editedBranch = value
            opensExisting = false
            // Waiting for a value the rule's name needs: a name typed whole needs none (Continue goes on with it).
            editedAfterFailure()
        })
    }

    private var folderBinding: Binding<String> {
        Binding(get: { folderText }, set: { value in
            guard value != folderText else { return }
            editedFolder = value
            editedAfterFailure()
        })
    }

    /// A value changed. After a refusal the sheet is back before Start — the checks say what is in the way now; while the run
    /// is paused (a value asked, the read failed) it goes on with the sheet's choices.
    private func editedAfterFailure() {
        if canRestart { run = nil } else if paused { takeChoices() }
    }

    /// The sheet's way, base branch, names and changes into the paused run (§82.4.2: what is shown is what is made).
    private func takeChoices() {
        guard var now = started else { return }
        now.mode = mode
        now.changes = changes
        now.opensExisting = opensExisting && mode == .branch
        now.plan.editedBranch = editedBranch.map(TaskBranchName.clean)
        now.plan.editedBase = editedBase
        now.plan.editedFolder = editedFolder.map { ($0 as NSString).expandingTildeInPath }
        started = now
    }

    // MARK: §82.4.3 What Start would run into

    /// The base project's window's switch guard (a review waiting, Claude working); nil when no window has it open.
    private var baseWindowBlocker: BranchSwitchBlocker? {
        guard let basePath else { return nil }
        if isThisWindow(basePath) { return store.branchesInfo.switchBlocker }
        return WorkbenchRegistry.shared.entry(for: URL(fileURLWithPath: basePath))?.store.branchesInfo.switchBlocker
    }

    /// What the check is asked with — a new one 0.3 s after it changes.
    private var checkKey: String {
        [basePath ?? "", mode.rawValue, branchForCheck ?? "", explicitFolder ?? "", values.id].joined(separator: "\u{1}")
    }

    /// The branch asked about: only a name git takes and that waits for no value.
    private var branchForCheck: String? {
        guard mode != .current else { return nil }
        let name = TaskBranchName.clean(branchText)
        guard !TaskRuleTemplate.hasUnknown(name), TaskBranchName.problem(name) == nil else { return nil }
        return name
    }

    /// The check about the base project shown (nil: none yet, or one about the base project before — its branches, changes
    /// and git are not this one's).
    private var check: TaskStartCheckReply? { checkedBase == basePath ? lastCheck : nil }

    /// The check as far as it answers what the fields say now (its branch and folder parts go once they changed).
    private var currentCheck: TaskStartCheckReply? {
        guard var check else { return nil }
        if checkedKey != checkKey {
            check.branch = nil
            check.folder = nil
        }
        // A folder that still waits for a value was not asked about: the answer is the location's default folder — never
        // the one this start makes (its free folder would skip the rule's). The run checks the real one at Start.
        if givenFolder != nil, explicitFolder == nil { check.folder = nil }
        return check
    }

    private var readiness: TaskStartReadiness {
        TaskStartChecks.evaluate(mode: mode, branch: branchText, check: currentCheck, windowBlocker: baseWindowBlocker, opensExisting: opensExisting,
                                 base: baseText)
    }

    private var changes: BranchChanges { changesChoice ?? AppSettings.taskStartChanges(root: basePath) }

    private var startBlocker: String? {
        if busy { return String(localized: "Starting…") }
        guard plan != nil else { return String(localized: "Enter a task id or link") }
        if basePath == nil, cloneRepo == nil { return String(localized: "Choose the project the task belongs to") }
        return readiness.blocker
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Start from a task").font(.headline)
            TextField("Paste a task link or number", text: $refText, prompt: Text("Paste a task link or number"))
                .textFieldStyle(.roundedBorder)
                .focused($focus, equals: .ref)
                .disabled(baseLocked != nil)
                .onSubmit { startIfReady() }
                .help(baseLocked ?? String(localized: "A task link, key or number — the first rule that matches it says what happens"))
                .accessibilityLabel(Text("Paste a task link or number"))
                .accessibilityIdentifier("Task run reference")
            ruleLine
            if plan != nil {
                baseRow
                modeRow
                fields
                if run == nil { noticesList }
                sendLine
            }
            if let run {
                stepsList(run)
            }
            stopSection
            buttons
        }
        .padding(20)
        .frame(width: 560)
        .interactiveDismissDisabled(busy)
        .onAppear {
            rules = shot?.rules ?? AppSettings.taskRules()
            recent = RecentProjects.entries().filter(\.exists).map(\.url)
            if refText.isEmpty, !initialRef.isEmpty {
                refText = initialRef
                matchedText = initialRef
            }
            if let shot {
                run = shot.run
                inline = shot.values
                cloneRepo = shot.cloneRepo
                lastCheck = shot.check
                checkedBase = basePath
                checkedKey = checkKey
            }
            focus = .ref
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
        // Another task: what was typed for the last one does not go with it.
        .onChange(of: plan?.input) { old, new in
            guard old != nil, old != new, run == nil else { return }
            editedBranch = nil
            editedFolder = nil
            opensExisting = false
            inline = [:]
        }
        // Another base project: its branches are not the last one's.
        .onChange(of: basePath) { old, new in
            guard old != nil, old != new, run == nil || canRestart else { return }
            editedBase = nil
            opensExisting = false
        }
        .onChange(of: refText) { _, _ in editedAfterFailure() }
        .task(id: refText) { await follow() }
        .task(id: checkKey) { await askCheck() }
        // §75.4: once the base project is known (project_match has answered), the task is read for the branch and folder.
        .task(id: matching ? nil : readKey) { await readFirst() }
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
                        .disabled(busy)
                        .help(busy ? String(localized: "Starting…") : String(localized: "Settings › Tasks › Rules, with a pattern made from this link"))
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
            if matching || checking { ProgressView().controlSize(.mini) }
            if let repo = matches.repo, let basePath, matches.matches.contains(basePath) {
                Text("Matches \(repo)").font(.caption).foregroundStyle(.green)
            }
            Text(verbatim: "·").foregroundStyle(.secondary)
            Menu("Change…") {
                ForEach(recent, id: \.self) { url in
                    Button {
                        chosenBase = url
                        cloneRepo = nil
                        editedAfterFailure()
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
                        editedAfterFailure()
                    }
                        .help(String(localized: "Clones \(repo) with your own git sign-in, then continues with this task"))
                }
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(baseLocked != nil)
            .help(baseLocked ?? String(localized: "The project the branch or workbench is made from"))
            .accessibilityLabel(Text("Change the base project"))
            .accessibilityIdentifier("Task run change base")
            Spacer(minLength: 0)
        }
        .font(.callout)
    }

    /// §82.4.1: the three ways, one line on the one chosen.
    private var modeRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text("How to start").font(.subheadline.weight(.semibold))
                TaskStartModePicker(selection: mode, unavailable: { choicesLocked ?? $0.unavailable(git: check?.git) },
                                    summary: { $0.summary(base: baseText, current: currentBranch) }) { pick($0) }
                    .disabled(choicesLocked != nil)
            }
            Text(verbatim: modeSummary)
                .font(.caption).foregroundStyle(.secondary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("Task run mode summary")
        }
    }

    /// The line on the way chosen: a folder without git starts as it is; "그 브랜치 열기" switches to the branch that is there.
    private var modeSummary: String {
        if check?.git == false { return String(localized: "Not a git repository — the task starts in this folder as it is") }
        if mode == .branch, opensExisting {
            return String(localized: "This window switches to \(TaskBranchName.clean(branchText)), the branch that is there")
        }
        return mode.summary(base: baseText, current: currentBranch)
    }

    /// §82.4.2: the base branch, the branch name and (a workbench) the folder — the suggestion until the user types.
    @ViewBuilder
    private var fields: some View {
        if mode != .current {
            VStack(alignment: .leading, spacing: 6) {
                if !opensExisting { baseField }
                branchField
                if mode == .workbench { folderField }
            }
            .disabled(choicesLocked != nil)
        } else {
            readAheadLine   // no branch row: where it would be
        }
    }

    private static let labelWidth: CGFloat = 96

    /// A long branch name in a control's words, its middle left out (the tooltip has it whole): the choices and fixes stay
    /// inside the sheet.
    private static func short(_ name: String) -> String {
        guard name.count > 30 else { return name }
        return String(name.prefix(14)) + "…" + String(name.suffix(14))
    }

    /// A fix's button title with the branch it names shortened.
    private static func label(_ fix: TaskRunFix) -> String {
        switch fix {
        case let .leave(on): TaskRunFix.leave(on: short(on)).label
        case let .withoutFetch(base): TaskRunFix.withoutFetch(short(base)).label
        case let .fromRemote(remote): TaskRunFix.fromRemote(short(remote)).label
        default: fix.label
        }
    }

    /// A field's tooltip — why it waits while a run goes (or was cancelled).
    private func fieldHelp(_ text: String) -> String { choicesLocked ?? text }

    private var baseField: some View {
        let choices = TaskStartPlan.baseChoices(check: check, keep: [baseText])
        let fetches = TaskStartPlan.fetchesFirst(baseText, remotes: check?.remotes ?? [])
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text("Base branch·rule").frame(width: Self.labelWidth, alignment: .leading)
                if choices.count > 1 {
                    Picker(selection: baseBinding) {
                        ForEach(choices, id: \.self) { name in Text(verbatim: name).tag(name) }
                    } label: { Text("Base branch·rule") }
                    .labelsHidden()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .help(fieldHelp(String(localized: "The branch the new one starts from — a remote one is fetched first")))
                    .accessibilityLabel(Text("Base branch·rule"))
                    .accessibilityIdentifier("Task run base branch")
                } else {
                    Text(verbatim: baseText ?? "—").font(.callout.monospaced())
                        .lineLimit(1).truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .help(fieldHelp(String(localized: "The branch the new one starts from — a remote one is fetched first")))
                        .accessibilityIdentifier("Task run base branch")
                }
                resetButton(shown: editedBase != nil, field: "base") { editedBase = nil; editedAfterFailure() }
            }
            if fetches {
                Text("The latest is fetched first")
                    .font(.caption).foregroundStyle(.secondary)
                    .padding(.leading, Self.labelWidth + 6)
                    .accessibilityIdentifier("Task run fetches first")
            }
        }
        .font(.callout)
    }

    private var branchField: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text("Branch name").frame(width: Self.labelWidth, alignment: .leading)
                TextField("Branch name", text: branchBinding, prompt: Text(verbatim: TaskRule.defaultBranch))
                    .textFieldStyle(.roundedBorder)
                    .font(.callout.monospaced())
                    .focused($focus, equals: .branch)
                    .onSubmit { startIfReady() }
                    .help(fieldHelp(String(localized: "The new branch's name — checked as git checks it")))
                    .accessibilityLabel(Text("Branch name"))
                    .accessibilityIdentifier("Task run branch")
                resetButton(shown: editedBranch != nil, field: "branch") {
                    editedBranch = nil
                    opensExisting = false
                    editedAfterFailure()
                }
            }
            if let problem = readiness.branchProblem {
                Label(problem, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption).foregroundStyle(.orange)
                    .padding(.leading, Self.labelWidth + 6)
                    .accessibilityIdentifier("Task run branch problem")
            }
            readAheadLine.padding(.leading, Self.labelWidth + 6)
        }
        .font(.callout)
    }

    private var folderField: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text("Folder").frame(width: Self.labelWidth, alignment: .leading)
                TextField("Folder", text: folderBinding, prompt: Text("Workbench location (Settings › Git & Workbenches)"))
                    .textFieldStyle(.roundedBorder)
                    .font(.callout.monospaced())
                    .focused($focus, equals: .folder)
                    .onSubmit { startIfReady() }
                    .help(fieldHelp(String(localized: "The new folder made for this task — the workbench, its branch and its window")))
                    .accessibilityLabel(Text("Folder"))
                    .accessibilityIdentifier("Task run folder")
                Button("Choose…") { chooseFolder() }
                    .controlSize(.small)
                    .help(fieldHelp(String(localized: "Pick the folder the workbench goes in — the branch's last part is added")))
                    .accessibilityIdentifier("Task run choose folder")
                resetButton(shown: editedFolder != nil, field: "folder") { editedFolder = nil; editedAfterFailure() }
            }
            if run == nil {
                ForEach(readiness.notices.filter(\.isFolder), id: \.self) { notice in
                    noticeRow(notice).padding(.leading, Self.labelWidth + 6)
                }
            }
        }
        .font(.callout)
    }

    /// ↺: back to the suggestion (shown once the value was changed).
    @ViewBuilder
    private func resetButton(shown: Bool, field: String, action: @escaping () -> Void) -> some View {
        if shown {
            Button(action: action) {
                Image(systemName: "arrow.uturn.backward")
            }
            .buttonStyle(.borderless)
            .help(fieldHelp(String(localized: "Back to the Suggestion")))
            .accessibilityLabel(Text("Back to the Suggestion"))
            .accessibilityIdentifier("Task run reset \(field)")
        }
    }

    /// §75.4: the read ahead, quietly — reading, or (failed) that Start reads it again; never an error before Start.
    @ViewBuilder
    private var readAheadLine: some View {
        switch run == nil ? readAhead.phase(for: readKey) : nil {
        case .reading?:
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text("Reading the task…")
            }
            .font(.caption).foregroundStyle(.secondary)
            .help(readsGitHub ? String(localized: "Reads the GitHub issue to fill the branch and folder names")
                              : String(localized: "Claude reads the task to fill the branch and folder names"))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("Task run reading ahead")
        case let .failed(why)?:
            Label("Couldn't read the task ahead — Start reads it again", systemImage: "info.circle")
                .font(.caption).foregroundStyle(.secondary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .help(why.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "This engine doesn't read tasks ahead — Start asks for the values it needs"))
                .accessibilityIdentifier("Task run read ahead failed")
        default:
            EmptyView()
        }
    }

    /// The read ahead reads a GitHub issue (`task_fetch`), not through Claude.
    private var readsGitHub: Bool {
        if case .github? = readKey?.read { return true }
        return false
    }

    private var sendLine: some View {
        HStack(spacing: 6) {
            Image(systemName: "text.bubble").foregroundStyle(.secondary)
            Text(plan?.autoSend == true ? "Sent once the chat opens" : "Goes into the message box — you send it")
        }
        .font(.caption).foregroundStyle(.secondary)
    }

    // MARK: §82.4.3 The notices

    @ViewBuilder
    private var noticesList: some View {
        let notices = readiness.notices.filter { !$0.isFolder }
        if !notices.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(notices, id: \.self) { notice in noticeRow(notice) }
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.08)))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Task run notices")
        }
    }

    @ViewBuilder
    private func noticeRow(_ notice: TaskStartNotice) -> some View {
        switch notice {
        case let .uncommitted(_, current):
            VStack(alignment: .leading, spacing: 4) {
                noticeLine(notice, symbol: "tray.full")
                HStack(spacing: 8) {
                    Picker(selection: Binding(get: { changes }, set: { choice in
                        changesChoice = choice
                        AppSettings.setTaskStartChanges(choice, root: basePath)
                        editedAfterFailure()
                    })) {
                        ForEach(BranchChanges.allCases, id: \.self) { choice in
                            Text(verbatim: choice.label(current: Self.short(current))).tag(choice)
                        }
                    } label: { Text(verbatim: notice.text) }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .fixedSize()
                    .help(changes.help(current: current))
                    .accessibilityIdentifier("Task run changes choice")
                    Button(TaskRunFix.newFolder.label) { pick(.workbench) }
                        .buttonStyle(.link)
                        .help(TaskRunFix.newFolder.help)
                        .accessibilityIdentifier("Task run changes new folder")
                }
                .padding(.leading, 20)
            }
        case .reviewPending, .working:
            noticeLine(notice, symbol: "checklist") {
                Button("Go to Review") { goToReview() }
                    .controlSize(.small)
                    .help(String(localized: "Closes this sheet and shows the review in that window"))
                    .accessibilityIdentifier("Task run go to review")
                Button(TaskRunFix.newFolder.label) { pick(.workbench) }
                    .controlSize(.small)
                    .help(TaskRunFix.newFolder.help)
                    .accessibilityIdentifier("Task run review new folder")
            }
        case let .branchExists(_, free):
            noticeLine(notice, symbol: "arrow.triangle.branch") {
                Button(TaskRunFix.openExisting.label) { opensExisting = true }
                    .controlSize(.small)
                    .help(TaskRunFix.openExisting.help)
                    .accessibilityIdentifier("Task run open that branch")
                otherNameButton(free)
            }
        case let .opensExisting(name):
            noticeLine(notice, symbol: "arrow.uturn.backward.circle") {
                otherNameButton(TaskBranchName.free(name, taken: check?.branches ?? []))
            }
        case let .branchOnRemote(_, remote, free):
            noticeLine(notice, symbol: "icloud.and.arrow.down") {
                Button(TaskRunFix.fromRemote(Self.short(remote)).label) { useRemoteBase(remote) }
                    .controlSize(.small)
                    .help(TaskRunFix.fromRemote(remote).help)
                    .accessibilityIdentifier("Task run start from remote")
                otherNameButton(free)
            }
        case .startsFromRemote:
            noticeLine(notice, symbol: "icloud.and.arrow.down") {
                let name = TaskBranchName.clean(branchText)
                otherNameButton(TaskBranchName.free(name, taken: (check?.branches ?? []) + [name] + TaskBranchName.remoteNames(check?.remotes ?? [])))
            }
        case let .branchIsCurrent(name):
            noticeLine(notice, symbol: "arrow.triangle.branch") {
                Button(TaskStartMode.current.title) { pick(.current) }
                    .controlSize(.small)
                    .help(TaskRunFix.currentBranch.help)
                    .accessibilityIdentifier("Task run use current branch")
                otherNameButton(TaskBranchName.free(name, taken: check?.branches ?? []))
            }
        case let .branchElsewhere(_, path, free):
            noticeLine(notice, symbol: "folder") {
                openButton(path)
                otherNameButton(free)
            }
        case let .workbenchExists(path):
            noticeLine(notice, symbol: "square.stack.3d.up.fill") { openButton(path) }
        case .freeFolder:
            noticeLine(notice, symbol: "info.circle") {
                Button("Change") { focus = .folder }
                    .buttonStyle(.link)
                    .help(String(localized: "Type another folder"))
                    .accessibilityIdentifier("Task run change folder")
            }
        case .folderUnusable:
            noticeLine(notice, symbol: "exclamationmark.triangle.fill", tint: .orange)
        }
    }

    private func noticeLine<Actions: View>(_ notice: TaskStartNotice, symbol: String, tint: Color = .secondary,
                                           @ViewBuilder actions: () -> Actions = { EmptyView() }) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).foregroundStyle(tint)
            Text(verbatim: notice.text)
                .foregroundStyle(notice.blocksStart ? .primary : .secondary)
                .lineLimit(2).truncationMode(.middle)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            actions()
        }
        .font(.caption)
        .help(noticeHelp(notice))
        .accessibilityElement(children: .contain)
    }

    private func noticeHelp(_ notice: TaskStartNotice) -> String {
        switch notice {
        case let .branchElsewhere(_, path, _), let .workbenchExists(path): return path
        case let .freeFolder(taken, free): return "\(taken) → \(free)"
        case let .folderUnusable(path): return path
        case let .branchOnRemote(_, remote, _), let .startsFromRemote(remote): return remote
        default: return notice.text
        }
    }

    private func openButton(_ path: String) -> some View {
        Button(TaskRunFix.open(path).label) { openExisting(URL(fileURLWithPath: path)) }
            .controlSize(.small)
            .help(path)
            .accessibilityIdentifier("Task run open folder")
    }

    /// §82.3 (0.6.1): the base becomes the remote branch of the task branch's name — the branch is made from it and tracks it.
    private func useRemoteBase(_ remote: String) {
        editedBase = remote
        started?.withoutFetch = false   // §82.3: a remote branch is fetched first, whatever an earlier fix chose for another base
        editedAfterFailure()
    }

    private func otherNameButton(_ free: String) -> some View {
        Button(TaskRunFix.otherName(free).label) {
            editedBranch = free
            opensExisting = false
        }
        .controlSize(.small)
        .help(TaskRunFix.otherName(free).help)
        .accessibilityIdentifier("Task run other name")
    }

    // MARK: The steps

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
                    case .failed:
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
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
                if run.state(step) == .failed, let stop = run.stop {
                    failure(stop).padding(.leading, 24)
                }
                if let note = run.note(step) {
                    Text(verbatim: note).font(.caption).foregroundStyle(.secondary)
                        .padding(.leading, 24)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("Task run step note")
                }
            }
            // A failure about a step this run does not list still says why, under the last one.
            if let stop = run.stop, let step = stop.failedStep, !run.steps.contains(step) {
                failure(stop).padding(.leading, 24)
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

    /// §82.4.4: the reason and the fixes, right under the step that failed.
    @ViewBuilder
    private func failure(_ stop: TaskRunStop) -> some View {
        switch stop {
        case let .readFailed(why):
            VStack(alignment: .leading, spacing: 4) {
                Text(String(localized: "Couldn't read the task: \(why)"))
                    .font(.caption).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("Task run read failed")
                HStack(spacing: 8) {
                    Button("Try Again") { retryRead() }
                        .controlSize(.small)
                        .help(String(localized: "Reads the task again"))
                        .accessibilityIdentifier("Task run retry")
                    Button("Enter by Hand") { enterByHand() }
                        .controlSize(.small)
                        .help(String(localized: "Starts without the read — type the values yourself"))
                        .accessibilityIdentifier("Task run by hand")
                }
            }
        case let .cloneFailed(why):
            VStack(alignment: .leading, spacing: 4) {
                Text(String(localized: "Couldn't clone the repository: \(why)"))
                    .font(.caption).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("Task run clone failed")
                HStack(spacing: 8) {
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
            }
        case let .failed(failure):
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: failure.why)
                    .font(.caption).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("Task run error")
                if !failure.paths.isEmpty {
                    Text(verbatim: failure.paths.prefix(5).joined(separator: "\n") + (failure.paths.count > 5 ? "\n…" : ""))
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                        .lineLimit(6).truncationMode(.middle)
                        .help(failure.paths.joined(separator: "\n"))
                        .accessibilityIdentifier("Task run error files")
                }
                if !failure.fixes.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(failure.fixes, id: \.self) { fix in
                            Button(Self.label(fix)) { apply(fix, to: failure) }
                                .controlSize(.small)
                                .help(fix.help)
                                .accessibilityIdentifier("Task run fix")
                        }
                    }
                } else {
                    // The way out is a field above (the branch name, the folder): the sheet is back before Start once it changes.
                    Text("Change it above, then start again")
                        .font(.caption).foregroundStyle(.secondary)
                        .accessibilityIdentifier("Task run fix in fields")
                }
            }
        case .missing, .cancelled:
            EmptyView()
        }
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
                            .accessibilityLabel(Text(verbatim: name))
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
        case let .cancelled(created)?:
            // Cancel stops what had not started: what was made already stays, and says so.
            if created, run?.location == .workbench, let createdURL {
                HStack(spacing: 8) {
                    Label("The workbench was created", systemImage: "info.circle").font(.callout)
                        .help(createdURL.path)
                    Spacer()
                    Button("Open") { openExisting(createdURL) }
                        .help(String(localized: "Opens this task's workbench"))
                        .accessibilityIdentifier("Task run open created")
                }
            } else if created {
                HStack(spacing: 8) {
                    Label("The branch was created — the task's prompt was not sent", systemImage: "info.circle").font(.callout)
                        .help(createdBranch ?? "")
                        .accessibilityIdentifier("Task run branch created")
                    Spacer()
                    if let createdURL {
                        Button("Open") { openExisting(createdURL) }
                            .help(String(localized: "Opens the project on its new branch"))
                            .accessibilityIdentifier("Task run open created")
                    }
                }
            }
        default:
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
                .help(cancelHelp)
                .accessibilityIdentifier("Task run cancel")
            Button("Start") { start() }
                .keyboardShortcut(.defaultAction)
                .disabled(startBlocker != nil || (run != nil && !canRestart))
                .help(startBlocker ?? baseLocked ?? startHelp)
                .accessibilityIdentifier("Task run start")
        }
    }

    /// What Cancel does now: closes (what a cancelled run made stays), stops the clone, or waits for the create on its way.
    private var cancelHelp: String {
        if !busy {
            return run?.created == true ? String(localized: "Closes this sheet — what was made stays")
                : String(localized: "Closes this sheet — nothing is made")
        }
        if run?.running == .clone { return String(localized: "Stops git clone and removes the folder it was cloning into") }
        guard making || run?.created == true else { return String(localized: "Closes this sheet — nothing is made") }
        return run?.location == .workbench ? String(localized: "Stops after the step that runs now — a workbench already made stays")
            : String(localized: "Stops after the step that runs now — a branch already made stays")
    }

    private var startHelp: String {
        switch mode {
        case .current: String(localized: "Reads the task and starts on the current branch — nothing is made or switched")
        case .branch, .workbench: String(localized: "Reads the task, gets the latest code, makes the branch or workbench and opens it")
        }
    }

    /// After a refusal (or a clone that failed) the run can start over.
    private var canRestart: Bool {
        switch run?.stop {
        case .failed?, .cloneFailed?: true
        default: false
        }
    }

    private var missingNow: [String] {
        guard let plan = started?.plan ?? plan else { return [] }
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
            matching = false   // an earlier match cancelled on its way left it on
            return
        }
        matching = true
        // A match cancelled on its way (newer text) leaves it to the newer one: turned off here, the read ahead would start
        // with the new task and the last one's base project. The last follow is never cancelled (but by the sheet closing),
        // so it always ends it.
        defer { if !Task.isCancelled { matching = false } }
        let reply = await store.matchProjects(ref: text.trimmingCharacters(in: .whitespacesAndNewlines), paths: recent.map(\.path))
        guard !Task.isCancelled else { return }
        matches = reply
        // Another task (or one a recent project has): the repository picked to clone no longer goes with it.
        if shot == nil, cloneRepo != nil, reply.repo != cloneRepo || !reply.matches.isEmpty { cloneRepo = nil }
    }

    /// §82.4.3: the base project's check, 0.3 s after what it is asked with stops changing (on open, on a mode change).
    private func askCheck() async {
        guard shot == nil, !busy, let basePath, plan != nil else { return }
        let key = checkKey
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        checking = true
        defer { checking = false }
        let outcome = await store.taskStartCheck(path: checkPath(basePath), branch: branchForCheck, folder: mode == .workbench ? explicitFolder : nil,
                                                 location: AppSettings.workbenchSetup(root: basePath).location,
                                                 taskId: values.id.isEmpty ? nil : values.id)
        guard !Task.isCancelled, key == checkKey else { return }
        switch outcome {
        case let .checked(reply):
            lastCheck = reply
            checkedKey = key
            checkedBase = basePath
        case .unavailable:
            lastCheck = nil
            checkedKey = nil
            checkedBase = nil
        }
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
        editedAfterFailure()
    }

    /// "선택…": the folder the workbench goes in — the pick plus the branch's last part.
    private func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = String(localized: "Choose")
        panel.message = String(localized: "Choose where the workbench's folder is made")
        if let basePath { panel.directoryURL = URL(fileURLWithPath: basePath).deletingLastPathComponent() }
        guard panel.runModal() == .OK, let url = panel.url else { return }
        editedFolder = (TaskStartPlan.folder(picked: url, branch: TaskBranchName.clean(branchText)) as NSString).abbreviatingWithTildeInPath
        editedAfterFailure()
        focus = .folder
    }

    private func makeRule() {
        TaskRuleInbox.shared.pendingPattern = TaskRulePattern.guess(from: matchedText.isEmpty ? refText : matchedText)
        SettingsNavigation.shared.open("taskRules", with: openSettings)
    }

    /// "리뷰로 가기": the sheet closes and the base project's window shows its review.
    private func goToReview() {
        if let basePath, !isThisWindow(basePath), let entry = WorkbenchRegistry.shared.entry(for: URL(fileURLWithPath: basePath)) {
            entry.model.showStartScreen = false
            entry.model.tab = .changes
            _ = entry.store.selectFirstPendingIfNoneSelected()
            entry.focus(reason: "task-run-other-window")
        } else {
            model.tab = .changes
            _ = store.selectFirstPendingIfNoneSelected()
        }
        releaseEngine()
        dismiss()
        onFinished(.done)
    }

    // MARK: Running

    private func startIfReady() {
        guard startBlocker == nil, run == nil || canRestart else { return }
        start()
    }

    private func start() {
        guard startBlocker == nil, run == nil || canRestart, var plan, basePath != nil || cloneRepo != nil else { return }
        let base = basePath.map { URL(fileURLWithPath: $0) }
        // Another base project (or the clone instead of one) than the engine's — the last run's or the read ahead's: that
        // engine is its project's — the stash, the switch and the first prompt never go there.
        if let engine, engine.base != base { releaseEngine() }
        let sameTask = started?.plan.input == plan.input && started?.base == base
        plan.editedBranch = editedBranch.map(TaskBranchName.clean)
        plan.editedBase = editedBase
        plan.editedFolder = editedFolder.map { ($0 as NSString).expandingTildeInPath }
        // The free folder the check found when the one asked for is taken (§82.4.3: never a refusal while one is free).
        let free = mode == .workbench ? readiness.folder : nil
        if let free { plan.editedFolder = free }
        started = Started(plan: plan, base: base, mode: mode, changes: changes, opensExisting: opensExisting && mode == .branch, free: free)
        // Starting again after a refusal keeps what was read.
        if !(sameTask && readDone) {
            task = nil
            readFields = [:]
            summary = ""
            readDone = false
        }
        // §75.4: read ahead for this task and base project — the read step is done.
        if !readDone, case let .skip(found) = readAhead.atStart(TaskReadKey(plan: plan, base: base?.path)) { take(found) }
        cancelled = false
        createdURL = nil
        createdBranch = nil
        var fresh = TaskRun(clone: base == nil, read: plan.read != .none, fetch: nil, mode: mode, setup: false)
        if readDone { fresh.skipRead() }
        let firstStep = fresh.steps.first { fresh.state($0) != .done } ?? .open
        fresh.begin(firstStep)
        run = fresh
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

    /// §82.4.4: a fix under a failed step — the start again with what it changes.
    private func apply(_ fix: TaskRunFix, to failure: TaskRunFailure) {
        guard started != nil else { return }
        switch fix {
        case .retry:
            break
        case .withoutFetch:
            started?.withoutFetch = true
        case .leave, .bring:
            // The choice made here is the project's next default too, as in the notice before Start.
            let choice: BranchChanges = fix == .bring ? .bring : .leave
            started?.changes = choice
            changesChoice = choice
            AppSettings.setTaskStartChanges(choice, root: basePath)
        case .newFolder:
            started?.mode = .workbench
            modeChoice = .workbench
            AppSettings.setTaskStartMode(.workbench, root: basePath)
        case .currentBranch:
            started?.mode = .current
            modeChoice = .current
            AppSettings.setTaskStartMode(.current, root: basePath)
        case let .folder(path):
            started?.plan.editedFolder = path
            editedFolder = (path as NSString).abbreviatingWithTildeInPath
        case let .open(path):
            openExisting(URL(fileURLWithPath: path))
            return
        case .openExisting:
            started?.opensExisting = true
            opensExisting = true
        case let .fromRemote(remote):
            started?.plan.editedBase = remote
            started?.withoutFetch = false
            editedBase = remote
        case let .otherName(name):
            started?.plan.editedBranch = name
            started?.opensExisting = false
            editedBranch = name
            opensExisting = false
        }
        run?.begin(failure.step)
        resume()
    }

    /// What a read ahead found, as the run's read.
    private func take(_ found: TaskReadFound) {
        task = found.task
        readFields = found.fields
        summary = found.summary
        readDone = true
    }

    /// §75.4: the task read in the background as soon as the rule matches and the base project is known — the branch and
    /// folder show its values before Start. Quiet: a failure only says Start reads it again.
    private func readFirst() async {
        // Never beside a run on its way (it reads for itself); after one that stopped, a new task is read ahead too. Never
        // while project_match runs: the base project shown may still be the last task's (the task runs again after it).
        guard !busy, !matching, let key = readKey, let plan, let ticket = readAhead.begin(key) else { return }
        let base = URL(fileURLWithPath: key.base)
        // The engine of another base project (opened for the last read ahead) is not this one's.
        if let engine, engine.base != base { releaseEngine() }
        var why = ""
        let opened = await acquireEngine(base, failed: { why = $0 })
        // Stopped before it was sent (another task, rule or base project; the sheet closed): it can be read again.
        guard !Task.isCancelled else { return readAhead.cancel(ticket) }
        guard let engine = opened else {
            readAhead.finish(ticket, .failed(why))
            return
        }
        readAhead.sending(ticket)
        let outcome = await engine.store.readTask(plan.read, reference: plan.reference)
        if Task.isCancelled, case .failed = outcome { return readAhead.cancel(ticket) }
        // Kept for its key; it fills the fields only while that key is the one shown (`finish`).
        readAhead.finish(ticket, outcome)
    }

    private func cancel() {
        guard busy else { return close() }
        cancelled = true
        // Before anything is made the rest simply does not happen; a clone on its way is stopped and its folder removed. A
        // create on its way finishes (git is never stopped half-way) and what it made stays — said where the steps are.
        guard !making, run?.created != true else { return }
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

    /// The run from where it stands: the engine, the read, the values, the check, the create, the open.
    private func perform() async {
        guard let first = started else { return }
        var base = first.base
        if base == nil {
            base = await cloneRepository()
            if let base { started?.base = base }
        }
        guard let base else { return }
        // §75.4: the read ahead for this task on its way — waited for (the read step runs), never read a second time.
        let readKey = TaskReadKey(plan: first.plan, base: base.path)
        if !readDone, readAhead.atStart(readKey) == .wait {
            run?.begin(.read)
            while readAhead.atStart(readKey) == .wait {
                try? await Task.sleep(for: .milliseconds(100))
                if Task.isCancelled || cancelled { return }
            }
        }
        if !readDone, case let .skip(found) = readAhead.atStart(readKey) {
            take(found)
            run?.skipRead()
        }
        let opened = await acquireEngine(base) { why in
            run?.stop = .failed(TaskRunFailure(step: run?.running ?? run?.steps.first ?? .create, why: why))
        }
        guard let engine = opened else { return }
        if Task.isCancelled || cancelled { return }
        guard let current = started else { return }
        let plan = current.plan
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
        // The values the branch and folder still need: asked inline — the create step waits for them (not the read before it).
        let missing = plan.missing(values)
        if !missing.isEmpty, current.mode != .current {
            run?.begin(.create)
            run?.stop = .missing(missing)
            return
        }
        let v = values
        let prompt = plan.prompt(v, task: task ?? FetchedTask(id: v.id), readFailed: summary.isEmpty && plan.read != .none)
        let cloned = run?.steps.contains(.clone) == true
        // §82.4.1: the current branch as it is — nothing made, the first prompt where it is.
        if current.mode == .current {
            var steps = TaskRun(clone: cloned, read: plan.read != .none, fetch: nil, mode: .current, setup: false)
            steps.begin(.open)
            run = steps
            await openTask(engine: engine, base: base, prompt: prompt, send: plan.autoSend)
            return
        }
        // The create step runs from here (a fix that started the fetch again keeps that one running meanwhile).
        if run?.steps.contains(.fetch) != true { run?.begin(.create) }
        let branch = plan.branch(v, labels: task?.labels ?? [])
        var folder = current.mode == .workbench ? plan.folder(v, branch: branch) : nil
        let location = AppSettings.workbenchSetup(root: base.path).location
        let checkFolder = engine.store.projectURL?.path ?? base.path
        // §82.4.3 again at Start — the read may have changed the branch, and time has passed — and the lists the base comes
        // from, the same the sheet showed (the base project's branch list when the engine cannot check).
        let checked: TaskStartCheckReply?
        if case let .checked(reply) = await store.taskStartCheck(path: checkFolder, branch: branch, folder: folder, location: location,
                                                                 taskId: v.id.isEmpty ? nil : v.id) {
            checked = reply
        } else {
            checked = nil
            await engine.store.refreshBranches()
        }
        if Task.isCancelled || cancelled { return }
        let remotes = checked?.remotes ?? engine.store.branchesInfo.remotes?.branches.map(\.name)
        var from = plan.from(remoteDefault: checked?.remoteDefault ?? engine.store.branchesInfo.remoteDefault, remotes: remotes)
        if current.withoutFetch { from.fetch = false }
        // §82.3 (0.6.1): from the task branch's copy on the remote — known as of the last fetch: fetched first (a failed fetch
        // says so, `requireFetch`) even when the remote list did not show it; "가지고 있는 …로 시작" still goes without.
        if !current.withoutFetch, TaskStartChecks.startsFromRemoteCopy(from: from.from, branch: branch, check: checked) { from.fetch = true }
        // "그 브랜치 열기" checks the branch that is there out: nothing to start from, nothing to fetch.
        if current.mode == .branch, current.opensExisting { from = (nil, false) }
        var context = TaskRunFailureContext(mode: current.mode, from: from.from, fetched: from.fetch, current: engine.store.projectInfo?.branch,
                                            changes: current.mode == .branch ? current.changes : nil)
        var freeFolder: String?
        if let check = checked {
            // What stands in the way now is the create step's; nothing was fetched, so no fetch step is shown as done.
            let readiness = TaskStartChecks.evaluate(mode: current.mode, branch: branch, check: check,
                                                     windowBlocker: engine.kind == .background ? nil : engine.store.branchesInfo.switchBlocker,
                                                     opensExisting: current.opensExisting, base: from.from)
            let blocked: TaskRunFailure? = readiness.branchProblem.map { TaskRunFailure(step: .create, why: $0, fixes: []) }
                ?? readiness.notices.first(where: \.blocksStart).flatMap { TaskRunFailure.make($0) }
                // A folder without git (the sheet had no answer yet): no branch to make — the current branch as it is.
                ?? readiness.blocker.map { TaskRunFailure(step: .create, why: $0, fixes: [.currentBranch]) }
            if let blocked {
                var stopped = TaskRun(clone: cloned, read: plan.read != .none, fetch: nil, mode: current.mode, setup: false)
                stopped.opensExisting = current.opensExisting
                stopped.stop = .failed(blocked)
                run = stopped
                if readiness.branchProblem != nil { focus = .branch }
                return
            }
            if let free = readiness.folder {
                folder = free
                freeFolder = free
            }
            context.hasBase = from.from.map { check.remotes.contains($0) || check.branches.contains($0) } ?? false
            context.current = check.current ?? context.current
        }
        let setup = current.mode == .workbench && !AppSettings.workbenchSetup(root: engine.store.flowSettingsRoot ?? base.path).setupCommand
            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        var steps = TaskRun(clone: cloned, read: plan.read != .none, fetch: from.fetch ? from.from : nil, mode: current.mode, setup: setup)
        steps.opensExisting = current.opensExisting
        // The free folder found now, else the one Start went with (asked about again, it is free: no new one was found).
        steps.freeFolder = freeFolder ?? (current.free != nil && folder == current.free ? current.free : nil)
        started?.folder = folder
        // A branch's create covers the fetch it asks for: the fetch step runs until the reply says which step it came to.
        steps.begin(from.fetch ? .fetch : .create)
        run = steps
        switch current.mode {
        case .workbench:
            let watch = Task { @MainActor in
                while !Task.isCancelled {
                    if let last = engine.store.flow.progress.map(\.step).max() { run?.apply(last) }
                    try? await Task.sleep(for: .milliseconds(150))
                }
            }
            making = true
            let outcome = await engine.store.createTaskWorkbench(branch: branch, from: from.from, fetch: from.fetch, requireFetch: true,
                                                                 path: folder, prompt: prompt)
            making = false
            watch.cancel()
            switch outcome {
            case let .exists(path):
                if cancelled { return close() }   // cancelled while it ran, and nothing was made
                run?.stop = .failed(TaskRunFailure(step: .create, why: TaskStartNotice.workbenchExists(path).text, fixes: [.open(path)]))
                return
            case let .refused(error):
                if cancelled { return close() }   // cancelled while it ran, and nothing was made
                if error.refusalCode == "path_exists" {
                    // A folder made since the check: the check again for the first free one.
                    if case let .checked(again) = await store.taskStartCheck(path: checkFolder, branch: branch, folder: folder, location: location,
                                                                             taskId: v.id.isEmpty ? nil : v.id) {
                        context.free = again.folder?.free
                    }
                }
                run?.stop = .failed(TaskRunFailure.make(error, context))
                return
            case let .created(url, existing):
                createdURL = url
                run?.complete(setup ? .setup : .create)
                run?.existingBranch = existing
                if existing || run?.freeFolder != nil, !cancelled { try? await Task.sleep(for: .milliseconds(1200)) }   // the note stays readable
                if cancelled {
                    // Cancel during the create or the pause after it: the workbench stays with the first prompt in its
                    // message box — not sent, as Cancel asked.
                    run?.stop = .cancelled(created: true)
                    return
                }
                if plan.autoSend { TaskStartHandoff.shared.sendDraft(for: url) }
                run?.begin(.open)
                finish(model.isEmptyWindow(store) ? .switchTo(url) : .openWindow(url))
            }
        case .branch:
            let outcome: TaskBranchOutcome
            making = true
            if current.opensExisting {
                outcome = await engine.store.switchTaskBranch(branch, changes: current.changes)
            } else {
                outcome = await engine.store.createTaskBranch(branch, from: from.from, fetch: from.fetch, requireFetch: true, changes: current.changes)
            }
            making = false
            switch outcome {
            case let .refused(error):
                if cancelled { return close() }   // cancelled while it ran, and nothing was made
                run?.stop = .failed(TaskRunFailure.make(error, context))
                return
            case let .created(changed):
                run?.changed = changed
                run?.complete(.create)
                if changed != nil, !cancelled { try? await Task.sleep(for: .milliseconds(1200)) }   // where the changes went stays readable
                if cancelled {
                    // Cancel during the create or the pause after it — made already: it stays (this window is on it); the
                    // prompt is what had not started.
                    createdBranch = branch
                    if engine.kind != .thisWindow { createdURL = base }
                    run?.stop = .cancelled(created: true)
                    return
                }
                run?.begin(.open)
                await openTask(engine: engine, base: base, prompt: prompt, send: plan.autoSend)
            }
        case .current:
            break
        }
    }

    /// The work in its window: this window's or the other window's chat gets the first prompt; a project opened in the
    /// background opens in a window that takes it (`AppState.open`).
    private func openTask(engine: TaskRunEngine, base: URL, prompt: String, send: Bool) async {
        switch engine.kind {
        case .thisWindow, .otherWindow:
            _ = await engine.store.startTaskChat(prompt: prompt, send: send)
            if case let .otherWindow(entry) = engine.kind { entry.focus(reason: "task-run-other-window") }
            finish(.done)
        case .background:
            TaskStartHandoff.shared.post(prompt, send: send, for: base)
            finish(model.isEmptyWindow(store) ? .switchTo(base) : .openWindow(base))
        }
    }

    private func finish(_ outcome: Outcome) {
        run?.complete(.open)
        releaseEngine()
        dismiss()
        onFinished(outcome)
    }

    /// Closes the sheet; nothing more happens.
    private func close() {
        releaseEngine()
        dismiss()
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
            engine = TaskRunEngine(store: background, kind: .background, base: nil)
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
            if case .existing = outcome { releaseEngine() } else { engine?.base = url }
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

    /// The base project's engine: this window's, the window that has it open, or one opened in the background (`failed`:
    /// why that one could not open). A background one still opening (for an earlier read ahead) is waited for — one open,
    /// whoever asked first.
    private func acquireEngine(_ base: URL, failed: (String) -> Void) async -> TaskRunEngine? {
        if let engine {
            guard let opening = engine.opening else { return engine }
            return await opened(engine, opening, base, failed: failed)
        }
        if isThisWindow(base.path) {
            engine = TaskRunEngine(store: store, kind: .thisWindow, base: base)
            return engine
        }
        if let entry = WorkbenchRegistry.shared.entry(for: base), entry.store.projectInfo != nil {
            engine = TaskRunEngine(store: entry.store, kind: .otherWindow(entry), base: base)
            return engine
        }
        let background = AppState(engineScript: ReviewGateApp.resolveSidecarScript())
        background.fileLog = EngineLogFile.shared
        let made = TaskRunEngine(store: background, kind: .background, base: base)
        // The open runs on its own: a cancelled asker neither cuts its wait short nor decides it failed.
        let opening = Task { @MainActor in
            await background.openProject(base)
            for _ in 0..<50 where background.projectInfo == nil && background.lockConflict == nil {
                try? await Task.sleep(for: .milliseconds(100))
            }
            return background.projectInfo != nil
        }
        made.opening = opening
        engine = made
        return await opened(made, opening, base, failed: failed)
    }

    /// A background engine once its open has ended (nil: it did not open — `failed` says why).
    private func opened(_ made: TaskRunEngine, _ opening: Task<Bool, Never>, _ base: URL, failed: (String) -> Void) async -> TaskRunEngine? {
        if await opening.value, made.store.projectInfo != nil { return made }
        let background = made.store
        let name = base.lastPathComponent
        failed(background.lockConflict != nil ? String(localized: "\(name) is open in another Claude session")
            : String(localized: "Could not open \(name) in the background: \(background.lastError ?? background.errorBanner?.message ?? "")"))
        // An engine that did not open is of no use to anyone: released once, by whoever finds it still held. One another
        // base project's read ahead took the place of was released then.
        if engine === made { releaseEngine() }
        return nil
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

/// §82.4.1: the three ways to start as one segmented control — a way that cannot be chosen is disabled with its reason as
/// its tooltip (a segmented `Picker` cannot disable one segment).
private struct TaskStartModePicker: View {
    let selection: TaskStartMode
    let unavailable: (TaskStartMode) -> String?
    let summary: (TaskStartMode) -> String
    let onPick: (TaskStartMode) -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        HStack(spacing: 2) {
            ForEach(TaskStartMode.allCases) { mode in
                let why = unavailable(mode)
                let chosen = mode == selection
                Button { onPick(mode) } label: {
                    Text(verbatim: mode.label)
                        .font(.callout)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)   // the English words are longer: three segments still fit
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .frame(maxWidth: .infinity)
                        .foregroundStyle(chosen ? Color.white : why == nil && isEnabled ? Color.primary : Color.secondary)
                        .background(RoundedRectangle(cornerRadius: 5).fill(chosen ? Color.accentColor : Color.clear))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(why != nil)
                .help(why ?? summary(mode))
                .accessibilityLabel(Text(verbatim: mode.label))
                .accessibilityAddTraits(chosen ? .isSelected : [])
                .accessibilityHint(Text(verbatim: why ?? summary(mode)))
                .accessibilityIdentifier("Task run mode \(mode.rawValue)")
            }
        }
        .padding(2)
        .background(RoundedRectangle(cornerRadius: 7).fill(Color.secondary.opacity(0.12)))
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("How to start"))
        .accessibilityIdentifier("Task run mode")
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
    /// The base project it works for (nil: a repository still being cloned).
    var base: URL?
    /// A background engine's open (true: it opened) — every acquirer awaits the same one.
    var opening: Task<Bool, Never>?

    init(store: AppState, kind: Kind, base: URL?) {
        self.store = store
        self.kind = kind
        self.base = base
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
                    SpaceDiagnostics.note("open-window", "task-run"); openWindow(id: "workbench", value: ProjectOpener.newWindowValue(url))
                }
            }
        }
    }
}
