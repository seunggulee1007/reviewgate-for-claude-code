import AppKit
import ReviewGateCore

/// §78 Settled refresh: what coming back to the app (and a workbench window becoming key) refreshes, run once the app has
/// settled — Core `ActivationRefreshPolicy` decides when — and only in the windows the user can see then. A window on
/// another desktop, covered or minimized stays marked and is refreshed after it becomes key, or once it comes into view
/// (a desktop change, being uncovered) and the app settles again. Keeps the main thread free
/// while macOS completes the app's activation during a swipe across its desktops.
@MainActor
enum ActivationRefresh {
    private static var policy = ActivationRefreshPolicy()
    private static var installed = false
    private static var timer: Task<Void, Never>?
    /// Which windows (their entries) owe the activation / key refresh.
    private static var marks = ActivationRefreshMarks<ObjectIdentifier>()

    static func install() {
        guard !installed else { return }
        installed = true
        let center = NotificationCenter.default
        center.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                // Back from another app: files may have changed in every window.
                marks.markAll(WorkbenchRegistry.shared.entries.map(ObjectIdentifier.init))
                handle(.appActivated)
            }
        }
        center.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { handle(.appResigned) }
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil,
                                                          queue: .main) { _ in
            // Marked windows may have come into view (another display's desktop) with the same key window.
            MainActor.assumeIsolated { handle(.spaceChanged(marked: !marks.isEmpty)) }
        }
        center.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: nil, queue: .main) { note in
            let window = note.object as? NSWindow   // delivered on the main queue
            MainActor.assumeIsolated {
                // A window owing a refresh uncovered on the active desktop (another window of this app or another app
                // moved away). A key mark on a window that is not key owes nothing until it becomes key.
                guard let window, !marks.isEmpty, window.occlusionState.contains(.visible),
                      let entry = WorkbenchRegistry.shared.entries.first(where: { $0.window === window }),
                      marks.owes(ObjectIdentifier(entry), isKey: window.isKeyWindow),
                      ActivationRefreshPolicy.refreshesNow(isVisible: window.isVisible, onActiveSpace: window.isOnActiveSpace,
                                                           occlusionVisible: true, isKey: window.isKeyWindow) else { return }
                handle(.windowUncovered)
            }
        }
        center.addObserver(forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main) { note in
            let window = note.object as? NSWindow   // delivered on the main queue
            MainActor.assumeIsolated {
                guard let window, let entry = WorkbenchRegistry.shared.entries.first(where: { $0.window === window }) else { return }
                marks.markKey(ObjectIdentifier(entry))
                handle(.windowBecameKey)
            }
        }
    }

    private static var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private static func handle(_ event: ActivationRefreshPolicy.Event) {
        switch policy.handle(event, now: uptime, appActive: NSApp.isActive) {
        case .none:
            return
        case let .schedule(after):
            arm(after)
        case let .cancel(why, waitedMs):
            timer?.cancel()
            timer = nil
            SpaceDiagnostics.deferredRefresh("refresh-deferred-cancel", why: why.rawValue, waitedMs: waitedMs)
        }
    }

    private static func arm(_ seconds: TimeInterval) {
        timer?.cancel()
        timer = Task { @MainActor in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            fire()
        }
    }

    private static func fire() {
        timer = nil
        switch policy.fire(now: uptime, appActive: NSApp.isActive) {
        case .idle:
            return
        case let .wait(left):
            arm(left)
        case let .cancel(why, waitedMs):
            SpaceDiagnostics.deferredRefresh("refresh-deferred-cancel", why: why.rawValue, waitedMs: waitedMs)
        case let .run(why, waitedMs):
            let ran = refreshVisible()
            SpaceDiagnostics.deferredRefresh("refresh-deferred", why: why.rawValue, waitedMs: waitedMs, ran: ran,
                                             stale: marks.count)
        }
    }

    /// Refreshes the marked windows the user can see now (Core `ActivationRefreshMarks` decides); returns how many.
    private static func refreshVisible() -> Int {
        let entries = WorkbenchRegistry.shared.entries
        let windows = entries.map { entry -> ActivationRefreshMarks<ObjectIdentifier>.Window in
            let window = entry.window   // not attached yet: counts as not visible, stays marked
            return .init(id: ObjectIdentifier(entry), isVisible: window?.isVisible ?? false,
                         onActiveSpace: window?.isOnActiveSpace ?? false,
                         occlusionVisible: window?.occlusionState.contains(.visible) ?? false, isKey: window?.isKeyWindow ?? false)
        }
        let runs = marks.take(windows)
        for run in runs {
            guard let entry = entries.first(where: { ObjectIdentifier($0) == run.id }) else { continue }
            if run.activation { refreshAfterActivation(entry.store) }
            // The workbench list and the quiet fetch follow the key window only, as they did at each key change.
            if run.key { refreshAfterKey(entry.store) }
        }
        return runs.count
    }

    /// Coming back from another editor: the same review re-diff as ⌘R, so files saved there show up.
    private static func refreshAfterActivation(_ store: AppState) {
        if store.gatePhase == .reviewing, !store.isRefreshing { Task { await store.refresh(scope: [.review]) } }
        Task { await store.lookAtEditedFile() }   // MARK: file-edit (§83.7)
        store.recheckEditability()
        store.fileTree.refresh()   // MARK: file-tree (§84.2)
    }

    /// Another window may have created / removed a workbench: the list again when this one comes back.
    private static func refreshAfterKey(_ store: AppState) {
        guard store.projectInfo != nil else { return }
        Task {
            await store.refreshWorkbenches()
            await store.autoFetch()   // MARK: git-sync — §68.4: back to the front → a quiet fetch (at most every 5 min)
        }
    }
}
