import SwiftUI
import ReviewGateCore

// MARK: task-changes — docs/PROTOCOL.md §82.4.6: the uncommitted changes a task start left on the checked-out branch (a
// ReviewGate stash, `state.branches.leftChanges`) are said quietly where the branch is — the sidebar's project header, under
// the git-sync line: "이 브랜치에 두고 간 변경이 있어요 · 되돌리기" (the tooltip: when, and the files). 되돌리기 sends
// `restore_left_changes` for the newest entry; a refusal (a file changed since, or has changes now) keeps the entry and says
// why under the notice. Never automatic.

struct LeftChangesNotice: View {
    @Environment(AppState.self) private var store
    /// The stash being put back now.
    @State private var restoring: String?
    /// Why the last 되돌리기 did not happen, for the stash it was about.
    @State private var refusal: (stash: String, text: String)?

    var body: some View {
        if let left = store.branchesInfo.leftChanges?.first {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Image(systemName: "tray.and.arrow.up").foregroundStyle(.secondary)
                    Text(verbatim: TaskChangesText.leftNotice)
                        .lineLimit(1).truncationMode(.tail)
                    Text(verbatim: "·").foregroundStyle(.secondary)
                    Button(TaskChangesText.restore) { restore(left) }
                        .buttonStyle(.link)
                        .disabled(restoring != nil || blocker != nil)
                        .help(restoring != nil ? String(localized: "Putting them back…") : blocker ?? TaskChangesText.restoreHelp(left))
                        .accessibilityLabel(Text(verbatim: TaskChangesText.restore))
                        .accessibilityIdentifier("Left changes restore")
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
        }
    }

    /// Why 되돌리기 waits — the engine's guard: Claude working, or a review waiting. Other changes here are fine (a file of the
    /// stash that has changes is the engine's refusal, said with the files).
    private var blocker: String? {
        guard let kind = store.branchesInfo.switchBlocker, kind != .dirtyWorktree else { return nil }
        return kind.localizedDescription
    }

    private func restore(_ left: LeftChanges) {
        restoring = left.stash
        refusal = nil
        Task {
            if let why = await store.restoreLeftChanges(left) { refusal = (left.stash, why) }
            restoring = nil
        }
    }
}
