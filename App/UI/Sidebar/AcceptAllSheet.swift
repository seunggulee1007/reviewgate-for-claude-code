import AppKit
import SwiftUI
import ReviewGateCore

/// r2-review-flow M28: "Accept all" (the list's button, Review › Accept All ⌥⌘⇧A) applies at once with an undo toast — the
/// summary sheet below opens only when a pending file was never looked at, changed since, or is sensitive.
@MainActor
enum AcceptAllAction {
    static func run(store: AppState, model: WindowModel) {
        if store.acceptAllNeedsSheet { model.showAcceptAll = true } else { acceptNow(store: store) }
    }

    /// Accepts every pending file; the toast's 실행 취소 makes them pending again (accepting wrote nothing on disk), as does
    /// Edit › Undo (polish P2-review-23).
    static func acceptNow(store: AppState) {
        guard let paths = store.acceptAllNow() else { return }
        Toast.show(AcceptAllRules.acceptedToast(paths.count),
                   action: Toast.Action(title: AcceptAllRules.undoTitle) { [weak store] in store?.unaccept(paths: paths) })
        ReviewUndo.accepted(paths, store: store, name: String(localized: "Accept all"))
    }

    /// "Accept N & Continue" (the message box, ⌘⇧↩ with nothing typed): the same summary sheet first when a file still needs
    /// a look — its confirm then continues —, else at once.
    /// MARK: terminal-friction (§58): in a terminal chat the same, while Claude Code is idle at its prompt.
    static func runContinuing(store: AppState, model: WindowModel) {
        guard store.isTerminalChat ? store.terminalAcceptContinueBlocker == nil : store.canAcceptAndContinue else { return }
        if store.acceptAllNeedsSheet {
            model.acceptAllReplies = false
            model.showAcceptAllContinue = true
        } else {
            continueNow(store: store)
        }
    }

    /// Accepts every pending file and tells Claude to continue, in one send; no undo — the turn has started (as Accept N & Send).
    /// A terminal chat: the files accepted, then "Continue." pasted into Claude Code and Return pressed (§58).
    static func continueNow(store: AppState) {
        let count = store.pendingFiles.count
        if store.isTerminalChat {
            Task {
                if let why = await store.terminalAcceptAndContinue() {
                    Toast.show(why, systemImage: "exclamationmark.triangle.fill")
                } else {
                    Toast.show(String(localized: "Accepted \(count) files — Claude continues"))
                }
            }
            return
        }
        guard store.acceptAndContinue() else { return }
        Toast.show(String(localized: "Accepted \(count) files — Claude continues"))
    }

    /// Why "Accept N & Continue" is off here (nil: on) — a terminal chat's own rule, else the message box's.
    static func continueBlocker(store: AppState) -> String? {
        if store.isTerminalChat { return store.terminalAcceptContinueBlocker }
        return store.canAcceptAndContinue ? nil : (store.cannotSendReason ?? "")
    }

    /// MARK: continue-states (§58.1): the Changes header's primary — the same one the pending banner, ⌘⇧↩ in an empty
    /// message box and a terminal chat's strip run: accept all / the rest and continue, continue, or request changes.
    /// `primary`: ⋯ › "Continue Anyway" passes the continuing one (§58.1).
    static func runPrimary(store: AppState, model: WindowModel, primary: ContinuePrimary? = nil) {
        guard let primary = primary ?? store.continuePrimary, store.continueBlocker(for: primary) == nil else { return }
        switch primary {
        case .acceptAll, .acceptRest: runContinuing(store: store, model: model)
        case .continueOnly: continueWithoutAccepting(store: store)
        case .requestChanges: store.requestChanges(extraMessage: nil)
        case let .reply(pending, _, _): runReplying(store: store, model: model, accepting: pending > 0)
        }
    }

    /// §58.1: Claude asked something — accept as Accept all does (the summary sheet first under the same rule, the undo
    /// toast: nothing went to Claude), send nothing, and put the keyboard where the answer goes.
    static func runReplying(store: AppState, model: WindowModel, accepting: Bool) {
        if accepting, store.acceptAllNeedsSheet {
            model.acceptAllReplies = true
            model.showAcceptAllContinue = true
            return
        }
        if accepting { acceptNow(store: store) }
        model.focusAnswerTick += 1
    }

