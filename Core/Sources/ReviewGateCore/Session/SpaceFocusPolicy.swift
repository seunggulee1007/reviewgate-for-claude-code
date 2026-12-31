import Foundation

/// §78 Desktop focus: the key sync after the user changes desktops (Spaces), so macOS's "switch to a Space with open
/// windows for the application" stops pulling the user back. Pure; the App's `SpaceFocusSync` feeds it the events and the
/// window facts, and carries out the action (after checking again).
///
/// The app is active, the desktop changed, and within `syncWindow` a workbench window on the new desktop is key (or already
/// was): ordering that window front again (it already is, on its desktop) refreshes the window server's idea of the app's
/// front window, which otherwise stays on the desktop the user left. Once per change. Never an action for a window that is
/// not on the active desktop: ordering one would itself switch desktops.
public struct SpaceFocusPolicy: Sendable {
    /// What the App knows about one window at the time of the event.
    public struct Window: Equatable, Sendable {
        public let number: Int
        /// A workbench window (not a sheet, panel, board, Settings or other window).
        public let isWorkbench: Bool
        public let isVisible: Bool
        /// `NSWindow.isOnActiveSpace`.
        public let onActiveSpace: Bool
        public let isKey: Bool

        public init(number: Int, isWorkbench: Bool, isVisible: Bool, onActiveSpace: Bool, isKey: Bool) {
            self.number = number
            self.isWorkbench = isWorkbench
            self.isVisible = isVisible
            self.onActiveSpace = onActiveSpace
            self.isKey = isKey
        }
    }

    public enum Event: Sendable {
        /// The active desktop changed; `key`: the key window then.
        case spaceChanged(key: Window?, appActive: Bool)
        /// `window` became key.
        case windowBecameKey(Window, appActive: Bool)
    }

    public enum Action: Equatable, Sendable {
        case none
        /// Order this window front (no key change).
        case syncFront(window: Int)
    }

    /// How long after a desktop change a window becoming key still counts for the key sync.
    public static let syncWindow: TimeInterval = 0.3

    private var spaceChangedAt: TimeInterval?
    private var syncPending = false

    public init() {}

    /// The action for `event` at `now` (a monotonic clock, seconds).
    public mutating func handle(_ event: Event, now: TimeInterval) -> Action {
        switch event {
        case let .spaceChanged(key, appActive):
            spaceChangedAt = now
            if let key, Self.maySyncFront(key, appActive: appActive) {
                syncPending = false
                return .syncFront(window: key.number)
            }
            syncPending = true
            return .none
        case let .windowBecameKey(window, appActive):
            guard syncPending, let at = spaceChangedAt, now >= at, now - at <= Self.syncWindow,
                  Self.maySyncFront(window, appActive: appActive) else { return .none }
            syncPending = false
            return .syncFront(window: window.number)
        }
    }

    /// The key sync's condition, also checked again by the App right before it orders the window.
    public static func maySyncFront(_ window: Window, appActive: Bool) -> Bool {
        appActive && window.isWorkbench && window.isVisible && window.onActiveSpace && window.isKey
    }
}
