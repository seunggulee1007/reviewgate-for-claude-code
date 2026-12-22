import SwiftUI
import AppKit
import ReviewGateCore

// MARK: wave3 mac-session
// Handing a folder to the running app (docs/PROTOCOL.md §36.9, client-only; the parsing is `FolderHandoff` in Core): `open -a
// ReviewGate <dir>`, Finder's "Open With" / a drop on the Dock icon, and `reviewgate://open?path=<dir>` (App/Info.plist
// declares the folder type and the scheme). The window that has the folder open comes to the front; otherwise the key window
// takes it when it is empty, or a new window opens. At launch the first window takes it instead of restoring the last
// session. A link to a folder never opened here asks first. `reviewgate://task?ref=<task>` (§75.11) opens the task sheet
// with that ref instead — the user still presses Start — in a window without a project, else the front window.

@MainActor
final class FolderHandoffRouter {
    static let shared = FolderHandoffRouter()

    /// Given by the first window (the action is app-wide): opens a workbench window for a folder.
    var openWindow: OpenWindowAction?
    private var queue: [FolderHandoff.Request] = []
    /// AppKit's `application(_:open:)` and SwiftUI's `onOpenURL` may both deliver one hand-off.
    private var gate = FolderHandoffGate()
    /// Windows opening their first project (the launch restore, a window opened for a folder, an empty window reused here):
    /// hand-offs wait meanwhile, so two opens never race in one window.
    private var opening = 0
    /// A window was just asked for; the next hand-off waits for it to start opening (at most 2 s).
    private var awaitingWindow = false
    /// The confirmation runs a modal loop: a hand-off arriving meanwhile only joins the queue.
    private var draining = false

    /// Task links (§75.11) have a gate of their own, keyed by the ref.
    private var taskGate = FolderHandoffGate()

    /// Every URL the app is asked to open.
    func handle(_ urls: [URL]) {
        let requests = FolderHandoff.requests(for: urls, isDirectory: FolderHandoff.isDirectory).filter { gate.admit($0.folder) }
        if !requests.isEmpty {
            queue += requests
            drain()
        }
        if let ref = urls.lazy.compactMap(TaskHandoff.ref(for:)).first, taskGate.admit(key: ref) { openTask(ref) }
    }

    func beganOpening() {
        opening += 1
        awaitingWindow = false
    }

    func finishedOpening() {
        opening = max(0, opening - 1)
        drain()
    }

    /// A window without a folder of its own (the launch window, ⌘N) takes the first folder handed over — at launch instead of
    /// restoring the last session. A link to an unknown folder asks first.
    func takeFolderForNewWindow() -> URL? {
        while !queue.isEmpty {
            let request = queue.removeFirst()
            if WorkbenchRegistry.shared.focusWindow(for: request.folder) { continue }
            if confirmIfNeeded(request) { return request.folder }
        }
        return nil
    }

    private func drain() {
        guard !draining else { return }
        draining = true
        defer { draining = false }
        while opening == 0, !awaitingWindow, !queue.isEmpty {
            let request = queue.removeFirst()
            guard route(request) else {   // no window yet: the first one takes it
                queue.insert(request, at: 0)
                return
            }
        }
        // §75.11: a task link that waited for a window (or for the folders handed over with it).
        if opening == 0, !awaitingWindow, let ref = TaskLinkInbox.shared.waiting {
            TaskLinkInbox.shared.waiting = nil
            openTask(ref, newWindow: false)
        }
    }

    // MARK: task-link (§75.11)

