import Foundation

// MARK: continue-states — docs/PROTOCOL.md §58.1
// The Changes header's primary button follows the review: "Accept All & Continue" while nothing is decided, "Accept N More &
// Continue" once some files are, "Continue" when nothing is pending but Claude has not been told the decisions yet, and the
// change request while notes wait to be sent. Nothing pending and nothing to tell: no button (Commit… keeps its place).
// The composer's pending banner, ⌘⇧↩ in an empty message box and a terminal chat's strip run the same one.
// When Claude's last reply asked the user something (`session.lastReplyQuestion`), "Continue." would read as "yes": the
// primary that would continue answers instead — accepts as it would, sends nothing, the keyboard goes to the message box.

/// `state.gate.untoldDecisions`: what the next message's review summary reports (nil: nothing, or an older engine).
public struct UntoldDecisions: Decodable, Sendable, Equatable {
    public var accepted: Int
    public var rejected: Int

    public init(accepted: Int, rejected: Int) {
        self.accepted = accepted
        self.rejected = rejected
    }

    private enum Keys: String, CodingKey { case accepted, rejected }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        accepted = ((try? c.decodeIfPresent(Int.self, forKey: .accepted)) ?? nil) ?? 0
        rejected = ((try? c.decodeIfPresent(Int.self, forKey: .rejected)) ?? nil) ?? 0
    }
}

/// `state.session.lastReplyQuestion` (§58.1): a non-empty string, else nil.
enum ReplyQuestionWire {
    private enum Keys: String, CodingKey { case lastReplyQuestion }

    static func session(from decoder: Decoder) -> String? {
        guard let c = try? decoder.container(keyedBy: Keys.self),
              let q = (try? c.decodeIfPresent(String.self, forKey: .lastReplyQuestion)) ?? nil, !q.isEmpty else { return nil }
        return q
    }
}

enum UntoldDecisionsWire {
    private enum GateKeys: String, CodingKey { case untoldDecisions }

    static func info(from decoder: Decoder) -> UntoldDecisions? {
        guard let c = try? decoder.container(keyedBy: GateKeys.self) else { return nil }
        return (try? c.decodeIfPresent(UntoldDecisions.self, forKey: .untoldDecisions)) ?? nil
    }
}

/// What the primary button is for the review's state.
public enum ContinuePrimary: Equatable, Sendable {
    /// Files pending, none decided this round: "Accept All & Continue".
    case acceptAll(pending: Int)
    /// Some decided, these still pending: "Accept N More & Continue".
    case acceptRest(pending: Int)
    /// Nothing pending; the decisions go to Claude with "Continue.".
    case continueOnly
    /// Notes wait to be sent: "Request changes (N)".
    case requestChanges(notes: Int)
    /// §58.1: Claude's last reply asked something — "Accept All & Reply" (`rest`: "Accept N More & Reply"; nothing pending:
    /// "Reply to Claude"): the files accepted as above, nothing sent, the keyboard in the message box.
    case reply(pending: Int, rest: Bool, question: String)
}

/// "수락 1개 · 거절 2개를 Claude에게 알려요" under "Continue": what the button tells Claude (nil: nothing to say).
public enum ContinueCaption {
    public static func text(_ untold: UntoldDecisions?) -> String? {
        guard let u = untold, u.accepted + u.rejected > 0 else { return nil }
        // Sweep2 a.8: and that it is optional — the decisions go with the next message anyway.
        return String(localized: "Optional: Continue tells Claude \(u.accepted) accepted · \(u.rejected) rejected — your next message does too", bundle: .module)
    }
}

public enum ContinueRules {
    /// The decision table. `decided`: a file of this review was accepted or rejected (told to Claude or not); `untold`: the
    /// next message would carry decisions. nil: no button.
    /// `question`: Claude's last reply ended by asking it — what would continue answers instead (§58.1).
    public static func primary(pending: Int, unsentNotes: Int, decided: Bool, untold: Bool, question: String? = nil) -> ContinuePrimary? {
        if unsentNotes > 0 { return .requestChanges(notes: unsentNotes) }
        let rest = decided || untold
        if pending > 0 {
            if let question { return .reply(pending: pending, rest: rest, question: question) }
            return rest ? .acceptRest(pending: pending) : .acceptAll(pending: pending)
        }
        guard untold else { return nil }
        return question.map { .reply(pending: 0, rest: false, question: $0) } ?? .continueOnly
    }
}

extension AppState {
    /// Decisions the next message tells Claude: the engine's count, or (an older engine) its summary text.
    public var hasUntoldDecisions: Bool {
        if let untold = gate.untoldDecisions { return untold.accepted + untold.rejected > 0 }
        return gate.lastReviewSummary != nil
    }

    /// The Changes header's primary for the review on screen (nil: none).
    public var continuePrimary: ContinuePrimary? { primary(asked: sessionInfo.lastReplyQuestion) }

    /// §58.1: the primary as it would be without Claude's question — ⋯ › "Continue Anyway" (nil: none, or nothing asked).
    public var continueAnywayPrimary: ContinuePrimary? {
        guard case .reply? = continuePrimary else { return nil }
        return primary(asked: nil)
    }

    private func primary(asked question: String?) -> ContinuePrimary? {
        ContinueRules.primary(pending: pendingFiles.count, unsentNotes: unsentNotes.count,
                              decided: changedFiles.contains { $0.state == .accepted }, untold: hasUntoldDecisions, question: question)
    }

