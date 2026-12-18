import SwiftUI
import AppKit
import ReviewGateCore

// MARK: task-rules — docs/PROTOCOL.md §75.5: finished workbenches. The main worktree's window asks the engine when the
// project opens and every hour (and the Workbenches menu's "끝난 워크벤치 찾기" asks from any window); with the automatic
// clean-up on, the ones without a warning that no window shows go by themselves (their branch too). The rest wait behind a
// quiet line in the sidebar — "끝난 워크벤치 3개 · 정리…" — never a modal. Core `DoneWorkbenchRules` decides.

/// The folders this app's windows show (a finished workbench open in one is never removed by itself).
@MainActor
func openWorkbenchFolders() -> Set<String> {
    Set(WorkbenchRegistry.shared.entries.compactMap { $0.store.projectURL.map(AppSettings.projectKey) })
}

/// The sidebar line, the scans behind it and the cleanup sheet.
struct DoneWorkbenchesNotice: View {
    @Environment(AppState.self) private var store
    @State private var showSheet = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !store.doneWorkbenches.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.seal").foregroundStyle(.secondary)
                    Text(verbatim: DoneWorkbenchText.found(store.doneWorkbenches.count))
                    Text(verbatim: "·").foregroundStyle(.secondary)
                    Button("Clean Up…") { showSheet = true }
                        .buttonStyle(.link)
                        .help(String(localized: "Choose which finished workbenches to remove"))
                        .accessibilityIdentifier("Done workbenches clean up")
                }
                .font(.caption)
                .help(store.doneWorkbenches.map { "\($0.branch) — \(DoneWorkbenchRules.reason($0))" }.joined(separator: "\n"))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("Done workbenches notice")
            }
            if let cleaned = store.doneCleaned {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles").foregroundStyle(.secondary)
                    Text(verbatim: DoneWorkbenchText.cleaned(cleaned))
                    Button {
                        store.dismissDoneCleaned()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .buttonStyle(.borderless)
                    .help(String(localized: "Dismiss"))
                    .accessibilityLabel(Text("Dismiss"))
                    .accessibilityIdentifier("Done workbenches cleaned dismiss")
                }
                .font(.caption).foregroundStyle(.secondary)
                .accessibilityIdentifier("Done workbenches cleaned")
            }
        }
        .task(id: store.projectInfo?.root) { await watch() }
        .sheet(isPresented: $showSheet) { DoneWorkbenchesSheet() }
    }

    /// On open and every hour: only the main worktree's window asks (two windows of one repository never clean at once).
    private func watch() async {
        guard store.projectInfo != nil, !store.isShadowProject else { return }
        while !Task.isCancelled {
            if store.isMainWorkbench {
                await DoneWorkbenchesNotice.scan(store)
            }
            try? await Task.sleep(for: .seconds(3600))
        }
    }

    /// A scan, then — with the setting on — the automatic clean-up.
    static func scan(_ store: AppState) async {
        guard await store.scanDoneWorkbenches() else { return }
        if AppSettings.autoCleanDoneWorkbenches() {
            await store.autoCleanDoneWorkbenches(openPaths: openWorkbenchFolders())
        }
    }
}

/// "끝난 워크벤치 정리": one row each, warnings unticked, a locked one not tickable; "브랜치도 지우기"; "N개 정리".
struct DoneWorkbenchesSheet: View {
    /// The screenshot tour's rows (nil: the store's).
    var shownItems: [WorkbenchDone]?

