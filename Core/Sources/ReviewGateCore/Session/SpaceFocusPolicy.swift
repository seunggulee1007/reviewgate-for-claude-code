import Foundation

/// §78 Desktop focus: what the app does about the key window when the user changes desktops (Spaces), so macOS's
/// "switch to a Space with open windows for the application" stops pulling the user back. Pure; the App's
/// `SpaceFocusSync` feeds it the events and the window facts, and carries out the action (after checking again).
///
/// - **Key sync** (`.syncFront`): the app is active, the desktop changed, and within `syncWindow` a workbench window on the
///   new desktop is key (or already was). Ordering that window front again (it already is, on its desktop) refreshes the
///   window server's idea of the app's front window, which otherwise stays on the desktop the user left. Once per change.
/// - **Late activation** (`.makeKey`): the app becomes active within `lateActivationWindow` after a desktop change, its key
///   window is on another desktop, and a workbench window is on the active one: that one becomes key, so activating does
///   not swing the user back. Not when the app itself asked for a window or activation within `appRequestQuiet` (a
///   notification click going to its window), and nothing when no workbench window is on the active desktop.
///
/// Never an action for a window that is not on the active desktop: ordering one would itself switch desktops.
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
        /// The app itself is about to activate or bring a window forward (`SpaceDiagnostics.activate` and the like).
        case appRequest
        /// The active desktop changed; `key`: the key window then.
        case spaceChanged(key: Window?, appActive: Bool)
        /// The app became active; `candidates`: the app's windows, front to back.
        case appBecameActive(key: Window?, candidates: [Window])
        /// `window` became key; `candidates` as above.
        case windowBecameKey(Window, appActive: Bool, candidates: [Window])
    }

    public enum Action: Equatable, Sendable {
        case none
        /// Order this window front (no key change): key sync.
        case syncFront(window: Int)
        /// Make this window key and order it front: late activation.
        case makeKey(window: Int)
    }

    /// How long after a desktop change a window becoming key still counts for the key sync.
    public static let syncWindow: TimeInterval = 0.3
    /// How long after a desktop change an activation counts as a late one.
    public static let lateActivationWindow: TimeInterval = 1.5
    /// How long after the app's own activate / order-front no late-activation fix is made.
    public static let appRequestQuiet: TimeInterval = 1.0

    private var spaceChangedAt: TimeInterval?
    private var syncPending = false
    /// The app became active with no key window: the first window becoming key soon after is checked instead.
    private var activationAwaitingKeyAt: TimeInterval?
    private var appRequestAt: TimeInterval?

    public init() {}

    /// The action for `event` at `now` (a monotonic clock, seconds).
    public mutating func handle(_ event: Event, now: TimeInterval) -> Action {
        switch event {
        case .appRequest:
            appRequestAt = now
            return .none
        case let .spaceChanged(key, appActive):
            spaceChangedAt = now
            activationAwaitingKeyAt = nil
            if let key, Self.maySyncFront(key, appActive: appActive) {
                syncPending = false
                return .syncFront(window: key.number)
            }
            syncPending = true
            return .none
        case let .appBecameActive(key, candidates):
            guard within(spaceChangedAt, Self.lateActivationWindow, now), !within(appRequestAt, Self.appRequestQuiet, now) else {
                return .none
            }
            guard let key else {
                activationAwaitingKeyAt = now
                return .none
            }
            return lateActivation(key: key, candidates: candidates)
        case let .windowBecameKey(window, appActive, candidates):
            if let at = activationAwaitingKeyAt {
                activationAwaitingKeyAt = nil
                if appActive, within(at, Self.syncWindow, now), !within(appRequestAt, Self.appRequestQuiet, now) {
                    let action = lateActivation(key: window, candidates: candidates)
                    if action != .none { return action }
                }
            }
            guard syncPending, within(spaceChangedAt, Self.syncWindow, now), Self.maySyncFront(window, appActive: appActive) else {
                return .none
            }
            syncPending = false
            return .syncFront(window: window.number)
        }
    }

    /// The key sync's condition, also checked again by the App right before it orders the window.
    public static func maySyncFront(_ window: Window, appActive: Bool) -> Bool {
        appActive && window.isWorkbench && window.isVisible && window.onActiveSpace && window.isKey
    }

    /// The late-activation target's condition, also checked again by the App right before it makes the window key.
    public static func mayMakeKey(_ window: Window, keyOnActiveSpace: Bool, appActive: Bool) -> Bool {
        appActive && !keyOnActiveSpace && window.isWorkbench && window.isVisible && window.onActiveSpace && !window.isKey
    }

    private mutating func lateActivation(key: Window, candidates: [Window]) -> Action {
        guard !key.onActiveSpace,
              let target = candidates.first(where: { Self.mayMakeKey($0, keyOnActiveSpace: false, appActive: true) }) else {
            return .none
        }
        syncPending = false   // the window it makes key is on the active desktop already
        return .makeKey(window: target.number)
    }

    private func within(_ start: TimeInterval?, _ span: TimeInterval, _ now: TimeInterval) -> Bool {
        guard let start else { return false }
        return now >= start && now - start <= span
    }
}