    /// Why the primary is off (nil: on), with the reason the button shows.
    public var continuePrimaryBlocker: String? { continueBlocker(for: continuePrimary) }

    /// Why `primary` is off (nil: on).
    public func continueBlocker(for primary: ContinuePrimary?) -> String? {
        switch primary {
        case nil: return nil
        case .acceptAll, .acceptRest: return acceptAllContinueBlocker
        case .continueOnly: return continueOnlyBlocker
        case .requestChanges: return requestChangesPrimaryBlocker
        case let .reply(pending, _, _):
            // Nothing is sent: another chat shown read-only, or accepting locked (a collection or revert in flight).
            if viewingChat != nil { return AcceptAllContinueText.showRunningChat }
            return pending > 0 ? acceptLockReason : nil
        }
    }

    /// "Continue" with nothing pending: a chat's send rule, a terminal chat's idle-at-its-prompt rule.
    var continueOnlyBlocker: String? {
        if viewingChat != nil { return AcceptAllContinueText.showRunningChat }
        if isTerminalChat { return terminalContinueBlocker }
        if !canSend { return cannotSendReason ?? String(localized: "Claude can't take a message right now", bundle: .module) }
        return nil
    }

    var requestChangesPrimaryBlocker: String? {
        if viewingChat != nil { return AcceptAllContinueText.showRunningChat }
        if !canRequestChanges { return cannotSendReason ?? String(localized: "Claude can't take a message right now", bundle: .module) }
        return nil
    }

    /// "⋯ › Continue, Leave the Rest Pending": why it is off (nil: on). Files must be pending (else the primary covers it),
    /// Claude must take a message, and §64 `prompts` must not hold it.
    public var continueLeavingRestBlocker: String? {
        guard !pendingFiles.isEmpty else { return TerminalFrictionText.nothingPending }
        if viewingChat != nil { return AcceptAllContinueText.showRunningChat }
        // §58.1: Claude asked something — "Continue." goes only through ⋯ › "Continue Anyway".
        if sessionInfo.lastReplyQuestion != nil { return ContinueText.answerFirst }
        if reviewFirstHolds(AcceptContinueRules.message) { return ContinueText.reviewFirstHolds }
        if isTerminalChat { return terminalContinueBlocker }
        if !canSend { return cannotSendReason ?? String(localized: "Claude can't take a message right now", bundle: .module) }
        return nil
    }

    /// A chat's "Continue" (nothing pending) or "Continue, Leave the Rest Pending": a plain `send` of `Continue.` — the
    /// engine puts the review summary in front of it; nothing is accepted. False when it cannot go now.
    @discardableResult
    public func continueWithoutAccepting() -> Bool {
        let blocker = pendingFiles.isEmpty ? continueOnlyBlocker : continueLeavingRestBlocker
        guard blocker == nil, !isTerminalChat else { return false }
        send(AcceptContinueRules.message)
        return true
    }
}

/// §58.1 in the user's words.
public enum ContinueText {
    public static func title(_ primary: ContinuePrimary) -> String {
        switch primary {
        case .acceptAll: AcceptAllContinueText.title
        case let .acceptRest(pending): String(localized: "Accept \(pending) More & Continue", bundle: .module)
        case .continueOnly: String(localized: "Continue", bundle: .module)
        case let .requestChanges(notes): String(localized: "Request changes (\(notes))", bundle: .module)
        case let .reply(pending, rest, _):
            pending == 0 ? String(localized: "Reply to Claude", bundle: .module)
                : rest ? String(localized: "Accept \(pending) More & Reply", bundle: .module)
                : String(localized: "Accept All & Reply", bundle: .module)
        }
    }

    /// §58.1: why a click that would send "Continue." is off while Claude's question waits.
    public static var answerFirst: String {
        String(localized: "Claude asked a question — answer it, or use Continue Anyway", bundle: .module)
    }

    /// §58.1: the ⋯ item that sends "Continue." although Claude asked something.
    public static var continueAnywayTitle: String { String(localized: "Continue Anyway (Sends “Continue.”)", bundle: .module) }

    /// §58.1: "Reply"'s tooltip — the question quoted; a terminal chat's answer goes into the terminal.
    public static func replyHelp(question: String, pending: Int, terminal: Bool) -> String {
        switch (pending > 0, terminal) {
        case (false, false): String(localized: "Claude asked: “\(question)” Type your answer", bundle: .module)
        case (false, true): String(localized: "Claude asked: “\(question)” Type your answer in the terminal", bundle: .module)
        case (true, false): String(localized: "Claude asked: “\(question)” Accepts the \(pending) pending file(s), then type your answer", bundle: .module)
        case (true, true): String(localized: "Claude asked: “\(question)” Accepts the \(pending) pending file(s), then type your answer in the terminal", bundle: .module)
        }
    }

    /// The ⋯ item: continue without deciding the pending files.
    public static var leaveRestTitle: String { String(localized: "Continue, Leave the Rest Pending", bundle: .module) }

    /// Why it is off under §64 `prompts`.
    public static var reviewFirstHolds: String {
        String(localized: "Settings › Review holds new messages until every file is accepted or rejected", bundle: .module)
    }

    /// The toast after "Continue".
    public static var continuedToast: String { String(localized: "Told Claude to continue", bundle: .module) }

    /// The toast after "Continue, Leave the Rest Pending".
    public static func leftPendingToast(_ pending: Int) -> String {
        String(localized: "Told Claude to continue — \(pending) file(s) still wait for review", bundle: .module)
    }
}
