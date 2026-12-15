import SwiftUI
import AppKit
import ReviewGateCore

/// Files changed on disk during the last turn (git checkpoint diff), with review state and Accept / Reject.
struct ChangedFilesList: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    /// Riskiest files first (sensitive, deleted, large, via Bash, config, tests); off = git order. ⌘] / ⌘[ and the move
    /// after a verdict read the same key (wave2 mac-flow, comp-10).
    @AppStorage(AppSettings.Key.changedFilesRiskOrder) private var riskOrder = true
    /// §76: the code other files use before them ("쓰이는 코드 먼저"); wins over `riskOrder` (Core reads the same key).
    @AppStorage(AppSettings.Key.changedFilesUsesOrder) private var usesOrder = false
    // MARK: wave4b w4b-bigturn — §39.1: the folders of a bulk list the user opened (folded by default) are
    // `model.changesExpandedFolders`, and agents-13's author filter `model.changesAuthorFilter` (kept across the tabs).
    // MARK: wave4b w4b-agents
    /// agents-13: the authors per path.
    @State private var authorsCache = FileAuthorsCache()
    // MARK: wave4b w4b-files
    /// §40.2: bumped when "묶기" changes (the choice lives in UserDefaults per project, `AppState.fileGroupBy`).
    @State private var groupByTick = 0
    // MARK: accept-continue-ui
    /// §58.1: the folded "Accepted · not committed" group is open.
    @State private var acceptedExpanded = false

    /// §76 / §79.7: the list's order — 추천 순서 while the round's guide has one, else the saved one (Core `fileListOrder`).
    private var orderChoice: Binding<FileListOrder> {
        Binding(get: { store.fileListOrder }, set: { store.setFileListOrder($0) })
    }

    var body: some View {
        @Bindable var model = model
        VStack(spacing: 0) {
            header
            Divider()
            ViewingReviewNote()   // MARK: wave4b w4b-tabs — §39.2 "실행 중인 채팅('…')의 리뷰예요" while another chat is shown
            if let failure = store.reviewCollectFailed {
                VStack(alignment: .leading, spacing: 6) {
                    Label("Could not collect the turn's changes", systemImage: "exclamationmark.triangle.fill")
                        .font(.callout.weight(.medium))
                        .foregroundStyle(.orange)
                    Text(verbatim: failure)
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .lineLimit(6)
                    HStack(spacing: 6) {
                        Button("Retry") { store.retryCollectReview() }
                            .controlSize(.small)
                            .help("Collect the turn's changes again")   // polish P2-review-01
                            .accessibilityIdentifier("Retry collect")
                        // polish P2-review-41: the error's own words, to report or search them.
                        Button("Copy Error", systemImage: "doc.on.doc") { Clipboard.copy(failure, toast: String(localized: "Copied")) }
                            .controlSize(.small)
                            .help("Copy the error")
                            .accessibilityIdentifier("Copy collect error")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(Color.orange.wash(colorScheme, light: 0.10, dark: 0.18))
                .accessibilityIdentifier("Collect error")
                Divider()
            }
            ReviewListNotices()   // MARK: wave4b w4b-bigturn (§39.1): large files left out, "대량 변경: 파일 N개"
            if store.changedFiles.isEmpty {
                List {
                    LiveChangesSection()   // wave2 mac-flow (§34.6): the running turn's changes so far
                    Section("Changes") {
                        // polish P2-review-04: what this list is for, and the way to the reviews done before.
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Nothing to review yet").font(.callout.weight(.medium))
                            Text("When Claude changes files, you accept or reject them here one by one")
                                .font(.caption).foregroundStyle(.secondary)
                                .lineLimit(3)   // the sidebar list keeps a row to one line unless told
                                .fixedSize(horizontal: false, vertical: true)
                            Button("Show past reviews") { model.tab = .history }
                                .controlSize(.small)
                                .help("Open the History tab — the reviews of this worktree")
                                .accessibilityIdentifier("Empty changes show history")
                        }
                        .padding(.vertical, 4)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("Empty changes")
                    }
                }
                .listStyle(.sidebar)
            } else {
                // §31–32: the mods files first ("설정·hook"), then Claude's changes, then the changes from outside the app.
                // MARK: wave4b w4b-agents — agents-13: who changed each file; the filter with two or more authors.
                let authors = authorsCache.authors(store, files: store.changedFiles.map { ($0.path, $0.toolUseIds) })
                let offered = AgentGlance.authorFilters(store.changedFiles.map { authors[$0.path] ?? [] })
                let shownAuthor = offered.contains { $0.key == model.changesAuthorFilter } ? model.changesAuthorFilter : nil
                let keep: (ChangedFile) -> Bool = { f in shownAuthor == nil || (authors[f.path] ?? []).contains { $0.key == shownAuthor } }
                // wave4b w4b-bigturn: a bulk list by folder (§39.1) — folded from the files the author filter keeps, so a
                // folder's "<folder>/ N" counts what it opens to and a folder with none of them is not listed.
                // MARK: wave4b w4b-files — §40.2: + the "묶기" sections inside each group (`groupByTick`: a new choice redraws).
                let _ = (groupByTick, usesOrder, riskOrder)
                // MARK: accept-continue-ui (§58.1): accepted files (not committed yet) fold into one group at the bottom.
                // MARK: guide — §79.7 / §81.2: in the order on screen (추천 순서 while the guide has one), mechanical files last.
                let split = AcceptedGroup.split(store.groupedListSections(order: store.fileListOrder, keep: shownAuthor == nil ? nil : keep))
                let sections = split.open
                let accepted = split.accepted.filter(keep)
                GuideOverviewLine()   // MARK: guide — §79.7: the turn's change as a whole, one line
                AuthorFilterBar(offered: offered, selection: $model.changesAuthorFilter)
                List(selection: listSelection) {
                    LiveChangesSection()   // wave2 mac-flow (§34.6): read-only, above the review
                    if store.isReviewListStale {
                        // polish PX-17: the previous round's decided files are said, not dimmed to 2.5:1 contrast.
                        Label("Previous round — the new turn's changes are being collected", systemImage: "clock.arrow.circlepath")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)   // whole at the sidebar's width, not cut after "are bei…"
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("Previous round header")
                    }
                    ForEach(sections) { section in
                        Section {
                            ForEach((section.folder == nil || model.changesExpandedFolders.contains(section.id) ? section.files : []).filter(keep)) { file in
                                fileRow(file, authors: authors[file.path] ?? [])
                            }
                        } header: {
                            // One plain "Claude changes N" group says nothing the progress row above does not — no header then.
                            if !(sections.count == 1 && section.kind == .claude && section.folder == nil) {
                                sectionHeader(section)
                            }
                        }
                    }
                    if !accepted.isEmpty {
                        Section {
                            if acceptedExpanded {
                                ForEach(accepted) { file in fileRow(file, authors: authors[file.path] ?? []) }
                            }
                        } header: {
                            // accept-baseline (§66): the engine's "accepted, not committed yet" when it says it.
                            acceptedHeader(count: AcceptedGroup.count(summary: store.gate.reviewSummary, shown: accepted.count,
                                                                      filtered: shownAuthor != nil))
                        }
                    }
                }
                .listStyle(.sidebar)
                // polish PX-08: ⌘C (Edit › Copy) with a row selected copies its path, as a Finder list does.
                .onCopyCommand {
                    guard let path = store.selectedPath else { return [] }
                    DispatchQueue.main.async { Toast.show(Clipboard.confirmation(for: path)) }
                    return [NSItemProvider(object: path as NSString)]
                }
                // MARK: wave4b w4b-bigturn — §39.1: a file selected by a shortcut / the diff opens its folder.
                .onChange(of: store.selectedPath) { _, path in
                    guard let path, let s = sections.first(where: { $0.folder != nil && $0.files.contains { $0.path == path } }) else { return }
                    model.changesExpandedFolders.insert(s.id)
                }
            }
        }
        // §31 (M3): Claude's changes are reverted; the ones from outside the app stay unless the user adds them after a
        // second confirmation with their list (`ReviewProvenanceModals`); uncaptured files are never sent (§32). The files
        // only a command explains are named, and can be left out: the user's own save may be among them (§31.2).
        // It keeps the plan it opened with: the review changing meanwhile reverts nothing the user did not see.
        .confirmationDialog("Reject all pending files?", isPresented: Binding(get: { store.rejectAllRequest != nil }, set: { if !$0 { store.cancelRejectAll() } }),
                            titleVisibility: .visible, presenting: store.rejectAllRequest) { plan in
            if !plan.byCommand.isEmpty, !plan.exceptCommands.isEmpty {
                Button(String(localized: "Revert only the other \(plan.exceptCommands.count)"), role: .destructive) { store.confirmRejectAll(plan, exceptCommands: true) }
                    .accessibilityIdentifier("Reject all except commands")
            }
            if !plan.claude.isEmpty {
                Button(String(localized: "Revert \(plan.claude.count) Claude change(s)"), role: .destructive) { store.confirmRejectAll(plan) }
                    .accessibilityIdentifier("Reject all confirm")
            }
            if plan.externalCount > 0 {
                // The dialog closes first; the second confirmation (with the files) opens right after it.
                Button("Revert changes from outside the app too…") { DispatchQueue.main.async { store.requestRejectAllIncludingExternal(plan) } }
                    .accessibilityIdentifier("Reject all including external")
            }
            Button("Cancel", role: .cancel) {}
        } message: { plan in
            Text(verbatim: plan.message)
        }
        .sheet(isPresented: $model.showAcceptAll) { AcceptAllSheet() }
        .sheet(isPresented: $model.showCommit) { CommitSheet() }
    }

    // M16: the review-integrity chips and the restored banner moved to `ReviewNoticesBar` (banner stack above the split).

    /// The list's selection: none while the code browser (§47) covers the diff, so a click on any row — the file selected
    /// before too — is a new selection, and `selectedPath`'s setter closes the browser and shows that file's diff.
    private var listSelection: Binding<String?> {
        let shown = store.codeBrowser.isOpen ? nil : store.selectedPath
        return Binding(get: { shown }, set: { store.selectedPath = $0 })
    }

    /// Two rows above the list: what has been looked at, then the two actions used most — the review's Continue and Commit —
    /// and a "⋯" with the rest (Continue leaving the rest pending, Accept all, Reject all, AI pre-review, Finish review, the
    /// order and the grouping). Every item keeps its reason for being disabled as a tooltip.
    private var header: some View {
        let pending = store.pendingFiles.count
        let accepted = store.acceptedPaths.count
        return VStack(alignment: .leading, spacing: 6) {
            reviewProgress(pending: pending)
            HStack(spacing: 6) {
                // MARK: continue-states (§58.1): the primary follows the review — accept all / the rest and continue,
                // continue with the decisions made, or the change request; none when there is nothing to tell Claude.
                if let primary = store.continuePrimary {
                    let blocker = store.continuePrimaryBlocker
                    Button(ContinueText.title(primary)) { AcceptAllAction.runPrimary(store: store, model: model) }
                        // Sweep2 a.8: "Continue" once everything is decided is optional — not the primary action (the
                        // decisions go with the next message anyway); the caption under it says so.
                        .modifier(ProminentUnless(plain: primary == .continueOnly))
                        .controlSize(.small)
                        .disabled(blocker != nil)
                        .help(blocker ?? AcceptAllAction.primaryHelp(store: store))
                        .accessibilityLabel(Text(verbatim: ContinueText.title(primary)))
                        .accessibilityIdentifier("Accept all and continue")
                }
                Spacer(minLength: 4)
                // M12: commits the accepted files (docs/M12-COMMIT.md); enabled by the engine's `state.commit.canCommit`.
                // r2-review-flow M28: the sheet takes pending files too ("리뷰 끝냄으로 표시하고 커밋").
                Button(accepted > 0 ? String(localized: "Commit (\(accepted))…") : String(localized: "Commit…"), systemImage: "checkmark.seal") { model.showCommit = true }
                    .labelStyle(.titleOnly)
                    .controlSize(.small)
                    .disabled(!store.canOpenCommitSheet)
                    // A blocked action is never only greyed out (§37.1 and a turn, its collection, a revert).
                    .help(store.commitSheetBlocker ?? (accepted > 0 ? String(localized: "Commit the accepted files (⌘⇧K)")
                        : String(localized: "Commit — the files you tick are marked reviewed as they are committed (⌘⇧K)")))
                    .accessibilityLabel("Commit accepted")
                    .accessibilityIdentifier("Commit accepted")
                moreMenu(pending: pending)
            }
            // continue-states (§58.1): what "Continue" tells Claude, so the button is never a guess.
            if store.continuePrimary == .continueOnly, let line = ContinueCaption.text(store.gate.untoldDecisions) {
                Text(verbatim: line)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("Continue tells Claude")
            }
            if pending > 0, store.isRunning, !store.isShowingStaleDiff, let reason = store.rejectLockReason {
                // A blocked action is never only greyed out: one line says why — here unless the diff's banner says it.
                Text(verbatim: reason)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .accessibilityIdentifier("Reject waits for the turn")
            }
            if !store.changedFiles.isEmpty || !store.flow.runs.isEmpty {
                PreReviewHeadControl()   // wave3 mac-flow (§36.13): AI 사전 리뷰 — only while a run is active or has a result
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
    }

    /// "⋯": what the header does not show all the time. The accept, the rejects, the finish and the pre-review keep their
    /// tooltips.
    private func moreMenu(pending: Int) -> some View {
        Menu {
            // MARK: continue-states (§58.1): Claude goes on without the pending files decided — review first (§64) then
            // lets it fix only those; what was decided goes with it.
            let leaveRest = store.continueLeavingRestBlocker
            Button(ContinueText.leaveRestTitle, systemImage: "arrow.right.circle") { AcceptAllAction.continueWithoutAccepting(store: store) }
                .disabled(leaveRest != nil)
                .help(leaveRest ?? AcceptAllAction.leaveRestHelp(store: store))
                .accessibilityLabel(Text(verbatim: ContinueText.leaveRestTitle))
                .accessibilityIdentifier("Continue leaving the rest pending")
            // wave2 mac-flow (§34.2): accept all also applies while a turn runs; reject all waits and says why.
            // r2-review-flow M28: at once with an undo toast; the summary sheet only when a file still needs a look.
            // accept-continue-ui (§58.1): here since "Accept All & Continue" took its place — it accepts and stops.
            Button("Accept all", systemImage: "checkmark") { AcceptAllAction.run(store: store, model: model) }
                .disabled(pending == 0 || store.isAcceptLocked)
                .help(pending == 0 ? String(localized: "No pending files") : (store.acceptLockReason ?? String.withKey(
                    store.acceptAllNeedsSheet ? String(localized: "Review a summary, then accept every pending file")
                        : String(localized: "Accept every pending file — the notice that follows can undo it"), action: "Accept All…")))
                .accessibilityLabel("Accept all")
                .accessibilityIdentifier("Accept all")
            // §31 (M3): reverts Claude's pending changes; the confirmation names what stays.
            Button("Reject all", systemImage: "arrow.uturn.backward") { store.requestRejectAll() }
                .disabled(pending == 0 || store.isRejectLocked)
                .help(pending == 0 ? String(localized: "No pending files") : (store.rejectLockReason ?? String(localized: "Revert Claude's pending changes to the start of the turn; changes from outside the app stay unless you add them")))
                .accessibilityLabel("Reject all")
                .accessibilityIdentifier("Reject all")
            PreReviewMenuItems()   // wave3 mac-flow (§36.13)
            GuideListMenuItems()   // MARK: guide — §79.7: write the guide (or stop it)
            // §31.5: always here — empties the list (and its notes) without touching a file.
            Button("Finish review…", systemImage: "flag.checkered") { model.showFinishReview = true }
                .disabled(!store.canFinishReview)
                .help(store.finishReviewBlocker ?? String(localized: "Empty the review list without touching any file — what is still pending stays on disk as it is and becomes the baseline of the next message"))
                .accessibilityLabel("Finish review")
                .accessibilityIdentifier("Finish review")
            Divider()
            Menu("Order", systemImage: "arrow.up.arrow.down") {
                Picker("Order", selection: orderChoice) {
                    if store.offersSuggestedOrder {   // MARK: guide — §79.7
                        Text(verbatim: FileListOrderText.title(.suggested)).tag(FileListOrder.suggested)
                    }
                    Text("Risk first").tag(FileListOrder.risk)
                    Text("Git order").tag(FileListOrder.git)
                    Text("Used code first").tag(FileListOrder.uses)
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            .help("Order: riskiest files first, the order git lists them, or the code other files use before them")
            .accessibilityIdentifier("Changed files order")
            // MARK: wave4b w4b-files — §40.2 (comp-14): "묶기", kept per project; a bulk change folds by folder itself.
            Menu("Group the list", systemImage: "rectangle.3.group") {
                Picker("Group the list", selection: Binding(get: { store.fileGroupBy }, set: { store.setFileGroupBy($0); groupByTick &+= 1 })) {
                    ForEach(FileGroupBy.allCases, id: \.self) { by in
                        Text(verbatim: by.label).tag(by)
                    }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            .disabled(store.isBulkChange)
            .help(store.isBulkChange ? String(localized: "A bulk change is folded by folder") : String(localized: "Group the list"))
            .accessibilityIdentifier("Group by")
        } label: {
            Image(systemName: "ellipsis")
        }
        .menuStyle(.button)
        .menuIndicator(.hidden)
        .controlSize(.small)
        .fixedSize()
        .help("More: Continue leaving the rest pending, Accept all, Reject all, AI pre-review, Write or stop the guide, Finish review, order and grouping of the list")
        .accessibilityLabel("More review actions")
        .accessibilityIdentifier("Changes header more")
    }

    /// "3/7 viewed · 2 pending": how much of the review the user has actually looked at (diffs shown this review) — and, at
    /// its end, the list's order (§79.7: named while the row has room, its icon otherwise; one click switches it).
    @ViewBuilder
    private func reviewProgress(pending: Int) -> some View {
        // accept-continue-ui (§58.1): accepted files are in their folded group — out of "3/7 viewed".
        let total = store.openChangedFiles.count
        if total > 0 || !store.changedFiles.isEmpty {
            HStack(spacing: 8) {
                if total > 0 {
                    let viewed = store.viewedOpenCount
                    HStack(spacing: 8) {
                        ProgressView(value: Double(viewed), total: Double(total))
                            .progressViewStyle(.linear)
                            .tint(viewed == total ? .green : .accentColor)
                            .controlSize(.small)
                            .frame(minWidth: 24)
                        // Sweep 3.7 / sweep2 a.4: "1개 중 1개 확인 · 3개 중 2개 결정" — the words both platforms use; decided
                        // counts the whole round (a rejected or committed file left the list but was decided).
                        let round = (store.gate.reviewSummary ?? ReviewSummary(files: 0, added: 0, deleted: 0))
                            .roundProgress(listed: store.changedFiles.count, pending: pending)
                        Text("\(viewed)/\(total) viewed · \(round.decided) of \(round.files) decided")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(viewed == total ? Color.green : Color.secondary)
                            .lineLimit(1)
                            .fixedSize()
                            .help("Files whose diff you have opened in this review · Next pending file ⌘] · previous ⌘[")
                        // wave2 mac-flow (§34.5): viewed is per content — files that changed after you looked are counted
                        // apart. wave3 check-clients: pending ones only, as the rows and Electron.
                        let changed = store.changedSinceViewedPendingFiles.count
                        if changed > 0 {
                            Text("\(changed) changed since viewed")
                                .font(.caption.weight(.medium).monospacedDigit())
                                .foregroundStyle(.blue)
                                .fixedSize()
                                .accessibilityIdentifier("Changed since viewed count")
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("Review progress")
                } else {
                    Spacer(minLength: 0)
                }
                // MARK: guide — §79.7: offered its room first, so it keeps its name until the bar is at its narrowest.
                FileListOrderMenu(place: "sidebar")
                    .layoutPriority(1)
            }
        }
    }

    private func row(_ file: ChangedFile, authors: [AgentGlance.FileAuthor] = [], hovered: Bool = false) -> some View {
        let viewed = store.isViewed(file)   // wave2 mac-flow (§34.5): this content was shown
        let risks = FileRisk.risks(for: file)
        return HStack(alignment: .top, spacing: 6) {
            Circle()
                .fill(viewed ? Color.clear : Color.accentColor)
                .frame(width: 6, height: 6)
                .padding(.top, 6)
                .help(viewed ? String(localized: "Viewed") : String(localized: "Not viewed yet"))
                .accessibilityLabel(viewed ? String(localized: "Viewed") : String(localized: "Not viewed yet"))
            // accept-baseline (§66): a file reviewed since its accept shows the change since the accept (M, not the round's A).
            Text(file.badgeStatus.rawValue)
                .font(.caption.weight(.bold).monospaced())
                .foregroundStyle(statusColor(file.badgeStatus))
                .frame(width: 14, alignment: .center)
                .padding(.top, 2)
                .help(ReviewSpeech.status(file.badgeStatus))   // polish P2-review-01: "수정됨", not a bare letter
                .accessibilityLabel(ReviewSpeech.status(file.badgeStatus))   // MARK: wave4d w4d-speed — polish-10: "Modified", not "M"
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    GuideListMark(path: file.path)   // MARK: guide — §79.7: its level (nothing for routine), the summary as tooltip
                    pathText(FileGroups.compactPath(file.path))   // MARK: wave4b w4b-files — §40.2: the module kept
                        // polish PX-01: the full path (and a rename's old one) here — no longer a .help on the whole row,
                        // which hid every tooltip inside it.
                        .help(file.oldPath.map { String(localized: "\(file.path) (from \($0))") } ?? file.path)
                        .font(.callout)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 4)
                    // polish P2-review-02: always laid out (the counts never jump under the pointer); shown on hover and on the
                    // selected row.
                    let showsWhy = hovered || store.selectedPath == file.path
                    AskWhyButton(anchor: SideAnchor(path: file.path), iconOnly: true)
                        .opacity(showsWhy ? 1 : 0)
                        .allowsHitTesting(showsWhy)
                        .accessibilityHidden(!showsWhy)
                    // wave4d w4d-speed (polish-10): read as one "12 lines added, 3 removed".
                    Text("+\(file.added)").font(.caption2.monospacedDigit()).foregroundStyle(.green)
                        .help(ReviewSpeech.counts(added: file.added, deleted: file.deleted))   // polish P2-review-01
                        .accessibilityLabel(ReviewSpeech.counts(added: file.added, deleted: file.deleted))
                    Text("−\(file.deleted)").font(.caption2.monospacedDigit()).foregroundStyle(.red)
                        .help(ReviewSpeech.counts(added: file.added, deleted: file.deleted))
                        .accessibilityHidden(true)
                    // wave2 mac-flow (§34.4): unsent notes (what Request changes sends) apart from the sent ones awaiting 반영 확인.
                    let notes = store.unsentNotes.filter { $0.path == file.path }.count
                    if notes > 0 {
                        Label("\(notes)", systemImage: "text.bubble.fill")
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.orange)
                            .labelStyle(.titleAndIcon)
                            .help(String(localized: "\(notes) notes"))
                            .accessibilityLabel(String(localized: "\(notes) notes"))
                            .accessibilityIdentifier("Note badge \(file.path)")
                    }
                    let requested = store.reviewNotes.filter { $0.path == file.path && $0.sent != nil }.count
                    if requested > 0 {
                        let text = String(localized: "Requested: \(String(requested))")
                        Label(String(requested), systemImage: "paperplane")
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.secondary)
                            .labelStyle(.titleAndIcon)
                            .help(text)
                            .accessibilityLabel(text)
                            .accessibilityIdentifier("Sent note badge \(file.path)")
                    }
                    stateIndicator(file.state)
                }
                // Wraps: the mods risk badges (§32) are sentences, not words.
                FlowLayout(spacing: 4) {
                    SideBadge(threads: store.side.threads(onPath: file.path))
                    PreReviewFileBadge(path: file.path)   // wave3 mac-flow (§36.13)
                    if let mechanical = file.mechanical { MechanicalFileTag(kind: mechanical) }   // MARK: guide — §81.2
                    // wave2 mac-flow: accepted, then changed again (opens "수락 이후"); changed after you viewed it.
                    if file.rejectScheduled, file.state == .pending {   // r2-review-flow M32 (§34.2)
                        TagChip(Text(verbatim: ReviewFlowText.scheduledBadge), systemImage: "clock.arrow.circlepath", tint: .red)
                            .help(ReviewFlowText.scheduledHelp)
                            .accessibilityIdentifier("Reject scheduled \(file.path)")
                    }
                    if file.acceptedBase != nil {
                        SinceAcceptedChip(path: file.path)   // accept-baseline (§66): "수락 이후 변경"
                    } else if file.changedSinceAccepted, file.state == .pending {
                        ChangedAfterAcceptChip()
                    }
                    if store.showsChangedSinceViewed(file) { ChangedSinceViewedChip() }   // wave3 check-clients: pending only
                    if store.unchangedSinceRequest(file) { UnchangedSinceRequestChip() }   // wave3 check-clients (as Electron)
                    if file.state == .accepted { AutoAcceptedChip(rule: file.autoAccepted, path: file.path) }   // MARK: wave4c w4c-trust (§41.2)
                    if file.partial {
                        TagChip(Text("Partial revert \(file.rejectedHunks)"), systemImage: "scissors", tint: .purple)
                            .help("Some parts were reverted on disk; the rest is still under review")
                            .accessibilityIdentifier("Partial badge \(file.path)")
                    }
                    ForEach(risks.filter { $0 != .viaBash }, id: \.self) { riskChip($0) }
                    ProvenanceChips(file: file)
                    FileAuthorChips(authors: authors)   // wave4b w4b-agents — agents-13
                    if risks.contains(.viaBash) {
                        riskChip(.viaBash)
                    } else {
                        ForEach(file.tools, id: \.self) { tool in
                            Text(verbatim: ReviewSpeech.toolTag(tool))
                                .font(.caption2.weight(.medium))
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Color.accentColor.wash(colorScheme, light: 0.15, dark: 0.25), in: Capsule())
                                .help(String(localized: "Changed with Claude's \(tool) tool"))   // polish P2-review-01
                        }
                    }
                }
            }
        }
        .padding(.vertical, 2)
        // MARK: wave4d w4d-speed — polish-10: one VoiceOver stop per file — status, path, counts, review state and badges.
        .accessibilityElement(children: .combine)
    }

    private func riskChip(_ risk: FileRisk) -> some View { RiskChip(risk: risk) }

    /// `file` in the worktree (nil without a project).
    private func absolutePath(_ file: ChangedFile) -> String? {
        guard let root = store.projectInfo?.root ?? store.projectURL?.path else { return nil }
        return (root as NSString).appendingPathComponent(file.path)
    }

    /// The row menu's "Open in Editor": the editor the diff header's button would use (`DiffEditorButton`), at line 1.
    private func openInEditor(_ file: ChangedFile) {
        guard let path = absolutePath(file) else { return }
        (ExternalEditor.preferred ?? ExternalEditor.installed.first ?? .finder).open(path, line: 1)
    }

    /// "Reveal in Finder" straight from AppKit — `ExternalEditor.finder.open` would make Finder the remembered editor.
    private func revealInFinder(_ file: ChangedFile) {
        guard let path = absolutePath(file) else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    /// One file of the list: its row ("Why?" on hover), its menu and its drag.
    private func fileRow(_ file: ChangedFile, authors: [AgentGlance.FileAuthor]) -> some View {
        // MARK: wave4d w4d-speed — polish-09: the row under the pointer shows "Why?" (§21) from its
        // own hover, so a move over the list no longer re-runs this body (sections, risk order, authors).
        HoverRow { hovered in row(file, authors: authors, hovered: hovered) }
            .tag(file.path)
            .contextMenu {
                // polish P2-review-03: the keys the menu bar has, shown in the row's menu too.
                if file.state == .accepted {
                    Button("Undo Accept", systemImage: "arrow.uturn.left") { store.unaccept(file) }
                        .keyboardShortcut("u", modifiers: [.command, .shift])
                        .disabled(store.isReviewLocked)
                } else {
                    // polish P2-review-23: Edit › Undo (⌘Z) takes it back.
                    Button("Accept", systemImage: "checkmark") { ReviewUndo.accept(file, store: store) }
                        .keyboardShortcut("a", modifiers: [.command, .shift])
                        .disabled(file.state != .pending || store.isAcceptLocked)
                }
                // r2-review-flow M32: while Claude works the reject waits for the turn's end.
                Button(file.rejectScheduled ? ReviewFlowText.scheduledBadge : String(localized: "Reject"), systemImage: "arrow.uturn.backward") { ReviewUndo.reject(file, store: store) }
                    .keyboardShortcut("r", modifiers: [.command, .shift])
                    .disabled(file.state != .pending || store.isRejectLocked || file.uncaptured || file.rejectScheduled)
                    .help(file.acceptedBase != nil ? SinceAcceptedText.rejectHelp : String(localized: "Reject and move to the next pending file (⌘⇧R)"))
                // accept-baseline (§66): the plain reject restores the accepted content; back to the round's start asks first.
                if file.acceptedBase != nil, file.state == .pending {
                    RoundRejectMenuItem(file: file)
                }
                Divider()
                Button("Mention in Chat", systemImage: "at") {
                    model.mentionPaths = [file.path]
                    model.mentionTick &+= 1
                }
                .disabled(file.status == .deleted)
                SideQuestionMenuItems(anchor: SideAnchor(path: file.path))
                Divider()
                // The file itself, without opening its diff first (a deleted one is not on disk).
                Button("Open in Editor", systemImage: "arrow.up.forward.app") { openInEditor(file) }
                    .disabled(file.status == .deleted)
                Button("Reveal in Finder", systemImage: "folder") { revealInFinder(file) }
                    .disabled(file.status == .deleted)
                // polish P2-review-03 / P2-review-08: the relative and the full path, each said copied.
                Button("Copy Path", systemImage: "doc.on.doc") { Clipboard.copy(file.path, toast: String(localized: "Path copied")) }
                Button("Copy Full Path", systemImage: "doc.on.doc") {
                    if let path = absolutePath(file) { Clipboard.copy(path, toast: String(localized: "Path copied")) }
                }
            }
            .onDrag {
                // §23: dropped on the composer it becomes a mention (a file URL inside the repository).
                guard file.status != .deleted, let root = store.projectURL else { return NSItemProvider() }
                return NSItemProvider(object: root.appendingPathComponent(file.path) as NSURL)
            }
            // No tap gesture on the row: with one (even simultaneous, 0.5.2) the row's clicks stopped reaching
            // the List and only its very edges selected. The way back from the code browser is `listSelection`.
    }

    /// MARK: accept-continue-ui (§58.1): "수락함 · 커밋 전 N" — folded until clicked; Commit… takes these files as before.
    private func acceptedHeader(count: Int) -> some View {
        Button {
            acceptedExpanded.toggle()
        } label: {
            HStack(spacing: 4) {
                Image(systemName: acceptedExpanded ? "chevron.down" : "chevron.right").frame(width: 12)
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                Text(verbatim: AcceptedGroup.title(count))
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(AcceptedGroup.help)
        .accessibilityLabel(Text(verbatim: AcceptedGroup.title(count)))
        .accessibilityValue(acceptedExpanded ? Text("Expanded") : Text("Collapsed"))
        .accessibilityHint(acceptedExpanded ? Text("Fold the accepted files") : Text("Show the accepted files"))
        .accessibilityIdentifier("Accepted group")
    }

    /// "설정·hook (Claude 동작 변경) N" / "Claude 변경 N" / "앱 밖 변경 M"; the first group carries the order picker.
    private func sectionHeader(_ section: ChangedFileSection) -> some View {
        HStack(spacing: 4) {
            if section.folder != nil {   // MARK: wave4b w4b-bigturn — §39.1: a bulk list's folder opens / folds
                let open = model.changesExpandedFolders.contains(section.id)
                Button {
                    if open { model.changesExpandedFolders.remove(section.id) } else { model.changesExpandedFolders.insert(section.id) }
                } label: {
                    Image(systemName: open ? "chevron.down" : "chevron.right").frame(width: 12)
                }
                .buttonStyle(.borderless)
                .help(open ? Text("Fold folder") : Text("Open folder"))   // polish P2-review-01
                .accessibilityLabel(open ? Text("Fold folder") : Text("Open folder"))
                .accessibilityIdentifier("Bulk folder toggle")
            }
            switch section.kind {
            case .mods: Image(systemName: "gearshape.2.fill").foregroundStyle(.red)
            case .external: Image(systemName: "tray.and.arrow.down.fill").foregroundStyle(.secondary)
            case .claude: EmptyView()
            }
            Text(verbatim: section.title)
                .lineLimit(1)
                .truncationMode(.tail)
                .help(section.help)
            Spacer()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Changes section \(section.kind.rawValue)")
    }

    /// Directory in secondary color, last path component bold.
    private func pathText(_ path: String) -> Text {
        guard let slash = path.lastIndex(of: "/") else { return Text(path).bold() }
        let dir = String(path[...slash])
        let name = String(path[path.index(after: slash)...])
        return Text(dir).foregroundStyle(.secondary) + Text(name).bold()
    }

    @ViewBuilder
    private func stateIndicator(_ state: FileReviewState) -> some View {
        switch state {
        case .pending:
            // MARK: wave4d w4d-speed — polish-10: the dot and the marks have names, not only tooltips.
            Circle().fill(Color.orange).frame(width: 7, height: 7).help("Pending review")
                .accessibilityLabel(ReviewSpeech.state(.pending))
        case .accepted:
            Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(.green).help("Accepted")
                .accessibilityLabel(ReviewSpeech.state(.accepted))
        case .rejected:
            Image(systemName: "arrow.uturn.backward").font(.caption2.weight(.bold)).foregroundStyle(.orange).help("Rejected")
                .accessibilityLabel(ReviewSpeech.state(.rejected))
        case .changesRequested:
            Label("Changes requested", systemImage: "exclamationmark.bubble.fill")
                .font(.caption2.weight(.bold))
                .foregroundStyle(.orange)
                .labelStyle(.iconOnly)
                .help("Changes requested")
                .accessibilityLabel("Changes requested")
        }
    }

    private func statusColor(_ status: ChangeStatus) -> Color {
        switch status {
        case .added: .green
        case .modified: .orange
        case .deleted: .red
        case .renamed: .blue
        case .other: .secondary
        }
    }
}

/// Sweep2 a.8: the review's primary button is prominent, except an optional one (Continue once everything is decided).
private struct ProminentUnless: ViewModifier {
    let plain: Bool

    func body(content: Content) -> some View {
        if plain { content.buttonStyle(.bordered) } else { content.buttonStyle(.borderedProminent) }
    }
}
