import Foundation
import Observation

// MARK: guide — docs/PROTOCOL.md §79.7 on the Mac: the guide of the review in progress as the screens read it. The heads
// come with every snapshot (`gate.guide`), the blocks with the `guide` events as each file is written and with the shown
// file's `file_diff`; the store keeps the last whole guide per path while the state lists that blob and run, says which
// files are being written or could not be, applies the known-language rule of §79.5 at once (a language added later
// shows as known without a new run), and starts and stops runs. Tested in `GuideStoreTests`.

/// §79.7: what a file without a guide is waiting for.
public enum GuideFileStatus: Sendable, Equatable {
    case none
    /// A run is writing it (its paths or the queue) and it has no guide from that run yet.
    case writing
    /// The latest run, on the B shown now (or ended `stale`), had it and left it without a guide ("해설을 못 썼어요 · 다시").
    case failed
}

@MainActor
@Observable
public final class GuideStore {
    /// `gate.guide` of the last snapshot with the `guide` events since applied (nil: an engine before §79).
    public private(set) var state: GuideState?
    /// `gate.reviewEndTree` of the last snapshot (a failed run counts for the B it described only).
    public private(set) var reviewEndTree: String?
    /// The last whole guide per path (`guide` events, `file_diff.guide`); one the state no longer lists with the same blob
    /// and run is dropped.
    public private(set) var details: [String: GuideFile] = [:]
    /// `guide_start` is in flight.
    public private(set) var isStarting = false
    /// The engine answered `unknown_command` (before §79).
    public private(set) var unsupported = false
    /// The user's known languages and what their files get (Settings › Review › Guide).
    public private(set) var knownLanguages: Set<String> = []
    public private(set) var knownDetail: GuideKnownDetail = .risks
    @ObservationIgnored weak var app: AppState?

    public init() {}

    func attach(_ app: AppState) {
        self.app = app
        readSettings(app.settingsDefaults)
    }

    /// The known languages and their detail as stored now.
    func readSettings(_ defaults: UserDefaults) {
        let languages = Set(AppSettings.guideKnownLanguages(defaults: defaults))
        let detail = AppSettings.guideKnownDetail(defaults: defaults)
        if languages != knownLanguages { knownLanguages = languages }
        if detail != knownDetail { knownDetail = detail }
    }

    // MARK: Reading

    /// This engine writes guides (it sends `gate.guide`).
    public var isAvailable: Bool { state != nil && !unsupported }
    /// The latest run (running, or how the last one ended).
    public var run: GuideRun? { state?.run }
    public var isRunning: Bool { state?.run?.isRunning == true }
    /// A run runs, or one is on its way — the engine decided a start (`gate.guide.starting`, §79.2) or `guide_start` is in
    /// flight: nothing says "no guide" meanwhile, and nothing starts another.
    public var isBusy: Bool { isRunning || isStarting || state?.starting == true }
    /// ≤ 3 short lines about the latest turn's change.
    public var overview: [String] { state?.overview ?? [] }
    /// Eligible files without a fresh guide.
    public var missing: [String] { state?.missing ?? [] }

    /// `language` is one the user knows.
    public func isKnown(_ language: String?) -> Bool { language.map(knownLanguages.contains) ?? false }

    /// The language of `path` when the user knows it — its guide's, else its extension's (a known language's file with "해설
    /// 안 함" has no guide to say it): the menus say so and offer "이 언어도 해설해 주세요".
    public func knownLanguage(of path: String) -> GuideLanguage? {
        guard let id = state?.head(for: path)?.language ?? GuideLanguage.of(path: path)?.id, isKnown(id) else { return nil }
        return GuideLanguage.named(id)
    }

    /// The guide of `path` as shown: nil without one, or for a file in a known language while its detail is "해설 안 함".
    public func head(for path: String) -> GuideFileHead? {
        state?.head(for: path).flatMap(shown)
    }

    /// The whole guide of `path` as shown (the known rule applied), while its blocks are here.
    public func file(for path: String) -> GuideFile? {
        guard let head = state?.head(for: path), let detail = details[path], detail.head.blob == head.blob,
              detail.head.guideId == head.guideId, let shownHead = shown(head) else { return nil }
        return GuideFile(head: shownHead, blocks: shownHead.known ? Self.knownBlocks(detail.blocks) : detail.blocks)
    }