    /// `reviewgate://task?ref=…`: the task sheet with `ref` in its field — never started from here (the user presses Start).
    /// An open task sheet takes the ref instead; with no window yet, the first window takes it once it has opened (`newWindow`:
    /// one is opened for it when the app has none — not again when the ref already waited).
    private func openTask(_ ref: String, newWindow: Bool = true) {
        guard UserDefaults.standard.object(forKey: AppSettings.Key.runAsTaskEnabled) as? Bool ?? true else {
            return Self.logTaskLink("ignored: Run as Task is off (Settings › Git & Workbenches)")
        }
        SpaceDiagnostics.activate("folder-handoff")
        let inbox = TaskLinkInbox.shared
        let registry = WorkbenchRegistry.shared
        // Never a second task sheet: the one on screen (or about to be) takes the ref.
        if let sheet = inbox.sheets.last {
            inbox.replacement = TaskLink(ref: ref, sheet: sheet)
            return
        }
        if let pending = registry.entries.first(where: { $0.model.taskLink != nil }) {
            pending.model.taskLink?.ref = ref
            return
        }
        guard opening == 0, !awaitingWindow, !registry.entries.isEmpty else {
            inbox.waiting = ref
            if newWindow, registry.entries.isEmpty, opening == 0, !awaitingWindow, let openWindow {
                awaitingWindow = true
                SpaceDiagnostics.note("open-window", "folder-handoff-empty"); openWindow(id: "workbench", value: ProjectOpener.newEmptyWindowValue())
                Task {
                    try? await Task.sleep(for: .seconds(2))
                    if awaitingWindow {
                        awaitingWindow = false
                        drain()
                    }
                }
            }
            return
        }
        func empty(_ entry: WorkbenchWindowEntry) -> Bool {
            entry.store.projectURL == nil && entry.store.openingProject == nil && entry.store.lockConflict == nil && !entry.store.needsGitInit
        }
        let shown = registry.entries.filter { $0.window != nil }
        let front = registry.focused.flatMap { focused in shown.contains { $0 === focused } ? focused : nil }
        guard let target = front.flatMap({ empty($0) ? $0 : nil }) ?? shown.first(where: empty) ?? front ?? shown.first ?? registry.entries.first
        else { return }
        target.focus(reason: "folder-handoff-target")
        if target.window?.attachedSheet != nil {
            return Self.logTaskLink("dropped: another sheet is open in that window")
        }
        target.model.taskLink = TaskLink(ref: ref)
    }

    static func logTaskLink(_ line: String) {
        EngineLogFile.shared.write("reviewgate://task link \(line)", tag: "task-link")
    }

    /// False when there is no window to open it in yet.
    private func route(_ request: FolderHandoff.Request) -> Bool {
        let registry = WorkbenchRegistry.shared
        if registry.focusWindow(for: request.folder) { return true }
        let empty = registry.focused.flatMap { entry in
            entry.window != nil && entry.store.projectURL == nil && entry.store.lockConflict == nil && !entry.store.needsGitInit ? entry : nil
        }
        guard empty != nil || openWindow != nil else { return false }
        guard confirmIfNeeded(request) else { return true }
        if let entry = empty {
            entry.focus(reason: "folder-handoff-entry")
            beganOpening()
            Task {
                entry.applySavedFrame(root: AppSettings.projectKey(request.folder))
                await entry.store.openProject(request.folder)
                finishedOpening()
            }
        } else if let openWindow {
            awaitingWindow = true
            SpaceDiagnostics.note("open-window", "folder-handoff"); openWindow(id: "workbench", value: ProjectOpener.newWindowValue(request.folder))
            SpaceDiagnostics.activate("folder-handoff")
            Task {
                try? await Task.sleep(for: .seconds(2))
                if awaitingWindow {
                    awaitingWindow = false
                    drain()
                }
            }
        }
        return true
    }

    /// A link to a folder that is neither open nor recent: "Open this folder in ReviewGate?" (Claude Code starts there with
    /// that folder's own project settings and hooks).
    private func confirmIfNeeded(_ request: FolderHandoff.Request) -> Bool {
        let known = AppSettings.recentProjects() + WorkbenchRegistry.shared.stores.compactMap(\.projectURL)
        guard FolderHandoff.needsConfirmation(request, known: known) else { return true }
        let alert = NSAlert()
        alert.messageText = String(localized: "Open this folder in ReviewGate?")
        alert.informativeText = String(localized: "A link asked ReviewGate to open \(SessionNotices.abbreviatingHome(request.folder.path)). Claude Code starts there with that folder's own project settings and hooks — open it only if you trust it.")
        alert.addButton(withTitle: String(localized: "Open"))
        alert.addButton(withTitle: String(localized: "Cancel"))
        SpaceDiagnostics.activate("folder-handoff")
        return alert.runModal() == .alertFirstButtonReturn
    }
}

// MARK: task-link (§75.11)

/// A task link's ref for a window's task sheet (`WindowModel.taskLink`), or for the sheet already open (`sheet`: its id).
struct TaskLink: Identifiable, Equatable {
    let id = UUID()
    var ref: String
    var sheet: UUID?
}

/// The task sheets on screen in every window, so a link never opens a second one, and the ref the newest of them takes.
@MainActor
@Observable
final class TaskLinkInbox {
    static let shared = TaskLinkInbox()

    /// `TaskRunSheet`s on screen, oldest first (each adds itself on appear and leaves on disappear).
    @ObservationIgnored var sheets: [UUID] = []
    /// A link that came while a sheet was open: the sheet named in it puts the ref in its field unless it has started.
    var replacement: TaskLink?
    /// A link that came while no window could take it: the router hands it on once a window has opened.
    @ObservationIgnored var waiting: String?
}
