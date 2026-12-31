import AppKit
import ReviewGateCore

/// §78 Settled refresh: what coming back to the app (and a workbench window becoming key) refreshes, run once the app has
/// settled — Core `ActivationRefreshPolicy` decides when — and only in the windows the user can see then. A window on
/// another desktop, covered or minimized stays marked and is refreshed after it becomes key. Keeps the main thread free
/// while macOS completes the app's activation during a swipe across its desktops.
@MainActor
enum ActivationRefresh {
    private static var policy = ActivationRefreshPolicy()
    private static var installed = false
    private static var timer: Task<Void, Never>?
    /// Windows (their entries) that came back with the app and have not been refreshed since.
    private static var staleActivation: Set<ObjectIdentifier> = []
    /// Windows that became key and have not had their key refresh since.
    private static var staleKey: Set<ObjectIdentifier> = []

    static func install() {
        guard !installed else { return }
        installed = true
        let center = NotificationCenter.default
        center.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                // Back from another app: files may have changed in every window.
                staleActivation = Set(WorkbenchRegistry.shared.entries.map(ObjectIdentifier.init))
                handle(.appActivated)
            }
        }
        center.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { handle(.appResigned) }
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil,
                                                          queue: .main) { _ in
            MainActor.assumeIsolated { handle(.spaceChanged) }
        }
        center.addObserver(forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main) { note in
            let window = note.object as? NSWindow   // delivered on the main queue
            MainActor.assumeIsolated {
                guard let window, let entry = WorkbenchRegistry.shared.entries.first(where: { $0.window === window }) else { return }
                staleKey.insert(ObjectIdentifier(entry))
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
                                             stale: staleActivation.count + staleKey.count)
        }
    }

    /// Refreshes the marked windows the user can see now; returns how many it refreshed.
    private static func refreshVisible() -> Int {
        let entries = WorkbenchRegistry.shared.entries
        let open = Set(entries.map(ObjectIdentifier.init))
        staleActivation.formIntersection(open)   // closed windows
        staleKey.formIntersection(open)
        var ran = 0
        for entry in entries {
            guard let window = entry.window,
                  ActivationRefreshPolicy.refreshesNow(isVisible: window.isVisible, onActiveSpace: window.isOnActiveSpace,
                                                       occlusionVisible: window.occlusionState.contains(.visible),
                                                       isKey: window.isKeyWindow) else { continue }
            let id = ObjectIdentifier(entry)
            var did = false
            if staleActivation.remove(id) != nil {
                refreshAfterActivation(entry.store)
                did = true
            }
            // The workbench list and the quiet fetch follow the key window only, as they did at each key change.
            if window.isKeyWindow, staleKey.remove(id) != nil {
                refreshAfterKey(entry.store)
                did = true
            }
            if did { ran += 1 }
        }
        return ran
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
