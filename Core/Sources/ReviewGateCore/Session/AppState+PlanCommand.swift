import Foundation

// MARK: b-slash — docs/PROTOCOL.md §56.5 `/plan [description]` in a classic chat: plan mode as the mode menu picks it, then
// the description — only while the session runs plan mode, so it is never queued (the queue goes on after a plan was
// approved, outside plan mode). What cannot go out now goes back into the message box it was taken from.

/// What `/plan` took from the message box at Enter, and the chat the box belonged to.
public struct TakenDraft: Sendable, Equatable {
    public var draft: ChatDraft
    public var chat: String?
    /// The key that chat's draft is saved under (`composerDraftKey`).
    var key: String?
}

/// What became of a typed `/plan`.
public enum PlanCommandOutcome: Sendable, Equatable {
    /// `/plan` alone: plan mode is on, or waits (the mode line says so).
    case done
    /// The description went out, as a message or into the running plan-mode turn.
    case sent
    /// Nothing went out, and why: the draft goes back (`giveBack`).
    case kept(String)
}

extension AppState {
    /// `draft`, taken from the box of chat `chat`.
    public func takenDraft(_ draft: ChatDraft, chat: String?) -> TakenDraft {
        TakenDraft(draft: draft, chat: chat, key: composerDraftKey(for: chat))
    }

    /// `/plan [description]`: picks plan mode and, once the session runs it, sends the description with the taken mentions
    /// and images.
    public func runPlanCommand(_ description: String, taken: TakenDraft) async -> PlanCommandOutcome {
        guard description.isEmpty || viewingChat == nil else { return .kept(SlashAppCommand.planViewingNotice) }
        guard canPickPermissionMode else { return .kept(SlashAppCommand.planNoSessionNotice) }
        switch await pickPermissionModeAnswered(.plan) {
        case .refused: return .kept(permissionModeRefusal ?? SlashAppCommand.planNoSessionNotice)
        case .overtaken: return .kept(SlashAppCommand.planChangedNotice)
        case .waits:
            if description.isEmpty { return .done }
            return .kept(isStarting || isReverting ? SlashAppCommand.planStartingNotice : SlashAppCommand.planWaitsNotice)
        case .on:
            if description.isEmpty { return .done }
            guard belongs(taken, to: draftChatId) else { return .kept(SlashAppCommand.planChangedNotice) }
            return await sendInPlanMode(description, taken.draft)
        }
    }

    /// As a plain Return: a message when the gate is open, else into the running turn (no images). Refused, it comes back.
    private func sendInPlanMode(_ text: String, _ draft: ChatDraft) async -> PlanCommandOutcome {
        let mentions = draft.mentions.map(ComposerMentions.normalized)
        // The answer to a plan is on its way: what follows runs outside plan mode.
        guard !isAnsweringPlan else { return .kept(SlashAppCommand.planTurnNotice) }
        if canSend {
            if reviewFirstHolds(text) { return .kept(ReviewFirstText.queueHold) }   // §64: it would wait in the queue
            let message = withNextMessageModel(QueuedMessage(text: text, mentions: mentions, images: draft.images))
            planSuperseded()
            recentSend = nil
            seedAttachments(message.images)
            do {
                try await request(message.sendCommand(acceptPending: false))
            } catch {
                if nextMessageModel == nil { nextMessageModel = message.model }
                return .kept((error as? EngineClientError)?.userMessage ?? error.localizedDescription)
            }
        } else if canSteer, draft.images.isEmpty {
            do {
                try await request(.steer(text: text, mentions: mentions))
            } catch {
                appendLog("[info] /plan: steer refused (\(error.localizedDescription)) — given back")
                return .kept(SlashAppCommand.planTurnNotice)
            }
        } else {
            return .kept(isRunning || isSnapshotting ? SlashAppCommand.planTurnNotice
                : String(localized: "Claude can't take a message right now", bundle: .module))
        }
        recordPrompt(text)
        return .sent
    }

    /// Puts what was taken back into the chat it came from, each part only where nothing new is. The box's new contents when
    /// it shows that chat (`box`, of chat `shown`); nil when it does not — then the chat's kept draft gets it. A text that
    /// finds the user's new one stays in the prompt history.
    public func giveBack(_ taken: TakenDraft, to box: ChatDraft, of shown: String?) -> ChatDraft? {
        if belongs(taken, to: shown) { return filling(box, from: taken.draft) }
        let kept = taken.chat.flatMap { chatDrafts[$0] } ?? taken.key.flatMap { AppSettings.savedComposerDraft(key: $0, defaults: settingsDefaults) }
        let draft = filling(kept ?? ChatDraft(), from: taken.draft)
        stashDraft(draft, for: taken.chat)
        if let key = taken.key { AppSettings.saveComposerDraft(draft, key: key, defaults: settingsDefaults) }
        return nil
    }

    private func filling(_ box: ChatDraft, from taken: ChatDraft) -> ChatDraft {
        var out = box
        if box.text.isEmpty { out.text = taken.text } else if !taken.text.isEmpty { recordPrompt(taken.text) }
        if box.mentions.isEmpty { out.mentions = taken.mentions }
        if box.images.isEmpty { out.images = taken.images }
        return out
    }

    /// Chat `chat` is the one the draft was taken from — or the first one the engine reported for it since (`moveDraft`).
    private func belongs(_ taken: TakenDraft, to chat: String?) -> Bool {
        taken.key == composerDraftKey(for: chat) || taken.chat == nil && taken.key == composerDraftKey(for: nil)
    }
}