    /// "Continue" (nothing pending) and ⋯ › "Continue, Leave the Rest Pending": `Continue.` with nothing accepted — a chat's
    /// plain send, a terminal chat's paste and Return. The review summary goes with it.
    static func continueWithoutAccepting(store: AppState) {
        let pending = store.pendingFiles.count
        guard (pending == 0 ? store.continueBlocker(for: .continueOnly) : store.continueLeavingRestBlocker) == nil else { return }
        let done = pending == 0 ? ContinueText.continuedToast : ContinueText.leftPendingToast(pending)
        if store.isTerminalChat {
            Task {
                if let why = await store.terminalContinue(accepting: false) {
                    Toast.show(why, systemImage: "exclamationmark.triangle.fill")
                } else {
                    Toast.show(done)
                }
            }
            return
        }
        guard store.continueWithoutAccepting() else { return }
        Toast.show(done)
    }

    /// The primary's tooltip while it is on (`primary`: another than the header's — ⋯ › "Continue Anyway").
    static func primaryHelp(store: AppState, primary: ContinuePrimary? = nil) -> String {
        switch primary ?? store.continuePrimary {
        case let .reply(pending, _, question):
            return ContinueText.replyHelp(question: question, pending: pending, terminal: store.isTerminalChat)
        case nil, .acceptAll, .acceptRest: return continueHelp(store: store)
        case .continueOnly:
            let told = store.gate.untoldDecisions ?? UntoldDecisions(accepted: 0, rejected: 0)
            // Sweep2 a.8: optional — only to let Claude go on now; the decisions reach it with the next message anyway.
            return store.isTerminalChat
                ? String(localized: "Optional: types “Continue.” into Claude Code with Return, with your decisions (accepted \(told.accepted), rejected \(told.rejected)) — without it they go with your next prompt (⌘⇧↩)")
                : String(localized: "Optional: Claude goes on now and hears your decisions (accepted \(told.accepted), rejected \(told.rejected)) — without it they go with your next message (⌘⇧↩)")
        case .requestChanges:
            return store.isTerminalChat
                ? String(localized: "Send the review notes to Claude (⌘⇧C) — while it works they reach it before the turn ends, else with your next prompt; nothing is typed into the terminal")
                : String(localized: "Send your notes to Claude as requested changes on this turn's diff (⌘⇧C)")
        }
    }

    /// ⋯ › "Continue, Leave the Rest Pending"'s tooltip while it is on.
    static func leaveRestHelp(store: AppState) -> String {
        let pending = store.pendingFiles.count
        return store.isTerminalChat
            ? String(localized: "Types “Continue.” into Claude Code with Return without deciding the \(pending) pending file(s) — they stay in the review")
            : String(localized: "Tells Claude to continue without deciding the \(pending) pending file(s) — they stay in the review; what you decided goes with it")
    }

    /// MARK: accept-continue-ui (§58.1): "Accept All & Continue"'s tooltip while it is on — a terminal chat's words name the
    /// paste and Return; with a file still to look at, the summary comes first.
    static func continueHelp(store: AppState) -> String {
        let count = store.pendingFiles.count
        if store.isTerminalChat {
            return store.acceptAllNeedsSheet
                ? String(localized: "Shows a summary of the \(count) pending file(s) first, then accepts them and types “Continue.” into Claude Code with Return (⌘⇧↩)")
                : String(localized: "Accepts the \(count) pending file(s), then types “Continue.” into Claude Code with Return (⌘⇧↩)")
        }
        return store.acceptAllNeedsSheet
            ? String(localized: "Shows a summary of the \(count) pending file(s) first, then accepts them and tells Claude to continue (⌘⇧↩)")
            : String(localized: "Accepts the \(count) pending file(s), then tells Claude to continue (⌘⇧↩)")
    }
}

/// polish P2-review-23: Edit › Undo (⌘Z, outside a text field) takes a review decision back, as the menu names it
/// ("수락 실행 취소" / "거절 실행 취소"): an accept makes the files pending again (nothing on disk changed); a reject brings the
/// file back while the engine still can — the reject banner's "거절 취소". A reject made while Claude works only waits for
/// the turn's end (M32; its chip offers Accept to keep the file), so it registers nothing.
///
///     ReviewUndo.accept(file, store: store)                          // a button in the key window
///     ReviewUndo.reject(file, store: store, window: entry.window)    // the menu bar acts on its window
@MainActor
enum ReviewUndo {
    static func accept(_ file: ChangedFile, store: AppState, window: NSWindow? = NSApp.keyWindow) {
        let applies = file.state == .pending && !store.isAcceptLocked
        store.accept(file)
        if applies { accepted([file.path], store: store, window: window) }
    }