    /// The state lists a guide of `path` whose blocks have not arrived (the diff is asked for again to bring them).
    public func needsDetail(_ path: String) -> Bool {
        guard let head = state?.head(for: path) else { return false }
        guard let detail = details[path] else { return true }
        return detail.head.blob != head.blob || detail.head.guideId != head.guideId
    }

    /// §79.7's per-file status — the same rule on both clients.
    public func status(for path: String) -> GuideFileStatus {
        guard let state, let run = state.run else { return .none }
        if run.isRunning, run.paths.contains(path) || state.queued.contains(path), state.head(for: path)?.guideId != run.guideId {
            return .writing
        }
        // A run that ended `stale` described an older B by its own account: its files are still to write, so "다시" offers it.
        if state.missing.contains(path), run.paths.contains(path), let tree = reviewEndTree, run.endTree == tree || run.error == "stale" {
            return .failed
        }
        return .none
    }

    /// The files without a guide while no run is live nor on its way (nil engine: none) — "해설 없는 파일 N개 · 모두 쓰기" above the lists. A
    /// review restored after a restart or files that came outside a turn get no automatic guide (§79.1), so they are said.
    public var unwritten: [String] { isAvailable && !isBusy ? missing : [] }

    /// `path` has no guide and nothing says why: no run is live and the latest did not fail on it — the diff header's "해설
    /// 없음 · 쓰기" (and the code browser's).
    public func isUnwritten(_ path: String) -> Bool { unwritten.contains(path) && status(for: path) == .none }

    /// §79.5 for a known language, applied by the client: summary, level and risks — no `does`, no syntax, no block without
    /// a risk; nil while its detail is "해설 안 함".
    private func shown(_ head: GuideFileHead) -> GuideFileHead? {
        guard isKnown(head.language) else { return head }
        guard knownDetail == .risks else { return nil }
        var known = head
        known.known = true
        known.syntaxCount = 0
        return known
    }

    static func knownBlocks(_ blocks: [GuideBlock]) -> [GuideBlock] {
        blocks.compactMap { block in
            guard !block.risks.isEmpty else { return nil }
            var risky = block
            risky.does = nil
            risky.syntax = []
            return risky
        }
    }

    // MARK: The engine's side

    /// A snapshot: the engine's guide is the truth again; blocks of a guide it no longer lists go.
    func apply(gate: GateInfo) {
        if state != gate.guide { state = gate.guide }
        if reviewEndTree != gate.reviewEndTree { reviewEndTree = gate.reviewEndTree }
        prune()
    }

    /// A `guide` event (or `guide_start`'s reply): the run as it is now, and a file it wrote — shown before the snapshot
    /// that lists it arrives.
    func apply(_ reply: GuideReply) {
        var next = state ?? GuideState()
        next.run = reply.run
        // A run stored running is no longer on its way. Only that: the previous run's end (superseded) comes while the
        // engine holds the next start's `starting`, and clearing it then would flash "해설 없는 파일 N개" for a frame —
        // a start that fails is cleared by the snapshot.
        if reply.run.isRunning { next.starting = false }
        if let file = reply.file {
            if details[file.path] != file { details[file.path] = file }
            if let index = next.files.firstIndex(where: { $0.path == file.path }) {
                next.files[index] = file.head
            } else {
                next.files.append(file.head)
            }
            next.missing.removeAll { $0 == file.path }
        }
        if !reply.run.isRunning { next.queued = reply.run.status == .done ? next.queued : [] }
        if state != next { state = next }
    }

    /// The shown file's `file_diff.guide` (only ever fresh).
    func remember(_ file: GuideFile?) {
        guard let file, details[file.path] != file else { return }
        details[file.path] = file
    }

    private func prune() {
        guard let files = state?.files, !files.isEmpty else {
            if !details.isEmpty { details = [:] }
            return
        }
        var listed: [String: GuideFileHead] = [:]
        for head in files where listed[head.path] == nil { listed[head.path] = head }
        let kept = details.filter { path, file in
            guard let head = listed[path] else { return false }
            return head.blob == file.head.blob && head.guideId == file.head.guideId
        }
        if kept.count != details.count { details = kept }
    }

    // MARK: Commands

