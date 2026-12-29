import Foundation

// MARK: task-read-ahead — docs/PROTOCOL.md §75.4: the task is read as soon as its rule matches (before 시작), so the branch
// and folder show its values. One read per key, its answer kept for the sheet's life; an answer never fills another key;
// Start takes the answer, waits for the read on its way, or reads again as without it.

/// What one read of a task is for: the task, how it is read (the GitHub issue, or the MCP server and the values asked) and
/// the base project whose engine reads it. Another key is another read.
public struct TaskReadKey: Hashable, Sendable {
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

/// The reads before Start: the key the sheet shows now and where its read is, the answers of every key read (so a key is
/// never read twice — another task and back takes the first answer) and the reads sent that have no answer yet.
public struct TaskReadAhead: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case reading
        case read(TaskReadFound)
        /// It failed (the reason; nil: the engine cannot read tasks) — quiet before Start, which reads again.
        case failed(String?)
    }

    public private(set) var key: TaskReadKey?
    public private(set) var phase: Phase?
    private var answers: [TaskReadKey: Phase] = [:]
    private var sent: Set<TaskReadKey> = []

    public init() {}

    /// `key` is the one shown now: true when its read is to be sent — never without a key, never for a key read already
    /// (its answer is shown again) or whose read is on its way (that answer fills it).
    public mutating func begin(_ key: TaskReadKey?) -> Bool {
        guard let key, key != self.key else { return false }
        self.key = key
        if let answer = answers[key] {
            phase = answer
            return false
        }
        phase = .reading
        return !sent.contains(key)
    }

    /// The read for `key` is sent (from here on its answer is waited for, even after the sheet moved on to another key).
    public mutating func sending(_ key: TaskReadKey) {
        sent.insert(key)
    }

    /// The answer of the read for `key`: kept for that key; it fills what is shown (true) only while `key` is the one shown
    /// and waits for it — never another key.
    @discardableResult
    public mutating func finish(_ key: TaskReadKey, _ outcome: TaskReadOutcome) -> Bool {
        sent.remove(key)
        guard answers[key] == nil else { return false }
        let answer: Phase
        switch outcome {
        case let .read(task, fields, summary): answer = .read(TaskReadFound(task: task, fields: fields, summary: summary))
        case .unsupported: answer = .failed(nil)
        case let .failed(why): answer = .failed(why)
        }
        answers[key] = answer
        guard key == self.key, phase == .reading else { return false }
        phase = answer
        return true
    }

    /// The read for `key` stopped without an answer (its task was cancelled): forgotten, so it can be read again.
    public mutating func cancel(_ key: TaskReadKey) {
        sent.remove(key)
        guard key == self.key, phase == .reading else { return }
        self.key = nil
        phase = nil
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
