import Foundation

/// §78 Settled refresh: which workbench windows still owe a refresh, and which of them run it when the settled refresh
/// fires. Coming back to the app marks every open window for the activation refresh; a window becoming key is marked for
/// the key refresh. A window the user can see then (`ActivationRefreshPolicy.refreshesNow`) runs what it owes and loses
/// its marks; the others stay marked. The key refresh runs only in the window that still is key. Pure; the App's
/// `ActivationRefresh` keeps one, keyed by its window entries.
public struct ActivationRefreshMarks<ID: Hashable & Sendable>: Sendable {
    /// A window when the refresh runs (a window not attached yet: not visible).
    public struct Window: Sendable {
        public var id: ID
        public var isVisible: Bool
        public var onActiveSpace: Bool
        public var occlusionVisible: Bool
        public var isKey: Bool

        public init(id: ID, isVisible: Bool, onActiveSpace: Bool, occlusionVisible: Bool, isKey: Bool) {
            self.id = id
            self.isVisible = isVisible
            self.onActiveSpace = onActiveSpace
            self.occlusionVisible = occlusionVisible
            self.isKey = isKey
        }

        var refreshesNow: Bool {
            ActivationRefreshPolicy.refreshesNow(isVisible: isVisible, onActiveSpace: onActiveSpace,
                                                 occlusionVisible: occlusionVisible, isKey: isKey)
        }
    }

    /// What one window runs now.
    public struct Refresh: Equatable, Sendable {
        public var id: ID
        /// The activation refresh: the re-diff while reviewing, the edited file's look, the editability check, the folder tree.
        public var activation: Bool
        /// The key refresh: the workbench list and the quiet fetch.
        public var key: Bool

        public init(id: ID, activation: Bool, key: Bool) {
            self.id = id
            self.activation = activation
            self.key = key
        }
    }

    /// Windows that came back with the app and have not run the activation refresh since.
    public private(set) var activation: Set<ID> = []
    /// Windows that became key and have not run the key refresh since.
    public private(set) var key: Set<ID> = []

    public init() {}

    /// How many marks are left (the log's `stale=`).
    public var count: Int { activation.count + key.count }
    public var isEmpty: Bool { activation.isEmpty && key.isEmpty }
    public func isMarked(_ id: ID) -> Bool { activation.contains(id) || key.contains(id) }
    /// Whether `id` would run something if the refresh fired now and it passed the visibility test: the activation
    /// refresh, or the key refresh while it is key (a key mark on a window that is not key waits for it to become key).
    public func owes(_ id: ID, isKey: Bool) -> Bool { activation.contains(id) || (isKey && key.contains(id)) }

    /// Back from another app: files may have changed in every open window. Replaces the activation marks (a closed
    /// window's goes); the key marks stay.
    public mutating func markAll(_ open: some Sequence<ID>) {
        activation = Set(open)
    }

    /// `id` became key.
    public mutating func markKey(_ id: ID) {
        key.insert(id)
    }

    /// The settled refresh runs over `windows` — every open one, in order. Marks of windows not among them (closed) are
    /// dropped; each window the user can see now runs what it owes, and those marks go. The rest stay marked.
    public mutating func take(_ windows: [Window]) -> [Refresh] {
        let open = Set(windows.map(\.id))
        activation.formIntersection(open)
        key.formIntersection(open)
        var out: [Refresh] = []
        for window in windows where window.refreshesNow {
            let ranActivation = activation.remove(window.id) != nil
            let ranKey = window.isKey && key.remove(window.id) != nil
            if ranActivation || ranKey { out.append(Refresh(id: window.id, activation: ranActivation, key: ranKey)) }
        }
        return out
    }
}