    static func reject(_ file: ChangedFile, store: AppState, window: NSWindow? = NSApp.keyWindow) {
        let reverts = file.state == .pending && !store.isRejectLocked && !file.uncaptured && !file.rejectScheduled && !store.isRunning
        store.reject(file)
        guard reverts, let undo = undoManager(window) else { return }
        let path = file.path
        undo.registerUndo(withTarget: store) { store in
            MainActor.assumeIsolated {
                guard let offer = store.rejectUndoOffer, offer.path == path else { NSSound.beep(); return }
                if let blocked = offer.blocked { Toast.show(blocked, systemImage: "exclamationmark.triangle.fill"); return }
                store.undoLastReject()
            }
        }
        undo.setActionName(String(localized: "Reject"))
    }

    /// After `paths` were accepted: Undo makes those still accepted pending again.
    static func accepted(_ paths: [String], store: AppState, window: NSWindow? = NSApp.keyWindow, name: String = String(localized: "Accept")) {
        guard !paths.isEmpty, let undo = undoManager(window) else { return }
        undo.registerUndo(withTarget: store) { store in
            MainActor.assumeIsolated { store.unaccept(paths: paths) }
        }
        undo.setActionName(name)
    }

    /// A sheet's undo goes to the window under it.
    private static func undoManager(_ window: NSWindow?) -> UndoManager? { (window?.sheetParent ?? window)?.undoManager }
}

