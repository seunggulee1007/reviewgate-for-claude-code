import SwiftUI
import ReviewGateCore

// MARK: task-changes — docs/PROTOCOL.md §82.4.6: the uncommitted changes a task start left on the checked-out branch (a
// ReviewGate stash, `state.branches.leftChanges`) are said quietly where the branch is — the sidebar's project header, under
// the git-sync line: "이 브랜치에 두고 간 변경이 있어요 · 되돌리기" (the tooltip: when, and the files). 되돌리기 sends
// `restore_left_changes` for the newest entry; a refusal (a file changed since, or has changes now) keeps the entry and says
// why under the notice. Never automatic. 0.6.1: changes left on a branch that is gone (renamed or deleted) show when this
// branch has none — "<name>에 두고 간 변경이 있어요 — 그 브랜치는 이제 없어요" — with 되돌리기 (onto this branch) and 버리기
// (`drop_left_changes`, after a confirmation).

struct LeftChangesNotice: View {
    @Environment(AppState.self) private var store
    /// The stash being put back or dropped now.
    @State private var restoring: String?
    /// What runs on it: 버리기 (true) or 되돌리기 — the disabled buttons say which.
    @State private var dropping = false
    /// Why the last 되돌리기 / 버리기 did not happen, for the stash it was about.
    @State private var refusal: (stash: String, text: String)?
    /// 버리기 asks first: the entry it would drop.
    @State private var discarding: LeftChanges?

    var body: some View {
        if let left = LeftChanges.shown(store.branchesInfo.leftChanges) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Image(systemName: "tray.and.arrow.up").foregroundStyle(.secondary)
                    Text(verbatim: left.orphaned ? TaskChangesText.orphanNotice(left) : TaskChangesText.leftNotice)
                        .lineLimit(1).truncationMode(.middle)
                    Text(verbatim: "·").foregroundStyle(.secondary)
                    Button(TaskChangesText.restore) { restore(left) }
                        .buttonStyle(.link)
                        .disabled(restoring != nil || blocker != nil)
                        .help(busyHelp ?? blocker ?? TaskChangesText.restoreHelp(left))
                        .accessibilityLabel(Text(verbatim: TaskChangesText.restore))
                        .accessibilityIdentifier("Left changes restore")
                    if left.orphaned {
                        Text(verbatim: "·").foregroundStyle(.secondary)
                        Button(TaskChangesText.discard) { discarding = left }
                            .buttonStyle(.link)
                            .disabled(restoring != nil)
                            .help(busyHelp ?? TaskChangesText.discardHelp)
                            .accessibilityLabel(Text(verbatim: TaskChangesText.discard))
                            .accessibilityIdentifier("Left changes discard")
                    }
                    if restoring == left.stash { ProgressView().controlSize(.mini) }
                }
                .font(.caption)
                .help(TaskChangesText.leftHelp(left))
                if let refusal, refusal.stash == left.stash {
                    Text(verbatim: refusal.text)
                        .font(.caption).foregroundStyle(.orange)
                        .lineLimit(4).truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .help(refusal.text)
                        .accessibilityIdentifier("Left changes refusal")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Left changes notice")
            .alert(TaskChangesText.discardTitle, isPresented: Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } }),
                   presenting: discarding) { entry in
                Button(TaskChangesText.discard, role: .destructive) { discard(entry) }
                    .accessibilityIdentifier("Left changes discard confirm")
                Button("Cancel", role: .cancel) { discarding = nil }
            } message: { entry in
                Text(verbatim: TaskChangesText.discardMessage(entry))
            }
        }
    }

    /// Why both buttons wait while one runs: it is putting them back, or discarding them.
    private var busyHelp: String? {
        guard restoring != nil else { return nil }
        return dropping ? String(localized: "Discarding them…") : String(localized: "Putting them back…")
    }

    /// Why 되돌리기 waits — the engine's guard: Claude working, or a review waiting. Other changes here are fine (a file of the
    /// stash that has changes is the engine's refusal, said with the files).
    private var blocker: String? {
        guard let kind = store.branchesInfo.switchBlocker, kind != .dirtyWorktree else { return nil }
        return kind.localizedDescription
    }

    private func restore(_ left: LeftChanges) {
        restoring = left.stash
        dropping = false
        refusal = nil
        Task {
            if let why = await store.restoreLeftChanges(left) { refusal = (left.stash, why) }
            restoring = nil
        }
    }

    private func discard(_ left: LeftChanges) {
        discarding = nil
        restoring = left.stash
        dropping = true
        refusal = nil
        Task {
            if let why = await store.dropLeftChanges(left) { refusal = (left.stash, why) }
            restoring = nil
        }
    }
}
