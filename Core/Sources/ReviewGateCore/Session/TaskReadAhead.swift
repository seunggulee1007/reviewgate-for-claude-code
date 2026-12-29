import Foundation

// MARK: task-read-ahead — docs/PROTOCOL.md §75.4: the task is read as soon as its rule matches (before 시작), so the branch
// and folder show its values. One read per key; an answer for another key than the current one is dropped; Start takes
// the answer, waits for the read on its way, or reads again as without it.

/// What one read of a task is for: the task, how it is read (the GitHub issue, or the MCP server and the values asked) and
/// the base project whose engine reads it. Another key is another read.
public struct TaskReadKey: Equatable, Sendable {
    /// What the read is sent for (`TaskReference.url`, else what the user gave).
    public var reference: String
    public var read: TaskStartRead
    public var base: String

    /// nil when there is nothing to read ahead: no plan, a plan that reads nothing, or no base project on this Mac yet
    /// (its repository is cloned first — Start reads after the clone).
    public init?(plan: TaskStartPlan?, base: String?) {
        guard let plan, plan.read != .none, let base, !base.isEmpty else { return nil }
        reference = plan.reference?.url ?? plan.reference?.raw ?? plan.input
        read = plan.read
        self.base = base
    }
}

/// What a read found (§75.2).
public struct TaskReadFound: Equatable, Sendable {
    public var task: FetchedTask
    public var fields: [String: String]
    public var summary: String

    public init(task: FetchedTask, fields: [String: String], summary: String) {
        self.task = task
        self.fields = fields
        self.summary = summary
    }
}

/// What Start does about the read.
public enum TaskStartReadStep: Equatable, Sendable {
    /// Read it (nothing read ahead for this key, or the read ahead failed).
    case read
    /// The read ahead for this key is on its way: wait for it, never a second read.
    case wait
    /// Read ahead: the read step is done with this.
    case skip(TaskReadFound)
}

/// The read before Start: the last key asked and where its read is.
public struct TaskReadAhead: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case reading
        case read(TaskReadFound)
        /// It failed (the reason; nil: the engine cannot read tasks) — quiet before Start, which reads again.
        case failed(String?)
    }

    public private(set) var key: TaskReadKey?
    public private(set) var phase: Phase?

    public init() {}

    /// A read for `key` begins: true when it is to be sent — never without a key, never twice for the same key.
    public mutating func begin(_ key: TaskReadKey?) -> Bool {
        guard let key, key != self.key else { return false }
        self.key = key
        phase = .reading
        return true
    }

    /// The answer of the read for `key`: kept (true) only while that read is the current one on its way — an answer for
    /// a key the input, rule or base project has moved on from is dropped.
    @discardableResult
    public mutating func finish(_ key: TaskReadKey, _ outcome: TaskReadOutcome) -> Bool {
        guard key == self.key, phase == .reading else { return false }
        switch outcome {
        case let .read(task, fields, summary): phase = .read(TaskReadFound(task: task, fields: fields, summary: summary))
        case .unsupported: phase = .failed(nil)
        case let .failed(why): phase = .failed(why)
        }
        return true
    }

    /// The read for `key` stopped before it had an answer (its task was cancelled): forgotten, so it can be read again.
    public mutating func cancel(_ key: TaskReadKey) {
        guard key == self.key, phase == .reading else { return }
        self = TaskReadAhead()
    }

    /// Where the read for `key` is (nil: none for this key).
    public func phase(for key: TaskReadKey?) -> Phase? {
        guard let key, key == self.key else { return nil }
        return phase
    }

    /// What the read for `key` found (nil: nothing yet, or another key's).
    public func found(for key: TaskReadKey?) -> TaskReadFound? {
        if case let .read(found)? = phase(for: key) { return found }
        return nil
    }

    /// What Start does about the read for `key` (the task and base project it starts with).
    public func atStart(_ key: TaskReadKey?) -> TaskStartReadStep {
        switch phase(for: key) {
        case .reading?: .wait
        case let .read(found)?: .skip(found)
        case .failed?, nil: .read
        }
    }
}