    /// `guide_start` (no paths, no rewrite: the eligible files without a fresh guide; `rewrite`: every eligible file; `paths`:
    /// those files, written again). nil once it started (its run is in `state`), else why not in the user's words.
    @discardableResult
    public func start(paths: [String]? = nil, rewrite: Bool = false) async -> String? {
        guard let app else { return nil }
        guard !isStarting else { return GuideText.running }
        isStarting = true
        defer { isStarting = false }
        do {
            let reply = try await app.reply(.guideStart(paths: paths, rewrite: rewrite))
            if case let .guide(answer) = reply { apply(answer) }
            return nil
        } catch {
            if (error as? EngineClientError)?.refusalCode == "unknown_command" { unsupported = true }
            return GuideText.refusal(error)
        }
    }

    /// `guide_cancel` of the running run ("해설 멈추기"); nil when it stopped or had ended meanwhile, else why not.
    @discardableResult
    public func cancel() async -> String? {
        guard let app, let run = state?.run, run.isRunning else { return nil }
        do {
            _ = try await app.reply(.guideCancel(guideId: run.guideId))
            return nil
        } catch {
            // It ended (or a newer run replaced it) meanwhile: nothing to stop, nothing to say.
            if ["not_running", "unknown_guide"].contains((error as? EngineClientError)?.refusalCode) { return nil }
            return GuideText.refusal(error)
        }
    }
}

/// The guide's words that are not the screens' own (Core catalog).
public enum GuideText {
    /// An engine before §79.
    public static var updateReason: String { String(localized: "Update ReviewGate to write a guide", bundle: .module) }
    public static var noReview: String { String(localized: "There are no files to review", bundle: .module) }
    public static var running: String { String(localized: "The guide is being written", bundle: .module) }
    public static var allWritten: String { String(localized: "Every file has a guide", bundle: .module) }

    /// A refused `guide_start` / `guide_cancel` in the user's words.
    public static func refusal(_ error: Error) -> String {
        guard let failure = error as? EngineClientError else { return error.localizedDescription }
        switch failure.refusalCode {
        case "unknown_command": return updateReason
        case "guide_running": return running
        case "guide_nothing": return allWritten
        case "no_review": return noReview
        case "side_limit": return FlowText.refusal(code: "side_limit", detail: "") ?? failure.userMessage
        // The side queries were stopped as it started (a project closed, a chat switch; §79.2 Stopping).
        case "interrupted": return String(localized: "The project or chat changed as it started, so it stopped", bundle: .module)
        default: return failure.userMessage
        }
    }

    /// A failed run's `error` (English on the wire) in the user's words; the CLI's own line as it is.
    public static func runError(_ error: String?) -> String? {
        guard let error, !error.isEmpty else { return nil }
        switch error {
        case "interrupted": return String(localized: "It was stopped", bundle: .module)
        case "interrupted (ReviewGate was closed)": return String(localized: "ReviewGate was closed while it was writing", bundle: .module)
        case "superseded": return String(localized: "A newer change came in while it was writing", bundle: .module)
        case "no_guide": return String(localized: "The answer held no guide", bundle: .module)
        case "stale": return String(localized: "The files changed while it was writing", bundle: .module)
        case "side_limit": return FlowText.refusal(code: "side_limit", detail: "")
        default: return error
        }
    }
}

extension AppState {
    /// Why "Write the guide" (`guide_start {}`) cannot start now; nil = it can.
    public var guideStartBlocker: String? {
        if !guide.isAvailable { return GuideText.updateReason }
        if changedFiles.isEmpty || gate.reviewEndTree == nil { return GuideText.noReview }
        if guide.isBusy { return GuideText.running }
        if guide.missing.isEmpty { return GuideText.allWritten }
        return nil
    }

    /// Why a file's guide cannot be written again now ("해설 다시 쓰기", "다시"); nil = it can.
    public var guideFileBlocker: String? {
        if !guide.isAvailable { return GuideText.updateReason }
        if guide.isBusy { return GuideText.running }
        return nil
    }

    /// §79: Settings (or a quick action) changed the guide's settings — the window's guide shows by them at once, and the
    /// engine gets them with `set_settings` (live: its next run).
    public func pushGuideSettings() {
        guide.readSettings(defaults)
        guard state.seq > 0 || commandSink != nil else { return }
        var settings = EngineSettings()
        AppSettings.applyGuideSettings(to: &settings, defaults: defaults)
        fire(.setSettings(settings))
    }
}