/// "Accept all" summary (audit 1.9): every pending file with its line counts and tool badges, a "sensitive" marker
/// for agent config / workflow / env files, and how many files were never opened in this turn — then Confirm → `accept_all`.
struct AcceptAllSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// Opened by "Accept N & Continue": the confirm accepts and tells Claude to continue, in one send.
    var continues = false
    /// §58.1: opened by "Accept All & Reply" — the confirm accepts and sends nothing; `replied` puts the keyboard in the
    /// message box. nil: not that.
    var replied: (() -> Void)? = nil

    private var files: [ChangedFile] { store.pendingFiles }
    /// wave2 mac-flow (§34.5): by content — a file that changed after it was viewed is not "viewed".
    /// wave3 check-clients: counted once — "not yet viewed" are the files never opened, "changed since viewed" the others
    /// (before, a viewed-then-changed file was in both numbers; Electron counts them apart).
    private var unviewed: Int { store.neverViewedPendingFiles.count }
    private var changedSinceViewed: Int { store.changedSinceViewedPendingFiles.count }
    private var sensitive: Int { files.filter { AppState.isSensitivePath($0.path) }.count }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Accept all pending files?").font(.headline)
            Text("Accepting keeps every change on disk and closes the review for these files. Claude is told what was accepted.")
                .font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            List(files) { file in
                // A row opens its diff (the sheet closes): the summary is where a file still to look at shows up.
                Button { show(file) } label: { row(file) }
                    .buttonStyle(.plain)
            }
            .listStyle(.bordered)
            .frame(minHeight: 140, maxHeight: 320)
            .accessibilityIdentifier("Accept all files")

            HStack(spacing: 12) {
                Text("\(files.count) file(s) · +\(files.reduce(0) { $0 + $1.added }) −\(files.reduce(0) { $0 + $1.deleted })")
                    .font(.caption).foregroundStyle(.secondary)
                if unviewed > 0 {
                    Label("\(unviewed) file(s) not yet viewed", systemImage: "eye.slash")
                        .font(.caption.weight(.medium)).foregroundStyle(.orange)
                        .accessibilityIdentifier("Accept all unviewed")
                    Button("Review unviewed first") { if let first = store.neverViewedPendingFiles.first { show(first) } }
                        .buttonStyle(.link)
                        .font(.caption)
                        .accessibilityIdentifier("Accept all review unviewed")
                }
                if changedSinceViewed > 0 {
                    Label("\(changedSinceViewed) changed since viewed", systemImage: "eye.trianglebadge.exclamationmark")
                        .font(.caption.weight(.medium)).foregroundStyle(.blue)
                        .accessibilityIdentifier("Accept all changed since viewed")
                }
                if sensitive > 0 {
                    Label("\(sensitive) sensitive file(s)", systemImage: "exclamationmark.shield")
                        .font(.caption.weight(.medium)).foregroundStyle(.orange)
                        .accessibilityIdentifier("Accept all sensitive")
                }
                Spacer()
            }
            if store.isRunning, !store.isAcceptLocked {
                // wave3 check-clients (§34.2, as Electron): accepting while Claude works is not final for a file the turn changes.
                Text("Claude is still working: a file this turn changes again comes back as pending (Changed after accept).")
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("Accept all during turn")
            }

            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("Accept all cancel")
                if let replied {
                    Button("Accept \(files.count) & Reply") {
                        AcceptAllAction.acceptNow(store: store)   // with the undo toast: nothing went to Claude
                        dismiss()
                        replied()
                    }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(files.isEmpty || store.isAcceptLocked)
                    .accessibilityIdentifier("Accept all reply")
                } else if continues {
                    Button("Accept \(files.count) & Continue") {
                        AcceptAllAction.continueNow(store: store)
                        dismiss()
                    }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(files.isEmpty || AcceptAllAction.continueBlocker(store: store) != nil)
                    // Off while Claude cannot take the message (it started a turn meanwhile, …): the reason, as Send gives it.
                    .help(AcceptAllAction.continueBlocker(store: store).flatMap { $0.isEmpty ? nil : $0 }
                          ?? String(localized: "Accepts the \(files.count) pending file(s), then tells Claude to continue"))
                    .accessibilityIdentifier("Accept all continue")
                } else {
                    Button("Accept all") {
                        AcceptAllAction.acceptNow(store: store)   // r2-review-flow M28: with the same undo toast
                        dismiss()
                    }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(files.isEmpty || store.isAcceptLocked)   // wave2 mac-flow: also during a turn (§34.2)
                    .accessibilityIdentifier("Accept all confirm")
                }
            }
            if let reason = store.acceptLockReason {
                // wave2 mac-flow: a blocked confirm says why (a collection or a revert in flight).
                Text(verbatim: reason)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .accessibilityIdentifier("Accept all locked reason")
            }
        }
        .padding(20)
        .frame(width: 520)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Accept all sheet")
    }

    /// Closes the sheet on `file`'s diff (the list selects it; the diff pane opens for it).
    private func show(_ file: ChangedFile) {
        dismiss()
        store.selectFile(path: file.path)
    }

    private func row(_ file: ChangedFile) -> some View {
        let viewed = store.isViewed(file)
        let isSensitive = AppState.isSensitivePath(file.path)
        return HStack(spacing: 6) {
            Text(file.status.rawValue)
                .font(.caption.weight(.bold).monospaced())
                .foregroundStyle(.secondary)
                .frame(width: 14)
            // polish P2-review-16 / PX-01: the full path and what a click does — on the path, not the whole row (that hid the
            // "sensitive" and "not viewed" tooltips).
            Text(file.path).font(.callout).lineLimit(1).truncationMode(.middle)
                .help(String(localized: "\(file.path) — click to show its diff"))
            if isSensitive {
                Text("sensitive")
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .background(Color.orange.wash(colorScheme, light: 0.20, dark: 0.28), in: Capsule())
                    .foregroundStyle(.orange)
                    .help("Agent configuration, workflow or environment file — check it before accepting")
                    .accessibilityIdentifier("Sensitive \(file.path)")
            }
            if store.changedSinceViewed(file) {
                ChangedSinceViewedChip()
            } else if !viewed {
                Image(systemName: "eye.slash").font(.caption2).foregroundStyle(.orange)
                    .help("Not viewed in this turn")
                    .accessibilityLabel("Not viewed")
            }
            Spacer(minLength: 4)
            // §31 (M2): who changed it comes from `origin` — no tools is not "Bash", it is a change from outside the app.
            ForEach(file.risk, id: \.self) { ModsRiskChip(risk: $0) }
            if file.isExternal {
                ExternalChip(file: file)
            } else {
                ForEach(file.tools, id: \.self) { tool in
                    Text(verbatim: ReviewSpeech.toolTag(tool))   // sweep 3.9
                        .font(.caption2.weight(.medium))
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(Color.accentColor.wash(colorScheme, light: 0.15, dark: 0.25), in: Capsule())
                        .help(String(localized: "Changed with Claude's \(tool) tool"))   // polish P2-review-16
                }
            }
            Text("+\(file.added)").font(.caption.monospacedDigit()).foregroundStyle(.green)
            Text("−\(file.deleted)").font(.caption.monospacedDigit()).foregroundStyle(.red)
        }
        .contentShape(Rectangle())   // the whole row opens the diff, not only its words
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("Accept all row \(file.path)")
    }
}
