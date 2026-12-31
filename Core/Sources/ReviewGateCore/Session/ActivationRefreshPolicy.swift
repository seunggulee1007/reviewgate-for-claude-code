import Foundation

/// §78 Settled refresh: the work coming back to the app asks for (the review's re-diff, the edited file's look, the folder
/// tree, the workbench list and the quiet fetch) waits until the user has stayed — app active, the same key window, the same
/// desktop — for `settle`, so a swipe across the app's desktops does not burst it on the main thread while macOS still waits
/// for the app's activation. Pure; the App's `ActivationRefresh` feeds it the events and runs the refresh it allows.
public struct ActivationRefreshPolicy: Sendable {
    /// What asked for the refresh first (a static word for the log).
    public enum Reason: String, Sendable {
        /// The app became active (back from another app).
        case activate
        /// A workbench window became key while the app stayed active.
        case key
        /// The active desktop changed while the app stayed active and windows were still marked (another display's desktop
        /// can bring a marked window into view without a key change).
        case space
        /// A marked window was uncovered on the active desktop while the app stayed active.
        case uncovered
    }

    /// Why a waiting refresh was dropped (a static word for the log).
    public enum CancelReason: String, Sendable {
        /// The app resigned active before it settled.
        case inactive
    }

    public enum Event: Sendable {
        case appActivated
        case appResigned
        /// `marked`: some window still owes a refresh (`ActivationRefreshMarks` not empty).
        case spaceChanged(marked: Bool)
        case windowBecameKey
        /// The App sends it only for a marked window that the user can see now (`refreshesNow`).
        case windowUncovered
    }

    /// What `handle` asks of the App.
    public enum Step: Equatable, Sendable {
        case none
        /// (Re)arm the one timer to call `fire` after this many seconds.
        case schedule(after: TimeInterval)
        /// Drop the timer; `waitedMs` since the first ask.
        case cancel(why: CancelReason, waitedMs: Int)
    }

    /// What `fire` asks of the App.
    public enum Fire: Equatable, Sendable {
        /// Nothing waits.
        case idle
        /// Not settled yet (another event came meanwhile): arm again for the rest.
        case wait(TimeInterval)
        /// Run the refresh now; `waitedMs` since the first ask.
        case run(why: Reason, waitedMs: Int)
        case cancel(why: CancelReason, waitedMs: Int)
    }

    /// How long the app must stay as it is before the refresh runs.
    public static let settle: TimeInterval = 1.0

    private var firstAt: TimeInterval?
    private var why: Reason?
    private var settledFrom: TimeInterval = 0

    public init() {}

    /// Whether a refresh waits.
    public var isPending: Bool { firstAt != nil }

    /// The step for `event` at `now` (a monotonic clock, seconds).
    public mutating func handle(_ event: Event, now: TimeInterval, appActive: Bool) -> Step {
        switch event {
        case .appActivated:
            ask(.activate, now: now)
            return .schedule(after: Self.settle)
        case .windowBecameKey:
            guard appActive else { return .none }   // the activation that follows asks
            ask(.key, now: now)
            return .schedule(after: Self.settle)
        case let .spaceChanged(marked):
            // The user is moving: the wait starts again (the refresh runs on the desktop they stay on).
            if isPending {
                settledFrom = now
                return .schedule(after: Self.settle)
            }
            // Nothing waits, but marked windows may have come into view (another display's desktop): the same wait.
            guard appActive, marked else { return .none }
            ask(.space, now: now)
            return .schedule(after: Self.settle)
        case .windowUncovered:
            // A waiting refresh looks at the window when it runs; not active: the activation that follows asks.
            guard appActive, !isPending else { return .none }
            ask(.uncovered, now: now)
            return .schedule(after: Self.settle)
        case .appResigned:
            guard let first = firstAt else { return .none }
            reset()
            return .cancel(why: .inactive, waitedMs: Self.ms(now - first))
        }
    }

    /// The timer went off at `now`.
    public mutating func fire(now: TimeInterval, appActive: Bool) -> Fire {
        guard let first = firstAt, let why else { return .idle }
        guard appActive else {
            reset()
            return .cancel(why: .inactive, waitedMs: Self.ms(now - first))
        }
        let left = settledFrom + Self.settle - now
        if left > 0.001 { return .wait(left) }
        reset()
        return .run(why: why, waitedMs: Self.ms(now - first))
    }

    /// The windows the refresh is for: those the user can see now — visible, on the active desktop and not covered
    /// (`occlusionState` visible: not minimized, not hidden). The key window counts as not covered: right after a desktop
    /// change its occlusion state can lag, or another app's floating window covers it, and it is the one the user works in.
    /// The others wait, marked, until they become key or come into view.
    public static func refreshesNow(isVisible: Bool, onActiveSpace: Bool, occlusionVisible: Bool, isKey: Bool) -> Bool {
        isVisible && onActiveSpace && (occlusionVisible || isKey)
    }

    private mutating func ask(_ reason: Reason, now: TimeInterval) {
        if firstAt == nil { firstAt = now }
        if why != .activate { why = reason }   // coming back from another app says more than a key change
        settledFrom = now
    }

    private mutating func reset() {
        firstAt = nil
        why = nil
    }

    private static func ms(_ seconds: TimeInterval) -> Int { max(0, Int((seconds * 1000).rounded())) }
}
