import AppKit
import ReviewGateCore

/// §78 Desktop focus: keeps macOS's "switch to a Space with open windows for the application" from pulling the user back
/// to a desktop they just left. Core `SpaceFocusPolicy` decides; this feeds it the desktop / key events and carries out its
/// action on the next run-loop turn, after checking the window again. Never moves a window between desktops, and never
/// orders a window that is not on the active desktop (that would itself switch desktops).
@MainActor
enum SpaceFocusSync {
    private static var policy = SpaceFocusPolicy()
    private static var installed = false

    static func install() {
        guard !installed else { return }
        installed = true
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil,
                                                          queue: .main) { _ in
            MainActor.assumeIsolated {
                perform(policy.handle(.spaceChanged(key: NSApp.keyWindow.map(facts), appActive: NSApp.isActive), now: uptime))
            }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                perform(policy.handle(.appBecameActive(key: NSApp.keyWindow.map(facts), candidates: candidates()), now: uptime))
            }
        }
        NotificationCenter.default.addObserver(forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main) { note in
            let window = note.object as? NSWindow   // delivered on the main queue
            MainActor.assumeIsolated {
                guard let window else { return }
                let event = SpaceFocusPolicy.Event.windowBecameKey(facts(window), appActive: NSApp.isActive, candidates: candidates())
                perform(policy.handle(event, now: uptime))
            }
        }
    }

    /// The app itself is about to activate or bring a window forward: a late activation right after is not undone.
    static func appRequested() {
        _ = policy.handle(.appRequest, now: uptime)
    }

    private static var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// A workbench window itself: not a sheet or panel on it, not the board, Settings or another window.
    private static func isWorkbench(_ window: NSWindow) -> Bool {
        window.sheetParent == nil && !(window is NSPanel) && WorkbenchRegistry.shared.entries.contains { $0.window === window }
    }

    private static func facts(_ window: NSWindow) -> SpaceFocusPolicy.Window {
        SpaceFocusPolicy.Window(number: window.windowNumber, isWorkbench: isWorkbench(window), isVisible: window.isVisible,
                                onActiveSpace: window.isOnActiveSpace, isKey: window.isKeyWindow)
    }

    /// The app's windows, front to back.
    private static func candidates() -> [SpaceFocusPolicy.Window] { NSApp.orderedWindows.map(facts) }

    private static func perform(_ action: SpaceFocusPolicy.Action) {
        switch action {
        case .none:
            return
        case let .syncFront(number):
            // Next turn, so AppKit finishes its own key change first; the window is checked again right before.
            DispatchQueue.main.async {
                guard let window = NSApp.window(withWindowNumber: number),
                      SpaceFocusPolicy.maySyncFront(facts(window), appActive: NSApp.isActive) else {
                    SpaceDiagnostics.note("focus-skip", "space-key-sync")
                    return
                }
                SpaceDiagnostics.orderFront(window, "space-key-sync")
            }
        case let .makeKey(number):
            DispatchQueue.main.async {
                guard let window = NSApp.window(withWindowNumber: number),
                      SpaceFocusPolicy.mayMakeKey(facts(window), keyOnActiveSpace: NSApp.keyWindow?.isOnActiveSpace ?? false,
                                                  appActive: NSApp.isActive) else {
                    SpaceDiagnostics.note("focus-skip", "active-space-key")
                    return
                }
                SpaceDiagnostics.makeKeyAndOrderFront(window, "active-space-key")
            }
        }
    }
}
