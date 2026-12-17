import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §56.5 `/plan <description>` in a classic chat: the description goes out in plan mode or not at all, and
/// what does not go out comes back to the chat it was typed in.
@Suite @MainActor struct PlanCommandTests {
    private func makeStore() -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "PlanCommandTests.\(UUID().uuidString)")!)
    }

    private func snapshot(seq: Int, phase: GatePhase = .idle, mode: PermissionMode = .default, chat: String? = "a", starting: Bool = false,
                          plan: PendingPlan? = nil) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.session = SessionInfo(open: true, starting: starting, sessionId: "s", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
        s.session.permissionMode = mode
        s.session.pendingPlan = plan
        s.sessions = SessionsInfo(list: [], currentId: chat, openTabIds: [])
        s.gate = GateInfo(phase: phase, canSend: phase == .idle && !starting, canRequestChanges: false, blockedReason: nil, collectError: nil,
                          pendingCount: 0, changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: nil, turnEndTree: nil, lastReviewSummary: nil)
        return s
    }

    private let image = ComposerImage(mediaType: .png, data: Data([1, 2, 3]), name: "a.png")
    private let pasted = ComposerImage(mediaType: .png, data: Data([4]), name: "b.png")
    private func draft(_ text: String = "/plan add a login page", mentions: [String] = [], images: [ComposerImage] = []) -> ChatDraft {
        ChatDraft(text: text, mentions: mentions, images: images)
    }

    /// Every command asked, and the answers they wait for (nil: answered at once; `refusals` by command).
    @MainActor private final class Engine {
        var asked: [EngineCommand] = []
        var refuse: (EngineCommand) -> EngineClientError? = { _ in nil }
        var holdsMode = false
        var held: CheckedContinuation<Void, any Error>?
        func attach(_ store: AppState) {
            store.requestSink = { command in
                self.asked.append(command)
                if self.holdsMode, case .setPermissionMode = command { try await withCheckedThrowingContinuation { self.held = $0 } }
                if let refusal = self.refuse(command) { throw refusal }
            }
        }
    }

    private func start(_ state: ReviewState) -> (AppState, Engine) {
        let store = makeStore(), engine = Engine()
        engine.attach(store)
        store.handle(.state(state))
        return (store, engine)
    }

    // MARK: - What goes out

    @Test func theDescriptionGoesOutWithItsChipsOncePlanModeIsOn() async {
        let (store, engine) = start(snapshot(seq: 1))
        let taken = store.takenDraft(draft(mentions: ["src/a.ts"], images: [image]), chat: "a")
        #expect(await store.runPlanCommand("add a login page", taken: taken) == .sent)
        #expect(engine.asked == [.setPermissionMode(mode: .plan),
                                 .send(text: "add a login page", mentions: ["src/a.ts"], attachments: [image.sendAttachment])])
        #expect(store.promptHistory == ["add a login page"])
        #expect(await store.runPlanCommand("", taken: store.takenDraft(draft("/plan"), chat: "a")) == .done)
        #expect(engine.asked.count == 2)
    }

    /// In a plan-mode turn it goes into the turn, as a plain Return; approving the plan later sends nothing more.
    @Test func inAPlanModeTurnItIsSteeredAndNothingWaitsForTheApproval() async {
        let (store, engine) = start(snapshot(seq: 1, phase: .running, mode: .plan))
        let taken = store.takenDraft(draft("/plan use OAuth", mentions: ["src/a.ts"]), chat: "a")
        #expect(await store.runPlanCommand("use OAuth", taken: taken) == .sent)
        #expect(engine.asked == [.steer(text: "use OAuth", mentions: ["src/a.ts"])])
        await approveThePlan(store)
        #expect(store.queuedMessages.isEmpty)
        #expect(engine.asked.count == 1)
    }

    @Test func aRefusedSteerOrImagesComeBackAndAreNeverQueued() async {
        let (store, engine) = start(snapshot(seq: 1, phase: .running, mode: .plan))
        engine.refuse = { if case .steer = $0 { .refused("steer_unavailable:collecting", code: "steer_unavailable") } else { nil } }
        #expect(await store.runPlanCommand("use OAuth", taken: store.takenDraft(draft("/plan use OAuth"), chat: "a")) == .kept(SlashAppCommand.planTurnNotice))
        let images = store.takenDraft(draft("/plan use OAuth", images: [image]), chat: "a")
        #expect(await store.runPlanCommand("use OAuth", taken: images) == .kept(SlashAppCommand.planTurnNotice))
        #expect(engine.asked == [.steer(text: "use OAuth")])   // the images did not even ask
        await approveThePlan(store)
        #expect(store.queuedMessages.isEmpty)
        #expect(engine.asked.count == 1)
        #expect(store.promptHistory.isEmpty)
    }

    /// The plan-mode turn ends with a plan, the user approves it, the implementation runs and ends.
    private func approveThePlan(_ store: AppState) async {
        store.handle(.state(snapshot(seq: 2, mode: .plan, plan: PendingPlan(path: nil, plan: "1. OAuth"))))
        store.handle(.state(snapshot(seq: 3, phase: .running)))
        store.handle(.state(snapshot(seq: 4)))
        for _ in 0..<5 { await Task.yield() }
    }

    @Test func aRefusedSendComesBackInsteadOfTheQueue() async {
        let (store, engine) = start(snapshot(seq: 1))
        store.nextMessageModel = "opus"
        engine.refuse = { if case .sendWithModel = $0 { .refused("gate_closed:external_turn", code: "gate_closed") } else { nil } }
        let outcome = await store.runPlanCommand("add a login page", taken: store.takenDraft(draft(), chat: "a"))
        guard case .kept = outcome else { Issue.record("\(outcome)"); return }
        #expect(store.queuedMessages.isEmpty)
        #expect(store.nextMessageModel == "opus")   // for the message it was picked for
    }

    @Test func duringATurnOrAStartItSaysWhenPlanModeComes() async {
        let (store, engine) = start(snapshot(seq: 1, phase: .running))
        let taken = store.takenDraft(draft(), chat: "a")
        #expect(await store.runPlanCommand("add a login page", taken: taken) == .kept(SlashAppCommand.planWaitsNotice))
        store.handle(.state(snapshot(seq: 2, starting: true)))
        #expect(await store.runPlanCommand("add a login page", taken: taken) == .kept(SlashAppCommand.planStartingNotice))
        #expect(await store.runPlanCommand("", taken: taken) == .done)   // the mode line says it waits
        #expect(!engine.asked.contains { if case .send = $0 { true } else { false } })
    }

    @Test func withoutASessionAnOldRefusalIsNotShown() async {
        let store = makeStore()
        store.permissionModeRefusal = "an earlier refusal"
        #expect(await store.runPlanCommand("", taken: store.takenDraft(draft("/plan"), chat: nil)) == .kept(SlashAppCommand.planNoSessionNotice))
    }

    // MARK: - While the engine has not answered

    @Test func aSecondPlanMeanwhileIsNotSentWhenTheFirstIsRefused() async {
        let (store, engine) = start(snapshot(seq: 1))
        engine.holdsMode = true
        let first = Task { await store.runPlanCommand("", taken: store.takenDraft(draft("/plan"), chat: "a")) }
        await eventually { engine.held != nil }
        let second = Task { await store.runPlanCommand("add a login page", taken: store.takenDraft(draft(), chat: "a")) }
        for _ in 0..<5 { await Task.yield() }
        engine.held?.resume(throwing: EngineClientError.refused("plan_unavailable", code: "plan_unavailable"))
        let why = await first.value
        #expect(await second.value == why)
        guard case .kept = why else { Issue.record("\(why)"); return }
        #expect(engine.asked == [.setPermissionMode(mode: .plan)])
    }

    @Test func anotherChatMeanwhileGetsNeitherTheMessageNorTheChips() async {
        let (store, engine) = start(snapshot(seq: 1))
        engine.holdsMode = true
        let taken = store.takenDraft(draft(mentions: ["src/a.ts"], images: [image]), chat: "a")
        let run = Task { await store.runPlanCommand("add a login page", taken: taken) }
        await eventually { engine.held != nil }
        store.handle(.state(snapshot(seq: 2, mode: .plan, chat: "b")))
        engine.held?.resume()
        #expect(await run.value == .kept(SlashAppCommand.planChangedNotice))
        #expect(engine.asked == [.setPermissionMode(mode: .plan)])
        let box = draft("hello", images: [pasted])
        #expect(store.giveBack(taken, to: box, of: "b") == nil)   // chat b's box stays as it is
        #expect(store.moveDraft(box, from: "b", to: "a") == taken.draft)   // and chat a has its own again
        #expect(store.promptHistory.isEmpty)
    }

    // MARK: - Giving back

    @Test func eachPartComesBackOnlyWhereNothingNewIs() {
        let (store, _) = start(snapshot(seq: 1))
        let taken = store.takenDraft(draft(mentions: ["src/a.ts"], images: [image]), chat: "a")
        #expect(store.giveBack(taken, to: ChatDraft(), of: "a") == taken.draft)
        #expect(store.promptHistory.isEmpty)
        // an image pasted during the wait stays; the text and the mention come back
        #expect(store.giveBack(taken, to: ChatDraft(images: [pasted]), of: "a") == draft(mentions: ["src/a.ts"], images: [pasted]))
        // new text stays; the taken one is in the prompt history
        #expect(store.giveBack(taken, to: ChatDraft(text: "wait"), of: "a") == draft("wait", mentions: ["src/a.ts"], images: [image]))
        #expect(store.promptHistory == [taken.draft.text])
    }

    /// A draft typed before the engine reported the first chat belongs to that chat.
    @Test func aDraftFromBeforeTheFirstChatComesBackToIt() {
        let (store, _) = start(snapshot(seq: 1, chat: nil))
        let taken = store.takenDraft(draft(), chat: nil)
        store.handle(.state(snapshot(seq: 2, chat: "a")))
        #expect(store.giveBack(taken, to: ChatDraft(), of: "a") == taken.draft)
    }
}
