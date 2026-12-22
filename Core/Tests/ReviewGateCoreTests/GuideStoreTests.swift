import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79.7 on the Mac: the guide as the screens read it — the snapshot's heads, the blocks from the
/// events and the diff, the per-file status (the same vectors as Electron's), the known-language rule applied at once, the
/// reasons "Write the guide" is off, and the commands against fake replies.
@Suite @MainActor struct GuideStoreTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "GuideStoreTests.\(UUID().uuidString)")! }

    private func makeState(_ defaults: UserDefaults? = nil) -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults ?? self.defaults())
    }

    private static let service = "api/src/main/java/com/acme/OrderService.java"
    private static let script = "tools/sync.py"

    private func head(_ path: String, blob: String = "b-1", language: String? = nil, level: GuideLevel = .check, guideId: String = "gd-00000001",
                      summary: String = "주문을 취소하면 재고를 되돌려요.") -> GuideFileHead {
        GuideFileHead(path: path, blob: blob, language: language, level: level, summary: summary, blockCount: 2, riskCount: 1, syntaxCount: 1,
                      guideId: guideId)
    }

    private func file(_ head: GuideFileHead) -> GuideFile {
        GuideFile(head: head, blocks: [
            GuideBlock(start: 38, end: 46, level: .risk, does: "재고를 되돌려요", risks: [GuideRisk(line: 44, text: "트랜잭션 밖이에요")]),
            GuideBlock(start: 60, end: 64, level: .routine, does: "로그를 더했어요", syntax: [GuideSyntax(term: "@lru_cache", text: "캐시해요")]),
        ])
    }

    private func run(_ id: String = "gd-00000001", status: GuideRunStatus = .running, paths: [String], endTree: String = "b2",
                     error: String? = nil) -> GuideRun {
        GuideRun(guideId: id, status: status, trigger: .auto, paths: paths, endTree: endTree, startedAt: "2026-12-07T08:00:00.000Z",
                 endedAt: status == .running ? nil : "2026-12-07T08:01:00.000Z", error: error)
    }

    private func snapshot(seq: Int, guide: GuideState?, reviewEndTree: String? = "b2", files: [String] = [service, script]) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.session = SessionInfo(open: true, starting: false, sessionId: "chat-1", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
        s.gate = GateInfo(phase: .reviewing, canSend: true, canRequestChanges: false, blockedReason: nil, collectError: nil,
                          pendingCount: files.count, changesRequestedCount: 0, isRequestingChanges: false, turnStartTree: "a1",
                          turnEndTree: reviewEndTree, lastReviewSummary: nil)
        s.gate.reviewEndTree = reviewEndTree
        s.gate.guide = guide
        s.changedFiles = files.map {
            ChangedFile(path: $0, oldPath: nil, status: .modified, added: 3, deleted: 1, isBinary: false, tools: ["Edit"], state: .pending)
        }
        return s
    }

    // MARK: Heads, blocks and freshness

    @Test func theSnapshotListsTheGuidesAndTheBlocksComeWithTheEventsAndTheDiff() {
        let app = makeState()
        let written = head(Self.service)
        app.handle(.state(snapshot(seq: 1, guide: GuideState(run: run(status: .done, paths: [Self.service]), files: [written]))))
        #expect(app.guide.isAvailable)
        #expect(app.guide.head(for: Self.service)?.summary == "주문을 취소하면 재고를 되돌려요.")
        #expect(app.guide.head(for: Self.script) == nil)
        #expect(app.guide.file(for: Self.service) == nil)   // the heads ride in the state, never the blocks
        #expect(app.guide.needsDetail(Self.service))
        #expect(!app.guide.needsDetail(Self.script))
        // The event carrying the file: shown at once.
        app.handle(.guide(GuideReply(run: run(status: .done, paths: [Self.service]), file: file(written))))
        #expect(app.guide.file(for: Self.service)?.blocks.map(\.start) == [38, 60])
        #expect(!app.guide.needsDetail(Self.service))
        // A later turn changed the file (another blob): the engine drops its guide, so do the blocks.
        app.handle(.state(snapshot(seq: 2, guide: GuideState(run: run(status: .done, paths: [Self.service]), missing: [Self.service]))))
        #expect(app.guide.head(for: Self.service) == nil)
        #expect(app.guide.file(for: Self.service) == nil)
        #expect(app.guide.details.isEmpty)
        // The shown file's diff brings its fresh guide too.
        let again = head(Self.service, blob: "b-2", guideId: "gd-00000002")
        app.handle(.state(snapshot(seq: 3, guide: GuideState(run: run("gd-00000002", status: .done, paths: [Self.service]), files: [again]))))
        var info = FileDiffInfo()
        info.guide = file(again)
        app.showDiff(FileDiff(oldPath: Self.service, newPath: Self.service, isBinary: false, hunks: []), truncated: false, endTree: "b2",
                     for: Self.service, info: info)
        #expect(app.guide.file(for: Self.service)?.head.guideId == "gd-00000002")
        // A guide event written before the state lists it shows before that snapshot, and an engine before §79 shows nothing.
        app.handle(.guide(GuideReply(run: run("gd-00000003", paths: [Self.script]), file: file(head(Self.script, guideId: "gd-00000003")))))
        #expect(app.guide.head(for: Self.script)?.guideId == "gd-00000003")
        #expect(app.guide.isRunning)
        app.handle(.state(snapshot(seq: 4, guide: nil)))
        #expect(!app.guide.isAvailable)
        #expect(app.guide.head(for: Self.service) == nil && app.guide.details.isEmpty)
    }

    // MARK: Per-file status (§79.7 — the same vectors as Electron's)

    @Test func aFileIsWritingWhileItsRunHasNotWrittenItAndFailedWhenTheLatestRunOnThisBLeftIt() {
        let app = makeState()
        func status(_ guide: GuideState, tree: String? = "b2", _ path: String = Self.script) -> GuideFileStatus {
            app.handle(.state(snapshot(seq: app.state.seq + 1, guide: guide, reviewEndTree: tree)))
            return app.guide.status(for: path)
        }
        let both = [Self.service, Self.script]
        // Running and in its paths, no guide from this run: writing — also with an older guide (a rewrite).
        #expect(status(GuideState(run: run(paths: both), missing: [Self.script])) == .writing)
        #expect(status(GuideState(run: run("gd-00000002", paths: both), files: [head(Self.script)])) == .writing)
        // Written by this run: none.
        #expect(status(GuideState(run: run(paths: both), files: [head(Self.script)])) == .none)
        // Waiting in the queue for the following run: writing.
        #expect(status(GuideState(run: run(paths: [Self.service]), queued: [Self.script], missing: [Self.script])) == .writing)
        // Running but not for it: none.
        #expect(status(GuideState(run: run(paths: [Self.service]), missing: [Self.script])) == .none)
        // Ended (any way) on this B with the file still missing: failed.
        #expect(status(GuideState(run: run(status: .failed, paths: both, error: "no_guide"), missing: [Self.script])) == .failed)
        #expect(status(GuideState(run: run(status: .done, paths: both), missing: [Self.script])) == .failed)
        // A run superseded by a newer B does not count; neither does a file it did not have, nor one with a guide.
        #expect(status(GuideState(run: run(status: .failed, paths: both, endTree: "b1", error: "superseded"), missing: [Self.script])) == .none)
        #expect(status(GuideState(run: run(status: .failed, paths: [Self.service]), missing: [Self.script])) == .none)
        #expect(status(GuideState(run: run(status: .done, paths: both), files: [head(Self.script)])) == .none)
        #expect(status(GuideState(run: run(status: .failed, paths: both), missing: [Self.script]), tree: nil) == .none)
        // No run yet: none.
        #expect(status(GuideState(missing: [Self.script])) == .none)
        // A run that ended `stale` (it described an older B) left its files to write: failed, so "다시" offers them.
        #expect(status(GuideState(run: run(status: .failed, paths: both, endTree: "b1", error: "stale"), missing: [Self.script])) == .failed)
        // …but only beside a review (no B: none, as for every failed run — the same rule as Windows' guideFileStatus).
        #expect(status(GuideState(run: run(status: .failed, paths: both, endTree: "b1", error: "stale"), missing: [Self.script]), tree: nil) == .none)
    }

    /// 0.6.8: a review restored after a restart gets no automatic guide and nothing said so — the files without one, while
    /// no run is live, are named above the lists and in the diff header.
    @Test func filesWithoutAGuideAreSaidWhileNoRunIsLive() {
        let app = makeState()
        func shown(_ guide: GuideState?) -> (all: [String], service: Bool, script: Bool) {
            app.handle(.state(snapshot(seq: app.state.seq + 1, guide: guide)))
            return (app.guide.unwritten, app.guide.isUnwritten(Self.service), app.guide.isUnwritten(Self.script))
        }
        let both = [Self.service, Self.script]
        // Restored: no run, both missing.
        var now = shown(GuideState(missing: both))
        #expect(now.all == both && now.service && now.script)
        // A start the engine decided (§79.2 starting), its run not running yet: nothing is said, and nothing starts another.
        now = shown(GuideState(missing: both, starting: true))
        #expect(now.all.isEmpty && !now.service && !now.script)
        #expect(app.guideStartBlocker == GuideText.running && app.guideFileBlocker == GuideText.running)
        // The previous run's end (superseded by this B) comes meanwhile: still on its way, nothing said.
        app.handle(.guide(GuideReply(run: run("gd-00000002", status: .failed, paths: both, endTree: "b0", error: "superseded"))))
        #expect(app.guide.state?.starting == true)
        #expect(app.guide.unwritten.isEmpty)
        // The new run's event (running) clears it at once.
        app.handle(.guide(GuideReply(run: run(paths: both))))
        #expect(app.guide.state?.starting == false)
        // A run is live: nothing is said (the header says "해설 쓰는 중…" for its files).
        now = shown(GuideState(run: run(paths: [Self.service]), missing: both))
        #expect(now.all.isEmpty && !now.service && !now.script)
        // The latest run failed on one: that one says "다시", the other "해설 없음 · 쓰기"; the line counts both.
        now = shown(GuideState(run: run(status: .failed, paths: [Self.service], error: "no_guide"), missing: both))
        #expect(now.all == both && !now.service && now.script)
        // Every file has one, or an engine before the guide: nothing.
        now = shown(GuideState(run: run(status: .done, paths: both), files: [head(Self.service), head(Self.script)]))
        #expect(now.all.isEmpty && !now.service && !now.script)
        now = shown(nil)
        #expect(now.all.isEmpty && !now.service && !now.script)
    }

    // MARK: Known languages at once

    @Test func aLanguageAddedLaterShowsOnlyItsRisksOrNoGuideWithoutANewRun() {
        let d = defaults()
        let app = makeState(d)
        let java = head(Self.service, language: "java")
        app.handle(.state(snapshot(seq: 1, guide: GuideState(run: run(status: .done, paths: [Self.service]), files: [java]))))
        app.handle(.guide(GuideReply(run: run(status: .done, paths: [Self.service]), file: file(java))))
        #expect(app.guide.file(for: Self.service)?.blocks.count == 2)
        #expect(app.guide.head(for: Self.service)?.known == false)
        AppSettings.addGuideKnownLanguage("java", defaults: d)
        app.pushGuideSettings()
        let known = app.guide.file(for: Self.service)
        #expect(known?.head.known == true)
        #expect(known?.head.syntaxCount == 0)
        #expect(known?.blocks.map(\.start) == [38])   // the block without a risk goes
        #expect(known?.blocks.first?.does == nil && known?.blocks.first?.syntax.isEmpty == true)
        #expect(known?.blocks.first?.risks.first?.text == "트랜잭션 밖이에요")
        d.set(GuideKnownDetail.off.rawValue, forKey: AppSettings.Key.guideKnownDetail)
        app.pushGuideSettings()
        #expect(app.guide.head(for: Self.service) == nil)
        #expect(app.guide.file(for: Self.service) == nil)
        // A file without a language is never known.
        #expect(!app.guide.isKnown(nil))
    }

    /// The menus name a known language and take it back ("이 언어도 해설해 주세요") — also for a file "해설 안 함" left without a
    /// guide, named by its extension.
    @Test func aKnownLanguageIsNamedByTheGuideOrTheExtensionAndCanBeTakenBack() {
        let d = defaults()
        let app = makeState(d)
        app.handle(.state(snapshot(seq: 1, guide: GuideState(run: run(status: .done, paths: [Self.service]), files: [head(Self.service, language: "java")]))))
        #expect(app.guide.knownLanguage(of: Self.service) == nil)
        #expect(app.guide.knownLanguage(of: Self.script) == nil)
        AppSettings.setGuideKnownLanguages(["java", "python"], defaults: d)
        app.pushGuideSettings()
        #expect(app.guide.knownLanguage(of: Self.service)?.name == "Java")
        #expect(app.guide.knownLanguage(of: Self.script)?.name == "Python")   // no guide: its extension
        #expect(app.guide.knownLanguage(of: "README") == nil)
        AppSettings.setGuideKnownLanguage("python", known: false, defaults: d)
        app.pushGuideSettings()
        #expect(app.guide.knownLanguage(of: Self.script) == nil)
        #expect(app.guide.knownLanguage(of: Self.service)?.id == "java")
    }

    // MARK: Write and stop

    @Test func writeTheGuideIsOffWithItsReason() {
        let app = makeState()
        #expect(app.guideStartBlocker == GuideText.updateReason)   // nothing from the engine yet
        app.handle(.state(snapshot(seq: 1, guide: GuideState(missing: [Self.script]), reviewEndTree: nil)))
        #expect(app.guideStartBlocker == GuideText.noReview)
        app.handle(.state(snapshot(seq: 2, guide: GuideState(run: run(paths: [Self.script]), missing: [Self.script]))))
        #expect(app.guideStartBlocker == GuideText.running)
        #expect(app.guideFileBlocker == GuideText.running)
        app.handle(.state(snapshot(seq: 3, guide: GuideState(run: run(status: .done, paths: [Self.script]), files: [head(Self.script)]))))
        #expect(app.guideStartBlocker == GuideText.allWritten)
        #expect(app.guideFileBlocker == nil)
        app.handle(.state(snapshot(seq: 4, guide: GuideState(run: run(status: .done, paths: [Self.script]), missing: [Self.service]))))
        #expect(app.guideStartBlocker == nil)
    }

    @Test func startSendsTheCommandAndShowsTheRunAndARefusalSaysWhy() async {
        let app = makeState()
        app.handle(.state(snapshot(seq: 1, guide: GuideState(missing: [Self.script]))))
        var sent: [EngineCommand] = []
        app.replySink = { command in
            sent.append(command)
            if case .guideStart = command { return .guide(GuideReply(id: "1", run: self.run(paths: [Self.script]))) }
            return .result(id: "2", ok: true, error: nil)
        }
        #expect(await app.guide.start(paths: [Self.script]) == nil)
        #expect(sent == [.guideStart(paths: [Self.script], rewrite: false)])
        #expect(app.guide.isRunning)
        #expect(app.guide.status(for: Self.script) == .writing)
        #expect(await app.guide.cancel() == nil)
        #expect(sent.last == .guideCancel(guideId: "gd-00000001"))
        // Refusals in the user's words; an engine before §79 hides the guide.
        app.replySink = { _ in throw EngineClientError.refused("guide_running", code: "guide_running") }
        #expect(await app.guide.start() == GuideText.running)
        app.replySink = { _ in throw EngineClientError.refused("guide_nothing", code: "guide_nothing") }
        #expect(await app.guide.start() == GuideText.allWritten)
        app.replySink = { _ in throw EngineClientError.refused("unknown_command: guide_start", code: "unknown_command") }
        #expect(await app.guide.start() == GuideText.updateReason)
        #expect(!app.guide.isAvailable)
        #expect(app.guideStartBlocker == GuideText.updateReason)
    }

    /// The menus' "해설 쓰기 / 다시 쓰기 / 멈추기" are on (no blocker) when the engine still refuses — another side run holds
    /// its place: what start / cancel answer is what the app says (a toast), never nothing.
    @Test func aRefusalNoBlockerSawIsAnsweredInTheUsersWords() async {
        let app = makeState()
        app.handle(.state(snapshot(seq: 1, guide: GuideState(missing: [Self.script]))))
        #expect(app.guideStartBlocker == nil)
        #expect(app.guideFileBlocker == nil)
        app.replySink = { _ in throw EngineClientError.refused("side_limit", code: "side_limit") }
        let limit = FlowText.refusal(code: "side_limit", detail: "")
        #expect(limit != nil)
        #expect(await app.guide.start() == limit)
        #expect(await app.guide.start(paths: [Self.script]) == limit)
        // A run of the engine's that this window has not heard of yet: "해설 쓰기" answers it is being written.
        app.replySink = { _ in throw EngineClientError.refused("guide_running", code: "guide_running") }
        #expect(await app.guide.start(paths: [Self.script]) == GuideText.running)
        // The side queries stopped as it started (a chat switch): said in words, not the wire's "interrupted".
        app.replySink = { _ in throw EngineClientError.refused("interrupted", code: "interrupted") }
        let interrupted = await app.guide.start()
        #expect(interrupted != nil && interrupted != "interrupted")
        // Stop refused for another reason than "it ended": said too; "it ended meanwhile" is no refusal.
        app.handle(.state(snapshot(seq: 2, guide: GuideState(run: run(paths: [Self.script]), missing: [Self.script]))))
        app.replySink = { _ in throw EngineClientError.refused("engine busy", code: "busy") }
        #expect(await app.guide.cancel()?.isEmpty == false)
        app.replySink = { _ in throw EngineClientError.refused("not_running", code: "not_running") }
        #expect(await app.guide.cancel() == nil)
        app.replySink = { _ in throw EngineClientError.refused("unknown_guide:gd-1", code: "unknown_guide") }
        #expect(await app.guide.cancel() == nil)
    }

    @Test func theSettingsGoToTheEngineLive() {
        let d = defaults()
        let app = makeState(d)
        var sent: [EngineCommand] = []
        app.commandSink = { sent.append($0) }
        d.set(false, forKey: AppSettings.Key.guideAuto)
        AppSettings.setGuideKnownLanguages(["kotlin"], defaults: d)
        app.pushGuideSettings()
        guard case let .setSettings(settings)? = sent.last else { Issue.record("no set_settings"); return }
        #expect(settings.guideAuto == false)
        #expect(settings.guideKnownLanguages == ["kotlin"])
        #expect(settings.guideKnownDetail == "risks")
        #expect(settings.uiLanguage != nil)
        #expect(app.guide.knownLanguages == ["kotlin"])
    }

    @Test func aFailedRunSaysWhyInTheUsersWords() {
        #expect(GuideText.runError(nil) == nil)
        #expect(GuideText.runError("superseded") != "superseded")
        #expect(GuideText.runError("stale") != "stale")
        #expect(GuideText.runError("interrupted (ReviewGate was closed)") != "interrupted (ReviewGate was closed)")
        #expect(GuideText.runError("spawn claude ENOENT") == "spawn claude ENOENT")   // the CLI's own line as it is
    }

    /// Every word above has its Korean in the Core catalog.
    @Test func theWordsAreInTheCatalog() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/ReviewGateCore/Resources/Localizable.xcstrings")
        let doc = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        let strings = try #require(doc?["strings"] as? [String: Any])
        for key in ["Update ReviewGate to write a guide", "There are no files to review", "The guide is being written", "Every file has a guide",
                    "It was stopped", "ReviewGate was closed while it was writing", "A newer change came in while it was writing",
                    "The answer held no guide", "The files changed while it was writing"] {
            let entry = strings[key] as? [String: Any]
            let ko = ((entry?["localizations"] as? [String: Any])?["ko"] as? [String: Any])?["stringUnit"] as? [String: Any]
            #expect((ko?["value"] as? String)?.isEmpty == false, "no Korean for \(key)")
        }
    }
}