    @Environment(AppState.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var items: [WorkbenchDone] = []
    @State private var ticked: Set<String> = []
    @State private var deleteBranch = true
    @State private var working = false
    @State private var progress: (done: Int, total: Int)?
    @State private var summary: String?
    @State private var problems: [String] = []

    private var open: Set<String> { openWorkbenchFolders() }

    private func openHere(_ item: WorkbenchDone) -> Bool { open.contains(AppSettings.projectKey(URL(fileURLWithPath: item.path))) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Clean Up Finished Workbenches").font(.headline)
            if items.isEmpty {
                Text("No finished workbenches").foregroundStyle(.secondary)
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(items) { item in
                            row(item)
                            if item.id != items.last?.id { Divider() }
                        }
                    }
                }
                .frame(maxHeight: 300)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color(nsColor: .controlBackgroundColor)))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.2)))
                .fixedSize(horizontal: false, vertical: true)
            }
            Toggle("Delete the branches too", isOn: $deleteBranch)
                .toggleStyle(.checkbox)
                .disabled(working)
                .help(working ? String(localized: "Cleaning up…") : String(localized: "git branch -d after each workbench is removed (-D for a ticked row with a warning)"))
                .accessibilityIdentifier("Done workbenches delete branches")
            if let progress {
                ProgressView(value: Double(progress.done), total: Double(max(progress.total, 1)))
                    .accessibilityIdentifier("Done workbenches progress")
            }
            if let summary {
                Text(verbatim: summary).font(.caption).foregroundStyle(.secondary)
                    .accessibilityIdentifier("Done workbenches summary")
            }
            ForEach(problems, id: \.self) { problem in
                Text(verbatim: problem).font(.caption).foregroundStyle(.red).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(summary == nil ? "Cancel" : "Close", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(working)
                    .help(working ? String(localized: "Cleaning up…") : "")
                    .accessibilityIdentifier("Done workbenches cancel")
                Button(String(localized: "Clean Up \(ticked.count)")) { clean() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(working || ticked.isEmpty)
                    .help(working ? String(localized: "Cleaning up…") : ticked.isEmpty ? String(localized: "Tick the workbenches to remove")
                          : String(localized: "Removes the ticked workbenches; their windows here are closed first"))
                    .accessibilityIdentifier("Done workbenches clean")
            }
        }
        .padding(20)
        .frame(width: 560)
        .interactiveDismissDisabled(working)
        .onAppear {
            items = shownItems ?? store.doneWorkbenches
            ticked = Set(items.filter { DoneWorkbenchRules.tickedAtFirst($0, openHere: openHere($0)) && DoneWorkbenchRules.blocked($0, openHere: openHere($0)) == nil }.map(\.id))
        }
    }

    private func row(_ item: WorkbenchDone) -> some View {
        let here = openHere(item)
        let blocked = DoneWorkbenchRules.blocked(item, openHere: here)
        let warnings = DoneWorkbenchRules.warnings(item, openHere: here)
        return HStack(alignment: .top, spacing: 10) {
            Toggle(isOn: Binding(get: { ticked.contains(item.id) }, set: { on in
                if on { ticked.insert(item.id) } else { ticked.remove(item.id) }
            })) { EmptyView() }
                .toggleStyle(.checkbox)
                .labelsHidden()
                .disabled(blocked != nil || working)
                .help(blocked ?? (warnings.isEmpty ? String(localized: "Removed with the others") : String(localized: "Ticked, it is removed anyway: \(warnings.joined(separator: ", "))")))
                .accessibilityLabel(Text(verbatim: item.branch))
                .accessibilityIdentifier("Done workbench tick \(item.branch)")
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: item.branch).font(.callout.monospaced()).lineLimit(1).truncationMode(.middle)
                    Text(verbatim: DoneWorkbenchRules.reason(item)).font(.caption).foregroundStyle(.green)
                }
                Text(verbatim: (item.path as NSString).abbreviatingWithTildeInPath).font(.caption).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                    .help(item.path)
                ForEach(warnings, id: \.self) { warning in
                    Label(warning, systemImage: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .opacity(blocked != nil ? 0.6 : 1)
        .help(blocked ?? item.path)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Done workbench \(item.branch)")
    }

    /// One by one: a window of this app showing it is closed first (skipped, and said, when it cannot be), then
    /// `workbench_remove {deleteBranch, force: a ticked row with a warning}`.
    private func clean() {
        let picked = items.filter { ticked.contains($0.id) }
        func forced(_ item: WorkbenchDone) -> Bool { DoneWorkbenchRules.force(item, openHere: openHere(item)) }
        // The forced ones last (their new scan renews the engine's merged-PR tips); what keeps a commit made meanwhile is the
        // row's head and branch, which the engine checks on every remove (§75.3).
        let chosen = picked.filter { !forced($0) } + picked.filter(forced)
        guard !chosen.isEmpty else { return }
        working = true
        problems = []
        summary = nil
        progress = (0, chosen.count)
        Task {
            var removed = 0
            var kept: [String] = []
            for item in chosen {
                let here = openHere(item)
                if here, let entry = WorkbenchRegistry.shared.entry(for: URL(fileURLWithPath: item.path)) {
                    if entry.store === store {
                        problems.append(String(localized: "\(item.branch): this window shows it — open another project here first"))
                        progress = ((progress?.done ?? 0) + 1, chosen.count)
                        continue
                    }
                    // MARK: file-edit (§83): unsaved text there asks first; a text saved just now is not deleted with the folder.
                    let close = await entry.store.closeProjectBeforeRemoval()
                    if close != .closed {
                        if close == .saved { ticked.remove(item.id) }   // a second click must not delete it: the user ticks it again
                        problems.append(close == .saved ? String(localized: "\(item.branch): a file there was saved or is still being saved — nothing was removed")
                                        : String(localized: "\(item.branch): a file you are editing is not saved"))
                        progress = ((progress?.done ?? 0) + 1, chosen.count)
                        continue
                    }
                    entry.window?.close()
                }
                switch await store.removeDoneWorkbench(item, deleteBranch: deleteBranch, force: DoneWorkbenchRules.force(item, openHere: here)) {
                case let .removed(branchKept):
                    removed += 1
                    items.removeAll { $0.id == item.id }
                    ticked.remove(item.id)
                    if let branchKept { kept.append(String(localized: "\(item.branch) kept: \(branchKept)")) }
                case let .failed(why):
                    problems.append("\(item.branch): \(why)")
                }
                progress = ((progress?.done ?? 0) + 1, chosen.count)
            }
            // What a new scan found: the row shows it, and only the user ticks it again.
            for index in items.indices {
                guard let now = store.doneWorkbenches.first(where: { $0.id == items[index].id }), now != items[index] else { continue }
                items[index] = now
                ticked.remove(now.id)
            }
            problems += kept
            summary = DoneWorkbenchText.cleaned(removed)
            working = false
            await store.refreshWorkbenches()
        }
    }
}
