import SwiftUI
import ReviewGateCore

// MARK: terminal-chat (§57.5) — sweep 2 m.2
/// A terminal chat's review panel while the file list is stepped aside (the drawer; side by side once the sidebar made room):
/// the review's files in a compact list on top — each one's state, name and folder, the one on screen marked — with ‹ / › to
/// the previous / next file still waiting (⌘[ / ⌘]), so what waits and what comes next stay in sight while reviewing; once
/// nothing waits, Commit… in their place (sweep 2 m.4). The header line folds the list away (remembered); four rows show
/// before it scrolls.
struct TerminalReviewFiles: View {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @AppStorage("terminalReviewFilesFolded") private var folded = false

    private static let visibleRows = 4
    private static let rowHeight: CGFloat = 20

    var body: some View {
        let files = store.displayOrderedFiles
        let pending = store.pendingFiles.count
        VStack(spacing: 0) {
            header(files: files, pending: pending)
            if !folded {
                GuideOverviewLine()   // MARK: guide — §79.7: the turn's change as a whole, one line
                GuideUnwrittenLine()   // §79.7: the files no guide was written for, "모두 쓰기"
                list(files)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Files in this review"))
        .accessibilityIdentifier("Review drawer files")
    }

    // MARK: Header

    private func header(files: [ChangedFile], pending: Int) -> some View {
        HStack(spacing: 6) {
            Button {
                folded.toggle()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: folded ? "chevron.right" : "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .frame(width: 10)
                    Text(summary(count: files.count, pending: pending))
                        .font(.caption.weight(.medium))
                        .lineLimit(1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .help(folded ? String(localized: "Show the files of this review") : String(localized: "Hide the file list — the diff takes its room"))
            .accessibilityLabel(Text(verbatim: summary(count: files.count, pending: pending)))
            .accessibilityHint(folded ? Text("Shows the files of this review") : Text("Hides the file list"))
            .accessibilityIdentifier("Review drawer files fold")
            .layoutPriority(1)   // the count stays whole; the order menu below shrinks to its icon first
            Spacer(minLength: 4)
            // MARK: guide — §79.7: the drawer lists in the sidebar's order; it is named and switched here too.
            if !files.isEmpty { FileListOrderMenu(place: "drawer") }
            // MARK: guide — §79.7: the list's "해설 쓰기" / "해설 멈추기" here too: with the sidebar stepped aside it was the
            // overview's context menu or nothing (no overview yet: nothing).
            if !files.isEmpty, store.guide.isAvailable { guideMenu }
            if pending > 0 || store.changesRequestedFiles.count > 0 {
                stepButtons(pending: pending)
            } else {
                commitButton
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 26)
    }

    /// "⋯": the sidebar's guide items (`GuideListMenuItems`, the same reasons when off).
    private var guideMenu: some View {
        Menu {
            GuideListMenuItems()
        } label: {
            Image(systemName: "ellipsis")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(store.guide.isRunning ? String(localized: "More: Stop the guide") : String(localized: "More: Write the guide"))
        .accessibilityLabel(Text("More guide actions"))
        .accessibilityIdentifier("Review drawer guide menu")
    }

    /// "변경 4개 · 대기 3개" / "변경 4개 · 모두 결정했어요" ("4 changed", never "1 files").
    private func summary(count: Int, pending: Int) -> String {
        pending > 0 ? String(localized: "\(count) changed · \(pending) pending") : String(localized: "\(count) changed · all decided")
    }

    /// ‹ / ›: the previous / next file waiting for a verdict, wrapping around (Review › Previous / Next Pending File).
    @ViewBuilder
    private func stepButtons(pending: Int) -> some View {
        let elsewhere = store.pendingFiles.contains { $0.path != store.selectedPath }
        let off = String(localized: "No other file is waiting for review")
        Button {
            store.selectPreviousPending()
        } label: {
            Image(systemName: "chevron.left")
        }
        .buttonStyle(.icon)
        .controlSize(.small)
        .disabled(!elsewhere)
        .help(elsewhere ? String(localized: "Previous file waiting for review (⌘[)") : off)
        .accessibilityLabel(Text("Previous pending file"))
        .accessibilityIdentifier("Review drawer previous pending")
        Button {
            store.selectNextPending()
        } label: {
            Image(systemName: "chevron.right")
        }
        .buttonStyle(.icon)
        .controlSize(.small)
        .disabled(!elsewhere)
        .help(elsewhere ? String(localized: "Next file waiting for review (⌘])") : off)
        .accessibilityLabel(Text("Next pending file"))
        .accessibilityIdentifier("Review drawer next pending")
    }

    /// Sweep 2 m.4: everything decided — the next step where the review is, as the sidebar's Commit… (stepped aside with the
    /// file list): the same title, the same tooltip, the same reason when it is off.
    private var commitButton: some View {
        let accepted = store.acceptedPaths.count
        let blocker = store.commitSheetBlocker
        return Button(accepted > 0 ? String(localized: "Commit (\(accepted))…") : String(localized: "Commit…")) { model.showCommit = true }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(blocker != nil)
            .help(blocker ?? (accepted > 0 ? String(localized: "Commit the accepted files (⌘⇧K)")
                : String(localized: "Commit — the files you tick are marked reviewed as they are committed (⌘⇧K)")))
            .accessibilityLabel("Commit accepted")
            .accessibilityIdentifier("Review drawer commit")
    }

    // MARK: List

    private func list(_ files: [ChangedFile]) -> some View {
        // More than fit: half a row more, so the cut row says the list scrolls.
        let shown = files.count > Self.visibleRows ? Double(Self.visibleRows) + 0.5 : Double(files.count)
        return ScrollViewReader { proxy in
            ScrollView(.vertical) {
                LazyVStack(spacing: 0) {
                    ForEach(files) { file in row(file).id(file.path) }
                }
                .padding(.horizontal, 6)
            }
            .scrollIndicators(.automatic)
            .frame(height: CGFloat(shown) * Self.rowHeight + 2)
            .onChange(of: store.selectedPath, initial: true) { _, path in
                guard let path else { return }
                proxy.scrollTo(path)
            }
        }
        .padding(.bottom, 4)
    }

    private func row(_ file: ChangedFile) -> some View {
        let current = file.path == store.selectedPath && !store.codeBrowser.isOpen
        let state = ReviewSpeech.state(file.state)
        return Button {
            store.selectedPath = file.path   // the setter closes a project file (§47) and shows this diff
        } label: {
            HStack(spacing: 6) {
                stateMark(file.state)
                    .frame(width: 10)
                Text(file.badgeStatus.rawValue)
                    .font(.caption2.weight(.bold).monospaced())
                    .foregroundStyle(statusColor(file.badgeStatus))
                    .frame(width: 10)
                GuideListMark(path: file.path)   // MARK: guide — §79.7
                name(file.path)
                    .font(.callout)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    // PX-01: the path and state on the name, not the whole row — a row's .help hides the tooltips inside it
                    // (the guide mark's summary, the mechanical tag's reason).
                    .help(Text(verbatim: "\(file.path) — \(state)"))
                if let mechanical = file.mechanical { MechanicalFileTag(kind: mechanical, compact: true) }   // MARK: guide — §81.2
                Spacer(minLength: 4)
                Text(verbatim: "+\(file.added) −\(file.deleted)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .fixedSize()
            }
            .padding(.horizontal, 6)
            .frame(height: Self.rowHeight)
            .background(current ? Color.accentColor.opacity(0.22) : Color.clear, in: RoundedRectangle(cornerRadius: 4))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(file.state == .pending || current ? 1 : 0.75)
        .accessibilityLabel(Text(verbatim: speech(file, state: state)))
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityIdentifier("Review drawer file \(file.path)")
    }

    /// VoiceOver: what the row shows — the path, its status and state, the mechanical tag, and (MARK: guide — §79.7) the
    /// guide's level and summary, which the row's label stands in for (nothing for routine, as the mark).
    private func speech(_ file: ChangedFile, state: String) -> String {
        var parts = [file.path, ReviewSpeech.status(file.badgeStatus), state]
        if let mechanical = file.mechanical { parts.append(MechanicalFileTag.title(mechanical)) }
        if let head = store.guide.head(for: file.path), head.level != .routine {
            parts.append(String(localized: "Guide") + ": \(GuideWords.level(head.level)) — \(head.summary)")
        }
        return parts.joined(separator: ", ")
    }

    /// The name bold, its folder before it, dimmed (cut in the middle when the drawer is narrow).
    private func name(_ path: String) -> Text {
        guard let slash = path.lastIndex(of: "/") else { return Text(verbatim: path).bold() }
        return Text(verbatim: String(path[...slash])).foregroundStyle(.secondary)
            + Text(verbatim: String(path[path.index(after: slash)...])).bold()
    }

    /// The sidebar list's marks: an orange dot waits, a check is accepted, an arrow back is rejected.
    @ViewBuilder
    private func stateMark(_ state: FileReviewState) -> some View {
        switch state {
        case .pending:
            Circle().fill(Color.orange).frame(width: 7, height: 7)
        case .accepted:
            Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(.green)
        case .rejected:
            Image(systemName: "arrow.uturn.backward").font(.caption2.weight(.bold)).foregroundStyle(.orange)
        case .changesRequested:
            Image(systemName: "exclamationmark.bubble.fill").font(.caption2.weight(.bold)).foregroundStyle(.orange)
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
