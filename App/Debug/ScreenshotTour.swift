#if DEBUG
import SwiftUI
import AppKit
import ReviewGateCore

/// Dev-only README screenshots (`make screenshots`, scripts/screenshots.sh). With `REVIEWGATE_SCREENSHOT_TOUR=<dir>` set and
/// `REVIEWGATE_PROJECT` opening the project, the first window sends one prompt (`REVIEWGATE_SCREENSHOT_PROMPT`, else
/// `defaultPrompt`) on `REVIEWGATE_SCREENSHOT_MODEL` (default haiku), waits for the review gate, selects the most
/// interesting file and writes PNGs of itself — the window, crops of it, the agent panel — in dark and light, then quits.
/// The window renders itself (`cacheDisplay`): no screen-recording or accessibility permission. Progress goes to
/// `<dir>/tour.log`, a failure to `<dir>/tour-failed.txt`.
/// Only a build whose bundle id ends in `.screenshots` runs it, so its settings never reach the real app's defaults.
@MainActor
enum ScreenshotTour {
    static let defaultPrompt = """
    Add discount codes to the cart: SAVE10 takes 10% off the subtotal, FREESHIP removes shipping. Keep the codes in \
    src/pricing.ts, apply them in src/cart.ts, reject unknown codes with a clear error, and add tests to \
    test/cart.test.ts. Before each edit, say in one line what it changes. Keep it small and do not run any commands.
    """

    /// A quiet run (`REVIEWGATE_SCREENSHOT_QUIET=1`: SHOTS_LAYOUT runs unless SHOTS_VISIBLE=1): the app never comes to the
    /// front or takes the focus — an accessory app, launched in the background — and its windows, sheets and panels are
    /// transparent and let clicks through, so the user working beside it sees nothing. The shots render the views
    /// (`cacheDisplay`), not the screen.
    private(set) static var quiet = false
    /// The tour's engine log (under its folder): every window it opens writes there, never to ~/Library/Logs/ReviewGate.
    private(set) static var logFile: EngineLogFile?
    private static var quietTimer: Timer?

    /// From `applicationWillFinishLaunching`, before any window shows.
    static func quietIfRequested() {
        let env = ProcessInfo.processInfo.environment
        guard env["REVIEWGATE_SCREENSHOT_TOUR"].map({ !$0.isEmpty }) == true, env["REVIEWGATE_SCREENSHOT_QUIET"] == "1",
              Bundle.main.bundleIdentifier?.hasSuffix(".screenshots") == true else { return }
        quiet = true
        NSApp.setActivationPolicy(.accessory)
        let timer = Timer(timeInterval: 0.05, repeats: true) { _ in MainActor.assumeIsolated { hideWindows() } }
        RunLoop.main.add(timer, forMode: .common)
        quietTimer = timer
        NotificationCenter.default.addObserver(forName: NSWindow.didUpdateNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { hideWindows() }
        }
    }

    private static func hideWindows() {
        for window in NSApp.windows where window.alphaValue > 0 || !window.ignoresMouseEvents { hideIfQuiet(window) }
    }

    /// A window the tour orders in itself (a panel for a popover's shot): transparent before it shows, in a quiet run.
    static func hideIfQuiet(_ window: NSWindow) {
        guard quiet else { return }
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.hasShadow = false
    }

    /// Called once, by the window `REVIEWGATE_PROJECT` opens, right before it opens the project.
    static func startIfRequested(_ entry: WorkbenchWindowEntry) {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["REVIEWGATE_SCREENSHOT_TOUR"], !dir.isEmpty else { return }
        let out = URL(fileURLWithPath: dir, isDirectory: true)
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let tour = Tour(entry: entry, out: out,
                        prompt: env["REVIEWGATE_SCREENSHOT_PROMPT"].flatMap { $0.isEmpty ? nil : $0 } ?? defaultPrompt,
                        model: env["REVIEWGATE_SCREENSHOT_MODEL"].flatMap { $0.isEmpty ? nil : $0 } ?? "haiku")
        guard Bundle.main.bundleIdentifier?.hasSuffix(".screenshots") == true else {
            tour.finish(TourError("bundle id \(Bundle.main.bundleIdentifier ?? "?") does not end in .screenshots"))
            return
        }
        // MARK: terminal-default (§57.7): the README and layout tours run in chats; `SHOTS_LAYOUT=terminal` checks the default
        // (no choice saved → a terminal chat). Only this build's own defaults domain.
        // §55.11: `SHOTS_LAYOUT=settings` runs on the same fake claude — a terminal chat, which it fakes.
        // The README demo (`SHOTS_LAYOUT=demo`) shows the default too: a terminal chat.
        if ["terminal", "settings", "demo", "flows", "editor", "reject", "tree"].contains(env["REVIEWGATE_SCREENSHOT_LAYOUT"] ?? "") {
            UserDefaults.standard.removeObject(forKey: AppSettings.Key.newChatKind)
        } else {
            AppSettings.setNewChatKind(.chat)
        }
        entry.store.pushNewChatKind()
        logFile = EngineLogFile(directory: out.appendingPathComponent("logs"))
        entry.store.fileLog = logFile   // not ~/Library/Logs/ReviewGate — nor for the windows the tour opens
        Task { await tour.run() }
    }
}

private struct TourError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

@MainActor
private final class Tour {
    let entry: WorkbenchWindowEntry
    let out: URL
    let prompt: String
    let model: String
    private var store: AppState { entry.store }
    private let activity = ProcessInfo.processInfo.beginActivity(options: .userInitiated, reason: "Screenshot tour")

    init(entry: WorkbenchWindowEntry, out: URL, prompt: String, model: String) {
        self.entry = entry
        self.out = out
        self.prompt = prompt
        self.model = model
    }

    func run() async {
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "1" {
            do { try await layoutShots(); finish(nil) } catch { finish(error) }
            return
        }
        // r1x (`SHOTS_LAYOUT=scroll`): only the transcript's scroll check, over a long made-up chat.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "scroll" {
            do { try await scrollOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=cards`: only the composer's shots, six times over the layout check's transcript.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "cards" {
            do { try await cardsOnly(); finish(nil) } catch { finish(error) }
            return
        }
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "scrolldown" {
            do { try await scrollDownChecks(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=overlap`: rows laid out over one another in a long session of rich turns (`overlap:` lines).
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "overlap" {
            do { try await overlapChecks(); finish(nil) } catch { finish(error) }
            return
        }
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "cpu" {
            do { try await cpuChecks(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=cpulong`: the same after 45 more turns came while the chat stayed open (a long session's).
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "cpulong" {
            do { try await cpuChecks(longTurns: 45); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=open`: what Open Project… / Switch Project… / Open in New Window… end in, state by state.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "open" {
            do { try await openChecks(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=composer`: only the message box's terminal checks (paste, the slash palette, the queue).
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "composer" {
            do { try await composerOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=composerbar`: the rows around the classic chat's message box, on the fake claude.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "composerbar" {
            do { try await composerBarShots(); finish(nil) } catch { finish(error) }
            return
        }
        // MARK: terminal-chat (§57): `SHOTS_LAYOUT=terminal` — the terminal chat and the shell panel on a fake claude.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "terminal" {
            do { try await terminalOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=demo`: the README demo GIF's frames, on the fake claude's demo script.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "demo" {
            do { try await demoOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=flows`: the flow sweep's journeys with real state, on the fake claude's demo script.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "flows" {
            do { try await flowsOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // MARK: file-edit (§83) `SHOTS_LAYOUT=editor`: a small edit of a project file, on the fake claude's demo script.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "editor" {
            do { try await editorOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // MARK: diagnostics (§85) `SHOTS_LAYOUT=diagnostics`: the editor's problems and the compile check, on the fake claude's demo script.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "diagnostics" {
            do { try await diagnosticsOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // MARK: file-tree (§84.5) `SHOTS_LAYOUT=tree`: the folder tree column at the laptop size, on the fake claude's demo script.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "tree" {
            do { try await treeOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=reject`: "Reject all"'s sheet and the questions after it (§31.2), on the fake claude's scripted turns.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "reject" {
            do { try await rejectOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=slash`: the terminal's slash commands typed in a classic chat (§56.5), on the fake claude.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "slash" {
            do { try await slashOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // §55.11 `SHOTS_LAYOUT=settings`: the Settings window's panes, its search and its restart banner (fake claude).
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "settings" {
            do { try await settingsOnly(); finish(nil) } catch { finish(error) }
            return
        }
        // `SHOTS_LAYOUT=blank`: only the blank-chat check in tall windows.
        if ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_LAYOUT"] == "blank" {
            do { try await blankOnly(); finish(nil) } catch { finish(error) }
            return
        }
        do {
            try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
            try place()
            if let refusal = await store.setModel(model) { throw TourError("set_model \(model): \(refusal)") }
            log("sending on \(model): \(prompt)")
            store.send(prompt)
            try await waitForReview()
            try await wait("turn summary", timeout: 60) { store in
                store.transcript.contains { if case .turnSummary = $0 { true } else { false } }
            }
            try await shoot()
            finish(nil)
        } catch {
            finish(error)
        }
    }

    // MARK: Driving the turn

    /// Until the review gate holds the turn's files. A permission card is denied (the prompt asks for edits only), a
    /// question skipped; a turn that ends without changes fails the tour.
    private func waitForReview() async throws {
        let deadline = ContinuousClock.now + .seconds(300)
        var answered = Set<String>()
        var ran = false
        while ContinuousClock.now < deadline {
            if let request = store.pendingPermission, answered.insert(request.requestId).inserted {
                log("answering \(request.toolName) request \(request.requestId)")
                if request.toolName == AskUserQuestions.toolName {
                    store.skipQuestions(requestId: request.requestId)
                } else {
                    store.respondPermission(requestId: request.requestId, allow: false,
                                            message: "No commands in this session: edit the files only.")
                }
            }
            switch store.gatePhase {
            case .running, .collecting: ran = true
            case .reviewing where !store.changedFiles.isEmpty:
                log("review: " + store.changedFiles.map { "\($0.path) +\($0.added) -\($0.deleted)" }.joined(separator: ", "))
                return
            case .idle where ran: throw TourError("the turn ended without changes")
            case .collectFailed: throw TourError("collecting the review failed: \(store.reviewCollectFailed ?? "?")")
            default: break
            }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw TourError("timed out waiting for the review")
    }

    private func wait(_ what: String, timeout seconds: Int, until done: (AppState) -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while !done(store) {
            guard ContinuousClock.now < deadline else { throw TourError("timed out waiting for \(what)") }
            try await Task.sleep(for: .milliseconds(250))
        }
        log(what)
    }

    // MARK: Shots

    /// 1440×900 pt, in front, on a Retina screen when there is one (the capture has the screen's scale), and away from the
    /// mouse pointer when the screen has room (a row under it would show its hover controls).
    private func place() throws {
        guard let window = entry.window else { throw TourError("no window") }
        let size = NSSize(width: 1440, height: 900)
        let screen = NSScreen.screens.filter { $0.visibleFrame.width >= size.width && $0.visibleFrame.height >= size.height }
            .max { $0.backingScaleFactor < $1.backingScaleFactor } ?? window.screen ?? NSScreen.main
        let v = screen?.visibleFrame ?? window.frame
        let origins = [NSPoint(x: v.midX - size.width / 2, y: v.midY - size.height / 2),
                       NSPoint(x: v.minX, y: v.maxY - size.height), NSPoint(x: v.maxX - size.width, y: v.maxY - size.height),
                       NSPoint(x: v.minX, y: v.minY), NSPoint(x: v.maxX - size.width, y: v.minY)]
        let origin = origins.first { !NSRect(origin: $0, size: size).contains(NSEvent.mouseLocation) } ?? origins[0]
        window.setFrame(NSRect(origin: origin, size: size), display: true)
        entry.focus()
    }

    /// `review`: the whole window. `why`: the diff's header, "Why it changed" and the chat's turn summary, down to the HUD.
    /// `budget`: the chat's foot — the HUD with the turn budget, the pending-review notice and the composer. `agents`: the
    /// window with the agent panel open.
    private func shoot() async throws {
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        // An occluded window renders no new rows, and an app in the background cannot activate itself (macOS 14+): above
        // the other apps' windows for the few seconds of the shots.
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        guard let file = mostInteresting(store.changedFiles) else { throw TourError("no file to show") }
        store.selectFile(path: file.path)
        try await wait("diff of \(file.path)", timeout: 30) { $0.selectedDiff != nil }
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            try await settle(window)
            let image = try render(window)
            try write(image, "review-\(appearance.rawValue)")
            logTranscript(image)
            let regions = try layout(window)
            try write(image, "why-\(appearance.rawValue)", crop: regions.why)
            try write(image, "budget-\(appearance.rawValue)", crop: regions.budget)
        }
        // The agent panel with the sidebar folded, so the chat keeps the width it had.
        UserDefaults.standard.set(true, forKey: AgentPanel.storageKey)
        let sidebar = try sidebarItem(window)
        sidebar?.isCollapsed = true
        log("sidebar folded: \(sidebar != nil)")
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            try await settle(window)
            let image = try render(window)
            try write(image, "agents-\(appearance.rawValue)")
            logTranscript(image)
        }
        UserDefaults.standard.set(false, forKey: AgentPanel.storageKey)
    }

    /// §49.2 (`SHOTS_LAYOUT=1`): no turn — the chat column in short windows with the mode offer card up, the "Run as Task"
    /// sheet, the commit sheet's "나눠서 커밋" (§53), and the transcript as the column around it changes (§45.1).
    /// `layout-<w>x<h>.png`, `run-as-task.png`, `commit-split-*.png`, `chat-*.png`.
    private func layoutShots() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        // §49.2: a laptop screen's window (1000 × 637) and the smallest window (900 × 460 + the toolbar), with and without
        // the mode offer above the composer.
        for offer in [true, false] {
            store.debugShowDefaultModeOffer(offer ? .auto : nil)
            for size in [NSSize(width: 1100, height: 752), NSSize(width: 1000, height: 637), NSSize(width: 900, height: 512)] {
                window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
                try await Task.sleep(for: .milliseconds(1200))
                log("frame \(NSStringFromRect(window.frame)), min \(NSStringFromSize(window.minSize))")
                try write(try render(window), "layout-\(offer ? "offer-" : "")\(Int(size.width))x\(Int(size.height))")
            }
        }
        store.debugShowDefaultModeOffer(nil)
        try await backgroundShots(window)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1100, height: 752)), display: true)
        entry.model.runAsTask("Do the task at https://tracker.example.com/issues/1800 — fix the cart total")
        try await Task.sleep(for: .milliseconds(1500))
        guard let sheet = window.attachedSheet, let frame = sheet.contentView?.superview else { throw TourError("no Run as Task sheet") }
        frame.layoutSubtreeIfNeeded()
        guard let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { throw TourError("no bitmap") }
        frame.cacheDisplay(in: frame.bounds, to: rep)
        try write(rep, "run-as-task")
        entry.model.showNewWorkbench = false
        try await Task.sleep(for: .milliseconds(800))
        try await prSheetShot()
        try await commitSplitShots(window)
        try await transcriptShots(window)
        try await scrollChecks(window)
        try await composerShots(window)
        try await guardsShots(window)
        try await peerShots(window)   // r2-peers
        try await sideShots(window)   // MARK: r2-skills-side (§55.4)
        try await whySkillShots()   // MARK: r2-skills-side (§31.1, M35)
        try await lifecycleShots(window)   // MARK: polish p-lifecycle (§55.8, §55.9)
        try await composerTerminalChecks(window)   // MARK: composer
    }

    /// r2-peers — messages between sessions at the laptop size, dark and light (§29, §33.2, §33.1): a message the default
    /// mode runs by itself (one line above the composer while Claude works), one no live session vouches for (the card), a
    /// SendMessage card that can be allowed for its session, two subagents' cards with the bulk answers, and the row of a
    /// turn another session's message started. `peer-<step>-<appearance>.png`; the log says "CUT" when the held message's
    /// card above the composer does not show whole (the permission cards are rows of the chat).
    private func peerShots(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        let terminal = PeerSessionInfo(address: "uds:/tmp/cc-socks/4242.sock", pid: 4242, name: "acme-b4", cwd: "/work/acme", status: .waiting,
                                       entrypoint: "cli", sessionId: "s-acme-b4")
        func held(_ id: String, sender: PeerSessionInfo?) -> PeerMessage {
            PeerMessage(id: id, from: terminal.address, fromName: "acme-b4", cause: "explicit-setting", receivedAt: "2026-11-06T06:00:00Z",
                        state: .held, sender: sender)
        }
        func shoot(_ step: String, _ appearance: Appearance) async throws {
            try await Task.sleep(for: .milliseconds(1500))
            try write(try render(window), "peer-\(step)-\(appearance.rawValue)")
        }
        func checkCards(_ step: String) {
            let cards = entry.model.debugCardsHeights   // width: the height shown, height: the height needed
            let whole = cards.height > 0 && cards.height <= cards.width + 0.5
            log("peer \(step): the cards above the composer shown at \(Int(cards.width)) of \(Int(cards.height)) pt" + (whole ? " — whole" : " — CUT"))
        }
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            store.debugShowComposerState(working: true, files: [])
            store.debugShowPeerInbox([held("tour-peer-1-\(appearance.rawValue)", sender: terminal)], mode: .auto)
            try await shoot("auto", appearance)
            store.debugShowPeerInbox([held("tour-peer-2-\(appearance.rawValue)", sender: nil)], mode: .auto)
            try await shoot("card", appearance)
            checkCards("card-\(appearance.rawValue)")
            store.debugShowPeerInbox([], mode: .auto)
            var send = PermissionRequest(requestId: "tour-send-\(appearance.rawValue)", toolName: "SendMessage", input: .object([
                "to": .string(terminal.address), "summary": .string("#42 done"),
                "message": .string("The cart total is fixed and the tests pass. Take the review from here."),
            ]))
            send.toSession = terminal
            store.debugHandle([.permissionRequest(send)])
            try await shoot("send", appearance)
            store.respondPermission(requestId: send.requestId, allow: false)   // the engine says it is not its: the card leaves
            let executor = PermissionAgent(agentId: "tour-a", agentToolUseId: "tour-ag-a", subagentType: "executor", description: "compile")
            let tester = PermissionAgent(agentId: "tour-b", agentToolUseId: "tour-ag-b", subagentType: "test-engineer", description: "test")
            let first = PermissionRequest(requestId: "tour-bulk-1-\(appearance.rawValue)", toolName: "Bash",
                                          input: .object(["command": .string("./gradlew :acme-api:compileJava")]), file: nil, toolUseId: "tour-b1",
                                          agent: executor)
            let second = PermissionRequest(requestId: "tour-bulk-2-\(appearance.rawValue)", toolName: "Bash",
                                           input: .object(["command": .string("./gradlew test")]), file: nil, toolUseId: "tour-b2", agent: tester)
            store.debugHandle([.permissionRequest(first), .permissionRequest(second)])
            try await shoot("bulk", appearance)
            store.respondPermission(requestId: first.requestId, allow: false)
            store.respondPermission(requestId: second.requestId, allow: false)
            store.debugShowComposerState(working: false, files: [])
            store.debugHandle([.peerMessage(PeerMessage(id: "tour-peer-row-\(appearance.rawValue)", from: terminal.address, fromName: "acme-b4",
                                                        verifiedPeerPid: 4242, cause: "explicit-setting", receivedAt: "2026-11-06T06:00:00Z",
                                                        state: .delivered, body: "#42 리뷰 끝났어 — 장바구니 합계 수정은 그대로 두고 테스트만 하나 더 붙여줘",
                                                        turn: 3, sender: terminal))])
            try await shoot("row", appearance)
        }
        store.debugShowPeerInbox([], mode: .auto)
        store.debugShowGate(.idle)
        AppSettings.setAppearance(.dark)
    }

    /// MARK: r2-skills-side — §31.1 (M35): "Why it changed" of a file a slash command's !`command` line wrote: the command
    /// named ("/acme-verify", its lines ran while it loaded) — not a call missing from the chat — dark and light, 560 pt
    /// wide as in the diff pane. `why-skill-<appearance>.png`, and a `why-skill:` line in tour.log.
    private func whySkillShots() async throws {
        let json = #"{"path":"gen/version.txt","oldPath":null,"status":"M","added":1,"deleted":1,"isBinary":false,"tools":["Skill"],"toolUseIds":["skill:acme-verify"],"state":"pending","noteCount":0,"origin":"skill","risks":["bash"]}"#
        let file = try JSONDecoder().decode(ChangedFile.self, from: Data(json.utf8))
        log("why-skill: origin \(file.origin?.rawValue ?? "nil"), cause \(ReviewLeftovers.fileCause(file, index: store.transcriptIndex))")
        // A window of a fixed size: sized to the section's preferred size, its flexible width and scroll height kept asking
        // for another constraints pass until AppKit gave up (an exception, the tour ended there).
        let size = NSSize(width: 560, height: 120)
        for appearance in [Appearance.dark, .light] {
            let view = WhyChangedSection(file: file)
                .frame(width: size.width, height: size.height, alignment: .top)
                .environment(store).environment(store.pr).environment(entry.model)
            let panel = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled], backing: .buffered, defer: false)
            panel.isReleasedWhenClosed = false
            panel.contentView = NSHostingView(rootView: view)
            panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
            ScreenshotTour.hideIfQuiet(panel)
            panel.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(900))
            try write(try render(panel), "why-skill-\(appearance.rawValue)")
            panel.orderOut(nil)
        }
    }

    /// MARK: r2-skills-side — §55.4: the side panel at the laptop size, dark and light: the list (an answer, a failed
    /// question), a thread whose answer tried to run a skill ([메인 대화로 보내기]) with its tool calls, and a question that is
    /// a slash command (the engine refuses it `side_command`). `side-<step>-<appearance>.png`.
    private func sideShots(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        let main = store.currentSessionId ?? "tour-chat"
        store.debugHandle([.sideThreads(id: "tour", mainSessionId: main, threads: try Self.sideThreads(main: main))])
        store.side.present()
        store.side.showList()
        func shoot(_ step: String) async throws {
            for appearance in [Appearance.dark, .light] {
                AppSettings.setAppearance(appearance)
                try await Task.sleep(for: .milliseconds(900))
                try write(try render(window), "side-\(step)-\(appearance.rawValue)")
                try await sidePanelShot("side-panel-\(step)-\(appearance.rawValue)", appearance: appearance)
            }
        }
        try await Task.sleep(for: .milliseconds(1200))
        // present() opens the panel from the window's observer; after the composer steps' tab round trip it may not have
        // (the inspector stays shut, the sidebar beside the chat) — open it through the menu's own toggle then.
        if !UserDefaults.standard.bool(forKey: SidePanel.storageKey) {
            log("side: the panel did not open on present() — toggling it")
            entry.model.toggleSidePanelTick += 1
            try await Task.sleep(for: .milliseconds(1200))
        }
        log("side: panel open \(UserDefaults.standard.bool(forKey: SidePanel.storageKey)), window \(NSStringFromRect(window.frame))")
        try await shoot("list")
        store.side.select("tour-skill")
        try await shoot("skill")
        store.side.compose(anchor: nil)
        let asked = await store.side.ask("/compact")
        log("side: /compact asked \(asked), notice \(store.side.errors[""] ?? "none"), send-to-main \(store.side.mainOnlyRequest("") != nil)")
        try await shoot("command")
        store.side.showList()
        AppSettings.setAppearance(.dark)
    }

    /// The side panel alone at its ideal width (340 pt) and the laptop window's height — what it shows whether or not the
    /// window's inspector came up for the shot beside it (it stayed shut in some runs after the composer steps).
    private func sidePanelShot(_ name: String, appearance: Appearance) async throws {
        let size = NSSize(width: 340, height: 600)
        let view = SidePanelView()
            .frame(width: size.width, height: size.height)
            .environment(store).environment(store.pr).environment(entry.model)
        let panel = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.contentView = NSHostingView(rootView: view)
        panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
        ScreenshotTour.hideIfQuiet(panel)
        panel.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(700))
        try write(try render(panel), name)
        panel.orderOut(nil)
    }

    private static func sideThreads(main: String) throws -> [SideThread] {
        let skill = #"{"id":"tour-skill","mainSessionId":"\#(main)","anchor":null,"createdAt":"2026-11-06T05:00:00.000Z","updatedAt":"2026-11-06T05:01:00.000Z","title":"PR 12 리뷰 답변해 줘","messages":[{"role":"user","text":"PR 12 리뷰 답변해 줘","at":"2026-11-06T05:00:00.000Z"},{"role":"assistant","text":"리뷰 답변은 스킬이라 side question에서는 실행하지 못해요. 메인 대화로 보내면 그대로 실행돼요. 지금 PR에는 src/cart.ts의 합계 계산과 src/pricing.ts의 세금 규칙에 대한 지적이 두 개 있어요.","at":"2026-11-06T05:01:00.000Z","costUSD":0.0134,"durationMs":8200,"toolCalls":[{"id":"r1","name":"Read","input":{"file_path":"src/cart.ts"},"isError":false,"preview":"export function total"},{"id":"b1","name":"Bash","input":{"command":"gh pr view 12 --comments"},"isError":false,"preview":"2 comments"},{"id":"k1","name":"Skill","input":{"skill":"acme-tools:review-reply"},"isError":true,"preview":"ReviewGate: this is a side question","denied":true}]}],"status":"idle","error":null,"sessionId":"tour-side-1","fork":{"mode":"fork_full","fromSessionId":"\#(main)","at":null,"atTurn":1},"costUSD":0.0134}"#
        let answered = #"{"id":"tour-why","mainSessionId":"\#(main)","anchor":{"path":"src/cart.ts","line":12,"side":"new"},"createdAt":"2026-11-06T04:40:00.000Z","updatedAt":"2026-11-06T04:41:00.000Z","title":"왜 이 줄을 이렇게 바꿨어?","messages":[{"role":"user","text":"왜 이 줄을 이렇게 바꿨어?","at":"2026-11-06T04:40:00.000Z"},{"role":"assistant","text":"할인을 두 번 적용하던 버그를 막으려고 합계 전에 한 번만 적용하게 바꿨어요.","at":"2026-11-06T04:41:00.000Z","costUSD":0.004}],"status":"idle","error":null,"sessionId":"tour-side-2","fork":{"mode":"fork_full","fromSessionId":"\#(main)","at":null,"atTurn":1},"costUSD":0.004}"#
        let failed = #"{"id":"tour-fail","mainSessionId":"\#(main)","anchor":{"path":"src/pricing.ts"},"createdAt":"2026-11-06T04:30:00.000Z","updatedAt":"2026-11-06T04:31:00.000Z","title":"세금 규칙이 바뀐 이유는?","messages":[{"role":"user","text":"세금 규칙이 바뀐 이유는?","at":"2026-11-06T04:30:00.000Z"}],"status":"error","error":"the side session ended without an answer","sessionId":null,"fork":null,"costUSD":0}"#
        return try [skill, answered, failed].map { try NDJSON.decode(SideThread.self, from: $0) }
    }

    /// polish p-lifecycle — Help › Keyboard Shortcuts with its search (`shortcuts-<query>-<appearance>.png`), and the update
    /// banner on the laptop-size window while it downloads and while its restart waits for a window
    /// (`update-<phase>-<appearance>.png`, a made-up release).
    private func lifecycleShots(_ window: NSWindow) async throws {
        for (query, dark) in [("", true), ("", false), ("reject", true), ("zzz-nothing", false)] {
            let view = NSHostingView(rootView: ShortcutsView(query: query))
            let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 680, height: 720), styleMask: [.titled], backing: .buffered, defer: false)
            panel.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            panel.contentView = view
            panel.setFrameOrigin(NSPoint(x: window.frame.minX, y: window.frame.minY))
            ScreenshotTour.hideIfQuiet(panel)
            panel.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(800))
            try write(try render(panel), "shortcuts-\(query.isEmpty ? "all" : query)-\(dark ? "dark" : "light")")
            panel.orderOut(nil)
        }
        let updater = AppUpdateController.shared
        defer { updater.debugShow(nil, release: nil) }
        guard let version = SemanticVersion("9.9.9") else { throw TourError("no version") }
        let release = AppRelease(tag: "v9.9.9", version: version,
                                 assets: [.init(name: "ReviewGate-9.9.9.dmg", size: 48_000_000), .init(name: "ReviewGate-9.9.9.dmg.sha256", size: 64)])
        let waiting = UpdateWait.Decision(blockers: [UpdateWait.Blocker(index: 0, name: "acme-shop", reason: .working)], stale: ["acme-web"])
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            updater.debugShow(.step(.downloading), release: release, received: 12_400_000)
            try await Task.sleep(for: .milliseconds(1000))
            try write(try render(window), "update-downloading-\(appearance.rawValue)")
            updater.debugShow(.waitingForClaude(waiting), release: release)
            try await Task.sleep(for: .milliseconds(1000))
            try write(try render(window), "update-waiting-\(appearance.rawValue)")
        }
        AppSettings.setAppearance(.dark)
    }

    /// r1-composer — the composer at the laptop size, dark and light (§49.2, §50, §38.1): Send in the window with files
    /// pending beside the diff (a review, and a turn that runs on beside it: Stop and 바로 보내기), Claude's question whole
    /// above the composer, and a message typed before a look at the PRs tab still there after it.
    /// `composer-<step>-<appearance>.png`; the log says "OUT OF THE WINDOW", "CUT" or "LOST" when one is not.
    private func composerShots(_ window: NSWindow, round: Int = 0) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        setComposerText("", in: window)   // what the transcript shots typed
        let files = [ChangedFile(path: "src/pricing.ts", oldPath: nil, status: .modified, added: 14, deleted: 2, isBinary: false),
                     ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        func shoot(_ step: String, _ appearance: Appearance) async throws {
            try await Task.sleep(for: .milliseconds(1500))
            let image = try render(window)
            try write(image, "composer-\(step)-\(appearance.rawValue)")
            logTranscript(image)
        }
        func checkSend(_ step: String) {
            let send = entry.model.debugSendFrame
            let room = window.contentView?.bounds.size ?? .zero
            let inside = send.width > 0 && send.minX >= -0.5 && send.minY >= -0.5 && send.maxX <= room.width + 0.5 && send.maxY <= room.height + 0.5
            log("composer \(step): send button \(NSStringFromRect(send)) in \(NSStringFromSize(room))" + (inside ? " — in the window" : " — OUT OF THE WINDOW"))
        }
        func checkCards(_ step: String) {
            let cards = entry.model.debugCardsHeights   // width: the height shown, height: the height needed
            let whole = cards.height > 0 && cards.height <= cards.width + 0.5
            log("composer \(step): the cards above the composer shown at \(Int(cards.width)) of \(Int(cards.height)) pt" + (whole ? " — whole" : " — CUT"))
        }
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            // A review began: files pending, the diff pane open beside the chat.
            store.debugShowComposerState(working: false, files: files)
            try await shoot("review", appearance)
            checkSend("review-\(appearance.rawValue)")
            // Claude works on beside the pending files: Stop and 바로 보내기.
            store.debugShowComposerState(working: true, files: files)
            try await shoot("working", appearance)
            checkSend("working-\(appearance.rawValue)")
            // Claude asks: the card above the composer, the message box answers it.
            let question = Self.question(id: "tour-question-\(appearance.rawValue)-\(round)")
            store.debugHandle([.permissionRequest(question)])
            try await shoot("question", appearance)
            checkSend("question-\(appearance.rawValue)")
            checkCards("question-\(appearance.rawValue)")
            store.skipQuestions(requestId: question.requestId)   // the engine says it is not its: the card leaves
            // r2-review-flow M27: a permission card while the review stands — whole above the composer (its Allow button in
            // sight), one line in the transcript.
            let card = Self.permission(id: "tour-permission-\(appearance.rawValue)-\(round)")
            store.debugHandle([.permissionRequest(card)])
            try await shoot("permission", appearance)
            checkSend("permission-\(appearance.rawValue)")
            checkCards("permission-\(appearance.rawValue)")
            store.respondPermission(requestId: card.requestId, allow: false, message: "tour")   // the card leaves: a decided line
            // r2-chats-cards M24 / M25 (§33.10): a permission card waits and a message is typed — 이 지시로 거부, the deny menu.
            let typedCard = PermissionRequest(requestId: "tour-card-\(appearance.rawValue)-\(round)", toolName: "Bash",
                                         input: .object(["command": .string("npm run e2e -- --grep cart")]))
            store.debugHandle([.permissionRequest(typedCard)])
            setComposerText("Run only the unit tests instead", in: window)
            try await shoot("card-text", appearance)
            checkSend("card-text-\(appearance.rawValue)")
            setComposerText("", in: window)
            store.denyPermission(requestId: typedCard.requestId)   // the engine says it is not its: the card leaves
            // A message typed, a look at the PRs tab, back to the chat.
            let draft = "Rename SAVE10 to WELCOME10 (typed, not sent, \(appearance.rawValue))"
            setComposerText(draft, in: window)
            entry.model.tab = .prs
            try await Task.sleep(for: .milliseconds(1500))
            entry.model.tab = .changes
            try await shoot("back-from-prs", appearance)
            let back = composerView(window)?.string
            log("composer after the PRs tab (\(appearance.rawValue)): draft " + (back == draft ? "kept" : "LOST (now \"\(back ?? "no composer")\")"))
            setComposerText("", in: window)
        }
        store.debugShowGate(.idle)
        AppSettings.setAppearance(.dark)
    }

    /// Types `text` into the composer as a user would (it replaces what is there).
    private func setComposerText(_ text: String, in window: NSWindow) {
        guard let box = composerView(window) else { return log("composer: no message box") }
        window.makeFirstResponder(box)
        box.insertText(text, replacementRange: NSRange(location: 0, length: (box.string as NSString).length))
    }

    /// r2-review-flow M27: a Bash call that asks first (a commit the demo's turn would make).
    private static func permission(id: String) -> PermissionRequest {
        PermissionRequest(requestId: id, toolName: "Bash", input: .object([
            "command": .string("git commit -m \"Rename SAVE10 to WELCOME10\" -- src/pricing.ts src/cart.ts"),
            "description": .string("Commit the discount rename"),
        ]))
    }

    /// Claude's AskUserQuestion about the demo project: one question, three options.
    private static func question(id: String) -> PermissionRequest {
        func option(_ label: String, _ description: String) -> JSONValue { .object(["label": .string(label), "description": .string(description)]) }
        return PermissionRequest(requestId: id, toolName: AskUserQuestions.toolName, input: .object([
            "questions": .array([.object([
                "question": .string("Where should the discount codes live?"),
                "header": .string("Codes"),
                "options": .array([option("src/pricing.ts", "Next to the shipping and tax rules"),
                                   option("A new src/discounts.ts", "Their own module, imported by the cart"),
                                   option("A JSON file", "Edited without a release; read at start")]),
                "multiSelect": .bool(false),
            ])]),
        ]))
    }

    /// r2-guards — what the guards lane shows, at the laptop size in dark and light (§33.4, §33.9, §39.4): the row of an
    /// EnterWorktree the chat did not follow (a worktree of the demo project, so it offers "이 채팅을 거기로 옮기기"), the
    /// claude_config card that names the settings taking effect before the review, and Settings › Permissions' isolation
    /// switch at the Settings window's width. `guards-<step>-<appearance>.png`; the log says "CUT" for a card above the
    /// composer not shown whole (a card drawn in the transcript is said to be there).
    private func guardsShots(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        setComposerText("", in: window)
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        let worktree = (root as NSString).appendingPathComponent(".claude/worktrees/acme-42")
        let git = Process()
        git.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        git.arguments = ["-C", root, "worktree", "add", "-q", "-b", "worktree-acme-42", worktree]
        do { try git.run(); git.waitUntilExit() } catch { log("guards: git worktree add failed: \(error)") }
        // At most 10 s: an engine whose CLI stopped answering (seen after the Mac slept) never settles, and the rest of
        // the check need not wait for it.
        var refreshed = false
        Task { @MainActor in await store.refreshWorkbenches(); refreshed = true }
        let refreshDeadline = ContinuousClock.now + .seconds(10)
        while !refreshed, ContinuousClock.now < refreshDeadline { try await Task.sleep(for: .milliseconds(100)) }
        log("guards: \(worktree) is a workbench: \(store.isWorkbenchPath(worktree) ? "yes" : "NO")" + (refreshed ? "" : " (the workbench list did not come in 10 s)"))
        var entered = EngineErrorDetail(code: "worktree_outside_review")
        entered.toolName = "EnterWorktree"
        entered.path = worktree
        entered.branch = "worktree-acme-42"
        store.debugHandle([.error(message: "EnterWorktree worked outside this window's review (\(worktree)): …", fatal: false, scope: .session, detail: entered)])
        for appearance in [Appearance.dark, .light] {   // before any card: an answered card's notice would cover the row
            AppSettings.setAppearance(appearance)
            try await Task.sleep(for: .milliseconds(1500))
            try write(try render(window), "guards-worktree-row-\(appearance.rawValue)")
        }
        let settings = (root as NSString).appendingPathComponent(".claude/settings.json")
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            let card = PermissionRequest(
                requestId: "tour-config-\(appearance.rawValue)", toolName: "Edit",
                input: .object(["file_path": .string(settings), "old_string": .string("\"hooks\": {}"),
                                "new_string": .string("\"hooks\": { \"PostToolUse\": [{ \"matcher\": \"Edit\", \"hooks\": [{ \"type\": \"command\", \"command\": \"npm run lint\" }] }] }")]),
                file: settings, toolUseId: "toolu_tour_config_\(appearance.rawValue)",
                reason: PermissionReason(code: .claudeConfig, message: "Changes Claude Code's own settings (.claude/settings.json: hooks, env.NODE_OPTIONS) — …",
                                         path: ".claude/settings.json", keys: ["hooks", "env.NODE_OPTIONS"]))
            store.debugHandle([.permissionRequest(card)])
            try await Task.sleep(for: .milliseconds(1500))
            try write(try render(window), "guards-config-card-\(appearance.rawValue)")
            let cards = entry.model.debugCardsHeights   // width: the height shown, height: the height needed; none: in the transcript
            log("guards config-card-\(appearance.rawValue): " + (cards.height == 0 ? "the card is in the transcript"
                : "the cards above the composer shown at \(Int(cards.width)) of \(Int(cards.height)) pt" + (cards.height <= cards.width + 0.5 ? " — whole" : " — CUT")))
            store.respondPermission(requestId: card.requestId, allow: false, message: "tour")   // the engine says it is not its: the card leaves
            let rows = NSHostingView(rootView: Form { Section("Permissions") { PermissionSettingsRows() } }
                .formStyle(.grouped).frame(width: 560, height: 430).environment(store))
            let panel = NSWindow(contentRect: NSRect(origin: .zero, size: NSSize(width: 560, height: 430)), styleMask: [.titled], backing: .buffered, defer: false)
            panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
            panel.contentView = rows
            panel.setFrameOrigin(NSPoint(x: window.frame.minX, y: window.frame.minY))
            ScreenshotTour.hideIfQuiet(panel)
            panel.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(1000))
            try write(try render(panel), "guards-settings-\(appearance.rawValue)")
            panel.orderOut(nil)
        }
        AppSettings.setAppearance(.dark)
    }

    /// The transcript at the laptop size, through what changes the chat column around it: a long chat, a turn streamed in,
    /// the permission mode cycled as ⇧⇥ does, the diff pane opened (⌘⇧D) and the mode cycled beside it, turns that end into a
    /// review and reviews that end. `chat-<n>-<step>.png`, taken as they come (no width nudge); the log has the transcript's
    /// scroll position and how much of it is drawn, and whether the message typed before the diff pane first opened is still
    /// in the same, focused composer ("LOST" / "NO" when not).
    private func transcriptShots(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        var shot = 0
        func capture(_ step: String) async throws {
            try await Task.sleep(for: .milliseconds(1200))
            shot += 1
            let image = try render(window)
            try write(image, "chat-\(shot)-\(step)")
            logTranscript(image)
        }
        func cycleModes(_ times: Int, _ prefix: String) async throws {
            for _ in 0..<times {
                store.cyclePermissionMode()   // ⇧⇥ in the message box
                try await capture("\(prefix)mode-\(store.permissionMode.rawValue)")
            }
        }
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        store.debugHandle((1...20).flatMap { Self.turnEvents($0, root: root) })   // a long chat
        try await capture("long-chat")
        store.debugShowGate(.running)
        try await stream(Self.turnEvents(21, root: root))
        store.debugShowGate(.idle)
        try await capture("streamed")
        try await cycleModes(4, "")
        // A message being typed, in the focused composer: it, the composer and its focus survive the diff pane and reviews.
        let draft = "Keep the receipt lines aligned when a discount applies (typed, not sent)"
        let typedIn = composerView(window)
        if let typedIn {
            window.makeFirstResponder(typedIn)
            typedIn.insertText(draft, replacementRange: NSRange(location: 0, length: (typedIn.string as NSString).length))
        }
        func checkDraft(_ step: String) {
            let now = composerView(window)
            let kept = now?.string == draft
            log("composer after \(step): draft " + (kept ? "kept" : "LOST (now \"\(now?.string ?? "no composer")\")")
                + ", same view " + (now != nil && now === typedIn ? "yes" : "NO")
                + ", focused " + (now.map { window.firstResponder === $0 } == true ? "yes" : "no"))
        }
        for round in 1...5 {
            entry.model.toggleDiffTick += 1   // ⌘⇧D
            try await capture("diff-open-\(round)")
            checkDraft("diff-open-\(round)")
            try await cycleModes(4, "diff-")
            entry.model.toggleDiffTick += 1
            try await capture("diff-closed-\(round)")
            checkDraft("diff-closed-\(round)")
        }
        // Turns that end into a review (running, rows streamed in, collecting, the summary and the files), and the review
        // ending (the files accepted).
        let files = [ChangedFile(path: "src/pricing.ts", oldPath: nil, status: .modified, added: 14, deleted: 2, isBinary: false),
                     ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        for turn in 22...24 {
            store.debugShowGate(.running)
            try await stream(Self.turnEvents(turn, root: root))
            store.debugShowGate(.collecting)
            try await Task.sleep(for: .milliseconds(300))
            store.debugHandle([.turnSummary(TurnSummary(turn: turn, files: files.map { TurnSummary.File(path: $0.path, adds: $0.added, dels: $0.deleted) }))])
            store.debugShowGate(.reviewing, files: files)
            try await capture("review-\(turn)")
            checkDraft("review-\(turn)")
            store.debugShowGate(.idle)
            try await capture("reviewed-\(turn)")
            checkDraft("reviewed-\(turn)")
        }
    }

    /// `SHOTS_LAYOUT=scroll`: a long made-up chat, then `scrollChecks` — dark, at the laptop size.
    private func scrollOnly() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        store.debugHandle((1...20).flatMap { Self.turnEvents($0, root: root) })
        try await Task.sleep(for: .milliseconds(1500))
        try await scrollChecks(window)
    }

    /// r1x — §45.1: does the transcript hold still while rows change? Three subagents work (their groups open, above the
    /// bottom); their calls come in and finish, a notice repeats in place (×N), one agent ends (its group folds). Following,
    /// the view must stay at the bottom and never move up ("JUMP" in the log); scrolled up, the rows shown must stay where
    /// they are when the rows above them change ("SHIFT"). `scroll: …` lines in tour.log, `chat-scroll-*.png`.
    private func scrollChecks(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        guard let chat = (try? scrollViews(window))?.max(by: { $0.convert($0.bounds, to: nil).maxX < $1.convert($1.bounds, to: nil).maxX }) else {
            return log("scroll: no chat scroll view")
        }
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        let state = entry.model.chatTranscript
        func geometry() -> (y: CGFloat, height: CGFloat, visible: CGFloat) {
            (chat.contentView.bounds.origin.y, chat.documentView?.frame.height ?? 0, chat.contentView.bounds.height)
        }
        /// Samples the clip view every few ms while `body` runs: how often it moved up, and how far it was from the bottom.
        func sampled(_ what: String, _ body: () async throws -> Void) async rethrows -> [(y: CGFloat, height: CGFloat, visible: CGFloat)] {
            var samples: [(y: CGFloat, height: CGFloat, visible: CGFloat)] = []
            let sampler = Task { @MainActor in
                while !Task.isCancelled {
                    samples.append(geometry())
                    try? await Task.sleep(for: .milliseconds(4))
                }
            }
            try await body()
            try? await Task.sleep(for: .milliseconds(600))
            sampler.cancel()
            samples.append(geometry())
            return samples
        }
        let agents = ["toolu_agent_1", "toolu_agent_2", "toolu_agent_3"]
        func agentCall(_ id: String, _ n: Int) -> EngineEvent {
            .toolUse(id: id, name: "Agent", input: .object(["subagent_type": .string(n == 1 ? "code-reviewer" : n == 2 ? "security-reviewer" : "test-engineer"),
                                                            "description": .string("PR #\(40 + n) 다시 검토"), "run_in_background": .bool(true)]), file: nil)
        }
        func child(_ agent: String, _ i: Int) -> [EngineEvent] {
            let id = "\(agent)_call_\(i)"
            let file = "\(root)/src/\(i % 2 == 0 ? "cart" : "pricing").ts"
            return [.toolUse(id: id, name: i % 3 == 2 ? "Bash" : "Read",
                             input: i % 3 == 2 ? .object(["command": .string("git diff --stat origin/main")]) : .object(["file_path": .string(file)]),
                             file: i % 3 == 2 ? nil : file, info: ToolUseInfo(parentToolUseId: agent)),
                    .toolResult(toolUseId: id, isError: false, preview: "\(i) lines", info: ToolResultInfo(parentToolUseId: agent))]
        }
        let repeated: EngineEvent = .error(message: "Context left until auto-compact: 9%", fatal: false, scope: .session,
                                           detail: EngineErrorDetail(code: "cli_warning"))
        // Three subagents start; the turn runs (their groups are open while they work).
        store.debugShowGate(.running)
        store.debugHandle([.userMessage(text: "PR 다시 검토해줘 — 리뷰어 셋으로", turn: 30)] + agents.enumerated().map { agentCall($1, $0 + 1) })
        state.follow = true
        try await Task.sleep(for: .milliseconds(1500))
        // 1) Following: calls come in and finish inside the groups (above the bottom); the notice repeats in place.
        let following = try await sampled("following") {
            for i in 0..<10 {
                for agent in agents.prefix(2) {
                    for event in child(agent, i) {
                        store.debugHandle([event])
                        try await Task.sleep(for: .milliseconds(60))
                    }
                }
                if i % 3 == 0 { store.debugHandle([repeated]) }
            }
        }
        report("following", following, following: true)
        try write(try render(window), "chat-scroll-following")
        // 2) Scrolled up a little (a user reading the third agent's group): the first two groups, above, keep growing. The
        // wheel as a user turns it (SwiftUI sees a scroll of the user's, not a jump of the clip view).
        state.follow = false
        if let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 260, wheel2: 0, wheel3: 0),
           let event = NSEvent(cgEvent: wheel) {
            chat.scrollWheel(with: event)
        }
        try await Task.sleep(for: .milliseconds(900))
        state.follow = false
        let scrolledUp = try await sampled("scrolled up") {
            for i in 10..<16 {
                for event in child(agents[0], i) {
                    store.debugHandle([event])
                    try await Task.sleep(for: .milliseconds(60))
                }
            }
            store.debugHandle([repeated])
        }
        report("scrolled up, rows above grow", scrolledUp, following: false)
        // 3) Still scrolled up: the first agent ends — its report comes and its group folds.
        let ended = try await sampled("agent ends") {
            store.debugHandle([.toolResult(toolUseId: agents[0], isError: false, preview: "리뷰 3건: 할인 코드 순서, 세금 반올림, 테스트 누락",
                                           info: { var i = ToolResultInfo(); i.agentEnded = true; return i }())])
        }
        report("scrolled up, a group above folds", ended, following: false)
        // 4) Still scrolled up: two turns' rows come below — the newest rows are made at once (§45.1), and what is shown must
        // not move when some of them would cross into the lazy stack.
        let first = geometry()
        store.debugHandle(Self.turnEvents(31, root: root) + Self.turnEvents(32, root: root))
        try await Task.sleep(for: .milliseconds(800))
        let last = geometry()
        let moved = last.y - first.y
        log("scroll scrolled up, newer rows below: content +\(Int(last.height - first.height)) pt, offset \(moved >= 0 ? "+" : "")\(Int(moved)) pt — "
            + (abs(moved) > 4 ? "SHIFT \(Int(moved)) pt" : "the rows shown stayed"))
        try write(try render(window), "chat-scroll-scrolled-up")
        state.follow = true
        store.debugShowGate(.idle)
        try await Task.sleep(for: .milliseconds(800))
    }

    /// `SHOTS_LAYOUT=cards`: the transcript as the layout check leaves it (a long chat, the scroll check's agents), then the
    /// composer's shots — a review, Claude at work, Claude's question and a permission card above the composer, dark and
    /// light — six times over; the `chat:` lines say BLANK when a card left the transcript showing none of its rows.
    private func cardsOnly() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        store.debugHandle((1...24).flatMap { Self.turnEvents($0, root: root) })
        try await Task.sleep(for: .milliseconds(1500))
        try await scrollChecks(window)
        for round in 1...6 {
            log("cards round \(round)")
            try await composerShots(window, round: round)   // new request ids: an answered one is not asked again
        }
        // Three permission cards at once beside the diff, Claude at work: the transcript keeps its least room (80 pt).
        let files = [ChangedFile(path: "src/pricing.ts", oldPath: nil, status: .modified, added: 14, deleted: 2, isBinary: false)]
        for round in 1...4 {
            store.debugShowComposerState(working: true, files: files)
            try await Task.sleep(for: .milliseconds(1200))
            let cards = (1...3).map { Self.permission(id: "tour-stacked-\(round)-\($0)") }
            store.debugHandle(cards.map { .permissionRequest($0) })
            try await Task.sleep(for: .milliseconds(1500))
            let image = try render(window)
            try write(image, "cards-stacked-\(round)")
            logTranscript(image)
            for card in cards { store.respondPermission(requestId: card.requestId, allow: false, message: "tour") }
            try await Task.sleep(for: .milliseconds(800))
        }
        store.debugShowGate(.idle)
    }

    /// `SHOTS_LAYOUT=blank`: a long made-up chat, then `blankChecks` — dark.
    // MARK: composer — the message box against the terminal's input

    /// `SHOTS_LAYOUT=composer`: only `composerTerminalChecks`.
    private func composerOnly() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        try await composerTerminalChecks(window)
        try await diffHeaderChecks(window)
    }

    /// `SHOTS_LAYOUT=composerbar` (on the fake claude: a session that starts and never runs a turn): the rows around the
    /// classic chat's message box at the laptop's 1000 × 637, dark — a fresh chat (nothing to count yet), the box focused,
    /// text typed, Claude at work after a few turns, a review pending, the mode offer, and decided permission cards and a
    /// question in the transcript. `composerbar-<step>.png`; `composerbar <step>:` lines give the transcript's height.
    private func composerBarShots() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        let files = [ChangedFile(path: "src/pricing.ts", oldPath: nil, status: .modified, added: 14, deleted: 2, isBinary: false),
                     ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        func shoot(_ step: String) async throws {
            try await Task.sleep(for: .milliseconds(1500))
            let image = try render(window)
            try write(image, "composerbar-\(step)")
            let room = (try? views(NSScrollView.self, in: window, minSize: 0))?
                .filter { $0.documentView?.accessibilityIdentifier() != "Composer" && $0.frame.width > 300 }
                .map(\.frame.height).max() ?? 0
            // A part taller than the window (a long line under the branch did it, §68.7) lays the whole window out taller.
            let height = window.contentView?.bounds.height ?? 0
            log("composerbar \(step): the tallest scroll view (the transcript) \(Int(room)) pt of \(Int(height))"
                + (room > height ? " — TALLER (the window's content is laid out taller than the window)" : ""))
        }
        window.makeFirstResponder(nil)
        try await shoot("idle")
        if let box = composerView(window) { window.makeFirstResponder(box) }
        try await shoot("focused")
        setComposerText("Rename SAVE10 to WELCOME10 and keep the tests green", in: window)
        try await shoot("typed")
        setComposerText("", in: window)
        window.makeFirstResponder(nil)
        // A few turns in, Claude at work.
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        store.debugHandle((1...2).flatMap { Self.turnEvents($0, root: root) })
        store.debugShowHUDNumbers(contextTokens: 48_200, contextWindow: 200_000, costUSD: 0.42, turns: 2, lastTurnMs: 41_000)
        store.debugShowComposerState(working: true, files: [])
        store.debugShowHUD(turnStartedAt: Date().addingTimeInterval(-12), agents: [])
        try await shoot("working")
        // The turn ended into a review: the pending notice above the box.
        store.debugShowHUD(turnStartedAt: nil, agents: [])
        store.debugShowComposerState(working: false, files: files)
        try await shoot("review")
        // MARK: accept-continue-ui (§58.1): one file accepted — it folds into "Accepted · not committed (1)" below the other.
        store.debugShowComposerState(working: false, files: [files[0], ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified,
                                                                                   added: 9, deleted: 3, isBinary: false, state: .accepted)])
        try await shoot("review-accepted")
        // MARK: continue-states (§58.1): the Changes header's primary in each state — accept all (the "review" shot), the
        // rest once one is decided, Continue once every file is, and Request changes while a note waits.
        let accepted = ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false, state: .accepted)
        func primaryLog(_ step: String) {
            log("composerbar \(step): primary " + (store.continuePrimary.map { ContinueText.title($0) } ?? "hidden")
                + (store.continuePrimaryBlocker.map { " — off: \($0)" } ?? ""))
        }
        store.debugShowComposerState(working: false, files: files)
        primaryLog("continue-all")
        try await shoot("continue-all")
        store.debugShowComposerState(working: false, files: [files[0], accepted], untold: UntoldDecisions(accepted: 1, rejected: 0))
        primaryLog("continue-rest")
        try await shoot("continue-rest")
        store.debugShowComposerState(working: false, files: [accepted], untold: UntoldDecisions(accepted: 1, rejected: 1))
        primaryLog("continue-only")
        try await shoot("continue-only")
        let note = ReviewNote(id: "tour-note", path: "src/pricing.ts", line: 3, side: .new, excerpt: "WELCOME10", body: "Keep SAVE10 as an alias")
        store.debugShowComposerState(working: false, files: [files[0], accepted], untold: UntoldDecisions(accepted: 1, rejected: 0), notes: [note])
        primaryLog("continue-request")
        try await shoot("continue-request")
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)
        // The mode offer above the composer.
        store.debugShowDefaultModeOffer(.auto)
        try await shoot("offer")
        store.debugShowDefaultModeOffer(nil)
        // Decided cards one after another: three permissions and a question.
        let commands = ["npm test", "git status --short", "npm run lint -- --fix"]
        for (i, command) in commands.enumerated() {
            let card = PermissionRequest(requestId: "tour-bar-\(i)", toolName: "Bash", input: .object(["command": .string(command)]))
            store.debugHandle([.permissionRequest(card)])
            store.respondPermission(requestId: card.requestId, allow: i != 1, message: i == 1 ? "tour" : nil)
        }
        let question = Self.question(id: "tour-bar-question")
        store.debugHandle([.permissionRequest(question)])
        store.skipQuestions(requestId: question.requestId)
        try await shoot("handled")
        // §56.6: the folded line opened (the run's id is its first card's row).
        let firstCard = store.transcript.first { if case let .permission(_, request, _) = $0 { request.requestId == "tour-bar-0" } else { false } }
        if let firstCard { entry.model.chatTranscript.handledExpansion[firstCard.id] = true }
        log("composerbar handled-open: " + (firstCard == nil ? "no card row LOST" : "the run opened"))
        try await shoot("handled-open")
        try await addDirShellShots(window, shoot: shoot)
        try await gitSyncShots(window, shoot: shoot)
        try await commitOthersShots(window)
        try await parityDShots(window, shoot: shoot)
        try await parityEShots(window)
        try await parityFShots(window)
        try await lspNavShots()
    }

    // MARK: §56.5 at the laptop size (`SHOTS_LAYOUT=slash`): the slash commands typed and sent with ↩

    /// What the fake claude does with the turn that runs (`fakebin/end-turn`): ends it, with a plan first when there is one.
    private func endTurn(plan: String = "") async throws {
        let file = out.deletingLastPathComponent().appendingPathComponent("fakebin/end-turn")
        try plan.write(to: file, atomically: true, encoding: .utf8)
        try await until("the turn's end") { [store] in store.canSend && !FileManager.default.fileExists(atPath: file.path) }
    }

    /// Types each command into the box and presses ↩, as the user does, at 1000 × 637, dark: `slash-<nn>-<step>.png`, and what
    /// the box, the mode and the chat have after it (`slash <step>:` lines). A sheet is shot alone. Not typed here: /model and
    /// /context (a popover) and /config and /permissions (the Settings window) — a quiet run cannot promise they stay unseen.
    private func slashOnly() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window, let box = composerView(window) else { throw TourError("no window or message box") }
        AppSettings.setAppearance(.dark)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        let composer = entry.model.chatComposer
        var n = 0
        func press() { box.doCommand(by: #selector(NSResponder.insertNewline(_:))) }
        func type(_ text: String) async throws {
            setComposerText(text, in: window)
            try await Task.sleep(for: .milliseconds(500))
            press()
        }
        func shoot(_ step: String, settle: Double = 1.2) async throws {
            try await Task.sleep(for: .seconds(settle))
            n += 1
            let sheet = window.attachedSheet
            let asked = store.transcript.filter { if case .user = $0 { true } else { false } }.count
            log("slash \(step): box \"\(composer.draft)\", mentions \(composer.mentions.count), images \(composer.images.count), mode \(store.permissionMode), "
                + "messages \(asked), queued \(store.queuedMessages.count), notice \(composer.notice ?? "none"), sheet \(sheet != nil)")
            try write(try render(sheet ?? window), String(format: "slash-%02d-", n) + step)
            guard let sheet else { return }
            let esc = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: sheet.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53)
            if let esc, !sheet.performKeyEquivalent(with: esc) { sheet.cancelOperation(nil) }
            try? await until("\(step)'s sheet closed", timeout: 3) { window.attachedSheet == nil }
            if let left = window.attachedSheet { log("slash \(step): Esc left the sheet"); window.endSheet(left) }
        }
        func picture() throws -> ComposerImage {
            let image = NSImage(size: NSSize(width: 40, height: 40), flipped: false) { rect in
                NSGradient(starting: .systemTeal, ending: .systemPink)?.draw(in: rect, angle: 45)
                return true
            }
            guard let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { throw TourError("no picture") }
            return ComposerImage(mediaType: .png, data: png, name: "cart.png")
        }

        // Before the first message.
        try await type("/skills")
        try await shoot("skills-before")
        try await type("/diff")
        try await shoot("diff-no-changes")
        entry.model.toggleDiffTick += 1
        try await shoot("diff-collapsed")
        try await type("/diff")
        try await shoot("diff-opened")
        try await type("/plan open")
        try await shoot("plan-open-no-plan")
        try await type("/desktop")
        try await shoot("desktop-new-chat")
        // Once there is a conversation.
        try await type("What does taxFor do?")
        try await until("the first turn") { [store] in !store.canSend }
        try await endTurn()
        for command in ["skills", "status", "usage", "resume", "desktop"] {
            try await type("/\(command)")
            try await shoot(command)
        }

        // /plan <text>: another chat picked at once, back, then sent, in its turn, over the plan, and in a normal turn.
        let first = store.currentSessionId
        guard await store.newChat() else { throw TourError("New Chat refused") }
        try await until("the second chat") { [store] in store.currentSessionId != first && store.isSessionOpen && store.canSend }
        try await Task.sleep(for: .seconds(1))
        let second = store.currentSessionId
        composer.mentions = ["src/pricing.ts"]
        composer.images = [try picture()]
        setComposerText("/plan Add a discount code to the cart", in: window)
        try await shoot("plan-typed")
        press()
        if let first { await store.viewChat(id: first) }
        try await shoot("plan-switched-at-once")
        store.stopViewing()
        if let second, store.currentSessionId != second { _ = await store.openChat(id: second) }
        try await shoot("plan-back-in-its-chat")
        press()
        try await until("the plan turn") { [store] in !store.canSend }
        try await shoot("plan-sent")
        try await type("/plan Keep the old codes working")
        try await shoot("plan-into-the-turn")
        composer.images = [try picture()]
        try await type("/plan Match this picture")
        try await shoot("plan-image-in-the-turn")
        composer.images = []
        setComposerText("", in: window)
        try await endTurn(plan: "# Discount codes\n\n1. Add the codes to `src/pricing.ts`\n2. Apply one in the cart\n3. Refuse an unknown code\n")
        try await until("the plan") { [store] in store.pendingPlan != nil }
        try await shoot("plan-card")
        try await type("/plan open")
        try await shoot("plan-open")
        try await type("/plan Split it into two steps")
        try await until("the next plan turn") { [store] in !store.canSend }
        try await shoot("plan-over-a-waiting-plan")
        try await endTurn()
        store.setPermissionMode(.default)
        try await until("the default mode") { [store] in store.permissionMode == .default }
        try await type("Start with the codes")
        try await until("a normal turn") { [store] in !store.canSend }
        try await type("/plan Then the receipts")
        try await shoot("plan-in-a-normal-turn")
        setComposerText("", in: window)
        try await endTurn()
        try await shoot("after-the-normal-turn")
    }

    // MARK: §31.2 "Reject all" at the laptop size (`SHOTS_LAYOUT=reject`)

    /// One call of the fake claude's next turn (`fakebin/turn.json`): `tool` "Edit" / "Bash" with the files it writes, or ""
    /// for the user's own save beside it; `big`: files it writes past the size a snapshot captures (§32).
    private struct FakeCall: Encodable {
        var tool: String
        var files: [String: String]
        var big: [String] = []
    }

    /// "Reject all" at 1000 × 637, dark, over real reviews: its sheet with four buttons and a long list, only files of commands,
    /// only outside files; Return and Esc; the files of commands left out; the outside files' question and the edited files' one
    /// after it; the review changing under each. `reject <step>:` lines, `— WRONG` where the result is not the expected one;
    /// reject-<nn>-<step>.png (the window with its sheet on it). Keys and clicks go to the sheet itself: the app is not active.
    private func rejectOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window, let root = store.projectURL else { throw TourError("no window") }
        AppSettings.setAppearance(.dark)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        let host = try await terminalChat(banner: "fake-claude session=")
        let fakebin = out.deletingLastPathComponent().appendingPathComponent("fakebin")
        var n = 0

        func disk(_ path: String) -> String { (try? String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)) ?? "(none)" }
        func pending() -> Set<String> { Set(store.pendingFiles.map(\.path)) }
        func expect(_ step: String, _ what: String, _ ok: Bool) { log("reject \(step): \(what)\(ok ? "" : " — WRONG")") }
        func play(_ calls: [FakeCall], until paths: [String]) async throws {
            try JSONEncoder().encode(calls).write(to: fakebin.appendingPathComponent("turn.json"), options: .atomic)
            host.send(text: "turn\r")
            guard await waitFor(seconds: 60, { [store] in store.gatePhase == .reviewing && Set(paths).isSubset(of: store.pendingFiles.map(\.path)) }) else {
                throw TourError("no review of \(paths.sorted()): \(store.gatePhase) \(pending().sorted())")
            }
        }
        func reset() async throws {
            if let left = window.attachedSheet { throw TourError("a sheet was left open: \(Self.texts(left.contentView))") }
            try Self.git(root, "checkout", "-q", "--", ".")
            try Self.git(root, "clean", "-fdq")
            if store.canFinishReview { _ = await store.finishReview() }
            try await until("an empty review") { [store] in store.changedFiles.isEmpty }
        }
        func buttons(_ sheet: NSWindow) -> [NSButton] {
            ((try? views(NSButton.self, in: sheet, minSize: 0)) ?? []).filter { $0.bezelStyle != .helpButton && !$0.title.isEmpty }
        }
        /// The sheet on the window, what it says, its buttons with their keys, and anything of it cut off.
        func shoot(_ step: String) async throws {
            try await Task.sleep(for: .milliseconds(700))
            n += 1
            let name = String(format: "reject-%02d-", n) + step
            guard let sheet = window.attachedSheet, let content = sheet.contentView else {
                try write(try renderWithTerminals(window), name)
                return
            }
            let f = sheet.frame, w = window.frame
            log("reject \(step): sheet \(Int(f.width))×\(Int(f.height)) in \(Int(w.width))×\(Int(w.height))\(f.height > w.height || f.width > w.width ? " — CUT" : "")")
            log("reject \(step): says \(Self.texts(content).joined(separator: " | ").replacingOccurrences(of: "\n", with: " / "))")
            for button in buttons(sheet) {
                let r = button.convert(button.bounds, to: nil)
                let isDefault = sheet.defaultButtonCell != nil && sheet.defaultButtonCell === button.cell
                let cut = !content.bounds.insetBy(dx: -1, dy: -1).contains(r) || button.intrinsicContentSize.width > r.width + 1
                log("reject \(step): button \"\(button.title)\" at \(Int(r.minX)),\(Int(r.minY)) \(Int(r.width))×\(Int(r.height)), key \(button.keyEquivalent.debugDescription)"
                    + (isDefault ? ", DEFAULT — WRONG" : "") + (cut ? " — CUT" : ""))
            }
            for field in try views(NSTextField.self, in: sheet, minSize: 0) where !field.stringValue.isEmpty {
                let r = field.convert(field.bounds, to: nil)
                let needs = field.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000)).height ?? 0
                if needs > field.bounds.height + 1 || !content.bounds.insetBy(dx: -1, dy: -1).contains(r) {
                    log("reject \(step): text \"\(field.stringValue.prefix(40))…\" needs \(Int(needs)) pt, has \(Int(field.bounds.height)) — CUT")
                }
            }
            // The content alone: the sheet's own ground is glass, which `cacheDisplay` draws plain white.
            guard let own = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw TourError("no bitmap") }
            content.cacheDisplay(in: content.bounds, to: own)
            try write(try compose(try renderWithTerminals(window), w, own, f), name)
        }
        /// As the Review menu opens it; a quiet app has no focused window, so the item may be off: then the call it makes.
        func open(_ step: String) async throws {
            let title = String(localized: "Reject All…")
            let found = NSApp.mainMenu?.items.compactMap(\.submenu).compactMap { menu in menu.items.firstIndex { $0.title == title }.map { (menu, $0) } }.first
            if let (menu, index) = found {
                menu.update()
                menu.performActionForItem(at: index)
                if await waitFor(seconds: 1, { window.attachedSheet != nil }) { return log("reject \(step): opened from the Review menu") }
            }
            log("reject \(step): the menu item opened nothing (the app is not active) — opened by the call it makes")
            WorkSafetyAlerts.confirmRejectAll(store: store, window: window)
            try await until("\(step)'s sheet", timeout: 5) { window.attachedSheet != nil }
        }
        func press(_ key: String, _ code: UInt16) {
            guard let sheet = window.attachedSheet, let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: sheet.windowNumber, context: nil, characters: key,
                charactersIgnoringModifiers: key, isARepeat: false, keyCode: code) else { return }
            sheet.sendEvent(event)
        }
        /// Return (and the keypad's Enter) leaves the sheet up, Esc closes it, and neither reverts anything.
        func returnThenEsc(_ step: String) async throws {
            let before = pending(), files = before.sorted().map(disk)
            press("\r", 36)
            press("\u{3}", 76)
            try await Task.sleep(for: .seconds(1))
            expect(step, "Return and Enter leave the sheet up", window.attachedSheet != nil)
            press("\u{1b}", 53)
            let closed = await waitFor(seconds: 3) { window.attachedSheet == nil }
            try await Task.sleep(for: .seconds(1))
            expect(step, "Esc closes it", closed)
            expect(step, "nothing was reverted (\(before.count) pending)", pending() == before && before.sorted().map(disk) == files)
        }
        func click(_ step: String, _ title: String) async throws {
            guard let sheet = window.attachedSheet, let button = buttons(sheet).first(where: { $0.title == title }) else {
                throw TourError("\(step): no button \"\(title)\" in \(window.attachedSheet.map { buttons($0).map(\.title) } ?? [])")
            }
            button.performClick(nil)
            try await until("\(step): the sheet goes", timeout: 5) { window.attachedSheet !== sheet }
        }
        /// After a click that must revert nothing.
        func unchanged(_ step: String, _ what: String, _ act: () async throws -> Void) async throws {
            let before = pending(), files = before.sorted().map(disk)
            try await act()
            try await Task.sleep(for: .seconds(2))
            expect(step, what, pending() == before && before.sorted().map(disk) == files)
        }
        let cancel = String(localized: "Cancel"), outside = String(localized: "Revert changes from outside the app too…")
        let long = "services/orders/src/main/java/com/acme/orders/billing/settlement/"
        let memory = ".claude/agent-memory.log"
        let committed = { (path: String) in try Self.git(root, "diff", "--quiet", "HEAD", "--", path) }

        // Four buttons over a long list: two edits, ten files of a command (one the user's own save), one too big to
        // capture, and the user's save after it.
        let generated = ["InvoiceSettlementService", "InvoiceSettlementServiceTest", "InvoiceSettlementController", "InvoiceSettlementRepository",
                         "InvoiceSettlementMapper", "InvoiceSettlementScheduler", "InvoiceSettlementProperties", "InvoiceSettlementEvent",
                         "InvoiceSettlementListener"].map { long + $0 + ".java" }
        let edits = ["src/pricing.ts": disk("src/pricing.ts") + "// edited\n", "src/cart.ts": disk("src/cart.ts") + "// edited\n"]
        let commands = Dictionary(uniqueKeysWithValues: generated.map { ($0, "class A {}\n") } + [("src/format.ts", disk("src/format.ts") + "// saved in the IDE meanwhile\n")])
        let save = ["README.md": disk("README.md") + "\nSaved in the IDE.\n"]
        try await play([FakeCall(tool: "Edit", files: edits), FakeCall(tool: "Bash", files: commands, big: [memory]), FakeCall(tool: "", files: save)],
                       until: Array(edits.keys) + commands.keys + ["README.md", memory])
        log("reject: review \(store.changedFiles.map { "\($0.path.split(separator: "/").last ?? "")=\($0.origin.map { "\($0)" } ?? "?")\($0.uncaptured ? "(uncaptured)" : "")" }.joined(separator: ", "))")
        try await open("four-buttons")
        try await shoot("four-buttons")
        try await returnThenEsc("four-buttons")

        // Both sidebars folded, then only the edits go back.
        let sidebar = Self.sidebarItem(window)
        sidebar?.isCollapsed = true
        try await Task.sleep(for: .milliseconds(600))
        try await open("sidebar-collapsed")
        expect("sidebar-collapsed", "the sidebar is collapsed and the sheet is up", sidebar?.isCollapsed == true && window.attachedSheet != nil)
        try await shoot("sidebar-collapsed")
        try await click("others", String(localized: "Revert only the other \(2)"))
        try await until("the edits reverted") { [store] in store.gatePhase == .reviewing && !store.pendingFiles.contains { edits.keys.contains($0.path) } }
        for path in edits.keys { try committed(path) }
        expect("others", "the edits are back, the files of the command are pending and as they were",
               Set(commands.keys).isSubset(of: pending()) && commands.allSatisfy { disk($0.key) == $0.value } && disk("README.md") == save["README.md"])
        sidebar?.isCollapsed = false
        try await shoot("others-reverted")

        // Files of commands and outside ones: the second question follows the first.
        try await open("commands-and-outside")
        try await shoot("commands-and-outside")
        try await returnThenEsc("commands-and-outside")
        for answer in [cancel, String(localized: "Reject all")] {
            try await open("outside")
            try await click("outside", outside)
            try await until("the second question", timeout: 5) { window.attachedSheet != nil }
            if answer == cancel {
                try await shoot("outside-question")
                try await returnThenEsc("outside-question")
                try await open("outside")
                try await click("outside", outside)
                try await until("the second question again", timeout: 5) { window.attachedSheet != nil }
                try await unchanged("outside-question", "Cancel reverts nothing") { try await click("outside-question", cancel) }
            } else {
                try await click("outside-question", answer)
                try await until("everything shown reverted") { [store] in store.gatePhase == .reviewing && store.pendingFiles.map(\.path) == [memory] }
                try committed("README.md")
                try committed("src/format.ts")
                expect("outside-question", "its button reverted the files both questions showed; the uncaptured one stays", generated.allSatisfy { disk($0) == "(none)" })
            }
        }
        try await reset()

        // Only files of a command, then only outside ones.
        try await play([FakeCall(tool: "Bash", files: ["src/format.ts": commands["src/format.ts"] ?? ""])], until: ["src/format.ts"])
        try await open("only-commands")
        try await shoot("only-commands")
        try await returnThenEsc("only-commands")
        try await reset()
        try await play([FakeCall(tool: "", files: save)], until: ["README.md"])
        try await open("only-outside")
        try await shoot("only-outside")
        try await returnThenEsc("only-outside")
        try await reset()

        // Edited by hand after the review: the warning follows the sheet.
        try await play([FakeCall(tool: "Edit", files: edits)], until: Array(edits.keys))
        let mine = (edits["src/cart.ts"] ?? "") + "// and mine\n"
        try mine.write(to: root.appendingPathComponent("src/cart.ts"), atomically: true, encoding: .utf8)
        let all = String(localized: "Revert \(2) Claude change(s)")
        for answer in [cancel, String(localized: "Revert anyway")] {
            try await open("edited")
            try await click("edited", all)
            try await until("the warning", timeout: 10) { window.attachedSheet != nil }
            if answer == cancel {
                try await shoot("edited-warning")
                try await unchanged("edited-warning", "Cancel keeps everything, the hand edit too") { try await click("edited-warning", cancel) }
            } else {
                // A turn ends under the warning with a save of the user's its command is credited with.
                try await play([FakeCall(tool: "Bash", files: ["src/format.ts": commands["src/format.ts"] ?? ""])], until: ["src/format.ts"])
                try await click("edited-warning", answer)
                try await until("the shown files reverted") { [store] in store.gatePhase == .reviewing && store.pendingFiles.map(\.path) == ["src/format.ts"] }
                for path in edits.keys { try committed(path) }
                expect("edited-warning", "forced: the two shown files are back, the save that joined meanwhile is pending and on disk", disk("src/format.ts") == commands["src/format.ts"])
            }
        }
        try await reset()

        // A turn ends while the sheet is open.
        try await play([FakeCall(tool: "Edit", files: edits)], until: Array(edits.keys))
        try await open("turn-ends")
        try await play([FakeCall(tool: "Edit", files: ["package.json": disk("package.json").replacingOccurrences(of: "0.3.0", with: "0.4.0")])], until: ["package.json"])
        try await unchanged("turn-ends", "the click reverts nothing") { try await click("turn-ends", all) }
        expect("turn-ends", "the notice: \(store.lastError ?? "none")", store.lastError != nil)
        try await shoot("turn-ends-notice")
        try await reset()
    }

    /// A sheet's content drawn on its window, each at its frame, over a plain ground for the sheet's glass.
    private func compose(_ base: NSBitmapImageRep, _ window: NSRect, _ sheet: NSBitmapImageRep, _ frame: NSRect) throws -> NSBitmapImageRep {
        let all = window.union(frame), scale = CGFloat(base.pixelsWide) / base.size.width
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(all.width * scale), pixelsHigh: Int(all.height * scale), bitsPerSample: 8,
                                         samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: rep) else { throw TourError("no bitmap") }
        rep.size = all.size
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = context
        context.cgContext.scaleBy(x: CGFloat(rep.pixelsWide) / all.width / (context.cgContext.ctm.a), y: CGFloat(rep.pixelsHigh) / all.height / (context.cgContext.ctm.d))
        let place = { (r: NSRect) in r.offsetBy(dx: -all.minX, dy: -all.minY) }
        base.draw(in: place(window))
        let dim = NSBezierPath(rect: place(window))
        NSColor.black.withAlphaComponent(0.25).setFill()
        dim.fill()
        NSColor(white: 0.16, alpha: 1).setFill()
        NSBezierPath(roundedRect: place(frame), xRadius: 10, yRadius: 10).fill()
        sheet.draw(in: place(frame), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        return rep
    }

    private static func git(_ dir: URL, _ args: String...) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["-C", dir.path] + args
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw TourError("git \(args.joined(separator: " ")) failed in \(dir.lastPathComponent)") }
    }

    /// The live terminal chat on the fake claude, its `banner` on the screen (a new chat when the first one was not one).
    private func terminalChat(banner: String) async throws -> TerminalHost {
        let hub = entry.model.terminals
        for attempt in 0..<2 {
            if attempt > 0, !(await store.newChat()) { throw TourError("New Chat refused") }
            let id = store.currentSessionId
            if await waitFor(seconds: 15, { id.flatMap { hub.host(for: $0) }?.screenText().contains(banner) == true }), let host = id.flatMap({ hub.host(for: $0) }) {
                host.view.suspendsRenderingWhenNotVisible = false
                return host
            }
        }
        throw TourError("the fake claude's banner never showed")
    }

    // MARK: §73.5 at the laptop size (the composer bar check): who answered a definition — 정확 / 추정 — and the start.

    /// The definition popover with the language server's answer (정확) and with the search's while it starts (추정, its
    /// tooltip in the log), "언어 서버 시작 중…" beside "Looking for X…", the hover card's type line from quickInfo, and the
    /// setting — dark and light. `composerbar-nav-*-<appearance>.png`.
    private func lspNavShots() async throws {
        let from = CodeNavLocation(view: .review, path: "src/cart.ts", line: 12, column: 22)
        let candidates = [DefinitionCandidate(path: "src/pricing.ts", line: 8, column: 3, kind: DefinitionKind(rawValue: "constructor"), preview: "constructor(readonly cents: number) {}", score: 1000, container: "Money"),
                          DefinitionCandidate(path: "src/pricing.ts", line: 4, column: 14, kind: .class, preview: "export class Money {", score: 990)]
        let exact = DefinitionsReply(symbol: "Money", candidates: candidates, source: .lsp,
                                     quickInfo: LspQuickInfo(display: "constructor Money(cents: number): Money", documentation: "An amount in cents."))
        let estimated = DefinitionsReply(symbol: "Money", candidates: candidates + [DefinitionCandidate(path: "test/fixtures/money.js", line: 2, column: 7, kind: DefinitionKind(rawValue: "variable"), preview: "const Money = { cents: 0 };", score: 40)],
                                         source: .grep, fallback: .starting)
        let preview = SymbolPreviewReply(path: "src/pricing.ts", line: 4, startLine: 3,
                                         lines: ["/** An amount in cents. */", "export class Money {", "  static zero = new Money(0);", "", "  constructor(readonly cents: number) {}", "}"],
                                         totalLines: 40, language: "typescript",
                                         symbol: NavSymbol(name: "Money", kind: .class, path: "src/pricing.ts", line: 4, column: 14, signature: "export class Money"))
        let card = CodeNavHoverStore.Card(key: CodeNavHoverDebounce.Key(symbol: "Money", at: from, anchor: 0),
                                          candidate: candidates[1], preview: preview, others: 1, quickInfo: exact.quickInfo)
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            let a = appearance.rawValue
            store.codeNav.debugShowPopup(symbol: "Money", from: from, reply: exact)
            try await panelShot("nav-peek-exact-\(a)", CodeNavPopupView(), appearance: appearance)
            store.codeNav.debugShowPopup(symbol: "Money", from: from, reply: estimated)
            try await panelShot("nav-peek-estimated-\(a)", CodeNavPopupView(), appearance: appearance)
            store.debugShowLspStarting(true)
            store.codeNav.debugShowPopup(symbol: "Money", from: from, reply: nil)
            log("composerbar nav-starting: navLspStarting \(store.navLspStarting) — \(NavSourceText.starting)")
            try await panelShot("nav-looking-starting-\(a)", CodeNavPopupView(), appearance: appearance)
            store.debugShowLspStarting(false)
            store.codeNav.dismissPopup()
            try await panelShot("nav-hover-\(a)", CodeNavHoverCard(card: card), appearance: appearance)
            try await panelShot("nav-setting-\(a)", Form { DiffSettingsSection() }.formStyle(.grouped).frame(width: 560), appearance: appearance)
        }
        log("composerbar nav: exact \"\(NavSourceText.label(.lsp))\" — \(NavSourceText.help(.lsp, fallback: nil)); "
            + "estimated \"\(NavSourceText.label(.grep))\" — \(NavSourceText.help(.grep, fallback: .starting))")
        AppSettings.setAppearance(.dark)
    }

    // MARK: §72 at the laptop size (the composer bar check): /hooks' sheet, /output-style's sheet, /plugin's sheet.

    /// §72.1 the hooks sheet (every source, and with the hooks off and All events), §72.2 the output style sheet and `/status`'s
    /// card with the style, §72.3 the plugin sheet (Installed with a command's output, Discover, Marketplaces) and the install
    /// confirmation — dark and light. `composerbar-hooks-*-<appearance>.png`, `composerbar-style-*-<appearance>.png`,
    /// `composerbar-plugins-*-<appearance>.png`.
    private func parityFShots(_ window: NSWindow) async throws {
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)
        let composer = entry.model.chatComposer
        let home = "/Users/dev"
        let root = "/Users/Shared/acme-shop"
        let hooks = HooksList(hooks: [
            HookEntry(event: "SessionStart", matcher: "startup", text: "node \(home)/.claude/hooks/load-context.js", source: .user, path: "\(home)/.claude/settings.json"),
            HookEntry(event: "PreToolUse", matcher: "Bash", text: "\(root)/.claude/hooks/block-rm.sh", condition: "Bash(rm *)", timeout: 30, source: .project, path: "\(root)/.claude/settings.json"),
            HookEntry(event: "PreToolUse", type: "http", text: "https://hooks.example.com/audit", source: .local, path: "\(root)/.claude/settings.local.json"),
            HookEntry(event: "PostToolUse", matcher: "Edit|Write", text: "${CLAUDE_PLUGIN_ROOT}/scripts/format.sh", statusMessage: "Formatting", source: .plugin, plugin: "formatter",
                      path: "\(home)/.claude/plugins/cache/acme-market/formatter/1.2.0/hooks/hooks.json"),
            HookEntry(event: "Stop", type: "prompt", text: "Check that every task in the request is done. $ARGUMENTS", source: .user, path: "\(home)/.claude/settings.json"),
            HookEntry(event: "Notification", text: "afplay /System/Library/Sounds/Glass.aiff", async: true, source: .user, path: "\(home)/.claude/settings.json"),
        ], files: [HookFile(source: .user, path: "\(home)/.claude/settings.json", count: 3), HookFile(source: .project, path: "\(root)/.claude/settings.json", count: 1),
                   HookFile(source: .local, path: "\(root)/.claude/settings.local.json", count: 1)])
        var hooksOff = hooks
        hooksOff.off = .app
        hooksOff.hooks = hooks.hooks.prefix(2).map { var h = $0; h.active = false; return h }
        let styles = OutputStylesReply(styles: [
            OutputStyleInfo(name: "default", source: .builtin), OutputStyleInfo(name: "Proactive", source: .builtin), OutputStyleInfo(name: "Concise", source: .builtin),
            OutputStyleInfo(name: "Explanatory", source: .builtin), OutputStyleInfo(name: "Learning", source: .builtin),
            OutputStyleInfo(name: "Diagrams first", description: "Lead every explanation with a diagram", source: .user, path: "\(home)/.claude/output-styles/diagrams.md"),
            OutputStyleInfo(name: "tutor", description: "Step by step, with a question at the end", source: .plugin, plugin: "teach"),
        ], current: "Concise", setIn: OutputStyleSetIn(source: "local", path: "\(root)/.claude/settings.local.json", value: "Concise"), canSet: true)
        let plugins = PluginsList(installed: [
            PluginInstalled(id: "formatter@acme-market", name: "formatter", marketplace: "acme-market", version: "1.2.0"),
            PluginInstalled(id: "release-notes@acme-market", name: "release-notes", marketplace: "acme-market", version: "3f2a9c1d0b7e", scope: "project", enabled: false,
                            errors: ["Plugin \"release-notes\" not cached at ~/.claude/plugins/cache/acme-market/release-notes"]),
            PluginInstalled(id: "review-kit@acme-market", name: "review-kit", marketplace: "acme-market", version: "0.9.0", notes: ["Not used recently"], appOff: true),
            PluginInstalled(id: "policy-guard@acme-org", name: "policy-guard", marketplace: "acme-org", version: "2.0.0", scope: "managed"),
        ], available: [
            PluginAvailable(id: "deploy@acme-market", name: "deploy", marketplace: "acme-market", description: "Deploy helpers: preview environments, rollbacks and release checklists", version: "0.4.1"),
            PluginAvailable(id: "db-tools@acme-market", name: "db-tools", marketplace: "acme-market", description: "Migrations and query plans for Postgres"),
        ], marketplaces: [MarketplaceInfo(name: "acme-market", source: "github", repo: "acme/claude-plugins"),
                          MarketplaceInfo(name: "acme-org", source: "git", url: "https://git.example.com/acme/plugins.git", ref: "v2")])
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            let a = appearance.rawValue
            try await Task.sleep(for: .milliseconds(600))
            store.debugShowHooks(hooks)
            try await panelShot("hooks-sheet-\(a)", HooksSheet(), appearance: appearance, settle: 1.2)
            store.debugShowHooks(hooksOff)
            try await panelShot("hooks-off-\(a)", HooksSheet(), appearance: appearance, settle: 1.2)
            store.debugShowHooks(HooksList(hooks: [], files: hooks.files))
            try await panelShot("hooks-empty-\(a)", HooksSheet(), appearance: appearance, settle: 1.2)
            store.debugShowHooks(nil)
            log("composerbar hooks: " + hooks.byEvent().map { "\($0.event) \($0.hooks.count)" }.joined(separator: ", ") + " · off: " + (HooksText.off(.app) ?? ""))

            store.debugShowOutputStyles(styles)
            try await panelShot("style-sheet-\(a)", OutputStyleSheet { _, _ in }, appearance: appearance, settle: 1.2)
            var noSession = styles
            noSession.canSet = false
            noSession.why = "local_settings_off"
            store.debugShowOutputStyles(noSession)
            try await panelShot("style-off-\(a)", OutputStyleSheet { _, _ in }, appearance: appearance, settle: 1.2)
            store.debugShowOutputStyles(styles)
            composer.slashCard = .status
            try await Task.sleep(for: .milliseconds(1500))
            try write(try render(window), "composerbar-style-status-\(a)")
            composer.slashCard = nil
            composer.infoNotice = OutputStyleText.switched("Explanatory")
            try await Task.sleep(for: .milliseconds(1200))
            try write(try render(window), "composerbar-style-switched-\(a)")
            composer.infoNotice = nil
            store.debugShowOutputStyles(nil)
            log("composerbar style: " + OutputStyleText.helpLine("Concise") + " · " + OutputStyleText.menuItem("Concise"))

            store.debugShowPlugins(plugins)
            try await panelShot("plugins-installed-\(a)", PluginsSheet(request: PluginRequest(tab: .installed)) { _, _ in }, appearance: appearance, settle: 1.5)
            try await panelShot("plugins-discover-\(a)", PluginsSheet(request: PluginRequest(tab: .discover)) { _, _ in }, appearance: appearance, settle: 1.5)
            try await panelShot("plugins-marketplaces-\(a)", PluginsSheet(request: PluginRequest(tab: .marketplaces)) { _, _ in }, appearance: appearance, settle: 1.5)
            try await panelShot("plugins-confirm-\(a)", PluginConfirmSheet(pending: PendingPluginAction(action: .install, target: "deploy@acme-market"), hasProject: true) { _ in },
                                appearance: appearance)
            try await panelShot("plugins-confirm-uninstall-\(a)", PluginConfirmSheet(pending: PendingPluginAction(action: .uninstall, target: "formatter@acme-market"), hasProject: true) { _ in },
                                appearance: appearance)
            store.debugShowPlugins(nil)
            composer.infoNotice = PluginText.reloaded(PluginsReloaded(applied: true, plugins: 3, skills: 7, agents: 4, hooks: 2, mcpServers: 1))
            try await Task.sleep(for: .milliseconds(1200))
            try write(try render(window), "composerbar-plugins-reloaded-\(a)")
            composer.infoNotice = nil
            composer.notice = PluginText.reloaded(PluginsReloaded(applied: false, held: true, mcpServersAdded: ["plugin:deploy:previews"]))
            try await Task.sleep(for: .milliseconds(1200))
            try write(try render(window), "composerbar-plugins-held-\(a)")
            composer.notice = nil
            log("composerbar plugins: " + plugins.installed.map { "\($0.id) \($0.enabled ? "on" : "off")" }.joined(separator: ", "))
        }
        AppSettings.setAppearance(.dark)
    }

    // MARK: §71 at the laptop size (the composer bar check): /usage's sheet, the to-do checklist, /tasks' sheet.

    /// §71.1 the usage sheet (a subscription's windows, one reached; and none yet), §71.2 the checklist over the box (and the
    /// line after ⌃T hid it), §71.3 `/tasks`' sheet with each task's tail (and with nothing running) — dark and light.
    /// `composerbar-usage-*-<appearance>.png`, `composerbar-todos-*-<appearance>.png`, `composerbar-tasks-*-<appearance>.png`.
    private func parityEShots(_ window: NSWindow) async throws {
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)
        let composer = entry.model.chatComposer
        let now = Date()
        let iso = ISO8601DateFormatter()
        let models = [ModelCost(model: "claude-sonnet-4-6", costUsd: 0.3812, inputTokens: 1_240, outputTokens: 5_310, cacheReadTokens: 940_000, cacheCreationTokens: 50_200),
                      ModelCost(model: "claude-haiku-4-5", costUsd: 0.0391, inputTokens: 820, outputTokens: 2_100, cacheReadTokens: 120_400, cacheCreationTokens: 9_800)]
        let totals = SessionTotals(startedAt: now.addingTimeInterval(-23_590).timeIntervalSince1970 * 1000, apiDurationMs: 380_000, linesAdded: 42, linesRemoved: 7)
        let windows = [RateLimitWindow(kind: "seven_day", status: "allowed", percent: 41, resetsAt: iso.string(from: now.addingTimeInterval(3 * 86_400))),
                       RateLimitWindow(kind: "five_hour", status: "allowed_warning", percent: 86, resetsAt: iso.string(from: now.addingTimeInterval(5_400))),
                       RateLimitWindow(kind: "seven_day_opus", status: "allowed", percent: 12, resetsAt: iso.string(from: now.addingTimeInterval(3 * 86_400)))]
        let todos = [TodoItem(text: "Read pricing.ts and the cart tests", status: .completed),
                     TodoItem(text: "Add the SAVE10 code to the pricing table", status: .completed),
                     TodoItem(text: "Cover SAVE10 with a test", status: .inProgress, activeForm: "Writing the SAVE10 test"),
                     TodoItem(text: "Run the cart tests", status: .pending),
                     TodoItem(text: "Update the README's discount list", status: .pending),
                     TodoItem(text: "Check the free-shipping threshold", status: .pending)]
        let tasks = [BackgroundTaskInfo(taskId: "b1", kind: .bash, description: "npm run dev (port 3000)", toolUseId: "toolu_dev", turn: 2,
                                        startedAt: iso.string(from: now.addingTimeInterval(-340)), hasOutput: true),
                     BackgroundTaskInfo(taskId: "b2", kind: .bash, description: "npm test -- --watch", toolUseId: "toolu_test", turn: 3,
                                        startedAt: iso.string(from: now.addingTimeInterval(-45)), hasOutput: true),
                     BackgroundTaskInfo(taskId: "b3", kind: .agent, description: "Review the cart module for rounding bugs", toolUseId: "toolu_agent", turn: 3,
                                        startedAt: iso.string(from: now.addingTimeInterval(-20)), hasOutput: false)]
        let outputs = ["b1": "> acme-shop@1.0.0 dev\n> vite\n\n  \u{1B}[32mVITE v5.4.2\u{1B}[0m  ready in 412 ms\n  ➜  Local:   http://localhost:3000/\n",
                       "b2": " RUN  v2.1.9 /Users/Shared/acme-shop\n\n ✓ test/cart.test.ts (14 tests) 38ms\n ✓ test/pricing.test.ts (3 tests) 6ms\n\n Tests  17 passed (17)\n"]
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            let a = appearance.rawValue
            try await Task.sleep(for: .milliseconds(600))
            func shot(_ step: String) async throws {
                try await Task.sleep(for: .milliseconds(1500))
                try write(try render(window), "composerbar-\(step)-\(a)")
            }
            store.debugShowUsage(models: models, totals: totals, rateLimits: windows, sideCostUSD: 0.0124)
            store.debugShowHUDNumbers(contextTokens: 48_200, contextWindow: 200_000, costUSD: 0.4203, turns: 4, lastTurnMs: 41_000)
            try await panelShot("usage-sheet-\(a)", UsageSheet(), appearance: appearance)
            store.debugShowUsage(models: [], totals: SessionTotals(startedAt: nil), rateLimits: [])
            try await panelShot("usage-empty-\(a)", UsageSheet(), appearance: appearance)
            store.debugShowUsage(models: models, totals: totals,
                                 rateLimits: [RateLimitWindow(kind: "five_hour", status: "rejected", percent: 100, resetsAt: iso.string(from: now.addingTimeInterval(2_700))), windows[0]])
            try await panelShot("usage-limited-\(a)", UsageSheet(), appearance: appearance)
            log("composerbar usage: \(UsageText.duration(ms: totals.apiDurationMs)) · \(UsageText.codeChanges(added: 42, removed: 7)) · \(UsageText.modelTokens(models[0]))")

            AppSettings.setTodoListShown(true)
            store.debugShowTodos(todos)
            log("composerbar todos: " + TodoText.progress(todos) + " · shown " + TodoWindow(todos).items.map(\.shownText).joined(separator: " | "))
            try await shot("todos")
            store.debugShowComposerState(working: true, files: [])
            store.debugShowHUD(turnStartedAt: now.addingTimeInterval(-30), agents: [])
            try await shot("todos-working")
            store.debugShowHUD(turnStartedAt: nil, agents: [])
            store.debugShowComposerState(working: false, files: [])
            AppSettings.setTodoListShown(false)
            composer.infoNotice = TodoText.hidden
            try await shot("todos-hidden")
            composer.infoNotice = nil
            AppSettings.setTodoListShown(true)
            store.debugShowTodos([])
            composer.infoNotice = TodoText.none
            try await shot("todos-none")
            composer.infoNotice = nil
            store.debugShowTodos(nil)

            store.debugShowBackgroundTasks(tasks, outputs: outputs)
            try await panelShot("tasks-sheet-\(a)", BackgroundTasksSheet(), appearance: appearance, settle: 3.5)
            log("composerbar tasks: " + tasks.map { $0.description + " → " + BackgroundText.tail(outputs[$0.taskId] ?? "").joined(separator: " / ") }.joined(separator: " ; "))
            store.debugShowBackgroundTasks([], outputs: [:])
            try await panelShot("tasks-empty-\(a)", BackgroundTasksSheet(), appearance: appearance)
            store.debugHideBackgroundWork()
        }
        AppSettings.setAppearance(.dark)
    }

    // MARK: §70 at the laptop size (the composer bar check): ⌃R over the prompts, the thinking chip, /export's sheet.

    /// §70.1 the ⌃R search bar (a match with the typed part highlighted, an older one, no match, an empty history), §70.4 the
    /// composer bar's thinking chip off and for a model that always thinks, §70.3 the `/export` sheet and the line after a
    /// save. `composerbar-history-*.png`, `composerbar-thinking-*.png`, `composerbar-export-*.png`.
    private func parityDShots(_ window: NSWindow, shoot: (String) async throws -> Void) async throws {
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)
        let composer = entry.model.chatComposer
        let prompts = [
            "Add a SAVE10 discount code to the cart totals",
            "Run the cart tests and fix what fails",
            "Explain how pricing.ts rounds the totals — keep it short",
            "Write a test for the free-shipping threshold in test/cart.test.ts\nand make it fail first",
            "Run the tests again",
        ]
        setComposerText("half-typed draft", in: window)
        composer.startHistorySearch(entries: prompts)
        try await Task.sleep(for: .milliseconds(400))
        composer.historySearch?.setQuery("test")
        try await shoot("history-search")
        composer.historySearch?.older()
        log("composerbar history-older: " + (composer.historySearch?.position.map { "\($0.index) / \($0.count)" } ?? "no match LOST"))
        try await shoot("history-older")
        composer.historySearch?.setQuery("deploy to staging")
        try await shoot("history-nomatch")
        composer.historySearch = PromptHistorySearch(entries: [], original: "")
        try await shoot("history-empty")
        composer.historySearch?.setQuery("")
        composer.historySearch = PromptHistorySearch(entries: prompts, original: "half-typed draft")
        composer.historySearch?.setQuery("free-shipping")
        composer.acceptHistorySearch()
        log("composerbar history-accepted: the box has \"\(composer.draft.prefix(40))\"" + (composer.historySearch == nil ? "" : " — the bar stayed LOST"))
        try await shoot("history-accepted")
        setComposerText("", in: window)
        window.makeFirstResponder(nil)

        store.debugShowThinking(ThinkingState(enabled: false))
        log("composerbar thinking-off: \(ThinkingText.chip(ThinkingState(enabled: false))) — \(ThinkingText.help(ThinkingState(enabled: false)))")
        try await shoot("thinking-off")
        store.debugShowThinking(ThinkingState(enabled: true, alwaysOn: true))
        log("composerbar thinking-always: \(ThinkingText.help(ThinkingState(enabled: true, alwaysOn: true)))")
        composer.infoNotice = ThinkingToggle.alwaysOn.notice.text
        try await shoot("thinking-always")
        composer.infoNotice = ThinkingText.toggled(false)
        store.debugShowThinking(ThinkingState(enabled: false))
        try await shoot("thinking-toggled")
        composer.infoNotice = nil
        store.debugShowThinking(ThinkingState(enabled: true))

        let text = [
            "> Add a SAVE10 discount code to the cart totals",
            "⏺ I'll add the code to the pricing table and cover it with a test.",
            "⏺ Edit(src/pricing.ts)\n  ⎿  Updated src/pricing.ts with 4 additions",
            "⏺ Bash(npm test -- --run)\n  ⎿  Tests  16 passed (16)",
            "⏺ SAVE10 takes 10% off the subtotal before shipping; the new test covers it.",
        ].joined(separator: "\n\n") + "\n"
        let item = ChatExportItem(export: ChatExport(text: text, name: "2026-11-26-143005-add-a-save10-discount-code.txt"))
        try await panelShot("export-sheet", ChatExportSheet(item: item, done: { _ in }, failed: { _ in }))
        composer.infoNotice = ChatExportText.saved("/Users/Shared/acme-shop/chat.txt")
        try await shoot("export-saved")
        composer.infoNotice = nil
        composer.notice = ChatExportText.refusal(code: "export_exists", detail: "/Users/Shared/acme-shop/chat.txt")
        try await shoot("export-exists")
        composer.notice = nil
    }

    // MARK: §67 / §68 at the laptop size (the composer bar check): what 0.5.29 added around the box and the branch.

    /// A view alone in a panel of its own at its fitting size (a popover is a window AppKit captures apart from the main
    /// one), dark, hidden while quiet. `composerbar-<name>.png`.
    private func panelShot<V: View>(_ name: String, _ content: V, appearance: Appearance = .dark, settle: Double = 0.7) async throws {
        let view = NSHostingView(rootView: content.environment(store).environment(store.pr).environment(entry.model))
        let panel = NSWindow(contentRect: NSRect(origin: .zero, size: view.fittingSize), styleMask: [.titled], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
        panel.contentView = view
        ScreenshotTour.hideIfQuiet(panel)
        panel.orderFrontRegardless()
        defer { panel.orderOut(nil) }
        try await Task.sleep(for: .seconds(settle))
        panel.setContentSize(view.fittingSize)
        try await Task.sleep(for: .milliseconds(300))
        try write(try render(panel), "composerbar-\(name)")
    }

    private static func isoAgo(_ seconds: TimeInterval) -> String {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.string(from: Date().addingTimeInterval(-seconds))
    }

    /// §67.1 the "폴더 N" chip and its list (idle, and while Claude works: × and 추가 off with the reason); §67.2 the box
    /// in shell mode (a command, a bare "!"), the live row while it runs, and the finished rows with the caption over the box.
    private func addDirShellShots(_ window: NSWindow, shoot: (String) async throws -> Void) async throws {
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        let dirs = ["/Users/Shared/acme-design-tokens", "/Users/Shared/acme-platform/packages/api-client/src/generated/openapi"]
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)
        store.debugShowAddDirShell(addedDirs: dirs)
        try await shoot("adddir-chip")
        let composer = entry.model.chatComposer
        try await panelShot("adddir-popover", AddedDirsPopover(composer: composer) {})
        store.debugShowComposerState(working: true, files: [])
        log("composerbar adddir-popover-busy: × and Add Directory… off — \(store.addedDirsBlocker ?? "on LOST")")
        try await panelShot("adddir-popover-busy", AddedDirsPopover(composer: composer) {})
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)

        // The box in shell mode: a command typed after "!", then "!" alone (Run off: nothing to run).
        if let box = composerView(window) { window.makeFirstResponder(box) }
        setComposerText("!npm test -- --run", in: window)
        try await shoot("shell-typed")
        setComposerText("!", in: window)
        try await shoot("shell-empty")
        setComposerText("", in: window)
        window.makeFirstResponder(nil)

        // While it runs: the live row (spinner, elapsed, the output so far, Stop) and the composer's stop.
        let vitest = (1...16).map { "  ✓ test/cart.test.ts > cart totals > case \($0) (\($0 * 3) ms)" }.joined(separator: "\n")
        store.debugShowAddDirShell(addedDirs: dirs, shell: ShellRunInfo(id: "tour-sh-live", command: "npm test -- --run", cwd: root,
                                                                         startedAt: Self.isoAgo(7)), output: vitest)
        try await shoot("shell-running")

        // Finished: a long passing run folded to its last lines, a failing lint that changed files, one stopped — two of
        // them wait for the next message (the caption over the box).
        store.debugShowAddDirShell(addedDirs: dirs, shellPending: 2)
        let passed = ShellResult(id: "tour-sh-1", command: "npm test -- --run", cwd: root,
                                 output: vitest + "\n\n Test Files  1 passed (1)\n      Tests  16 passed (16)\n   Duration  1.24s\n",
                                 exitCode: 0, durationMs: 8_400)
        let lint = ShellResult(id: "tour-sh-2", command: "npm run lint -- --fix && git status --short src test", cwd: root,
                               output: "src/cart.ts\n  12:7  error  'total' is never reassigned. Use 'const' instead  prefer-const\n\n✖ 1 problem (1 error, 0 warnings)\n M src/cart.ts\n M src/pricing.ts\n",
                               exitCode: 1, durationMs: 3_100, files: ["src/cart.ts", "src/pricing.ts"])
        let stopped = ShellResult(id: "tour-sh-3", command: "npm run dev", cwd: root, output: "> acme-shop@1.0.0 dev\n> vite\n\n  VITE ready in 312 ms\n",
                                  exitCode: nil, cancelled: true, durationMs: 21_000)
        store.debugHandle([passed, lint, stopped].enumerated().map { i, result in
            EngineEvent.shellResult(turn: 2, at: Self.isoAgo(Double(60 - i * 10)), result: result)
        })
        try await shoot("shell-done")
        store.debugShowAddDirShell(addedDirs: [])
    }

    /// §68.7 the branch chip's ↑↓ and the line under it after a Fetch / Pull (fetched, pulled, refused), a fetch running, and
    /// the branch menu's items as the menu would show them (a menu is not captured: `composerbar branch-menu` lines).
    private func gitSyncShots(_ window: NSWindow, shoot: (String) async throws -> Void) async throws {
        let remote = "https://example.com/acme/shop.git"
        func branches(ahead: Int, behind: Int) -> [BranchInfo] {
            [BranchInfo(name: "main", isCurrent: true, upstream: "origin/main", ahead: ahead, behind: behind, lastCommitDate: nil),
             BranchInfo(name: "feature/discount-codes", isCurrent: false, upstream: "origin/feature/discount-codes", ahead: 1, behind: 0, lastCommitDate: nil)]
        }
        let sync = GitSyncState(lastFetchAt: Self.isoAgo(180), remotes: ["origin"], upstream: "origin/main")
        func menuLog(_ step: String) {
            let current = store.currentBranch
            var items = ["Fetch" + (store.fetchDisabledReason.map { " off: \($0)" } ?? " on")]
            let pullOff = store.pullDisabledReason ?? (store.isBranchDiverged
                ? EngineMessages.refusal(error: "pull_diverged:\(current?.ahead ?? 0),\(current?.behind ?? 0)") : nil)
            items.append("Pull \(current?.behind ?? 0)" + (pullOff.map { " off: \($0)" } ?? " on"))
            if store.isBranchDiverged { items.append("Rebase" + (store.rebaseDisabledReason.map { " off: \($0)" } ?? " on")) }
            let footer = store.gitSync?.lastFetchError.map { EngineMessages.refusal(error: $0) } ?? GitSyncText.lastFetched(store.gitSync?.lastFetchAt)
            log("composerbar branch-menu \(step): badge \"\(GitSyncRules.badge(current))\" (\(GitSyncRules.badgeHelp(current) ?? "no tooltip")) · "
                + items.joined(separator: " · ") + " · footer \(footer ?? "none")")
        }
        func headerCrop(_ step: String) throws {
            // The project header (the branch line and the line under it), at the window's top left.
            try write(try render(window), "composerbar-\(step)-header", crop: NSRect(x: 0, y: 637 - 230, width: 320, height: 230))
        }
        let fetched = GitSyncText.fetched(FetchedReply(remotes: ["origin"], ahead: 2, behind: 3))
        store.debugShowGitSync(branches: branches(ahead: 2, behind: 3), sync: sync, remoteURL: remote,
                               notice: GitSyncNotice(kind: .info, text: fetched))
        menuLog("diverged")
        try await shoot("branch-fetched")
        try headerCrop("branch-fetched")
        let pulled = GitSyncText.pulled(PulledReply(branch: "main", upstream: "origin/main", mode: .fastForward, commits: 3,
                                                    files: ["src/cart.ts", "src/pricing.ts", "README.md", "test/cart.test.ts", "package.json"], fileCount: 5))
        store.debugShowGitSync(branches: branches(ahead: 0, behind: 0), sync: sync, remoteURL: remote,
                               notice: GitSyncNotice(kind: .success, text: pulled))
        try await shoot("branch-pulled")
        try headerCrop("branch-pulled")
        let overwrite = ["src/cart.ts", "README.md", "src/format.ts", "test/cart.test.ts", "package.json", "tsconfig.json"]
        let refused = EngineMessages.refusal(code: "pull_would_overwrite", error: "pull_would_overwrite:" + overwrite.prefix(5).joined(separator: ", "),
                                             paths: overwrite)
        store.debugShowGitSync(branches: branches(ahead: 0, behind: 3), sync: sync, remoteURL: remote,
                               notice: .refusal(code: "pull_would_overwrite", text: refused, paths: overwrite),   // as AppState.pull
                               otherChanges: OtherChangeCounts(tracked: overwrite.count))   // the files it would overwrite: "Commit…" on (sweep 4.1)
        menuLog("behind")
        try await shoot("branch-refused")
        try headerCrop("branch-refused")
        var busy = sync
        busy.fetching = true
        store.debugShowGitSync(branches: branches(ahead: 0, behind: 3), sync: busy, remoteURL: remote, notice: nil)
        menuLog("fetching")
        try await shoot("branch-fetching")
        try headerCrop("branch-fetching")
        var failed = sync
        failed.lastFetchError = "fetch_failed:Could not resolve host: example.com"
        store.debugShowGitSync(branches: branches(ahead: 1, behind: 0), sync: failed, remoteURL: remote, notice: nil)
        menuLog("fetch-failed")
        var noUpstream = sync
        noUpstream.upstream = nil
        noUpstream.pullBlocker = .noUpstream
        store.debugShowGitSync(branches: [BranchInfo(name: "main", isCurrent: true, upstream: nil, ahead: 0, behind: 0, lastCommitDate: nil)],
                               sync: noUpstream, remoteURL: remote, notice: nil)
        menuLog("no-upstream")
        store.debugShowComposerState(working: true, files: [])
        var running = sync
        running.pullBlocker = .running
        store.debugShowGitSync(branches: branches(ahead: 2, behind: 3), sync: running, remoteURL: remote, notice: nil)
        menuLog("running")
        store.debugShowComposerState(working: false, files: [])
        store.debugShowGate(.idle)
    }

    /// §68.8 the commit sheet's "Other changes" on the demo project's own files (changed for it here: an edit, a rename,
    /// two new files), with pending review files and without a review — the default (none ticked, untracked hidden), and
    /// with the untracked files listed and two ticked. `composerbar-commit-<step>.png` (+ `-sheet`).
    private func commitOthersShots(_ window: NSWindow) async throws {
        guard let root = store.projectURL else { throw TourError("no project") }
        func runGit(_ args: String...) throws {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = ["-C", root.path] + args
            try process.run()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw TourError("git \(args.joined(separator: " ")) failed") }
        }
        let readme = root.appendingPathComponent("README.md")
        try (String(contentsOf: readme, encoding: .utf8) + "\n## Discount codes\n\nSAVE10 and FREESHIP — see docs/discounts.md.\n")
            .write(to: readme, atomically: true, encoding: .utf8)
        try runGit("mv", "src/format.ts", "src/money.ts")
        try FileManager.default.createDirectory(at: root.appendingPathComponent("docs"), withIntermediateDirectories: true)
        try "# Discount codes\n".write(to: root.appendingPathComponent("docs/discounts.md"), atomically: true, encoding: .utf8)
        try "export const seed = [];\n".write(to: root.appendingPathComponent("src/seed.ts"), atomically: true, encoding: .utf8)
        await store.refreshBranches()
        log("composerbar commit-others: state.commit.otherChanges "
            + (store.otherChangeCounts.map { "\($0.tracked) tracked, \($0.untracked) untracked" } ?? "none LOST"))
        // Pending review files (M28: listed and ticked, accepted as the commit goes) — the accepted list is the engine's
        // `commit.acceptedPaths`, which a made-up gate does not set.
        let pending = [ChangedFile(path: "src/pricing.ts", oldPath: nil, status: .modified, added: 14, deleted: 2, isBinary: false),
                       ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        store.debugShowGate(.reviewing, files: pending)
        try await sheetShot("composerbar-commit-others", on: window, CommitSheet())
        store.debugShowGate(.idle)
        try await sheetShot("composerbar-commit-others-only", on: window,
                            CommitSheet(showUntracked: true, extraTicked: ["README.md", "docs/discounts.md"]))
    }

    /// A regular chat's review at the laptop's 1000 × 637 and the smallest window: the diff pane beside the chat is ~300 pt,
    /// and its header's Accept must stay inside it (the secondary controls fold into "⋯"). `diff header` lines; CUT when
    /// Accept is past the pane's edge, LOST when no header showed. diff-header-<size>.png.
    private func diffHeaderChecks(_ window: NSWindow) async throws {
        let files = [ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        store.debugShowComposerState(working: false, files: files)
        store.selectedPath = "src/cart.ts"
        defer { store.debugShowGate(.idle) }
        for size in [NSSize(width: 1440, height: 900), NSSize(width: 1000, height: 637), NSSize(width: 900, height: 512)] {
            entry.model.debugAcceptFrame = .zero
            window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
            try await Task.sleep(for: .milliseconds(1500))
            let header = entry.model.debugDiffHeaderFrame, accept = entry.model.debugAcceptFrame
            let inside = accept.width > 0 && accept.minX >= header.minX - 0.5 && accept.maxX <= header.maxX + 0.5
            log("diff header \(Int(size.width))x\(Int(size.height)): pane header \(NSStringFromRect(header)), Accept \(NSStringFromRect(accept))"
                + (header.width <= 0 ? " — LOST (no diff header)" : inside ? " — Accept inside the pane" : " — CUT (Accept past the pane's edge)"))
            try write(try render(window), "diff-header-\(Int(size.width))x\(Int(size.height))")
        }
    }

    /// Korean typed into the focused message box, as the input method sends it: "ㅎ", "하", "한" as marked text, half a second
    /// for SwiftUI's updates and any focus logic to run, then "한" committed and "ㄱ", "그", "글" composed and committed — in an
    /// idle chat, with a review waiting (Accept & Continue beside the box) and while Claude works; each once as the input
    /// method's calls come (AppKit posts no text change for marked text) and once with a change notice after each. Then a
    /// draft SwiftUI sets mid-composition (a send) replaces the syllable, and a syllable left as text when the composition
    /// ends without a change notice (the keyboard leaving mid-syllable) reaches the draft. `composer ime` lines; LOST when
    /// the marked syllable was wiped, the box lost the keyboard, or the draft and the box disagree.
    private func composerImeChecks(_ window: NSWindow, box: ComposerNSTextView) async throws {
        let composer = entry.model.chatComposer
        let files = [ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        defer { store.debugShowGate(.idle) }
        let nowhere = NSRange(location: NSNotFound, length: 0)
        func compose(_ steps: [String], notices: Bool = false) async throws {
            for text in steps {
                box.setMarkedText(text, selectedRange: NSRange(location: (text as NSString).length, length: 0), replacementRange: nowhere)
                if notices { box.didChangeText() }
                try await Task.sleep(for: .milliseconds(40))
            }
            try await Task.sleep(for: .milliseconds(500))
        }
        func focusBox() async throws {
            setComposerText("", in: window)
            composer.inputFocused = true
            window.makeFirstResponder(box)
            try await Task.sleep(for: .milliseconds(400))
        }
        for state in ["idle", "review", "working"] {
            switch state {
            case "review": store.debugShowComposerState(working: false, files: files)
            case "working": store.debugShowComposerState(working: true, files: [])
            default: store.debugShowGate(.idle)
            }
            for notices in [false, true] {
                let step = "\(state)\(notices ? ", change notices" : "")"
                try await focusBox()
                func composing(_ marked: String, shown: String) {
                    let has = box.hasMarkedText(), focused = window.firstResponder === box
                    let now = has ? (box.string as NSString).substring(with: box.markedRange()) : ""
                    log("composer ime \(step) \"\(shown)\": box \"\(box.string)\", marked \"\(now)\", keyboard " + (focused ? "in the box" : "moved")
                        + (has && now == marked && box.string == shown && focused ? " — composing" : " — LOST"))
                }
                try await compose(["ㅎ", "하", "한"], notices: notices)
                composing("한", shown: "한")
                box.insertText("한", replacementRange: nowhere)
                try await compose(["ㄱ", "그", "글"], notices: notices)
                composing("글", shown: "한글")
                box.insertText("글", replacementRange: nowhere)
                try await Task.sleep(for: .milliseconds(500))
                let kept = composer.draft == "한글" && box.string == "한글" && !box.hasMarkedText() && window.firstResponder === box
                log("composer ime \(step) committed: draft \"\(composer.draft)\", box \"\(box.string)\"" + (kept ? " — kept" : " — LOST"))
            }
        }
        store.debugShowGate(.idle)
        // SwiftUI's own change mid-composition (the draft sent or replaced): it wins, the syllable goes.
        try await focusBox()
        box.insertText("한", replacementRange: nowhere)
        try await compose(["ㄱ", "그"])
        composer.draft = "보냄"
        try await Task.sleep(for: .milliseconds(500))
        let replaced = box.string == "보냄" && !box.hasMarkedText() && composer.draft == "보냄"
        log("composer ime draft set mid-composition: box \"\(box.string)\", draft \"\(composer.draft)\"" + (replaced ? " — replaced" : " — LOST"))
        // The composition ended without a change notice (unmarkText: AppKit when the keyboard leaves mid-syllable): the
        // syllable stays as text, and the draft has it too.
        try await focusBox()
        box.insertText("한", replacementRange: nowhere)
        try await compose(["ㄱ", "그", "글"])
        box.unmarkText()
        try await Task.sleep(for: .milliseconds(500))
        let agreed = !box.hasMarkedText() && composer.draft == "한글" && box.string == "한글"
        log("composer ime syllable left unmarked: box \"\(box.string)\", draft \"\(composer.draft)\"" + (agreed ? " — kept" : " — LOST"))
        try await focusBox()
    }

    /// What the terminal's input does, checked in the message box at the laptop size. `composer paste <source>`: ⌘V through
    /// the app's Edit menu, as the key goes, of what a screenshot, a browser's Copy Image, Preview and a Finder copy of an
    /// image file put on the pasteboard — a private pasteboard handed to the box, never the user's clipboard; LOST when no
    /// image was attached. `composer slash`: "/" typed opens the palette with every source a session lists, and the typed
    /// text filters it; LOST when the palette did not show or a command is missing, CUT when it shows fewer than three rows.
    private func composerTerminalChecks(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        guard let box = composerView(window) as? ComposerNSTextView else { return log("composer: no message box — LOST") }
        let composer = entry.model.chatComposer
        setComposerText("", in: window)
        try await composerImeChecks(window, box: box)

        // ⌘V of an image.
        let board = NSPasteboard(name: NSPasteboard.Name("rg-tour-paste-\(ProcessInfo.processInfo.processIdentifier)"))
        box.pasteboard = board
        defer { box.pasteboard = .general; board.releaseGlobally() }
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 8, pixelsHigh: 8, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                   isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
        guard let rep, let png = rep.representation(using: .png, properties: [:]), let tiff = rep.tiffRepresentation else {
            return log("composer paste: no test image — LOST")
        }
        let file = out.appendingPathComponent("paste-source.png")
        try png.write(to: file)
        let pasteItem = NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        let sources: [(String, (NSPasteboard) -> Void)] = [
            ("screenshot", { $0.setData(png, forType: .png); $0.setData(tiff, forType: .tiff) }),
            ("Preview", { $0.setData(tiff, forType: .tiff) }),
            ("browser Copy Image", { $0.setData(tiff, forType: .tiff); $0.setString("<img src=\"https://example.com/cat.png\">", forType: .html) }),
            ("Finder image file", { $0.writeObjects([file as NSURL]); $0.setString(file.lastPathComponent, forType: .string) }),
        ]
        for (name, fill) in sources {
            composer.images = []
            board.clearContents()
            fill(board)
            window.makeFirstResponder(box)
            let enabled = box.validateMenuItem(pasteItem)
            let key = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: window.windowNumber, context: nil, characters: "v", charactersIgnoringModifiers: "v",
                                       isARepeat: false, keyCode: 9)
            // The key goes through the menu bar when this window is the key window; a quiet run is never the active app (no
            // key window), so the menu item's action goes to the box itself — once Edit › Paste is on, as AppKit would.
            let isKey = NSApp.keyWindow === window
            let route: String
            if isKey, let key, NSApp.mainMenu?.performKeyEquivalent(with: key) == true {
                route = "through the Edit menu"
            } else if enabled {
                route = NSApp.sendAction(#selector(NSText.paste(_:)), to: box, from: pasteItem) ? "Edit › Paste's action sent to the box (no key window)" : "action not taken"
            } else {
                route = "not sent (Paste off)"
            }
            try await Task.sleep(for: .milliseconds(300))
            let attached = composer.images.count
            log("composer paste \(name): Edit › Paste \(enabled ? "on" : "off"), ⌘V \(route) — "
                + (attached == 1 ? "attached an image" : "LOST (\(attached) images\(composer.notice.map { ", notice: \($0)" } ?? ""))"))
        }
        composer.images = []
        composer.notice = nil

        // The slash palette as "/" is typed.
        store.debugShowCommands(Self.paletteCommands)
        let files = [ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
        for (state, working) in [("idle", false), ("working beside a review", true)] {
            if working { store.debugShowComposerState(working: true, files: files) }
            setComposerText("/", in: window)
            try await Task.sleep(for: .milliseconds(900))
            let frame = entry.model.debugPaletteFrame, rows = entry.model.debugPaletteRows
            let missing = Self.paletteCommands.map(\.name).filter { !rows.contains($0) }
            log("composer slash \"/\" (\(state)): palette \(NSStringFromRect(frame)) with \(rows.count) rows — "
                + (frame.height <= 0 ? "LOST (no palette)" : !missing.isEmpty ? "LOST (missing \(missing.joined(separator: ", ")))"
                   : frame.height < 120 ? "CUT (\(Int(frame.height)) pt)" : "every source listed"))
            try write(try render(window), "composer-slash-\(working ? "working" : "idle")")
        }
        for (typed, first) in [("/demo-sk", "demo-plugin:demo-skill"), ("/demo-skill", "demo-plugin:demo-skill"), ("/nested", "tools:nested"),
                               ("/summ", "mcp__acme-docs__summarize"), ("/PROJ", "proj-cmd"), ("/acme-review:", "acme-review:check")] {
            setComposerText(typed, in: window)
            try await Task.sleep(for: .milliseconds(500))
            let rows = entry.model.debugPaletteRows
            log("composer slash \"\(typed)\": " + (rows.first == first ? "\(first) first of \(rows.count)" : "LOST (first \(rows.first ?? "none"), want \(first))"))
        }
        setComposerText("", in: window)

        // §50.2: the queue above the box — what waits in Claude's turn, a queued message with Send now.
        store.debugShowComposerState(working: true, files: files)
        store.debugShowSteering([SteeringMessage(id: "tour-steer-1", text: "Also update the README with the new discount codes")])
        try await Task.sleep(for: .milliseconds(600))
        let steeringOnly = entry.model.debugQueueBarFrame
        log("composer queue (steering only): bar \(NSStringFromRect(steeringOnly))" + (steeringOnly.height > 0 ? " — shown" : " — LOST (no queue bar)"))
        store.enqueue("Then run the unit tests and fix what fails")
        try await Task.sleep(for: .milliseconds(900))
        let bar = entry.model.debugQueueBarFrame, send = entry.model.debugSendFrame
        let room = window.contentView?.bounds.size ?? .zero
        let inside = send.width > 0 && send.maxY <= room.height + 0.5 && send.maxX <= room.width + 0.5
        log("composer queue (steering + 1 queued): bar \(NSStringFromRect(bar)), send button \(NSStringFromRect(send))"
            + (bar.height <= 0 ? " — LOST (no queue bar)" : inside ? " — in the window" : " — OUT OF THE WINDOW"))
        if let id = store.queuedMessages.first?.id {
            log("composer queue: Send now on the queued message would \(String(describing: store.queuedSendNowAction(id: id)))")
        }
        // §50.3: a waiting message can be edited and taken back — the tools are on screen, inside the window.
        for (name, what) in [("steer.edit", "Edit on the message in Claude's turn"), ("steer.takeBack", "Take back on it"),
                             ("queued.edit", "Edit on the queued message"), ("queued.remove", "Remove on it")] {
            let frame = entry.model.debugQueueTools[name] ?? .zero
            let inWindow = frame.width > 0 && frame.maxX <= room.width + 0.5 && frame.minX >= -0.5
            log("composer queue tool \(name) (\(what)): \(NSStringFromRect(frame))" + (frame.width <= 0 ? " — LOST (not shown)" : inWindow ? " — shown" : " — OUT OF THE WINDOW"))
        }
        try write(try render(window), "composer-queue")
        // §56.2: ↑ in an empty box, as in the terminal, brings back everything waiting: the queued message comes back to
        // edit, and the turn's is taken back — this made-up one is not in the engine's list, so the engine says Claude read
        // it already and the box says so (only the queued one comes back).
        composer.notice = nil
        setComposerText("", in: window)
        window.makeFirstResponder(box)
        box.doCommand(by: #selector(NSResponder.moveUp(_:)))
        var notice: String?
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(100))
            notice = composer.notice
            if notice != nil, !box.string.isEmpty { break }
        }
        let pulled = box.string == "Then run the unit tests and fix what fails" && store.queuedMessages.isEmpty
        log("composer queue ↑: " + (pulled ? "the queued message is back in the box" : "LOST (box \"\(box.string)\", \(store.queuedMessages.count) queued)")
            + (notice == SteerTakeBackNotice.alreadyRead ? "; the box says the turn's one was read already" : " — LOST (notice \(notice ?? "none"))"))
        try write(try render(window), "composer-queue-up")
        composer.notice = nil
        store.debugShowSteering([])

        // §56.2: Esc while Claude works with a message queued: the turn stops and the queued message comes back in front of
        // what is typed (no turn runs in the engine here, so it gives back nothing of the turn's). One main-actor step from
        // the made-up working state to Esc: an engine snapshot in between would let the queue send it for real.
        setComposerText("and keep the changelog short", in: window)
        store.debugShowComposerState(working: true, files: files)
        store.enqueue("Run the linter too")
        let queuedBeforeEsc = store.queuedMessages.count
        box.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        let wanted = "Run the linter too\n\nand keep the changelog short"
        for _ in 0..<40 where box.string != wanted {
            try await Task.sleep(for: .milliseconds(100))
        }
        let given = box.string == wanted && store.queuedMessages.isEmpty
        log("composer Esc (\(queuedBeforeEsc) queued, text typed): " + (given ? "the queued message is back in front of the typed text, the queue empty"
                                                       : "LOST (box \"\(box.string)\", \(store.queuedMessages.count) queued)"))
        try write(try render(window), "composer-esc")
        store.clearQueue()
        store.debugShowGate(.idle)
        setComposerText("", in: window)

        // §56.1 /btw: asked on the side of the live session; the answer opens over the box, Esc closes it, `/btw` alone
        // brings it back, ↩ in the empty box closes it again.
        setComposerText("/btw What is 2 + 2? Answer with the number only.", in: window)
        box.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        var answer: BtwAnswer?
        for _ in 0..<900 {
            if case let .answered(a) = store.btwOverlay { answer = a; break }
            if store.btwFailure != nil { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        try await Task.sleep(for: .milliseconds(600))
        let btwFrame = entry.model.debugBtwFrame
        let btwInside = btwFrame.width > 0 && btwFrame.maxX <= room.width + 0.5 && btwFrame.minY >= -0.5
        log("composer /btw: " + (answer.map { "answered \($0.viaFork ? "by a fork" : "by the live session") (\"\($0.answer.prefix(40))\"), box \"\(box.string)\"" }
                                ?? "LOST (\(store.btwFailure?.text ?? "no answer"))")
            + ", overlay \(NSStringFromRect(btwFrame))" + (btwInside ? " — shown" : " — LOST (not in the window)"))
        try write(try render(window), "composer-btw")
        box.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        try await Task.sleep(for: .milliseconds(300))
        let escClosed = store.btwOverlay == nil
        setComposerText("/btw", in: window)
        try await Task.sleep(for: .milliseconds(300))
        box.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        try await Task.sleep(for: .milliseconds(300))
        var again = false
        if case .answered = store.btwOverlay { again = box.string.isEmpty }
        box.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        try await Task.sleep(for: .milliseconds(300))
        let enterClosed = store.btwOverlay == nil
        log("composer /btw keys: Esc " + (escClosed ? "closed it" : "LOST (still open)") + ", /btw alone " + (again ? "showed it again" : "LOST")
            + ", ↩ in the empty box " + (enterClosed ? "closed it" : "LOST (still open)"))
        store.dismissBtw()
        try await composerMcpChecks(window, box: box)
    }

    /// §56.4 `/mcp` against the live session: two made-up servers added for this session only (nothing written to disk) —
    /// "acme-docs", a tiny stdio server this tour writes (node, two tools), and "acme-tickets", which exits at once (failed).
    /// The list is filtered to "acme" (the account may bring servers of its own, e.g. claude.ai's — never touched here).
    /// `/mcp` in the palette, ↩ opening the list, ↩ reconnecting (the row's spinner, then Connected), ⌥↩ off and on, `/mcp
    /// disable|enable <name>` typed out, a name that matches none, the filter, ⇥ completing, Esc, and the empty states once
    /// both are removed (`composer /mcp` lines; composer-mcp-*.png). LOST when a step did not end as it should.
    private func composerMcpChecks(_ window: NSWindow, box: NSTextView) async throws {
        let composer = entry.model.chatComposer
        let mcp = store.mcp
        let room = window.contentView?.bounds.size ?? .zero
        let path = (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map { "\($0)/node" }
        guard let node = path.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            return log("composer /mcp: no node on PATH — LOST")
        }
        let server = out.appendingPathComponent("acme-docs-mcp.cjs")
        try Self.tinyMcpServer.write(to: server, atomically: true, encoding: .utf8)
        func settle(_ name: String, seconds: Int = 30, until done: (McpServerInfo) -> Bool) async throws -> McpServerInfo? {
            for _ in 0..<(seconds * 10) {
                if !mcp.busy.contains(name), let s = mcp.server(name), done(s) { return s }
                try await Task.sleep(for: .milliseconds(100))
            }
            return mcp.server(name)
        }
        func press(_ selector: Selector) async throws {
            box.doCommand(by: selector)
            try await Task.sleep(for: .milliseconds(150))
        }
        func shown() -> (CGRect, [String], Bool) {
            let frame = entry.model.debugMcpFrame
            return (frame, entry.model.debugMcpRows, frame.height > 0 && frame.maxX <= room.width + 0.5 && frame.minY >= -0.5)
        }
        if let error = await mcp.add(name: "acme-docs", scope: .session, config: .stdio(command: node, args: [server.path])) {
            return log("composer /mcp: adding acme-docs refused (\(error)) — LOST")
        }
        _ = await mcp.add(name: "acme-tickets", scope: .session, config: .stdio(command: node, args: ["-e", "process.exit(3)"]))
        mcp.dismissError()
        let docs = try await settle("acme-docs") { $0.status == .connected }
        let tickets = try await settle("acme-tickets", seconds: 10) { $0.status != .pending }
        let others = mcp.servers.filter { !$0.name.hasPrefix("acme-") }.count
        log("composer /mcp servers: acme-docs \(docs.map { "\($0.status.rawValue), \($0.toolCount ?? -1) tools" } ?? "missing")"
            + ", acme-tickets \(tickets?.status.rawValue ?? "missing"), \(others) of the account's own" + (docs?.status == .connected ? "" : " — LOST (acme-docs not connected)"))

        // `/mcp` in the slash palette; ↩ opens the list (the account's servers too), then "acme" filters it.
        setComposerText("/mcp", in: window)
        try await Task.sleep(for: .milliseconds(500))
        let paletteFirst = entry.model.debugPaletteRows.first
        try await press(#selector(NSResponder.insertNewline(_:)))
        try await Task.sleep(for: .milliseconds(1200))
        let (allFrame, allRows, allInside) = shown()
        log("composer /mcp: the palette lists /mcp " + (paletteFirst == "mcp" ? "first" : "LOST (first \(paletteFirst ?? "none"))")
            + ", ↩ → box \"\(box.string)\", list \(NSStringFromRect(allFrame)) rows \(allRows.count)"
            + (allRows.starts(with: ["acme-docs", "acme-tickets"]) && allRows.count == 2 + others && allInside ? " — shown" : " — LOST (\(allRows))"))
        setComposerText("/mcp acme", in: window)
        try await Task.sleep(for: .milliseconds(800))
        let (listFrame, rows, listInside) = shown()
        log("composer /mcp acme: list \(NSStringFromRect(listFrame)) rows \(rows)" + (rows == ["acme-docs", "acme-tickets"] && listInside ? " — shown" : " — LOST"))
        try write(try render(window), "composer-mcp-list")

        // ↩ reconnects the selected row: its spinner, then its status.
        composer.mcpIndex = 0
        box.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        var spun = false
        for _ in 0..<100 where !spun {
            spun = mcp.busy.contains("acme-docs")
            if !spun { try await Task.sleep(for: .milliseconds(5)) }
        }
        if spun { try write(try render(window), "composer-mcp-busy") }
        let reconnected = try await settle("acme-docs") { $0.status == .connected }
        log("composer /mcp ↩: " + (spun ? "spinner on acme-docs" : "no spinner seen (it answered at once)") + ", then \(reconnected?.status.rawValue ?? "missing")"
            + ", box \"\(box.string)\"" + (reconnected?.status == .connected && box.string == "/mcp acme" && mcp.errorText == nil ? " — reconnected" : " — LOST (\(mcp.errorText ?? "-"))"))

        // ⌥↩ (the list's key) turns it off, then on again.
        guard let command = composer.mcpCommand(store) else { return log("composer /mcp: the list closed — LOST") }
        _ = composer.handleMcpKey(.optionEnter, store: store, command: command)
        let off = try await settle("acme-docs") { $0.isOff }
        try await Task.sleep(for: .milliseconds(400))
        try write(try render(window), "composer-mcp-off")
        _ = composer.handleMcpKey(.optionEnter, store: store, command: command)
        let on = try await settle("acme-docs") { !$0.isOff && $0.status == .connected }
        log("composer /mcp ⌥↩: " + (off?.isOff == true ? "turned off" : "LOST (not off)") + ", again " + (on?.status == .connected ? "on and connected" : "LOST (\(on?.status.rawValue ?? "missing"))"))

        // Typed out: `/mcp disable <name>` / `/mcp enable <name>` run at once; an unknown name says so.
        setComposerText("/mcp disable acme-docs", in: window)
        box.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        let typedNotice = composer.notice
        try await Task.sleep(for: .milliseconds(150))
        let emptied = box.string.isEmpty
        let disabled = try await settle("acme-docs") { $0.isOff }
        try await Task.sleep(for: .milliseconds(300))
        let doneNotice = composer.notice
        try write(try render(window), "composer-mcp-typed")
        setComposerText("/mcp enable acme-docs", in: window)
        try await press(#selector(NSResponder.insertNewline(_:)))
        let enabled = try await settle("acme-docs") { !$0.isOff && $0.status == .connected }
        setComposerText("/mcp reconnect nothing-here", in: window)
        try await press(#selector(NSResponder.insertNewline(_:)))
        let unknown = composer.notice ?? ""
        log("composer /mcp typed: disable → \(disabled?.isOff == true && emptied ? "off, box emptied" : "LOST") (notice \"\(typedNotice ?? "-")\" then \"\(doneNotice ?? "-")\")"
            + ", enable → \(enabled?.status == .connected ? "connected" : "LOST")"
            + ", unknown name → " + (unknown.contains("nothing-here") ? "\"\(unknown)\"" : "LOST (\(unknown))"))
        composer.notice = nil

        // The filter, ⇥ completing the name, Esc closing.
        setComposerText("/mcp tick", in: window)
        try await Task.sleep(for: .milliseconds(500))
        let filtered = entry.model.debugMcpRows
        try await press(#selector(NSResponder.insertTab(_:)))
        let completed = box.string
        try await press(#selector(NSResponder.cancelOperation(_:)))
        try await Task.sleep(for: .milliseconds(300))
        let closed = box.string.isEmpty && entry.model.debugMcpFrame.height <= 0
        log("composer /mcp keys: \"tick\" → \(filtered)" + (filtered == ["acme-tickets"] ? "" : " LOST")
            + ", ⇥ → \"\(completed)\"" + (completed == "/mcp acme-tickets" ? "" : " LOST")
            + ", esc " + (closed ? "closed it" : "LOST (box \"\(box.string)\")"))

        // Both removed: nothing matches "acme"; with no server at all, "No MCP servers" and its way to Settings.
        for name in ["acme-docs", "acme-tickets"] { if let s = mcp.server(name) { await mcp.remove(s) } }
        let gone = !mcp.servers.contains { $0.name.hasPrefix("acme-") }
        setComposerText("/mcp acme", in: window)
        try await Task.sleep(for: .milliseconds(1000))
        let (noMatchFrame, noMatchRows, _) = shown()
        log("composer /mcp after removing both: \(gone ? "gone" : "LOST (still listed)"), \"acme\" → list \(NSStringFromRect(noMatchFrame))"
            + (noMatchFrame.height > 0 && noMatchRows.isEmpty ? " — “No server matches” shown" : " — LOST (\(noMatchRows))"))
        if mcp.servers.isEmpty {
            setComposerText("/mcp ", in: window)
            try await Task.sleep(for: .milliseconds(1000))
            let (emptyFrame, emptyRows, _) = shown()
            log("composer /mcp empty: list \(NSStringFromRect(emptyFrame))" + (emptyFrame.height > 0 && emptyRows.isEmpty ? " — “No MCP servers” shown" : " — LOST"))
            try write(try render(window), "composer-mcp-empty")
        } else {
            try write(try render(window), "composer-mcp-nomatch")
            log("composer /mcp empty: not checked — the account has \(mcp.servers.count) servers of its own")
        }
        setComposerText("", in: window)
    }

    /// The tour's own MCP server: newline-delimited JSON-RPC on stdio, two tools, nothing else.
    private static let tinyMcpServer = #"""
    const readline = require("node:readline");
    const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
    const tools = [
      { name: "search", description: "Search the docs", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
      { name: "page", description: "Read a page", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
    ];
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === undefined) return;
      if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-06-18",
          capabilities: { tools: {} }, serverInfo: { name: "acme-docs", version: "1.0.0" } } });
      } else if (msg.method === "tools/list") {
        send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
      } else if (msg.method === "ping") {
        send({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
      }
    });
    """#

    /// What a session with the user's settings lists (made-up names): built-in, mine, the project's, a plugin's skill with its
    /// short alias, a plugin command, a command in a subfolder, an MCP prompt.
    private static let paletteCommands: [SlashCommandInfo] = [
        SlashCommandInfo(name: "compact", description: "Clear the history but keep a summary", source: .builtin),
        SlashCommandInfo(name: "my-skill", description: "My own skill", source: .user),
        SlashCommandInfo(name: "tools:nested", description: "A command in a subfolder", source: .user),
        SlashCommandInfo(name: "proj-cmd", description: "The project's command", source: .project),
        SlashCommandInfo(name: "demo-plugin:demo-skill", description: "A plugin's skill", source: .plugin, plugin: "demo-plugin", aliases: ["demo-skill"]),
        SlashCommandInfo(name: "acme-review:check", description: "A plugin's command", source: .plugin, plugin: "acme-review"),
        SlashCommandInfo(name: "mcp__acme-docs__summarize", description: "Summarize a page", source: .mcp, server: "acme-docs"),
    ]

    private func blankOnly() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        store.debugHandle((1...20).flatMap { Self.turnEvents($0, root: root) })
        try await Task.sleep(for: .milliseconds(1500))
        try await blankChecks(window)
    }

    /// The chat column in windows taller than the laptop's (a 1440 pt display's): a turn streamed in (shot while it
    /// streams), subagents' calls coming in, the diff pane, a review, the app hidden and back, the window minimised and
    /// back, a resize, a new chat and back. `blank-<size>-<n>-<step>.png`; the log's `chat:` line says "BLANK" when the
    /// transcript draws nothing, its `column:` line "OUT OF THE WINDOW" when the composer's send button is not in it.
    private func blankChecks(_ window: NSWindow) async throws {
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        let visible = window.screen?.visibleFrame ?? window.frame
        let sizes = [NSSize(width: 1257, height: 1104), NSSize(width: min(visible.width, 1600), height: visible.height)]
        var shot = 0
        func capture(_ label: String, _ step: String) async throws {
            shot += 1
            let image = try render(window)
            try write(image, "blank-\(label)-\(shot)-\(step)")
            logTranscript(image)
            let send = entry.model.debugSendFrame
            let room = window.contentView?.bounds.size ?? .zero
            let inside = send.width > 0 && send.minX >= -0.5 && send.minY >= -0.5 && send.maxX <= room.width + 0.5 && send.maxY <= room.height + 0.5
            log("column \(step): send button \(NSStringFromRect(send)) in \(NSStringFromSize(room))" + (inside ? " — in the window" : " — OUT OF THE WINDOW"))
        }
        /// `events` streamed while the shot is taken halfway through, then once more after they are in.
        func streamed(_ label: String, _ step: String, _ events: [EngineEvent]) async throws {
            let half = events.count / 2
            try await stream(Array(events.prefix(half)))
            try await capture(label, "\(step)-streaming")
            try await stream(Array(events.dropFirst(half)))
            try await Task.sleep(for: .milliseconds(1200))
            try await capture(label, "\(step)-streamed")
        }
        let agents = ["toolu_blank_agent_1", "toolu_blank_agent_2"]
        var turn = 40
        for size in sizes {
            let label = "\(Int(size.width))x\(Int(size.height))"
            window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - size.height), size: size), display: true)
            try await Task.sleep(for: .milliseconds(1500))
            log("blank \(label): frame \(NSStringFromRect(window.frame))")
            try await capture(label, "resized")
            store.debugShowGate(.running)
            turn += 1
            try await streamed(label, "turn", Self.turnEvents(turn, root: root))
            // Subagents at work: their calls come into their groups.
            turn += 1
            var events: [EngineEvent] = [.userMessage(text: "Review the cart with two agents", turn: turn)]
            events += agents.enumerated().map { i, id in
                .toolUse(id: id, name: "Agent", input: .object(["subagent_type": .string(i == 0 ? "code-reviewer" : "test-engineer"),
                                                                "description": .string("Review \(i)"), "run_in_background": .bool(true)]), file: nil)
            }
            for i in 0..<8 {
                for agent in agents {
                    let id = "\(agent)_call_\(turn)_\(i)"
                    events += [.toolUse(id: id, name: "Read", input: .object(["file_path": .string("\(root)/src/cart.ts")]), file: "\(root)/src/cart.ts",
                                        info: ToolUseInfo(parentToolUseId: agent)),
                               .toolResult(toolUseId: id, isError: false, preview: "\(i) lines", info: ToolResultInfo(parentToolUseId: agent))]
                }
            }
            events += agents.map { .toolResult(toolUseId: $0, isError: false, preview: "done", info: { var i = ToolResultInfo(); i.agentEnded = true; return i }()) }
            try await streamed(label, "agents", events)
            store.debugShowGate(.idle)
            entry.model.toggleDiffTick += 1   // ⌘⇧D
            try await Task.sleep(for: .milliseconds(1200))
            try await capture(label, "diff-open")
            entry.model.toggleDiffTick += 1
            try await Task.sleep(for: .milliseconds(1200))
            try await capture(label, "diff-closed")
            let files = [ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 9, deleted: 3, isBinary: false)]
            store.debugShowGate(.reviewing, files: files)
            try await Task.sleep(for: .milliseconds(1200))
            try await capture(label, "review")
            store.debugShowGate(.idle)
            try await Task.sleep(for: .milliseconds(1200))
            try await capture(label, "reviewed")
            if ScreenshotTour.quiet {   // hiding and minimising animate where the user sees them (the Dock): SHOTS_VISIBLE=1
                log("blank \(label): hidden / minimised steps skipped (quiet run)")
            } else {
                NSApp.hide(nil)
                try await Task.sleep(for: .milliseconds(1200))
                NSApp.unhide(nil)
                window.orderFrontRegardless()
                try await Task.sleep(for: .milliseconds(1500))
                try await capture(label, "unhidden")
                window.miniaturize(nil)
                try await Task.sleep(for: .milliseconds(1500))
                window.deminiaturize(nil)
                try await Task.sleep(for: .milliseconds(1500))
                try await capture(label, "deminiaturized")
            }
            window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
            try await Task.sleep(for: .milliseconds(1200))
            window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - size.height), size: size), display: true)
            try await Task.sleep(for: .milliseconds(1200))
            try await capture(label, "resized-back")
        }
        // Moved to each other display (another backing scale: a 1x monitor beside a Retina one) and back, a turn streamed there.
        let home = window.screen
        for (i, screen) in NSScreen.screens.enumerated() where screen != home {
            let label = "screen\(i)-\(Int(screen.backingScaleFactor))x"
            let room = screen.visibleFrame
            let size = NSSize(width: min(1257, room.width), height: min(1104, room.height))
            window.setFrame(NSRect(origin: NSPoint(x: room.minX, y: room.maxY - size.height), size: size), display: true)
            try await Task.sleep(for: .milliseconds(1500))
            log("blank \(label): frame \(NSStringFromRect(window.frame)), on \(window.screen.map { NSStringFromRect($0.frame) } ?? "?") at \(window.backingScaleFactor)x")
            try await capture(label, "moved")
            store.debugShowGate(.running)
            turn += 1
            try await streamed(label, "turn", Self.turnEvents(turn, root: root))
            store.debugShowGate(.idle)
            window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - sizes[0].height), size: sizes[0]), display: true)
            try await Task.sleep(for: .milliseconds(1500))
            try await capture(label, "moved-back")
        }
        // A new chat (the engine's), turns in it, and back to the chat before it (shown read-only from its saved rows).
        window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - sizes[0].height), size: sizes[0]), display: true)
        let before = store.currentSessionId
        if await store.newClassicChat() {
            try await wait("new chat", timeout: 30) { $0.currentSessionId != before && $0.currentSessionId != nil }
            try await Task.sleep(for: .milliseconds(1200))
            try await capture("new-chat", "new-chat")
            // Its rows grow past the view's height, a turn at a time (a short chat sits at the bottom until then).
            for n in 1...5 {
                store.debugShowGate(.running)
                turn += 1
                try await streamed("new-chat", "turn-\(n)", Self.turnEvents(turn, root: root))
                store.debugShowGate(.idle)
            }
            if let before {
                await store.viewChat(id: before)
                try await Task.sleep(for: .milliseconds(1500))
                try await capture("new-chat", "view-before")
                store.stopViewing()
                try await Task.sleep(for: .milliseconds(1500))
                try await capture("new-chat", "back")
            }
        } else {
            log("blank: no new chat (\(store.newChatBlocker ?? "refused"))")
        }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(800))
    }

    /// `SHOTS_LAYOUT=scrolldown`: a reader scrolls down a long chat as with a trackpad — 40 pt steps every 16 ms, a gesture
    /// that begins, changes and ends — from ~5 000 pt above the newest row to it, idle and while Claude streams, at 1000 × 637
    /// with and without the diff pane and in a tall window. The clip's offset is read every 4 ms; any move up the reader did
    /// not make is a jump ("JUMP" in the `scrolldown:` line).
    private func scrollDownChecks() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        store.debugHandle((1...60).flatMap { Self.turnEvents($0, root: root) })
        // Agents' groups among the rows (finished), as a long session has.
        for n in 61...64 {
            let agent = "toolu_down_agent_\(n)"
            var events: [EngineEvent] = [.userMessage(text: "Check the cart with an agent (\(n))", turn: n),
                                         .toolUse(id: agent, name: "Agent", input: .object(["subagent_type": .string("code-reviewer"), "description": .string("Review \(n)")]), file: nil)]
            for i in 0..<12 {
                let id = "\(agent)_call_\(i)"
                events += [.toolUse(id: id, name: "Read", input: .object(["file_path": .string("\(root)/src/cart.ts")]), file: "\(root)/src/cart.ts", info: ToolUseInfo(parentToolUseId: agent)),
                           .toolResult(toolUseId: id, isError: false, preview: "\(i) lines", info: ToolResultInfo(parentToolUseId: agent))]
            }
            events.append(.toolResult(toolUseId: agent, isError: false, preview: "done", info: { var i = ToolResultInfo(); i.agentEnded = true; return i }()))
            store.debugHandle(events + Self.turnEvents(n, root: root).dropFirst())
        }
        try await Task.sleep(for: .milliseconds(1500))
        let visible = window.screen?.visibleFrame ?? window.frame
        var turn = 70
        for (label, size, diff) in [("1000x637", NSSize(width: 1000, height: 637), false), ("1000x637-diff", NSSize(width: 1000, height: 637), true),
                                    ("1257x1104", NSSize(width: 1257, height: 1104), false)] {
            window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - size.height), size: size), display: true)
            if diff { entry.model.toggleDiffTick += 1 }
            try await Task.sleep(for: .milliseconds(1500))
            transcript = nil
            guard let chat = Self.chatScrollView(try scrollViews(window)) else { log("scrolldown: no chat scroll view"); continue }
            for streaming in [false, true] {
                // ~5 000 pt above the end (where a reader left it), then let it settle.
                let clip = chat.contentView
                clip.scroll(to: NSPoint(x: 0, y: max(0, (chat.documentView?.frame.height ?? 0) - clip.bounds.height - 5000)))
                chat.reflectScrolledClipView(clip)
                try await Task.sleep(for: .milliseconds(900))
                // While the reader is up there, Claude's turns add rows below (more than the rows made at once).
                entry.model.chatTranscript.follow = false
                for _ in 0..<16 { turn += 1; store.debugHandle(Self.turnEvents(turn, root: root)) }
                try await Task.sleep(for: .milliseconds(900))
                var samples: [(y: CGFloat, h: CGFloat)] = []
                let sampler = Task { @MainActor in
                    while !Task.isCancelled {
                        samples.append((chat.contentView.bounds.minY, chat.documentView?.frame.height ?? 0))
                        try? await Task.sleep(for: .milliseconds(4))
                    }
                }
                var streamer: Task<Void, Never>?
                if streaming {
                    store.debugShowGate(.running)
                    turn += 1
                    let events = Self.turnEvents(turn, root: root) + Self.turnEvents(turn + 100, root: root)
                    streamer = Task { @MainActor in
                        for event in events {
                            guard !Task.isCancelled else { return }
                            store.debugHandle([event])
                            try? await Task.sleep(for: .milliseconds(40))
                        }
                    }
                }
                var visual = ""
                if streaming {
                    try await gesture(chat, by: -40) {   // down to the end, and a few steps more against it
                        (chat.documentView?.frame.height ?? 0) - clip.bounds.maxY < 2
                    }
                } else {
                    visual = try await visualGesture(chat)
                }
                try await Task.sleep(for: .milliseconds(800))
                sampler.cancel()
                streamer?.cancel()
                store.debugShowGate(.idle)
                // A jump: the view went further from the newest row than the reader took it — the rows shown moved down under
                // the view (the distance to the content's end grew) while nothing was added (idle), or with the offset going
                // up. A content that shrinks above the view at its end keeps showing the end: not a jump.
                let vis = chat.contentView.bounds.height
                var jumps: [String] = []
                for (i, (a, b)) in zip(samples, samples.dropFirst()).enumerated() {
                    let ea = a.h - a.y - vis, eb = b.h - b.y - vis
                    if eb > ea + 4, !streaming || b.y < a.y - 4 {
                        jumps.append("#\(i) end \(Int(ea))→\(Int(eb)) y \(Int(a.y))→\(Int(b.y)) h \(Int(a.h))→\(Int(b.h))")
                    }
                }
                let end = samples.last.map { Int($0.h - $0.y - vis) } ?? -1
                log("scrolldown \(label)\(streaming ? ", streaming" : ", idle"): \(samples.count) samples, \(jumps.count) jumps in the geometry, \(end) pt from the end, "
                    + "following \(entry.model.chatTranscript.follow ? "yes" : "no")" + (jumps.isEmpty ? "" : " (" + jumps.prefix(6).joined(separator: " | ") + ")")
                    + (streaming ? (jumps.isEmpty ? " — steady" : " — JUMP") : "; " + visual))
                try await Task.sleep(for: .milliseconds(1500))
            }
            if diff { entry.model.toggleDiffTick += 1; try await Task.sleep(for: .milliseconds(1200)) }
        }
        try write(try render(window), "scrolldown")
    }

    /// The idle scroll down, watched: the clip moved down 40 pt a step to the end, the view drawn after each step and matched
    /// with the one before — what is shown must move up by the 40 pt the reader scrolled, no more, no less ("JUMP" otherwise:
    /// the rows shown moved under the reader). The geometry alone cannot tell rows made below the view from a move above it.
    private func visualGesture(_ chat: NSScrollView) async throws -> String {
        let state = entry.model.chatTranscript
        state.userScrolling = true
        defer {
            state.userScrolling = false
            state.follow = state.nearBottom
            if state.follow { state.unseen = 0 }
        }
        func rows() -> [[Double]] {
            let rect = chat.contentView.frame
            guard let rep = chat.bitmapImageRepForCachingDisplay(in: rect) else { return [] }
            chat.cacheDisplay(in: rect, to: rep)
            let scale = Double(rep.pixelsHigh) / Double(rect.height)
            return (0..<Int(rect.height)).map { y in
                let py = min(rep.pixelsHigh - 1, Int(Double(y) * scale))
                return (0..<16).map { bin in
                    var sum = 0.0
                    for k in 0..<4 {
                        let px = min(rep.pixelsWide - 1, (bin * 4 + k) * rep.pixelsWide / 64)
                        sum += Double(rep.colorAt(x: px, y: py)?.brightnessComponent ?? 0)
                    }
                    return sum / 4
                }
            }
        }
        /// How well `b` is `a` moved up by `s` pt (mean difference over the overlap; 0 is identical), nil without overlap.
        func mismatch(_ a: [[Double]], _ b: [[Double]], _ s: Int) -> Double? {
            var diff = 0.0, n = 0
            for i in stride(from: 0, to: b.count, by: 3) where i + s >= 0 && i + s < a.count {
                for j in 0..<16 { diff += abs(a[i + s][j] - b[i][j]) }
                n += 1
            }
            return n > b.count / 9 ? diff / Double(n * 16) : nil
        }
        /// How far the picture moved up from `a` to `b` (pt), and how well it matched.
        func shift(_ a: [[Double]], _ b: [[Double]]) -> (Int, Double) {
            var best = (0, Double.infinity)
            for s in -120...240 { if let d = mismatch(a, b, s), d < best.1 { best = (s, d) } }
            return best
        }
        /// A picture with nothing drawn in it (every band within a few percent of one brightness): a blank view, where any
        /// move matches — not a move of the rows.
        func blank(_ rows: [[Double]]) -> Bool {
            let all = rows.flatMap { $0 }
            guard let lo = all.min(), let hi = all.max() else { return true }
            return hi - lo < 0.05
        }
        var before = rows()
        var steps = 0, off: [String] = [], blanks: [String] = [], nudges: [String] = []
        // How far the rows shown have drifted from where the reader's scroll put them, over steps that did not match.
        var drift = 0, worstDrift = 0
        while steps < 400 {
            let clip = chat.contentView
            let end = max(0, (chat.documentView?.frame.height ?? 0) - clip.bounds.height)
            let from = clip.bounds.minY
            let to = min(end, from + 40)
            if to - from < 1 { break }
            clip.scroll(to: NSPoint(x: 0, y: to))
            chat.reflectScrolledClipView(clip)
            try await Task.sleep(for: .milliseconds(16))
            let after = rows()
            // What the clip really moved (at the end it stops short of the 40 pt when the content got shorter meanwhile).
            let expected = Int((chat.contentView.bounds.minY - from).rounded())
            if blank(after) {
                blanks.append("step \(steps) (\(Int(end - to)) pt from the end)")
            } else if !blank(before) {
                let (moved, err) = shift(before, after)
                // Off: the scrolled distance matches clearly worse than another (repeated rows can match several shifts as well).
                let atExpected = mismatch(before, after, expected) ?? .infinity
                let line = "step \(steps): moved \(moved) pt of \(expected) (match \(String(format: "%.3f", err)) there, \(String(format: "%.3f", atExpected)) at \(expected), \(Int(end - to)) pt from the end)"
                if abs(moved - expected) > 6 && atExpected > err + 0.01 {
                    // The rows shown moved by more or less than the scroll: the lazy stack placing rows above at their real height
                    // nudges them a few points (and back); the reader is thrown only when that adds up.
                    drift += moved - expected
                    worstDrift = max(worstDrift, abs(drift))
                    if abs(drift) > 80 { off.append(line) } else { nudges.append(line) }
                } else if err > 0.15 {
                    off.append(line)   // no shift matches: the picture was replaced
                } else {
                    drift = 0
                }
            }
            before = after
            steps += 1
        }
        return "\(steps) steps watched, \(off.count) off, \(nudges.count) nudged (at most \(worstDrift) pt), \(blanks.count) blank"
            + (nudges.isEmpty ? "" : " [" + nudges.prefix(3).joined(separator: " | ") + "]")
            + (blanks.isEmpty ? "" : " — BLANK: " + blanks.prefix(6).joined(separator: ", "))
            + (off.isEmpty ? (blanks.isEmpty ? " — steady" : "") : " — JUMP: " + off.prefix(6).joined(separator: " | "))
    }

    /// A trackpad gesture on `chat`: the clip moved `by` pt (positive: up) every 16 ms until `done` and eight steps more.
    private func gesture(_ chat: NSScrollView, by: Int32, until done: () -> Bool) async throws {
        // As AppKit moves the clip for a trackpad gesture, with the transcript told the user is scrolling (its scroll phase):
        // synthesised wheel events do not reach a window that is not in front.
        let state = entry.model.chatTranscript
        state.userScrolling = true
        var extra = 8
        for _ in 0..<400 {
            if done() { extra -= 1 }
            if extra == 0 { break }
            let clip = chat.contentView
            let end = max(0, (chat.documentView?.frame.height ?? 0) - clip.bounds.height)
            clip.scroll(to: NSPoint(x: 0, y: min(end, max(0, clip.bounds.minY - CGFloat(by)))))
            chat.reflectScrolledClipView(clip)
            try await Task.sleep(for: .milliseconds(16))
        }
        // The gesture ends: the transcript's own idle handling (follow when at the bottom).
        state.userScrolling = false
        state.follow = state.nearBottom
        if state.follow { state.unseen = 0 }
    }

    /// `SHOTS_LAYOUT=cpu`: what the main thread spends while Claude works and nothing changes on screen but the HUD's clock and
    /// the live agents' dots — a long chat (60 turns), the window 1257 × 1104, in front and behind another app — and how late a
    /// job queued on it runs (a tab switch's rows wait for that). `cpu:` lines in tour.log.
    private func cpuChecks(longTurns: Int = 0) async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        // A quiet window is never drawn by AppKit: drawn here at the screen's pace, so what is measured includes the layout
        // and drawing a window on screen does every frame.
        let pump = ScreenshotTour.quiet ? Self.drawAtScreenPace(window) : nil
        defer { pump?.invalidate() }
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        let visible = window.screen?.visibleFrame ?? window.frame
        window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - 1104), size: NSSize(width: 1257, height: 1104)), display: true)
        store.debugHandle((1...60).flatMap { Self.turnEvents($0, root: root) })
        try await Task.sleep(for: .milliseconds(2500))
        // A long session: turns that come one after another while the chat stays open (followed), each with an agent's group.
        for turn in 61..<(61 + longTurns) {
            let agent = "toolu_long_agent_\(turn)"
            store.debugHandle(Self.turnEvents(turn, root: root) + [
                .toolUse(id: agent, name: "Agent", input: .object(["subagent_type": .string("code-reviewer"), "description": .string("Review \(turn)")]), file: nil),
                .toolResult(toolUseId: agent, isError: false, preview: "done", info: { var i = ToolResultInfo(); i.agentEnded = true; return i }())])
            try await Task.sleep(for: .milliseconds(60))
        }
        if longTurns > 0 {
            try await Task.sleep(for: .milliseconds(2500))
            log("cpu long session: \(store.transcript.count) rows after \(longTurns) turns came in")
        }
        let agentIds = ["toolu_cpu_agent_1", "toolu_cpu_agent_2", "toolu_cpu_agent_3"]
        let started = Date()
        let agents = agentIds.enumerated().map { i, id in
            AgentNode(id: "agent-\(i)", toolUseId: id, type: "code-reviewer", description: "Review \(i)", status: .running, isBackground: true,
                      startedAt: started.timeIntervalSince1970 * 1000)
        }
        /// The main thread's CPU time and how late a job queued on it every 50 ms ran, over `seconds`.
        func measure(_ what: String, seconds: Double = 8, _ during: (() async throws -> Void)? = nil) async throws {
            var lateness: [Double] = []
            let probe = Task { @MainActor in
                while !Task.isCancelled {
                    let queued = ContinuousClock.now
                    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                        DispatchQueue.main.async {
                            lateness.append(Self.ms(queued.duration(to: .now)))
                            done.resume()
                        }
                    }
                    try? await Task.sleep(for: .milliseconds(50))
                }
            }
            let cpu0 = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
            let t0 = ContinuousClock.now
            if let during { try await during() } else { try await Task.sleep(for: .seconds(seconds)) }
            let cpu1 = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
            let wall = Self.ms(t0.duration(to: .now)) / 1000
            probe.cancel()
            let sorted = lateness.sorted()
            let p95 = sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))]
            log("cpu \(what): main thread \(String(format: "%.0f", Double(cpu1 - cpu0) / 1e7 / wall)) % of \(String(format: "%.1f", wall)) s, "
                + "a queued job \(String(format: "%.1f", sorted.isEmpty ? 0 : sorted.reduce(0, +) / Double(sorted.count))) ms late on average, "
                + "\(String(format: "%.0f", p95)) ms at p95, \(String(format: "%.0f", sorted.last ?? 0)) ms at worst; active \(NSApp.isActive)")
        }
        func streamDeltas(_ seconds: Double) async throws {
            let end = ContinuousClock.now + .seconds(seconds)
            var i = 0
            while ContinuousClock.now < end {
                store.debugHandle([.textDelta(text: (i % 12 == 0 ? "\n\n" : " ") + "word\(i)")])
                i += 1
                try await Task.sleep(for: .milliseconds(40))
            }
        }
        try await activate(window)
        try await measure("idle, in front")
        store.debugShowGate(.running)
        store.debugShowHUD(turnStartedAt: started, agents: [])
        store.debugHandle([.userMessage(text: "Review the cart with three agents", turn: 61)])
        try await measure("working, no agents, in front")
        store.debugHandle(agentIds.enumerated().map { i, id in
            .toolUse(id: id, name: "Agent", input: .object(["subagent_type": .string("code-reviewer"), "description": .string("Review \(i)"),
                                                            "run_in_background": .bool(true)]), file: nil)
        })
        store.debugShowHUD(turnStartedAt: started, agents: agents)
        try await measure("working, 3 agents, in front")
        NSApp.deactivate()
        try await Task.sleep(for: .milliseconds(500))
        try await measure("working, 3 agents, behind another app")
        try await measure("working, 3 agents, streaming, behind another app") { try await streamDeltas(8) }
        store.debugShowHUD(turnStartedAt: started, agents: [])
        try await measure("working, only the agents' rows live, streaming, behind another app") { try await streamDeltas(8) }
        store.debugShowHUD(turnStartedAt: nil, agents: [])
        store.debugShowGate(.idle)
        try await measure("idle, only the agents' rows live, behind another app")
        // Back to the chat from the PRs tab (the chat view is made again over all its rows): how long until its transcript is laid
        // out, and what the main thread spent.
        store.debugShowHUD(turnStartedAt: nil, agents: [])
        entry.model.tab = .prs
        try await Task.sleep(for: .milliseconds(1500))
        let backCPU = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        let back0 = ContinuousClock.now
        entry.model.tab = .changes
        var backHeight: CGFloat = 0
        while ContinuousClock.now - back0 < .seconds(10) {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in DispatchQueue.main.async { done.resume() } }
            if let chat = (try? scrollViews(window)).flatMap(Self.chatScrollView), let h = chat.documentView?.frame.height, h > 2000 { backHeight = h; break }
            try await Task.sleep(for: .milliseconds(1))
        }
        let backMs = Int(Self.ms(back0.duration(to: .now)))
        log("cpu back to the chat: laid out after \(backMs) ms (\(Int(backHeight)) pt), main thread \(Int(Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - backCPU) / 1e6)) ms")
        try await Task.sleep(for: .milliseconds(1500))
        // A new chat beside the agents still at work (the turn has ended, so the switch is not held): how long from the click
        // until the engine switched, and from there until the transcript has laid out the new chat's rows.
        store.debugShowHUD(turnStartedAt: nil, agents: agents)
        let chat = (try? scrollViews(window))?.max { $0.convert($0.bounds, to: nil).maxX < $1.convert($1.bounds, to: nil).maxX }
        let longHeight = chat?.documentView?.frame.height ?? 0
        let before = store.currentSessionId
        let t0 = ContinuousClock.now
        guard await store.newClassicChat() else { return log("cpu: no new chat (\(store.newChatBlocker ?? "refused"))") }
        while store.currentSessionId == before, ContinuousClock.now - t0 < .seconds(20) { try await Task.sleep(for: .milliseconds(1)) }
        let switched = ContinuousClock.now
        while (chat?.documentView?.frame.height ?? 0) >= longHeight / 2, ContinuousClock.now - switched < .seconds(10) {
            try await Task.sleep(for: .milliseconds(1))
        }
        let laidOut = ContinuousClock.now
        log("cpu new chat: the engine switched after \(Int(Self.ms(t0.duration(to: switched)))) ms, the transcript laid out the new chat "
            + "\(Int(Self.ms(switched.duration(to: laidOut)))) ms later (\(Int(longHeight)) → \(Int(chat?.documentView?.frame.height ?? 0)) pt)")
        try write(try render(window), "cpu-new-chat")
        store.debugShowHUD(turnStartedAt: nil, agents: [])
    }

    private static func ms(_ d: Duration) -> Double { Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15 }

    /// One `scroll:` line: following, how often the view moved up and how far it was from the bottom at the end; scrolled up,
    /// how far the rows shown moved (the content's growth the offset did not follow).
    private func report(_ what: String, _ samples: [(y: CGFloat, height: CGFloat, visible: CGFloat)], following: Bool) {
        guard let first = samples.first, let last = samples.last else { return log("scroll \(what): no samples") }
        var ups = 0
        var worstUp: CGFloat = 0
        var farthest: CGFloat = 0
        var atEnd: [String] = []
        for (a, b) in zip(samples, samples.dropFirst()) {
            // Up, and further from the end: a content that shrinks above a view at its end moves the offset, not the rows shown.
            if b.y < a.y - 4 {
                let (ga, gb) = (a.height - (a.y + a.visible), b.height - (b.y + b.visible))
                if gb > ga + 4 { ups += 1; worstUp = max(worstUp, a.y - b.y) }
                else { atEnd.append("\(Int(a.y - b.y)) pt (content \(Int(b.height - a.height)) pt, \(Int(ga))→\(Int(gb)) pt from the end)") }
            }
            farthest = max(farthest, b.height - (b.y + b.visible))
        }
        if following {
            // At the bottom: the stack's bottom padding (12 pt) under the bottom marker.
            let gap = last.height - (last.y + last.visible)
            log("scroll \(what): \(samples.count) samples, moved up \(ups)× (worst \(Int(worstUp)) pt), farthest from the bottom \(Int(farthest)) pt, "
                + "at the end \(Int(gap)) pt" + (atEnd.isEmpty ? "" : "; the offset went up with the view kept at the end \(atEnd.count)×: " + atEnd.prefix(4).joined(separator: ", "))
                + (ups > 0 || gap > 16 ? " — JUMP" : " — steady"))
        } else {
            let grew = last.height - first.height
            let moved = last.y - first.y
            let shift = grew - moved
            log("scroll \(what): content \(grew >= 0 ? "+" : "")\(Int(grew)) pt, offset \(moved >= 0 ? "+" : "")\(Int(moved)) pt, moved up \(ups)× — "
                + (abs(shift) > 4 ? "SHIFT \(Int(shift)) pt" : "the rows shown stayed"))
        }
    }

    /// The composer's text view (`ComposerTextView`).
    private func composerView(_ window: NSWindow) -> NSTextView? {
        (try? views(NSTextView.self, in: window, minSize: 0))?.first { $0.accessibilityIdentifier() == "Composer" }
    }

    /// Events one by one, as a turn sends them: the answer's text in small pieces.
    private func stream(_ events: [EngineEvent]) async throws {
        for event in events {
            store.debugHandle([event])
            if case .textDelta = event { try await Task.sleep(for: .milliseconds(20)) } else { try await Task.sleep(for: .milliseconds(150)) }
        }
    }

    /// One turn of a made-up chat about the demo project: the request, a read, an edit, a test run and the answers.
    private static func turnEvents(_ turn: Int, root: String) -> [EngineEvent] {
        let file = "\(root)/src/\(turn % 2 == 0 ? "cart" : "pricing").ts"
        let read = "toolu_read_\(turn)", edit = "toolu_edit_\(turn)", test = "toolu_test_\(turn)"
        func answer(_ text: String) -> [EngineEvent] {
            text.split(separator: " ", omittingEmptySubsequences: false).enumerated().map { i, word in .textDelta(text: (i == 0 ? "" : " ") + word) }
        }
        return [.userMessage(text: "Step \(turn): make the discount codes stack in the order they were entered, and keep the tests green.", turn: turn)]
            + answer("I'll read the pricing code first to see how a code is applied today.")
            + [.toolUse(id: read, name: "Read", input: .object(["file_path": .string(file)]), file: file),
               .toolResult(toolUseId: read, isError: false, preview: (1...12).map { "\($0)\texport const line\($0) = \($0 * 10);" }.joined(separator: "\n"))]
            + answer("""
            The codes are applied one by one, but **SAVE10** is taken off the subtotal after shipping. I'll change \
            `applyCodes` so that:

            1. percentage codes come first, in the order entered;
            2. `FREESHIP` only zeroes the shipping line;
            3. an unknown code throws `UnknownCodeError` with the code in its message.
            """)
            + [.toolUse(id: edit, name: "Edit", input: .object(["file_path": .string(file), "old_string": .string("const total = subtotal + shipping;"),
                                                                 "new_string": .string("const total = applyCodes(subtotal, codes) + shippingFor(codes);")]), file: file),
               .toolResult(toolUseId: edit, isError: false, preview: "The file \(file) has been updated."),
               .toolUse(id: test, name: "Bash", input: .object(["command": .string("npm test"), "description": .string("Run the tests")]), file: nil),
               .toolResult(toolUseId: test, isError: false, preview: "✔ applies SAVE10 (2ms)\n✔ FREESHIP removes shipping (1ms)\n✔ rejects unknown codes (1ms)\nℹ tests 12\nℹ pass 12")]
            + answer("Step \(turn) is done: the codes stack in order and all 12 tests pass.")
    }

    // MARK: Overlap (`SHOTS_LAYOUT=overlap`)

    /// Lays `window` out and draws it 60 times a second, as AppKit does a window on screen (it never draws a quiet one).
    private static func drawAtScreenPace(_ window: NSWindow) -> Timer {
        let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { _ in MainActor.assumeIsolated { window.displayIfNeeded() } }
        RunLoop.main.add(timer, forMode: .common)
        return timer
    }

    /// `SHOTS_LAYOUT=overlap`: a long made-up session of rich turns (`richTurn`) — Claude's question answered, an MCP server's
    /// calls, Bash calls and a failing one, long answers with headings, a list and two tables, turn summaries — then more such
    /// turns begin and stream while following (the rows made at once move into the lazy stack as each begins), the reader
    /// scrolls up and back down while turns come, the window changes size and the diff pane opens. After each step the rows on
    /// screen are matched with each other (`overlapCheck`): two rows laid out over one another, an answer's AppKit text or
    /// table in no row's frame, or a text taller than its frame, is an OVERLAP (`overlap:` lines,
    /// `overlap-<n>.png`).
    private func overlapChecks() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let window = entry.window else { throw TourError("no window") }
        guard TranscriptRowFrames.enabled else { throw TourError("the rows' frames are not recorded (not a .screenshots build?)") }
        try place()
        window.level = .floating
        window.orderFrontRegardless()
        defer { window.level = .normal }
        AppSettings.setAppearance(.dark)
        // A window on screen is laid out and drawn every frame; a quiet one is never drawn by AppKit (its views wait for a
        // display that does not come), so it is drawn here at the screen's pace — what is checked is what a user would see.
        let pump = Self.drawAtScreenPace(window)
        defer { pump.invalidate() }
        let root = store.projectURL?.path ?? "/Users/Shared/acme-shop"
        for n in 1...36 { await richTurn(n, root: root, gap: nil) }
        let visible = window.screen?.visibleFrame ?? window.frame
        func resize(_ size: NSSize) async throws {
            window.setFrame(NSRect(origin: NSPoint(x: visible.minX, y: visible.maxY - size.height), size: size), display: true)
            try await Task.sleep(for: .milliseconds(1200))
        }
        try await resize(NSSize(width: 1000, height: 637))
        guard let chat = Self.chatScrollView(try scrollViews(window)) else { throw TourError("overlap: no chat scroll view") }
        var turn = 36, marked = 0, checks = 0
        func check(_ label: String) async throws {
            try await Task.sleep(for: .milliseconds(350))
            checks += 1
            marked += try await overlapCheck(label, chat: chat, window: window, nudge: true)
        }
        try await check("opened")
        // 0) The reader is far up (the "Latest" pill showing, turns coming below) and scrolls down to the newest row as a
        // trackpad does, then back up — at the laptop size and in a tall window. Checked after every step.
        for (label, size) in [("1000x637", NSSize(width: 1000, height: 637)), ("1257x1104", NSSize(width: 1257, height: 1104))] {
            try await resize(size)
            for _ in 0..<2 { turn += 1; await richTurn(turn, root: root, gap: nil) }
            try await Task.sleep(for: .milliseconds(600))
            marked += try await scrollFeel(label, chat: chat, window: window) { turn += 1; await self.richTurn(turn, root: root, gap: nil) }
        }
        try await resize(NSSize(width: 1000, height: 637))
        /// A turn as the engine sends it, checked as it goes: its message glides in, its calls and answer come and the
        /// answer turns into markdown at the turn's end.
        func liveTurn(_ label: String) async throws {
            turn += 1
            store.debugShowGate(.running)
            await richTurn(turn, root: root, gap: .milliseconds(90)) { step in try? await check("\(label) turn \(turn) \(step)") }
            store.debugShowGate(.idle)
            try await check("\(label) turn \(turn) ended")
        }
        // 1) Following at the laptop size: turns begin one after another.
        entry.model.chatTranscript.follow = true
        for _ in 0..<6 { try await liveTurn("following") }
        // 2) The reader scrolls up, turns come below, the reader scrolls back down to the newest row.
        for round in 0..<2 {
            let clip = chat.contentView
            clip.scroll(to: NSPoint(x: 0, y: max(0, (chat.documentView?.frame.height ?? 0) - clip.bounds.height - 2500 - CGFloat(round) * 1500)))
            chat.reflectScrolledClipView(clip)
            entry.model.chatTranscript.follow = false
            try await check("scrolled up \(round)")
            for _ in 0..<2 { turn += 1; await richTurn(turn, root: root, gap: nil) }
            try await check("scrolled up \(round), turns below")
            // Down to the newest row as a trackpad does (`gesture`), a look every 240 pt.
            let state = entry.model.chatTranscript
            state.userScrolling = true
            for step in 1...400 {
                let end = max(0, (chat.documentView?.frame.height ?? 0) - clip.bounds.height)
                if end - clip.bounds.minY < 1 { break }
                clip.scroll(to: NSPoint(x: 0, y: min(end, clip.bounds.minY + 40)))
                chat.reflectScrolledClipView(clip)
                try await Task.sleep(for: .milliseconds(16))
                if step % 6 == 0 { try await check("scrolling down \(round) step \(step)") }
            }
            state.userScrolling = false
            state.follow = state.nearBottom
            if state.follow { state.unseen = 0 }
            try await check("scrolled down \(round)")
            try await liveTurn("after scrolling down \(round)")
        }
        // 3) The window changes size (rows rewrap), a turn at each size; the diff pane opens beside the chat and closes.
        for (label, size) in [("1257x1104", NSSize(width: 1257, height: 1104)), ("800x637", NSSize(width: 800, height: 637)),
                              ("1000x637", NSSize(width: 1000, height: 637))] {
            try await resize(size)
            try await check("resized \(label)")
            try await liveTurn("at \(label)")
        }
        entry.model.toggleDiffTick += 1
        try await Task.sleep(for: .milliseconds(1200))
        try await check("diff pane open")
        try await liveTurn("beside the diff")
        entry.model.toggleDiffTick += 1
        try await Task.sleep(for: .milliseconds(1200))
        try await check("diff pane closed")
        // 4) Following again: more turns, the boundary moving on with each.
        for _ in 0..<6 { try await liveTurn("following again") }
        // 5) ⌘F to a row long before the first one shown (§45.1): the rows around it are shown — not every row up to the
        // newest — and the view goes to it; then "↓ Latest" brings the newest rows back.
        let state = entry.model.chatTranscript
        entry.model.findTick += 1
        try await Task.sleep(for: .milliseconds(300))
        let asked = ContinuousClock.now
        state.findQuery = "Step 3: "
        try await Task.sleep(for: .milliseconds(10))
        let took = ContinuousClock.now - asked   // the main thread was busy that long with the query's rows
        try await Task.sleep(for: .milliseconds(1200))
        if let match = state.currentMatch {
            _ = try await overlapCheck("find", chat: chat, window: window, nudge: true)
            let row = TranscriptRowFrames.rows[match].flatMap { $0.generation == TranscriptRowFrames.generation ? $0.frame : nil }
            let shown = row.map { $0.maxY > 0 && $0.minY < chat.contentView.bounds.height } ?? false
            let views = try views(ProseNSTextView.self, in: window, minSize: 0).count
            log("overlap find a row of turn 3: " + (shown ? "shown at y \(Int(row?.minY ?? 0))" : "LOST — not on screen")
                + ", \(views) answer texts made, the query's job took \(took.formatted(.units(allowed: [.milliseconds])))"
                + (state.cutShort ? ", the newest rows not made" : ""))
        } else {
            log("overlap find a row of turn 3: no match — LOST")
        }
        state.findQuery = ""
        state.findVisible = false
        // "↓ Latest" (`LatestPill`): the newest rows again, following.
        state.follow = true
        state.unseen = 0
        state.showLatest()
        try await Task.sleep(for: .milliseconds(100))
        turn += 1
        await richTurn(turn, root: root, gap: nil)
        try await Task.sleep(for: .milliseconds(900))
        let fromEnd = (chat.documentView?.frame.height ?? 0) - chat.contentView.bounds.maxY
        log("overlap latest after the find: \(Int(fromEnd)) pt from the end, following \(state.follow ? "yes" : "no")"
            + (fromEnd < 2 && !state.cutShort ? "" : " — LOST"))
        log("overlap: \(checks) checks, \(marked) overlaps" + (marked == 0 ? " — clear" : " — OVERLAP"))
        try write(try render(window), "overlap")
    }

    /// The rows on screen laid out over one another (by more than 1 pt); an answer's AppKit parts — its text, a table's
    /// scroll view — outside every row's frame (drawn where no row was laid out for them: over other rows); an answer's
    /// text taller than its frame (the rest draws over what lies below). The window is laid out first, as a window on screen
    /// is before it is drawn (a quiet one is never drawn by AppKit), and scrolled a point and back: every row on screen
    /// reports its frame anew, so a frame no view stands for any more is not taken for a row. Returns how many it found; the
    /// window's picture is kept when there are any. `nudge` false: the caller just scrolled under a new generation and laid
    /// the window out (a step of a scroll), and only a finding is logged.
    private func overlapCheck(_ label: String, chat: NSScrollView, window: NSWindow, nudge: Bool) async throws -> Int {
        let clip = chat.contentView
        if nudge {
            TranscriptRowFrames.generation += 1
            let y = clip.bounds.minY
            for offset in [y >= 1 ? -1 : 1, 0] as [CGFloat] {
                clip.scroll(to: NSPoint(x: 0, y: y + offset))
                chat.reflectScrolledClipView(clip)
                window.contentView?.superview?.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(40))
            }
            window.contentView?.superview?.layoutSubtreeIfNeeded()
        }
        let generation = TranscriptRowFrames.generation
        let height = clip.bounds.height
        var rows: [(id: UUID, frame: CGRect)] = []
        var marker: CGRect?
        for row in TranscriptRowFrames.rows.values where row.generation == generation {
            if row.id == TranscriptRowFrames.bottomMarker { marker = row.frame; continue }
            if row.frame.height > 0, row.frame.maxY > 0, row.frame.minY < height { rows.append((row.id, row.frame)) }
        }
        rows.sort { $0.frame.minY < $1.frame.minY }
        var hits: [String] = []
        for (i, a) in rows.enumerated() {
            for b in rows[(i + 1)...] {
                let over = min(a.frame.maxY, b.frame.maxY) - max(a.frame.minY, b.frame.minY)
                if over > 1 {
                    let first = "\(rowKind(a.id)) y \(Int(a.frame.minY))–\(Int(a.frame.maxY))"
                    let second = "\(rowKind(b.id)) y \(Int(b.frame.minY))–\(Int(b.frame.maxY))"
                    hits.append("\(first) over \(second) (\(Int(over)) pt)")
                }
            }
        }
        // The AppKit views in the rows, in the rows' space: the content ends where the bottom marker does.
        var hosted: [(name: String, view: NSView)] = []
        if let doc = chat.documentView, let marker {
            for text in try views(ProseNSTextView.self, in: window, minSize: 0) where text.isDescendant(of: doc) {
                hosted.append(("text \"\(text.string.prefix(20))\"", text))
            }
            for scroll in try views(NSScrollView.self, in: window, minSize: 0) where scroll !== chat && scroll.isDescendant(of: doc) {
                hosted.append(("scroll view", scroll))
            }
            let shift = marker.maxY - doc.frame.height   // rows' y = document y (from the top) + shift
            for (name, view) in hosted {
                var frame = view.convert(view.bounds, to: doc)
                if !doc.isFlipped { frame.origin.y = doc.bounds.height - frame.maxY }
                let minY = frame.minY + shift, maxY = frame.maxY + shift
                guard maxY > 0, minY < height else { continue }
                if !rows.contains(where: { minY >= $0.frame.minY - 2 && maxY <= $0.frame.maxY + 2 }) {
                    var near: [String] = []
                    for row in rows where min(maxY, row.frame.maxY) - max(minY, row.frame.minY) > 1 {
                        near.append("\(rowKind(row.id)) y \(Int(row.frame.minY))–\(Int(row.frame.maxY))")
                    }
                    hits.append("\(name) y \(Int(minY))–\(Int(maxY)) in no row (over \(near.joined(separator: ", ")))")
                }
                // A text frame shorter than its text draws the rest over what lies below it.
                if let text = view as? ProseNSTextView, let layout = text.layoutManager, let container = text.textContainer {
                    let used = layout.usedRect(for: container)
                    if used.height > text.bounds.height + 1 || used.width > text.bounds.width + 1 {
                        let size = "\(Int(used.width))×\(Int(used.height))", box = "\(Int(text.bounds.width))×\(Int(text.bounds.height))"
                        hits.append("\(name): \(size) pt of text in a \(box) pt frame")
                    }
                }
            }
        }
        overlapShots += hits.isEmpty ? 0 : 1
        let counts = "\(rows.count) rows, \(hosted.count) AppKit views" + (marker == nil ? " (no bottom marker)" : "")
        if nudge || !hits.isEmpty {
            log("overlap \(label): \(counts)" + (hits.isEmpty ? " — clear" : " — OVERLAP: " + hits.prefix(6).joined(separator: " | ")))
        }
        if !hits.isEmpty, overlapShots <= 16 { try write(try render(window), "overlap-\(overlapShots)") }
        return hits.count
    }

    private var overlapShots = 0

    /// The reader far up the transcript with the "Latest" pill showing (turns came below, `addTurn`), scrolling down to the
    /// newest row as a trackpad moves the clip (40 pt every 16 ms; the transcript told the user scrolls), then back up as
    /// far. After every step the window is laid out and drawn, as on screen, and checked (`overlapCheck`). Logged: how often
    /// and by how much the content grew or shrank under the scroll, how far the end moved away from a reader going down to
    /// it ("ENDLESS" past 40 pt), and how far the rows shown moved from where the scroll put them going up ("JUMP" past
    /// 40 pt). Returns the overlaps.
    private func scrollFeel(_ label: String, chat: NSScrollView, window: NSWindow, addTurn: () async -> Void) async throws -> Int {
        let clip = chat.contentView, state = entry.model.chatTranscript
        func docHeight() -> CGFloat { chat.documentView?.frame.height ?? 0 }
        func end() -> CGFloat { docHeight() - clip.bounds.maxY }
        let frame = window.contentView?.superview
        // Far up, the reader's own scroll (following ends), then turns come below: the pill counts them.
        // (Placed again while a glide to the newest row, started before, carries it back down.)
        for _ in 0..<3 where end() < 4000 {
            state.userScrolling = true
            clip.scroll(to: NSPoint(x: 0, y: max(0, docHeight() - clip.bounds.height - 6000)))
            chat.reflectScrolledClipView(clip)
            state.userScrolling = false
            state.follow = false
            try await Task.sleep(for: .milliseconds(800))
        }
        await addTurn()
        await addTurn()
        try await Task.sleep(for: .milliseconds(900))
        let pill = !state.follow ? "pill showing (\(state.unseen) new)" : "following (no pill)"
        var overlaps = 0, blind = 0
        /// One step of `by` pt (positive: down); what the content and the clip did.
        /// `shift`: how far the rows on screen moved in the content during the step (0: they moved only by the scroll).
        func step(_ by: CGFloat, _ what: String, _ n: Int) async throws -> (grew: CGFloat, shift: CGFloat) {
            let before = (h: docHeight(), y: clip.bounds.minY)
            let shown = Dictionary(TranscriptRowFrames.rows.values.filter { $0.generation == TranscriptRowFrames.generation
                && $0.frame.maxY > 0 && $0.frame.minY < clip.bounds.height }.map { ($0.id, $0.frame.minY) }) { a, _ in a }
            let target = min(max(0, before.y + by), max(0, before.h - clip.bounds.height))
            TranscriptRowFrames.generation += 1
            clip.scroll(to: NSPoint(x: 0, y: target))
            chat.reflectScrolledClipView(clip)
            frame?.layoutSubtreeIfNeeded()
            window.displayIfNeeded()
            try await Task.sleep(for: .milliseconds(16))
            overlaps += try await overlapCheck("\(label) scrolling \(what) step \(n)", chat: chat, window: window, nudge: false)
            let scrolled = clip.bounds.minY - before.y
            var shifts: [CGFloat] = []
            for row in TranscriptRowFrames.rows.values where row.generation == TranscriptRowFrames.generation {
                if let y = shown[row.id] { shifts.append(row.frame.minY - y + scrolled) }
            }
            shifts.sort()
            if shifts.isEmpty { blind += 1 }   // no row seen before and after: the step tells nothing
            return (docHeight() - before.h, shifts.isEmpty ? 0 : shifts[shifts.count / 2])
        }
        // Down to the end.
        state.userScrolling = true
        let startHeight = docHeight(), startEnd = end()
        var steps = 0, grewSteps = 0, shrankSteps = 0, grown: CGFloat = 0, away: CGFloat = 0, worstAway: CGFloat = 0
        var shiftSteps = 0, worstShift: CGFloat = 0
        while end() > 1, steps < 800 {
            let before = end()
            let (grew, shift) = try await step(40, "down", steps)
            if grew > 0.5 { grewSteps += 1; grown += grew } else if grew < -0.5 { shrankSteps += 1 }
            if abs(shift) > 1 { shiftSteps += 1; worstShift = max(worstShift, abs(shift)) }
            // How much further the end is than 40 pt nearer (or at the end): the end moving away from the reader.
            let further = end() - max(0, before - 40)
            if further > 0.5 { away += further; worstAway = max(worstAway, further) }
            steps += 1
        }
        state.userScrolling = false
        state.follow = state.nearBottom
        log("scrollfeel \(label) down, \(pill): \(steps) steps from \(Int(startEnd)) pt above the end (content \(Int(startHeight)) → \(Int(docHeight())) pt); "
            + "content grew in \(grewSteps) steps by \(Int(grown)) pt, shrank in \(shrankSteps); the end moved away by \(Int(away)) pt "
            + "(worst step \(Int(worstAway)) pt); the rows shown moved under the reader in \(shiftSteps) steps (worst \(Int(worstShift)) pt)"
            + (away > 40 ? " — ENDLESS" : "") + (worstShift > 40 ? " — JUMP" : "") + (away <= 40 && worstShift <= 40 ? " — steady" : ""))
        try await Task.sleep(for: .milliseconds(600))
        // Back up as far: the rows shown must move by what the reader scrolled, no more (content changing above them).
        state.userScrolling = true
        state.follow = false
        var upSteps = 0, upGrew = 0, upShiftSteps = 0, upShift: CGFloat = 0, upWorst: CGFloat = 0
        let upFrom = docHeight()
        while upSteps < steps, clip.bounds.minY > 1 {
            let (grew, shift) = try await step(-40, "up", upSteps)
            if abs(grew) > 0.5 { upGrew += 1 }
            if abs(shift) > 1 { upShiftSteps += 1; upShift += shift; upWorst = max(upWorst, abs(shift)) }
            upSteps += 1
        }
        state.userScrolling = false
        log("scrollfeel \(label) up: \(upSteps) steps (content \(Int(upFrom)) → \(Int(docHeight())) pt, changed in \(upGrew) steps); "
            + "the rows shown moved under the reader in \(upShiftSteps) steps, \(Int(upShift)) pt in all (worst \(Int(upWorst)) pt)"
            + (upWorst > 40 ? " — JUMP" : " — steady") + (overlaps > 0 ? "; \(overlaps) overlaps on the way" : "")
            + "; \(blind) of \(steps + upSteps) steps saw no row before and after")
        // Back to the newest row, following.
        clip.scroll(to: NSPoint(x: 0, y: max(0, docHeight() - clip.bounds.height)))
        chat.reflectScrolledClipView(clip)
        state.follow = true
        state.unseen = 0
        try await Task.sleep(for: .milliseconds(800))
        return overlaps
    }

    /// What kind of row `id` is, for the log.
    private func rowKind(_ id: UUID) -> String {
        guard let item = store.transcript.first(where: { $0.id == id }) else { return "run/group" }
        let kind = String(String(describing: item).prefix { $0 != "(" })
        if case let .toolUse(_, _, name, _, _, _) = item { return "toolUse \(name)" }
        if case let .toolResult(_, _, isError, _, _) = item { return isError ? "toolResult error" : "toolResult" }
        return kind
    }

    /// One made-up turn of a long session: a request (a long one every third turn), Claude's question answered, two calls to an
    /// MCP server, Bash calls (one failing every other turn), a long answer — a heading, a list and two tables — and the turn's
    /// end with its summary card. `gap`: the events come that far apart, the answer in bursts of words, and `checkpoint` is
    /// called at the turn's milestones; nil: all at once.
    private func richTurn(_ n: Int, root: String, gap: Duration?, checkpoint: (String) async -> Void = { _ in }) async {
        func send(_ events: [EngineEvent]) async {
            guard let gap else { return store.debugHandle(events) }
            for event in events {
                store.debugHandle([event])
                try? await Task.sleep(for: gap)
            }
        }
        func answer(_ text: String) -> [EngineEvent] {
            guard gap != nil else { return [.textDelta(text: text)] }
            let words = text.split(separator: " ", omittingEmptySubsequences: false)
            return stride(from: 0, to: words.count, by: 8).map { i in
                .textDelta(text: (i == 0 ? "" : " ") + words[i..<min(words.count, i + 8)].joined(separator: " "))
            }
        }
        let file = "\(root)/src/\(n % 2 == 0 ? "cart" : "pricing").ts"
        let request = n % 3 == 0
            ? "Step \(n): the codes should stack in the order they were entered.\n\nAlso:\n- keep FREESHIP apart from the percentage codes\n- reject an unknown code with its name in the message\n- look up what the notes say about stacking first\n\nThen run the tests and tell me what changed."
            : "Step \(n): check the notes on discount stacking and make the cart follow them."
        await send([.userMessage(text: request, turn: n)])
        await checkpoint("began")
        await send(answer("I'll look the rules up in the notes first."))
        let search = "toolu_notes_search_\(n)", page = "toolu_notes_page_\(n)"
        await send([.toolUse(id: search, name: "mcp__notes__search_pages", input: .object(["query": .string("discount stacking \(n)")]), file: nil),
                    .toolResult(toolUseId: search, isError: false, preview: "3 pages: Discount rules, Checkout FAQ, Release notes 0.\(n)"),
                    .toolUse(id: page, name: "mcp__notes__get_page", input: .object(["page_id": .string("p-\(1000 + n)")]), file: nil),
                    .toolResult(toolUseId: page, isError: false, preview: "Discount rules\n- percentage codes first\n- shipping codes last\n- at most two codes")])
        // Claude asks; the answer comes back from the message box.
        let question = Self.question(id: "tour-overlap-question-\(n)")
        await send([.permissionRequest(question)])
        await checkpoint("asked")
        store.answerQuestions(requestId: question.requestId, answers: ["Where should the discount codes live?": "src/pricing.ts"])
        try? await Task.sleep(for: gap ?? .zero)
        await checkpoint("answered")
        let read = "toolu_overlap_read_\(n)", test = "toolu_overlap_test_\(n)", stat = "toolu_overlap_stat_\(n)"
        let failing = n % 2 == 0
        await send([.toolUse(id: read, name: "Read", input: .object(["file_path": .string(file)]), file: file),
                    .toolResult(toolUseId: read, isError: false, preview: (1...8).map { "\($0)\texport const line\($0) = \($0 * 10);" }.joined(separator: "\n")),
                    .toolUse(id: test, name: "Bash", input: .object(["command": .string("npm test -- --test-name-pattern cart"), "description": .string("Run the cart tests")]), file: nil),
                    .toolResult(toolUseId: test, isError: failing,
                                preview: failing ? "Error: Command failed with exit code 1\n✖ rejects unknown codes (3ms)\n  AssertionError: expected UnknownCodeError" : "✔ applies SAVE10 (2ms)\nℹ tests 12\nℹ pass 12"),
                    .toolUse(id: stat, name: "Bash", input: .object(["command": .string("git diff --stat")]), file: nil),
                    .toolResult(toolUseId: stat, isError: false, preview: " src/pricing.ts | 14 ++++++++------\n 1 file changed, 8 insertions(+), 6 deletions(-)")])
        // Turns differ as a real session's do: some run a dozen commands, some none more.
        for i in 0..<[0, 6, 1, 12][n % 4] {
            let id = "toolu_overlap_log_\(n)_\(i)"
            await send([.toolUse(id: id, name: "Bash", input: .object(["command": .string("git log --oneline -\(i + 2) -- src/cart.ts")]), file: nil),
                        .toolResult(toolUseId: id, isError: i % 5 == 4, preview: (0...i).map { "a1b2c3\($0) Cart change \($0)" }.joined(separator: "\n"))])
        }
        await checkpoint("calls")
        // A one-line answer every third turn, a very long one (a third table of fourteen rows) every third.
        if n % 3 == 1 {
            await send(answer("Done: step \(n) changed nothing else."))
        } else {
            await send(answer(longAnswer(n, failing: failing) + (n % 3 == 2 ? "\n\n" + Self.longTable(n) : "")))
        }
        await checkpoint("answer streamed")
        let summaryFiles = [TurnSummary.File(path: "src/pricing.ts", adds: 8, dels: 6)]
        await send([.turnSummary(TurnSummary(turn: n, files: summaryFiles)),
                    .turnEnd(stopReason: "end_turn", usage: Usage(inputTokens: 1200 + n, outputTokens: 640, costUsd: 0.24, durationMs: 36_600),
                             files: 0, added: 0, deleted: 0)])
        await checkpoint("ended")
    }

    /// A markdown table of fourteen rows, for the long answers.
    private static func longTable(_ n: Int) -> String {
        "### Every code tried in step \(n)\n\n| # | Code | Cart | Total before | Total after | Note |\n| ---: | --- | --- | ---: | ---: | --- |\n"
            + (1...14).map { "| \($0) | CODE\($0) | cart \($0 % 4) | $\(20 + $0).00 | $\(18 + $0).50 | \($0 % 3 == 0 ? "applied after shipping, as the notes ask for shipping codes" : "ok") |" }
            .joined(separator: "\n")
    }

    private func longAnswer(_ n: Int, failing: Bool) -> String {
        """
        ## Step \(n): how the codes stack

        The notes say percentage codes come first and shipping codes last. Today the cart takes **SAVE10** off after \
        shipping, so the order the codes were entered in decides the total. I changed `applyCodes` so that:

        - percentage codes come first, in the order they were entered;
        - `FREESHIP` only zeroes the shipping line, wherever it was entered;
        - an unknown code throws `UnknownCodeError` with the code in its message;
        - at most two codes apply, as the notes ask.

        | Code | Kind | Applied | Effect on a $40.00 cart |
        | --- | --- | :---: | ---: |
        | SAVE10 | percentage | 1st | −$4.00 |
        | WELCOME5 | percentage | 2nd | −$1.80 |
        | FREESHIP | shipping | last | −$5.99 |
        | BOGUS | unknown | — | `UnknownCodeError` |

        ### What the tests say

        | Test | Before | After | Note |
        | --- | :---: | :---: | --- |
        | applies SAVE10 | ✔ | ✔ | unchanged |
        | stacks two percentage codes | ✖ | ✔ | the order entered is kept, whatever the kind of the code that came first |
        | rejects unknown codes | ✖ | \(failing ? "✖" : "✔") | \(failing ? "still failing: the error is thrown before the code is named" : "the message names the code") |

        \(failing ? "One test still fails; I'll fix the message next." : "All 12 tests pass.")
        """
    }

    /// The transcript's scroll view in `image`: what it shows of its content, and how much of that is drawn ("BLANK": nothing).
    private func logTranscript(_ image: NSBitmapImageRep) {
        if transcript?.window == nil, let window = entry.window {
            transcript = (try? scrollViews(window)).flatMap(Self.chatScrollView)
        }
        guard let chat = transcript else { return log("chat: no scroll view") }
        let frame = chat.convert(chat.bounds, to: nil)
        // What of the rows is in view: a short chat sits at the bottom (measured there, not over the empty room above it);
        // a view that shows none of its content is blank whatever it draws.
        let clip = chat.contentView
        let shown = clip.bounds.intersection(chat.documentView.map { clip.convert($0.bounds, from: $0) } ?? .zero)
        let ink = shown.height < 1 ? 0 : Self.ink(image, in: clip.convert(shown, to: nil))
        log("chat: shows \(NSStringFromRect(chat.contentView.bounds)) of \(NSStringFromRect(chat.documentView?.frame ?? .zero)), "
            + "frame \(NSStringFromRect(frame)), ink \(String(format: "%.1f", ink * 100)) %" + (ink < 0.01 ? " — BLANK" : ""))
    }

    /// The transcript's scroll view: the rightmost, and of those the top one — the cards above the composer scroll too, below it.
    private static func chatScrollView(_ views: [NSScrollView]) -> NSScrollView? {
        views.max { a, b in
            let (fa, fb) = (a.convert(a.bounds, to: nil), b.convert(b.bounds, to: nil))
            return abs(fa.maxX - fb.maxX) > 0.5 ? fa.maxX < fb.maxX : fa.maxY < fb.maxY
        }
    }

    /// The share of `rect`'s pixels (window points, bottom-left origin) that differ from its most common colour.
    private static func ink(_ rep: NSBitmapImageRep, in rect: NSRect) -> Double {
        let scale = CGFloat(rep.pixelsWide) / rep.size.width
        let crop = CGRect(x: rect.minX * scale, y: (rep.size.height - rect.maxY) * scale,
                          width: rect.width * scale, height: rect.height * scale).integral
        guard let image = rep.cgImage?.cropping(to: crop) else { return 1 }
        let (w, h) = (image.width, image.height)
        var px = [UInt8](repeating: 0, count: w * h * 4)
        px.withUnsafeMutableBytes { buffer in
            CGContext(data: buffer.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?
                .draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        var counts: [Int: Int] = [:]
        for i in stride(from: 0, to: px.count, by: 4) { counts[Int(px[i]) << 16 | Int(px[i + 1]) << 8 | Int(px[i + 2]), default: 0] += 1 }
        guard let background = counts.max(by: { $0.value < $1.value })?.key else { return 1 }
        let (r, g, b) = (background >> 16 & 255, background >> 8 & 255, background & 255)
        var ink = 0
        for i in stride(from: 0, to: px.count, by: 4) where abs(Int(px[i]) - r) + abs(Int(px[i + 1]) - g) + abs(Int(px[i + 2]) - b) > 40 {
            ink += 1
        }
        return Double(ink) / Double(max(w * h, 1))
    }

    /// §52: the chat with two background tasks (the HUD chip) and the row of a turn Claude started after one ended, at the
    /// laptop size; then the chip's list on its own.
    private func backgroundShots(_ window: NSWindow) async throws {
        store.debugShowBackgroundWork()
        defer { store.debugHideBackgroundWork() }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1500))
        try write(try render(window), "background-1000x637")
        let view = NSHostingView(rootView: BackgroundTasksPopover().environment(store))
        let panel = NSWindow(contentRect: NSRect(origin: .zero, size: view.fittingSize), styleMask: [.titled], backing: .buffered, defer: false)
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.contentView = view
        panel.setFrameOrigin(NSPoint(x: window.frame.minX, y: window.frame.minY))
        ScreenshotTour.hideIfQuiet(panel)
        panel.orderFrontRegardless()
        defer { panel.orderOut(nil) }
        try await Task.sleep(for: .milliseconds(800))
        panel.setContentSize(view.fittingSize)
        try await Task.sleep(for: .milliseconds(300))
        try write(try render(panel), "background-tasks")
    }

    /// §51: the Create PR sheet — every field named on the left, "AI로 채우기" under the description.
    private func prSheetShot() async throws {
        let view = NSHostingView(rootView: CreatePRSheet().environment(store).environment(store.pr).environment(entry.model))
        let panel = NSWindow(contentRect: NSRect(origin: .zero, size: view.fittingSize), styleMask: [.titled], backing: .buffered, defer: false)
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.contentView = view
        panel.setFrameOrigin(NSPoint(x: entry.window?.frame.minX ?? 0, y: entry.window?.frame.minY ?? 0))
        ScreenshotTour.hideIfQuiet(panel)
        panel.orderFrontRegardless()
        defer { panel.orderOut(nil) }
        try await Task.sleep(for: .milliseconds(2500))   // the base is picked, then pr_draft fills the fields
        panel.setContentSize(view.fittingSize)
        try await Task.sleep(for: .milliseconds(500))
        try write(try render(panel), "create-pr")
    }

    /// §53: the commit sheet's "나눠서 커밋" on the laptop-size window — the user's cards with a hunk open (`cards`), Claude's
    /// split (`ai`) and a series that stopped after its first commit (`stopped`), then "한 번에 커밋" (`commit-single`).
    /// `commit-split-<step>.png` is the window with the sheet on it as the user sees it (a sheet taller than the window is cut
    /// there, and the log says so); `commit-split-<step>-sheet.png` the sheet alone.
    private func commitSplitShots(_ window: NSWindow) async throws {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        try await Task.sleep(for: .milliseconds(1200))
        let files = Self.splitFiles
        let paths = files.map(\.path)
        var mine = CommitSplitState(files: files, message: "feat(cart): discount codes SAVE10 and FREESHIP")
        let tests = mine.addCard()
        mine.setMessage("test(cart): the discount codes", card: tests)
        mine.moveFile("test/cart.test.ts", from: .card(1), to: .card(tests), files: files)
        mine.movePart(SplitPart(path: "src/cart.ts", hunk: 2), from: .card(1), to: .card(tests), files: files)
        mine.moveFile("src/format.ts", from: .card(1), to: .notCommitted, files: files)
        let cards = CommitSplitSession(paths: paths, files: files, state: mine)
        cards.toggleExpanded(SplitPart(path: "src/pricing.ts", hunk: 0), in: .card(1))

        var proposed = mine
        proposed.propose(files: files, commits: [
            CommitPlan(message: "feat(pricing): discount codes SAVE10 and FREESHIP",
                       parts: [CommitPart(path: "src/pricing.ts")],
                       why: "The codes and their rule come first; the cart builds on them."),
            CommitPlan(message: "feat(cart): apply a discount code to the totals",
                       parts: [CommitPart(path: "src/cart.ts"), CommitPart(path: "test/cart.test.ts"), CommitPart(path: "README.md")],
                       why: "The cart applies the codes; its test and the README describe this change."),
            CommitPlan(message: "fix(format): a minus sign for negative amounts",
                       parts: [CommitPart(path: "src/format.ts")],
                       why: "An unrelated fix found on the way, in its own commit."),
        ])
        let ai = CommitSplitSession(paths: paths, files: files, state: proposed)

        let stopped = CommitSplitSession(paths: paths, files: files, state: proposed)
        let made = [SeriesCommit(sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", message: "feat(pricing): discount codes SAVE10 and FREESHIP",
                                 files: ["src/pricing.ts"])]
        stopped.debugShow(made: made, commitError: CommitSplitText.failure(
            EngineClientError.refused("commit_failed:pre-commit hook rejected the commit (npm test: 1 failing)", code: "commit_failed"), made: made))

        for (step, session) in [("cards", cards), ("ai", ai), ("stopped", stopped)] {
            try await sheetShot("commit-split-\(step)", on: window, CommitSheet(splitPreview: session))
        }
        try await sheetShot("commit-single", on: window, CommitSheet())   // the mode picker beside the title, 520 pt wide
    }

    /// `content` as a sheet on `window`: the window with the sheet where AppKit puts it, and the sheet alone.
    private func sheetShot(_ name: String, on window: NSWindow, _ content: some View) async throws {
        let controller = NSHostingController(rootView: content.environment(store).environment(store.pr).environment(entry.model))
        controller.sizingOptions = [.preferredContentSize]
        let sheet = NSWindow(contentViewController: controller)
        sheet.appearance = NSAppearance(named: .darkAqua)
        window.beginSheet(sheet, completionHandler: nil)
        defer { window.endSheet(sheet) }
        try await Task.sleep(for: .milliseconds(1500))
        try composite(name, sheet, on: window)
    }

    /// `sheet`, up on `window`, drawn over it as `<name>.png` (and alone as `<name>-sheet.png`).
    private func composite(_ name: String, _ sheet: NSWindow, on window: NSWindow) throws {
        let (outer, inner) = (window.frame, sheet.frame)
        log("\(name): sheet \(NSStringFromRect(inner)) on window \(NSStringFromRect(outer))"
            + (inner.minY < outer.minY || inner.maxY > outer.maxY ? " — TALLER THAN THE WINDOW" : ""))
        let back = try render(window)
        let front = try render(sheet)
        try write(front, "\(name)-sheet")
        let scale = CGFloat(back.pixelsWide) / back.size.width
        guard let backImage = back.cgImage, let frontImage = front.cgImage,
              let context = CGContext(data: nil, width: backImage.width, height: backImage.height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { throw TourError("no composite for \(name)") }
        context.draw(backImage, in: CGRect(x: 0, y: 0, width: backImage.width, height: backImage.height))
        context.setFillColor(NSColor.black.withAlphaComponent(0.25).cgColor)   // the window behind a sheet
        context.fill(CGRect(x: 0, y: 0, width: backImage.width, height: backImage.height))
        context.draw(frontImage, in: CGRect(x: (inner.minX - outer.minX) * scale, y: (inner.minY - outer.minY) * scale,
                                            width: inner.width * scale, height: inner.height * scale))
        guard let composite = context.makeImage() else { throw TourError("no composite for \(name)") }
        try write(NSBitmapImageRep(cgImage: composite), name)
    }

    /// The demo project's discount-code change as `commit_hunks` sends it: two files split by hunks, three whole-only ones.
    private static let splitFiles: [CommitFile] = [
        CommitFile(path: "src/pricing.ts", hunks: [
            CommitHunk(id: 0, header: "@@ -1,5 +1,11 @@", added: 6, deleted: 0, text: """
             /** Flat shipping per order, in cents. */
             export const FLAT_SHIPPING = 599;
            +/** Discount codes: a share of the subtotal off, or free shipping. */
            +export const DISCOUNT_CODES = {
            +  SAVE10: { percentOff: 10 },
            +  FREESHIP: { freeShipping: true },
            +} as const;
            +export type DiscountCode = keyof typeof DISCOUNT_CODES;
             /** Orders from this subtotal ship free, in cents. */
             export const FREE_SHIPPING_FROM = 5000;
            """),
            CommitHunk(id: 1, header: "@@ -14,3 +20,8 @@ export function taxFor(amount: number): number {", added: 5, deleted: 0, text: """
               return Math.round(amount * TAX_RATE);
             }
            +
            +export function discountFor(code: DiscountCode, subtotal: number): number {
            +  const rule = DISCOUNT_CODES[code];
            +  return "percentOff" in rule ? Math.round((subtotal * rule.percentOff) / 100) : 0;
            +}
            """),
        ]),
        CommitFile(path: "src/cart.ts", hunks: [
            CommitHunk(id: 0, header: "@@ -1,4 +1,4 @@", added: 1, deleted: 1, text: """
            -import { shippingFor, taxFor } from "./pricing.ts";
            +import { DISCOUNT_CODES, discountFor, shippingFor, taxFor, type DiscountCode } from "./pricing.ts";
             import { formatPrice } from "./format.ts";
            """),
            CommitHunk(id: 1, header: "@@ -19,6 +19,15 @@ export interface Totals {", added: 9, deleted: 0, text: """
             export class Cart {
               private readonly items = new Map<string, LineItem>();
            +  private readonly codes: DiscountCode[] = [];
            +
            +  applyCode(code: string): void {
            +    if (!(code in DISCOUNT_CODES)) throw new RangeError(`unknown discount code: ${code}`);
            +    this.codes.push(code as DiscountCode);
            +  }
            """),
            CommitHunk(id: 2, header: "@@ -38,9 +47,11 @@ export class Cart {", added: 3, deleted: 2, text: """
               totals(): Totals {
                 const subtotal = this.lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
            -    const shipping = shippingFor(subtotal);
            -    const tax = taxFor(subtotal);
            +    const discount = this.codes.reduce((sum, code) => sum + discountFor(code, subtotal), 0);
            +    const shipping = this.codes.includes("FREESHIP") ? 0 : shippingFor(subtotal);
            +    const tax = taxFor(subtotal - discount);
            """),
        ]),
        CommitFile(path: "test/cart.test.ts"),
        CommitFile(path: "README.md"),
        CommitFile(path: "src/format.ts"),
    ]

    /// The chat's scroll view, found before the agent panel adds scroll views of its own.
    private weak var transcript: NSScrollView?

    /// Appearance, highlighting and layout settle. The transcript keeps its newest rows in view by itself (§45.1): no width
    /// nudge, no scrolling here, so a blank transcript shows in the shots (and as BLANK in the log).
    private func settle(_ window: NSWindow) async throws {
        try await activate(window)
        if transcript?.window == nil {
            transcript = Self.chatScrollView(try scrollViews(window))
        }
        try await Task.sleep(for: .milliseconds(2900))
        log("settled: active \(NSApp.isActive), key \(window.isKeyWindow), visible \(window.occlusionState.contains(.visible)), "
            + "chat \(transcript.map { NSStringFromRect($0.contentView.bounds) + " of " + NSStringFromRect($0.documentView?.frame ?? .zero) } ?? "?")")
    }

    /// An inactive window draws grey controls, and an app in the background cannot activate itself (macOS 14+): the script
    /// answers `activate` with `open -a`, which LaunchServices may honour. If nothing does, the shot is taken inactive.
    private func activate(_ window: NSWindow) async throws {
        guard !ScreenshotTour.quiet, !NSApp.isActive else { return }   // quiet: never in front of the user's apps
        try? Data().write(to: out.appendingPathComponent("activate"))
        NSApp.activate()
        let deadline = ContinuousClock.now + .seconds(5)
        while !NSApp.isActive, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(250)) }
        window.makeKeyAndOrderFront(nil)
    }

    /// The NavigationSplitView's sidebar: the split view controller AppKit has behind it is the split view's delegate.
    private func sidebarItem(_ window: NSWindow) throws -> NSSplitViewItem? {
        try views(NSSplitView.self, in: window, minSize: 0).lazy
            .compactMap { ($0.delegate as? NSSplitViewController)?.splitViewItems.first { $0.behavior == .sidebar } }.first
    }

    /// SwiftUI's lists and scroll views on screen, as AppKit has them.
    private func scrollViews(_ window: NSWindow) throws -> [NSScrollView] {
        try views(NSScrollView.self, in: window, minSize: 150)
    }

    private func views<V: NSView>(_ type: V.Type, in window: NSWindow, minSize: CGFloat) throws -> [V] {
        guard let root = window.contentView else { throw TourError("no content view") }
        var found: [V] = []
        func walk(_ view: NSView) {
            if let match = view as? V, !view.isHiddenOrHasHiddenAncestor, view.bounds.width > minSize, view.bounds.height > minSize {
                found.append(match)
            }
            view.subviews.forEach(walk)
        }
        walk(root)
        return found
    }

    /// The crops, in window points (bottom-left origin), from the scroll views: the leftmost is the sidebar's file list, the
    /// rightmost the chat transcript, whose foot the HUD sits on.
    private func layout(_ window: NSWindow) throws -> (why: NSRect, budget: NSRect) {
        guard let root = window.contentView else { throw TourError("no content view") }
        let frames = try scrollViews(window).map { $0.convert($0.bounds, to: nil) }
        guard let sidebar = frames.min(by: { $0.minX < $1.minX }), let chat = frames.max(by: { $0.maxX < $1.maxX }),
              chat.minX > sidebar.maxX else { throw TourError("cannot find the sidebar and the chat") }
        let top = window.contentLayoutRect.maxY
        let hud: CGFloat = 30
        let why = NSRect(x: sidebar.maxX, y: chat.minY - hud, width: root.bounds.width - sidebar.maxX, height: top - chat.minY + hud)
        let budget = NSRect(x: chat.minX, y: 0, width: root.bounds.width - chat.minX, height: chat.minY)
        return (why, budget)
    }

    /// A source file over a test, an edited file over a new one (both colours in the diff), then the most changed lines.
    private func mostInteresting(_ files: [ChangedFile]) -> ChangedFile? {
        files.filter { !$0.isBinary }.max { a, b in
            let (ta, tb) = (a.path.contains("test"), b.path.contains("test"))
            if ta != tb { return ta }
            let (ma, mb) = (a.status == .modified, b.status == .modified)
            return ma != mb ? mb : a.added + a.deleted < b.added + b.deleted
        }
    }

    /// The whole window, title bar and toolbar included (the theme frame), at the screen's backing scale.
    private func render(_ window: NSWindow) throws -> NSBitmapImageRep {
        guard let frame = window.contentView?.superview else { throw TourError("no theme frame") }
        frame.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        guard let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { throw TourError("no bitmap") }
        frame.cacheDisplay(in: frame.bounds, to: rep)
        paintTerminalBackgrounds(under: rep, frame: frame, window: window)
        return rep
    }

    /// SwiftTerm paints a terminal's background as its layer's colour, which `cacheDisplay` leaves out: the terminal's
    /// pixels come out transparent (a viewer shows them white, the light text faint on it — sweep 2.2, a capture artefact;
    /// on screen the terminal is dark). Painted *under* what was drawn, so a drawer or a sheet over the terminal stays on top.
    private func paintTerminalBackgrounds(under rep: NSBitmapImageRep, frame: NSView, window: NSWindow) {
        guard let terminals = try? views(ReviewTerminalView.self, in: window, minSize: 40), !terminals.isEmpty,
              let context = NSGraphicsContext(bitmapImageRep: rep) else { return }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        defer { NSGraphicsContext.restoreGraphicsState() }
        for terminal in terminals where !terminal.visibleRect.isEmpty {
            var rect = terminal.convert(terminal.visibleRect, to: frame)
            if frame.isFlipped { rect.origin.y = frame.bounds.height - rect.maxY }
            terminal.nativeBackgroundColor.setFill()
            rect.fill(using: .destinationOver)
        }
    }

    /// `crop`: window points, bottom-left origin (the image's rows run top-down).
    private func write(_ rep: NSBitmapImageRep, _ name: String, crop: NSRect? = nil) throws {
        var image = rep.cgImage
        if let crop, let full = image {
            let scale = CGFloat(rep.pixelsWide) / rep.size.width
            let rect = CGRect(x: crop.minX * scale, y: (rep.size.height - crop.maxY) * scale,
                              width: crop.width * scale, height: crop.height * scale).integral
            image = full.cropping(to: rect)
        }
        guard let image, let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            throw TourError("no PNG for \(name)")
        }
        try png.write(to: out.appendingPathComponent("\(name).png"))
        log("wrote \(name).png (\(image.width)×\(image.height))")
    }

    // MARK: Settings (`SHOTS_LAYOUT=settings`, §55.11)

    /// The Settings window as the app opens it, in a panel of its own (quiet: transparent): each pane at its first size
    /// (740 × 540) and its smallest (660 × 380), the search for "bash", a jump to a row (tinted) and the "다음 세션부터
    /// 적용돼요" banner — dark and light. `settings-<what>-<appearance>.png`; the log says whether the window with its title
    /// bar fits a 637 pt high screen ("TALLER" when not).
    private func settingsOnly() async throws {
        let tabKey = SettingsView.tabKey
        let storedTab = UserDefaults.standard.string(forKey: tabKey)
        defer { UserDefaults.standard.set(storedTab, forKey: tabKey) }
        func shot(_ name: String, query: String = "", size: NSSize = NSSize(width: 740, height: 540), appearance: Appearance,
                  settle: Duration = .milliseconds(900)) async throws {
            let host = NSHostingView(rootView: SettingsView(query: query)
                .environment(store).environment(store.pr)
                .frame(width: size.width, height: size.height))
            let panel = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable], backing: .buffered, defer: false)
            panel.title = "Settings"
            panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
            panel.contentView = host
            ScreenshotTour.hideIfQuiet(panel)
            panel.orderFrontRegardless()
            try await Task.sleep(for: settle)
            let rep = try render(panel)
            let tall = panel.frame.height
            log("settings \(name)-\(appearance.rawValue): window \(Int(panel.frame.width))×\(Int(tall)) pt with its title bar"
                + (tall <= 637 ? " — fits 637" : " — TALLER than 637"))
            try write(rep, "settings-\(name)-\(appearance.rawValue)")
            panel.orderOut(nil)
        }
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            // Not Advanced: its toolchain rows show where node was found, which may be under the home folder.
            for pane in [SettingsPane.general, .permissions, .session, .review, .git, .tasks, .extensions] {
                UserDefaults.standard.set(pane.rawValue, forKey: tabKey)
                try await shot(pane.rawValue, appearance: appearance)
            }
            UserDefaults.standard.set(SettingsPane.general.rawValue, forKey: tabKey)
            try await shot("general-smallest", size: NSSize(width: 660, height: 380), appearance: appearance)
            try await shot("search-bash", query: "bash", appearance: appearance)
            try await shot("search-none", query: "zzz", appearance: appearance)
            // A jump from a search result or "Change Limit…": the pane opens at the row, tinted.
            SettingsNavigation.shared.show("maxTurns")
            try await shot("jump-maxTurns", appearance: appearance, settle: .milliseconds(700))
            // A setting the session read at its start changed: the banner on every pane.
            var start = SessionStartSettings.current()
            start.autoAllowBash.toggle()
            start.systemPromptAppend += " (before)"
            store.debugSetSettingsAtSessionStart(start)
            UserDefaults.standard.set(SettingsPane.review.rawValue, forKey: tabKey)
            try await shot("restart-banner", appearance: appearance)
            log("settings restart-banner-\(appearance.rawValue): waiting \(store.settingsWaitingForRestart.joined(separator: ", "))")
            store.debugSetSettingsAtSessionStart(nil)
            try await startScreenShots(appearance: appearance)   // MARK: task-start (§63)
            // §69: the folder for new projects, scrolled to and tinted (the fixture's, never one under the home folder).
            SettingsNavigation.shared.show("newProjectParent")
            try await shot("jump-newProjectParent", appearance: appearance, settle: .milliseconds(700))
        }
        try await updateBannerShots()
        try await noProjectShots()   // §69 — it closes the project, so it comes last
        AppSettings.setAppearance(.dark)
    }

    /// The update banner (§55.9) on the laptop-size window in each state, dark and light (`update-<state>-<appearance>.png`,
    /// a made-up release; nothing is downloaded): available, available but not installable from the app (no DMG attached),
    /// downloading, the restart waiting for a window where Claude works, restarting, and failed with a reason.
    private func updateBannerShots() async throws {
        guard let window = entry.window else { throw TourError("no window") }
        let updater = AppUpdateController.shared
        defer { updater.debugShow(nil, release: nil) }
        guard let version = SemanticVersion("9.9.9") else { throw TourError("no version") }
        let release = AppRelease(tag: "v9.9.9", version: version,
                                 assets: [.init(name: "ReviewGate-9.9.9.dmg", size: 48_000_000), .init(name: "ReviewGate-9.9.9.dmg.sha256", size: 64)])
        let bare = AppRelease(tag: "v9.9.9", version: version, assets: [])
        let waiting = UpdateWait.Decision(blockers: [UpdateWait.Blocker(index: 0, name: "acme-shop", reason: .working)], stale: [])
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1000, height: 637)), display: true)
        let states: [(String, AppUpdateController.InstallPhase?, AppRelease, Int64?)] = [
            ("available", nil, release, nil), ("not-installable", nil, bare, nil),
            ("downloading", .step(.downloading), release, 12_400_000), ("waiting", .waitingForClaude(waiting), release, nil),
            ("restarting", .restarting, release, nil), ("failed", .failed("The download's checksum does not match the release."), release, nil),
        ]
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            for (name, phase, shown, received) in states {
                updater.debugShow(phase, release: shown, received: received)
                try await Task.sleep(for: .milliseconds(900))
                try write(try render(window), "update-\(name)-\(appearance.rawValue)")
            }
        }
        updater.debugShow(nil, release: nil)
    }

    /// §69 start without a folder: the window with no project — its four cards over the recent projects — at the laptop's
    /// 1000 × 637 and at the smallest window (900 × 460 inside), the New Project sheet empty, with a prompt typed and with a
    /// long Korean one, and the task's project picker over the recent projects (scripts/screenshots.sh's fixtures under
    /// /Users/Shared), the one whose remote is the task's repository preselected; §74 the Clone from Git sheet with a link,
    /// while it clones (a fixed step), refused (git could not sign in), for a repository a fixture already has ("You
    /// already have it", Open preselected), and the task picker's "Clone owner/repo…" — dark and light, `noproject-*` PNGs. Each
    /// sheet is in a panel of its own (hidden while quiet); its height against the smallest window and the laptop's screen is
    /// in tour.log (TALLER when it does not fit 637).
    private func noProjectShots() async throws {
        guard let window = entry.window else { throw TourError("no window") }
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        await store.closeProject()
        try await until("no project") { self.store.projectURL == nil }
        let origin = window.frame.origin
        log("noproject: recent \(RecentProjects.entries().map(\.url.lastPathComponent).joined(separator: ", ")), parent \(AppSettings.newProjectParent() ?? "default")")
        func sheet<V: View>(_ name: String, _ view: V, appearance: Appearance) async throws {
            let host = NSHostingView(rootView: view.environment(store).environment(store.pr).environment(entry.model))
            let panel = NSWindow(contentRect: NSRect(origin: .zero, size: host.fittingSize), styleMask: [.titled], backing: .buffered, defer: false)
            panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
            panel.contentView = host
            ScreenshotTour.hideIfQuiet(panel)
            panel.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(1800))   // the engine's name / match comes 0.3 s after the text
            panel.setContentSize(host.fittingSize)
            try await Task.sleep(for: .milliseconds(300))
            let rep = try render(panel)
            let tall = panel.frame.height
            log("noproject \(name)-\(appearance.rawValue): sheet \(Int(panel.frame.width))×\(Int(tall)) pt"
                + (tall <= 460 ? " — fits the smallest window (460)" : tall <= 637 ? " — fits 637, taller than the smallest window" : " — TALLER than 637"))
            try write(rep, "noproject-\(name)-\(appearance.rawValue)")
            panel.orderOut(nil)
        }
        for appearance in [Appearance.dark, .light] {
            AppSettings.setAppearance(appearance)
            window.setFrame(NSRect(origin: origin, size: NSSize(width: 1000, height: 637)), display: true)
            for label in ["laptop", "smallest"] {
                if label == "smallest" { window.setContentSize(NSSize(width: 900, height: 460)) }
                try await Task.sleep(for: .milliseconds(1500))
                let content = window.contentView?.bounds.size ?? .zero
                // Content that needs more height than the window lays the whole window out taller: the sidebar's tabs (a
                // segmented control) go past the window's top.
                let tabs = ((try? views(NSSegmentedControl.self, in: window, minSize: 0)) ?? []).map { $0.convert($0.bounds, to: nil) }
                let outside = tabs.filter { $0.maxY > window.frame.height + 1 || $0.minY < -1 }
                log("noproject window-\(label)-\(appearance.rawValue): window \(Int(window.frame.width))×\(Int(window.frame.height)) pt, content \(Int(content.width))×\(Int(content.height)), sidebar tabs \(tabs.map { "\(Int($0.minY))–\(Int($0.maxY))" }.joined(separator: ", "))"
                    + (outside.isEmpty ? "" : " — TALLER (the window's content is laid out taller than the window)"))
                try write(try render(window), "noproject-window-\(label)-\(appearance.rawValue)")
            }
            try await sheet("new-empty", NewProjectSheet(), appearance: appearance)
            try await sheet("new-typed", NewProjectSheet(initialPrompt: "Build a small todo app with a REST API and tests"), appearance: appearance)
            try await sheet("new-korean", NewProjectSheet(initialPrompt: "할 일 목록 앱을 만들어 줘. 마감일과 태그로 거를 수 있고, 끝낸 일은 접어 두고, "
                + "데이터는 로컬 SQLite에 저장해 줘. 화면은 키보드만으로 다룰 수 있어야 하고, 테스트도 같이 써 줘."), appearance: appearance)
            // An engine before §69 answers project_name unknown_command: the reason on the path line, Create off with it.
            store.debugRefuseRequests("unknown_command")
            try await sheet("new-old-engine", NewProjectSheet(initialPrompt: "Build a small todo app with a REST API and tests"), appearance: appearance)
            store.debugRefuseRequests(nil)
            try await sheet("task", TaskRunSheet(initialRef: "https://github.com/acme/widgets/issues/42") { _ in }, appearance: appearance)
            try await sheet("task-empty", TaskRunSheet { _ in }, appearance: appearance)
            // §74: the clone sheet — the engine's real preview of a link under the fixture's parent; the progress and the
            // refusal fixed (no network: nothing is cloned); the widgets fixture's remote is the link's repository.
            try await sheet("clone", CloneProjectSheet(initialURL: "acme/billing-api"), appearance: appearance)
            try await sheet("clone-progress", CloneProjectSheet(initialURL: "acme/billing-api", shownProgress: ProjectCloneProgress(
                path: "", phase: .receiving, percent: 46, phasePercent: 48, detail: "18.40 MiB | 6.20 MiB/s")), appearance: appearance)
            try await sheet("clone-error", CloneProjectSheet(initialURL: "acme/billing-api",
                shownError: EngineMessages.refusal(code: "clone_auth_failed", error: "clone_auth_failed")), appearance: appearance)
            try await sheet("clone-existing", CloneProjectSheet(initialURL: "https://github.com/acme/widgets.git"), appearance: appearance)
            try await sheet("task-clone", TaskRunSheet(initialRef: "https://github.com/acme/billing-api/issues/7") { _ in }, appearance: appearance)
        }
        window.setFrame(NSRect(origin: origin, size: NSSize(width: 1000, height: 637)), display: true)
    }

    /// MARK: task-start — §63.4: the start screen (at the laptop window's chat area) and the "Start from a task" sheet, each
    /// in a panel of its own (hidden while quiet), as `start-*` PNGs.
    private func startScreenShots(appearance: Appearance) async throws {
        func shot<V: View>(_ name: String, _ view: V, size: NSSize) async throws {
            let host = NSHostingView(rootView: view.environment(store).environment(store.pr).environment(entry.model)
                .frame(width: size.width, height: size.height))
            let panel = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable], backing: .buffered, defer: false)
            panel.title = "Start"
            panel.appearance = NSAppearance(named: appearance == .dark ? .darkAqua : .aqua)
            panel.contentView = host
            ScreenshotTour.hideIfQuiet(panel)
            panel.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(900))
            let rep = try render(panel)
            log("start \(name)-\(appearance.rawValue): \(Int(panel.frame.width))×\(Int(panel.frame.height)) pt, chats \(store.startScreenChats.count)")
            try write(rep, "start-\(name)-\(appearance.rawValue)")
            panel.orderOut(nil)
        }
        try await shot("screen", StartScreenView(), size: NSSize(width: 700, height: 560))
        try await shot("task-sheet", TaskRunSheet { _ in }, size: NSSize(width: 560, height: 520))
        // MARK: task-rules — §75.4 the one-step sheet: a rule matched, its steps running, a value it needs asked inline,
        // the task's workbench already there; §75.5 the cleanup sheet; §75.6 the rules editor with "시험해 보기".
        let link = "https://tasks.example.com/project/ACME/task/341"
        let rule = TaskRule(name: "Tracker", match: "https://tasks.example.com/project/{projectCode}/task/{taskId}", base: "develop",
                            branch: "feature/{projectCode}-{taskId}", folder: "{repoParent}/{repo}-wt/{taskId}")
        let asking = TaskRule(name: "Tracker", match: "https://tasks.example.com/project/{projectCode}/task/{taskId}",
                              fieldHints: ["ticket": "the task's ticket code"], branch: "feature/{ticket}-{taskId}")
        var running = TaskRun(read: false, fetch: "origin/develop", location: .workbench, setup: true)
        running.complete(.fetch)
        running.apply(.create)
        var missing = TaskRun(read: false, fetch: "origin/main", location: .workbench, setup: false)
        missing.stop = .missing(["ticket"])
        let existing = "/Users/Shared/acme-workbenches/acme-shop-wt/341"
        var exists = TaskRun(read: false, fetch: "origin/develop", location: .workbench, setup: true)
        exists.complete(.fetch)
        exists.stop = .failed(TaskRunFailure(step: .create, why: TaskStartNotice.workbenchExists(existing).text, fixes: [.open(existing)]))
        let size = NSSize(width: 560, height: 560)
        try await shot("task-rule", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(rules: [rule])) { _ in }, size: size)
        try await shot("task-running", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(run: running, rules: [rule])) { _ in }, size: size)
        try await shot("task-missing", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(run: missing, rules: [asking])) { _ in }, size: size)
        try await shot("task-exists", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(run: exists, rules: [rule])) { _ in }, size: size)
        try await shot("task-norule", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(rules: [])) { _ in }, size: size)
        // MARK: task-changes — §82.4: what Start would run into, said before Start (uncommitted changes, the branch already
        // there; a taken folder and the free one used instead), and a failed fetch marked on its own step with its fixes.
        let here = TaskRule(name: "Tracker", match: "https://tasks.example.com/project/{projectCode}/task/{taskId}", base: "develop",
                            branch: "feature/{projectCode}-{taskId}", where: .branch)
        let checked = TaskStartCheckReply(path: "/Users/dev/work/acme-shop", current: "develop", uncommitted: 3,
                                          branches: ["develop", "feature/ACME-341", "main"], remotes: ["origin/develop", "origin/main"],
                                          remoteDefault: "origin/main", branch: .init(name: "feature/ACME-341", exists: true))
        try await shot("task-checks", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(rules: [here], check: checked, mode: .branch)) { _ in },
                       size: size)
        let taken = TaskStartCheckReply(path: "/Users/dev/work/acme-shop", current: "develop", branches: ["develop", "main"],
                                        remotes: ["origin/develop", "origin/main"], remoteDefault: "origin/main",
                                        branch: .init(name: "feature/ACME-341"),
                                        folder: .init(path: existing, state: .taken, free: existing + "-2"))
        try await shot("task-freefolder", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(rules: [rule], check: taken, mode: .workbench)) { _ in },
                       size: size)
        var fetchFailed = TaskRun(read: false, fetch: "origin/develop", mode: .branch, setup: false)
        fetchFailed.begin(.fetch)
        fetchFailed.stop = .failed(TaskRunFailure.make(.refused("fetch_failed:Could not resolve host: git.example.com", code: "fetch_failed"),
                                                       TaskRunFailureContext(mode: .branch, from: "origin/develop", fetched: true, hasBase: true,
                                                                             current: "develop", changes: .leave)))
        try await shot("task-fetchfail", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(run: fetchFailed, rules: [here], check: checked,
                                                                                                mode: .branch)) { _ in }, size: size)
        // The task's repository is not on this Mac: Base project › Clone… makes the clone the run's first step (made-up
        // progress and refusal; nothing is cloned).
        var cloning = TaskRun(clone: true, read: false, fetch: nil, location: .workbench, setup: false)
        cloning.begin(.clone)
        cloning.apply(ProjectCloneProgress(path: "", phase: .receiving, percent: 43))
        var cloneFailed = TaskRun(clone: true, read: false, fetch: nil, location: .workbench, setup: false)
        cloneFailed.begin(.clone)
        cloneFailed.stop = .cloneFailed(EngineMessages.refusal(code: "clone_auth_failed", error: "clone_auth_failed"))
        try await shot("task-clone", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(run: cloning, rules: [rule], cloneRepo: "acme/billing-api")) { _ in },
                       size: size)
        try await shot("task-clonefail", TaskRunSheet(initialRef: link, shot: TaskRunSheetShot(run: cloneFailed, rules: [rule], cloneRepo: "acme/billing-api")) { _ in },
                       size: size)
        let done = [
            WorkbenchDone(path: "/Users/Shared/acme-workbenches/acme-shop-wt/338", branch: "feature/ACME-338", reason: .prMerged, pr: 128),
            WorkbenchDone(path: "/Users/Shared/acme-workbenches/acme-shop-wt/302", branch: "feature/ACME-302", reason: .merged),
            WorkbenchDone(path: "/Users/Shared/acme-workbenches/acme-shop-wt/297", branch: "feature/ACME-297", reason: .gone, dirty: true, unpushed: 2),
            WorkbenchDone(path: "/Users/Shared/acme-workbenches/acme-shop-wt/280", branch: "feature/ACME-280", reason: .prMerged, pr: 101, locked: true),
        ]
        try await shot("done-cleanup", DoneWorkbenchesSheet(shownItems: done), size: NSSize(width: 560, height: 470))
        let rules = [rule, TaskRule(name: "GitHub", match: "https://github.com/{owner}/{repo}/issues/{number}", read: .github,
                                    branch: "fix/{number}-{title}", where: .branch)]
        try await shot("task-rules", Form { TaskRulesSections(shownRules: rules, shownTry: link) }.formStyle(.grouped),
                       size: NSSize(width: 740, height: 1180))
    }

    // MARK: Open Project (`SHOTS_LAYOUT=open`)

    /// File › Open Project… (⌘O), Switch Project… (⌘⇧O) and Open in New Window… (⌘⇧N), and `ProjectOpener.open` under
    /// them, in each state a window can be in: every one must open the project, bring the window that has it forward, ask, or
    /// say why it did not — `open <case>: <outcome>` lines in tour.log, "SILENT" when none of these happened (fails the run).
    /// The folder picker is `ProjectOpener.debugPick`; the menus are run by their items (`performActionForItem`).
    private func openChecks() async throws {
        try await wait("session ready", timeout: 180) { $0.isSessionOpen && !$0.isStarting && $0.canSend }
        guard let a = store.projectURL else { throw TourError("no project") }
        let b = try makeProject("acme-b"), c = try makeProject("acme-c")
        AppSettings.setConfirmCloseWhileWorking(true)
        defer { AppSettings.setConfirmCloseWhileWorking(false) }
        let registry = WorkbenchRegistry.shared
        let main = entry
        let files = [ChangedFile(path: "src/cart.ts", oldPath: nil, status: .modified, added: 3, deleted: 1, isBinary: false)]
        log("open: windows \(registry.entries.count), key \(NSApp.keyWindow === main.window), active \(NSApp.isActive)")

        try await check("idle -> B", b) { ProjectOpener.open(b, store: main.store) }
        try await check("idle -> A", a) { ProjectOpener.open(a, store: main.store) }
        try await check("the project open in this window -> A", a) { ProjectOpener.open(a, store: main.store) }
        main.store.debugShowComposerState(working: false, files: files)
        try await check("files pending review -> B", b) { ProjectOpener.open(b, store: main.store) }
        main.model.tab = .prs
        try await Task.sleep(for: .milliseconds(800))
        main.store.debugShowComposerState(working: false, files: files)
        try await check("files pending review, the PRs tab -> B", b) { ProjectOpener.open(b, store: main.store) }
        main.model.tab = .changes
        main.store.debugShowComposerState(working: true, files: [])
        try await check("a turn running -> B", b) { ProjectOpener.open(b, store: main.store) }
        main.store.debugShowComposerState(working: false, files: [])
        main.model.chatComposer.draft = "half a message"
        try await check("a message typed -> B", b) { ProjectOpener.open(b, store: main.store) }
        main.model.chatComposer.draft = ""
        await main.store.refresh(scope: nil)
        try await check("menu Open Project -> B", b) { try self.menu("o", [.command], pick: b) }
        try await check("menu Switch Project -> A", a) { try self.menu("o", [.command, .shift], pick: a) }
        let alias = URL(fileURLWithPath: a.path.hasPrefix("/private/") ? String(a.path.dropFirst(8)) : a.path + "/")
        try await check("the project already open, by another spelling (\(alias.path))", a) { ProjectOpener.open(alias, store: main.store) }
        await main.store.closeProject()
        // The empty window while an open is on its way (its git may wait — the engine caps it and then says why).
        main.store.debugShowOpening(c)
        try await Task.sleep(for: .milliseconds(1000))
        if let window = main.window { try write(try render(window), "open-opening") }
        main.store.debugShowOpening(nil)
        try await check("project closed -> B", b) { ProjectOpener.open(b, store: main.store) }

        // A second window, then the first one closed: the menus must act on the window left.
        // File › New Window (⌘N) must open one, whatever windows are open (with no value SwiftUI brought the launch window).
        let windowsBefore = Set(registry.entries.map(ObjectIdentifier.init))
        try menu("n", [.command], pick: b)
        var newWindow: WorkbenchWindowEntry?
        for _ in 0..<80 where newWindow == nil {
            try await Task.sleep(for: .milliseconds(100))
            newWindow = registry.entries.first { !windowsBefore.contains(ObjectIdentifier($0)) && $0.window != nil }
        }
        log("open menu New Window: " + (newWindow == nil ? "SILENT" : "opened a new window"))
        guard let second = newWindow else { throw TourError("no second window") }
        for extra in registry.entries where extra !== main && extra !== second { extra.window?.close() }
        try await until("two windows") { registry.entries.count == 2 }
        second.window?.makeKeyAndOrderFront(nil)
        main.window?.close()
        try await until("the first window gone") { registry.entries.count == 1 }
        try await Task.sleep(for: .milliseconds(800))
        log("open: windows \(registry.entries.count), key \(NSApp.keyWindow === second.window), focused \(registry.focused === second)")
        try await check("the closed window's store (a stale menu target) -> C", c) { ProjectOpener.open(c, store: main.store) }
        try await check("second window: menu Open Project -> A", a) { try self.menu("o", [.command], pick: a) }
        try await check("second window: menu Open Project -> B", b) { try self.menu("o", [.command], pick: b) }
        try await check("second window: menu Open in New Window -> C", c) { try self.menu("n", [.command, .shift], pick: c) }
        guard let third = registry.entries.first(where: { $0 !== second && $0 !== main }) else { throw TourError("no third window") }
        second.window?.makeKeyAndOrderFront(nil)
        try await check("second window in front: menu Open in New Window -> C", c) { try self.menu("n", [.command, .shift], pick: c) }
        try await check("another window: open A", a) { ProjectOpener.open(a, store: third.store) }
        second.window?.makeKeyAndOrderFront(nil)
        try await check("second window in front: menu Open in New Window -> C, again", c) { try self.menu("n", [.command, .shift], pick: c) }
        second.window?.makeKeyAndOrderFront(nil)
        try await check("second window in front: menu Switch Project -> A", a) { try self.menu("o", [.command, .shift], pick: a) }
        if let window = registry.entries.first?.window { try write(try render(window), "open-last") }
    }

    /// Runs `act` and reads off the app, for up to 8 s, what it ended in; a question it raised is cancelled.
    private func check(_ name: String, _ target: URL, _ act: () throws -> Void) async throws {
        let registry = WorkbenchRegistry.shared
        let key = AppSettings.projectKey(target)
        let before = Dictionary(uniqueKeysWithValues: registry.entries.map { (ObjectIdentifier($0), $0.store.projectURL.map(AppSettings.projectKey)) })
        let front = NSApp.orderedWindows.first
        Toast.debugShown = nil
        try act()
        var outcome: String?
        for _ in 0..<80 where outcome == nil {
            try await Task.sleep(for: .milliseconds(100))
            for e in registry.entries {
                if let sheet = e.window?.attachedSheet {
                    outcome = "asked — \"\(Self.texts(sheet.contentView).joined(separator: " / "))\""
                    // As the user would: the question's Cancel (its Esc button) — never the window's state from outside.
                    guard let cancel = Self.cancelButton(sheet.contentView) else { throw TourError("no Cancel in the question") }
                    cancel.performClick(nil)
                    try await until("the question gone") { e.window?.attachedSheet == nil }
                    break
                }
                let now = e.store.projectURL.map(AppSettings.projectKey)
                if now == key, e.store.projectInfo != nil, before[ObjectIdentifier(e)] != .some(key) {
                    outcome = before[ObjectIdentifier(e)] == nil ? "opened in a new window" : "opened in this window"
                    break
                }
                if let banner = e.store.errorBanner { outcome = "message — \(banner.message)"; break }
                if let toast = Toast.debugShown { outcome = "said — \"\(toast)\""; Toast.debugShown = nil; break }
            }
        }
        if outcome == nil, let window = registry.entry(for: target)?.window, NSApp.orderedWindows.first === window, front !== window {
            outcome = "its window came forward"
        }
        let windows = registry.entries.map { e in
            (e.store.projectURL?.lastPathComponent ?? "empty") + (e.window.map { NSApp.orderedWindows.first === $0 } == true ? "*" : "")
        }
        log("open \(name): \(outcome ?? "SILENT")   [windows: \(windows.joined(separator: ", "))]")
        if case .some(let line) = outcome, line.hasPrefix("opened") {
            try await until("\(target.lastPathComponent) ready") { registry.entry(for: target)?.store.isSessionOpen == true }
        }
    }

    private func until(_ what: String, timeout seconds: Int = 60, _ done: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while !done() {
            guard ContinuousClock.now < deadline else { throw TourError("timed out waiting for \(what)") }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    /// Runs the main menu's item with this shortcut, the folder picker answering `pick`.
    private func menu(_ key: String, _ modifiers: NSEvent.ModifierFlags, pick: URL) throws {
        func find(_ menu: NSMenu) -> (NSMenu, Int)? {
            for (i, item) in menu.items.enumerated() {
                if item.keyEquivalent.lowercased() == key,
                   item.keyEquivalentModifierMask.intersection([.command, .shift, .option, .control]) == modifiers
                    || (item.keyEquivalent == key.uppercased() && modifiers == [.command, .shift]
                        && item.keyEquivalentModifierMask.intersection([.command, .shift, .option, .control]) == .command) {
                    return (menu, i)
                }
                if let sub = item.submenu, let hit = find(sub) { return hit }
            }
            return nil
        }
        guard let bar = NSApp.mainMenu, let (menu, index) = find(bar) else { throw TourError("no menu item for \(key) \(modifiers)") }
        log("open: menu \"\(menu.items[index].title)\"")
        ProjectOpener.debugPick = pick
        menu.performActionForItem(at: index)
        ProjectOpener.debugPick = nil
    }

    private static func cancelButton(_ view: NSView?) -> NSButton? {
        guard let view else { return nil }
        if let button = view as? NSButton,
           button.keyEquivalent == "\u{1b}" || [CloseGuardText.cancelButton, String(localized: "Cancel")].contains(button.title) {
            return button
        }
        return view.subviews.lazy.compactMap { cancelButton($0) }.first
    }

    private static func texts(_ view: NSView?) -> [String] {
        guard let view else { return [] }
        let own = (view as? NSTextField).map { [$0.stringValue] } ?? []
        return own.filter { !$0.isEmpty } + view.subviews.flatMap { texts($0) }
    }

    /// A git repository of one commit under the tour's folder.
    private func makeProject(_ name: String) throws -> URL {
        let dir = out.appendingPathComponent(name, isDirectory: true)
        try? FileManager.default.removeItem(at: dir)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try "# \(name)\n".write(to: dir.appendingPathComponent("README.md"), atomically: true, encoding: .utf8)
        let id = ["-c", "user.name=Acme Dev", "-c", "user.email=dev@acme.example", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]
        for args in [["init", "-q", "-b", "main"], ["add", "-A"], id + ["commit", "-q", "-m", "init"]] {
            let git = Process()
            git.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            git.arguments = ["-C", dir.path] + args
            try git.run()
            git.waitUntilExit()
            guard git.terminationStatus == 0 else { throw TourError("git \(args) failed in \(dir.path)") }
        }
        return dir.standardizedFileURL
    }

    // MARK: terminal-chat (§57) — `SHOTS_LAYOUT=terminal`

    /// The terminal chat and the shell panel on a fake `claude` (scripts/screenshots.sh writes it; it never runs the real
    /// one) in `/bin/sh` without dotfiles (`REVIEWGATE_TERMINAL_SHELL`). `terminal:` lines in tour.log; a step that did not
    /// happen is SILENT (nothing came) or LOST (the wrong thing came). Nothing touches the pasteboard: copy is checked
    /// through `validateUserInterfaceItem` and `getSelection` only.
    private func terminalOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window else { throw TourError("no window") }
        // No `place()`: a quiet run never activates the app or orders its window in front. §57.5: the user's laptop window.
        let laptop = NSSize(width: 1000, height: 637)
        window.setFrame(NSRect(origin: window.frame.origin, size: laptop), display: true)
        AppSettings.setAppearance(.dark)
        UserDefaults.standard.removeObject(forKey: "terminalReviewSplit")   // the split's default (this build's own domain)
        let hub = entry.model.terminals
        let demo = store.projectURL?.path ?? ""
        let size = { (h: TerminalHost) in "\(Int(h.view.frame.width))×\(Int(h.view.frame.height)) pt, \(h.view.terminalDimensions.cols)×\(h.view.terminalDimensions.rows) cells" }
        // §57.5: where the review panel is — the drawer on the terminal's left, under the chat tabs; side by side, the order
        // file list | diff | terminal (the terminal's x in the window, the panel's and the tabs' in SwiftUI's global space).
        let placement = { [model = entry.model] (h: TerminalHost) -> (left: Bool, belowTabs: Bool, order: Bool, text: String) in
            let review = model.debugReviewFrame, tabs = model.debugTerminalHeaderFrame
            let terminalX = h.view.convert(h.view.bounds, to: nil).minX
            let left = review.width > 0 && abs(review.minX - tabs.minX) < 2 && review.maxX < tabs.maxX
            let belowTabs = review.height > 0 && review.minY >= tabs.maxY - 0.5
            let order = review.width > 0 && review.minX > 100 && review.maxX <= terminalX + 2 && abs(tabs.minX - terminalX) < 2
            return (left, belowTabs, order, "panel x \(Int(review.minX))–\(Int(review.maxX)) y \(Int(review.minY)), tabs x \(Int(tabs.minX)) bottom \(Int(tabs.maxY)), terminal x \(Int(terminalX))")
        }

        // 0. §57.7: with no choice saved, a fresh project's first chat is a terminal chat, and so is ⌘T's.
        let firstKind = store.currentChatKind
        log("terminal: default kind — the project's first chat is " + (firstKind == .terminal ? "a terminal chat" : "— LOST (a \(firstKind.rawValue))")
            + ", ⌘T opens " + (store.defaultChatKind == .terminal ? "a terminal chat" : "— LOST (a chat)"))
        // 1. ⌘T: a new terminal chat shows the fake's banner.
        let firstChat = store.currentSessionId
        guard await store.newChat() else { return log("terminal: New Chat (⌘T) refused — SILENT") }
        try await wait("a new chat", timeout: 30) { $0.currentSessionId != firstChat }
        try await wait("terminal chat is the live chat", timeout: 30) { $0.isTerminalChat && $0.shownChatIsTerminal }
        guard let chatId = store.currentSessionId else { return log("terminal: no chat id — SILENT") }
        let bannerShown = await waitFor(seconds: 10) { hub.host(for: chatId)?.screenText().contains("fake-claude session=") == true }
        guard bannerShown, let host = hub.host(for: chatId) else {
            let why = hub.specErrors[chatId] ?? hub.host(for: chatId).map { "\($0.state)" } ?? "no terminal"
            return log("terminal: banner — SILENT (\(why))")
        }
        let firstBanner = Self.banner(host)
        log("terminal: banner shown — \(firstBanner ?? "?")")

        // 1b. §57.5: nothing to review — the terminal takes the window beside the sidebar, 80 columns or more at the laptop
        // size, and the PTY's winsize is the view's.
        _ = await waitFor(seconds: 5) { host.view.terminalDimensions.cols >= 80 }
        let wide = host.view.terminalDimensions.cols
        log("terminal: layout without a review — chat view \(size(host)) " + (wide >= 80 ? "(80 columns or more)" : "— CUT (under 80 columns)"))
        await ptyFollows(host, "without a review")
        try write(try render(window), "terminal-chat-wide-dark")

        // 2. A prompt typed into the PTY becomes a review turn with notes.txt. §57.5: at the laptop size 80 columns and the
        // review's floor do not fit side by side, so the review panel opens as a drawer over the terminal's left side — the
        // terminal moves right of it (sweep 2 m.1: the TUI reflows, one SIGWINCH) and keeps the keyboard.
        host.focus()
        let focusedBefore = host.isFocused
        let signalsBefore = Self.reports(host, "winsize").count
        host.send(text: "add a note\r")
        let reviewed = await waitFor(seconds: 30) { [store] in
            store.gatePhase == .reviewing && store.changedFiles.contains { $0.path == "notes.txt" }
        }
        log("terminal: first prompt → " + (reviewed ? "review with notes.txt" : "— SILENT (phase \(store.gatePhase), files \(store.changedFiles.map(\.path)))"))
        log("terminal: hooks seen \(store.terminalInfo?.hooksSeen == true), running \(store.terminalInfo?.running == true)")
        let model = entry.model
        let opened = await waitFor(seconds: 5) { model.reviewPanelOpen }
        try await Task.sleep(for: .milliseconds(1200))
        let overCols = host.view.terminalDimensions.cols
        // §57.5: the file list steps aside for the drawer (Hide Sidebar While Reviewing, on by default) and the drawer is
        // 45 % of the wider area; the terminal sits right of it (sweep 2 m.1), nothing of it under the drawer.
        let sidebarAway = Self.sidebarItem(window)?.isCollapsed == true
        let terminalX = host.view.convert(host.view.bounds, to: nil).minX
        let beside = terminalX >= model.debugReviewFrame.maxX - 2
        log("terminal: layout review at 1000 × 637 — " + (opened && model.terminalReviewLayout == .overlay
            ? "the review panel opened as a drawer over the terminal (\(Int(model.debugReviewFrame.width)) pt), chat view \(size(host))"
            : "— LOST (open \(model.reviewPanelOpen), layout \(model.terminalReviewLayout), \(size(host)))")
            + (beside && overCols >= 20 && overCols < wide
               ? " — the terminal reflowed beside the drawer to \(overCols) columns (was \(wide))"
               : " — CUT (the terminal at x \(Int(terminalX)) under the drawer to \(Int(model.debugReviewFrame.maxX)), \(overCols) columns, was \(wide))"))
        log("terminal: layout review — the file list " + (sidebarAway ? "stepped aside for the drawer" : "— LOST (it stayed beside the drawer)"))
        let signals = Self.reports(host, "winsize").count - signalsBefore
        log("terminal: layout review — SIGWINCH ×\(signals) for the drawer opening " + (signals <= 1 ? "(one resize at most: the terminal moving beside the drawer)" : "— JUMP (the TUI redrew on the way)"))
        log("terminal: layout review — the terminal " + (!focusedBefore ? "INFO had no keyboard before (\(String(describing: window.firstResponder)))"
                                                          : host.isFocused ? "kept the keyboard" : "— LOST (the keyboard went to \(String(describing: window.firstResponder)))"))
        let drawerAt = placement(host)
        log("terminal: layout drawer place — " + (drawerAt.left && drawerAt.belowTabs
            ? "on the terminal's left, under the chat tabs (\(drawerAt.text))" : "— LOST (left \(drawerAt.left), under the tabs \(drawerAt.belowTabs): \(drawerAt.text))"))
        await ptyFollows(host, "review drawer open")
        try write(try render(window), "terminal-chat-review-dark")

        // 2b. ⌘⇧D closes the drawer: the terminal takes its width back with one SIGWINCH.
        let signalsOpen = Self.reports(host, "winsize").count
        entry.model.toggleDiffTick += 1   // ⌘⇧D
        let closed = await waitFor(seconds: 5) { !model.reviewPanelOpen }
        try await Task.sleep(for: .milliseconds(600))
        let closeSignals = Self.reports(host, "winsize").count - signalsOpen
        let sidebarBack = Self.sidebarItem(window)?.isCollapsed == false
        log("terminal: layout drawer closed — " + (closed && sidebarBack && host.view.terminalDimensions.cols == wide && closeSignals <= 1
            ? "the file list back, chat view \(size(host)), SIGWINCH ×\(closeSignals)" : "— LOST (open \(model.reviewPanelOpen), file list \(sidebarBack), \(size(host)), SIGWINCH ×\(closeSignals))"))
        await ptyFollows(host, "drawer closed")
        try write(try render(window), "terminal-chat-panel-closed-dark")
        // §57.5: opened by the user (⌘⇧D, the edge tab) the drawer takes the keyboard — ↑ / ↓ / ⌘↩ work at once.
        host.focus()
        entry.model.toggleDiffTick += 1
        _ = await waitFor(seconds: 5) { model.reviewPanelOpen }
        let tookKeys = await waitFor(seconds: 3) { !host.isFocused }
        log("terminal: drawer keyboard — " + (tookKeys ? "the drawer the user opened took it (\(String(describing: window.firstResponder.map { type(of: $0) })))"
                                                      : "INFO the terminal kept it (a quiet window may hold no focus)"))
        try await Task.sleep(for: .milliseconds(600))
        try write(try render(window), "terminal-chat-drawer-opened-dark")
        // A wide window: side by side, the terminal at 80 columns or more, the divider moving it within that.
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1440, height: 900)), display: true)
        _ = await waitFor(seconds: 5) { model.terminalReviewLayout == .sideBySide }
        try await Task.sleep(for: .milliseconds(800))
        let sideCols = host.view.terminalDimensions.cols
        log("terminal: layout 1440 × 900 — " + (model.terminalReviewLayout == .sideBySide && sideCols >= 80
            ? "side by side, chat view \(size(host))" : "— CUT (layout \(model.terminalReviewLayout), \(size(host)))"))
        let sideAt = placement(host)
        log("terminal: layout side-by-side order — " + (sideAt.order
            ? "file list | diff | terminal (\(sideAt.text))" : "— LOST (\(sideAt.text))"))
        await ptyFollows(host, "side by side at 1440 × 900")
        try write(try render(window), "terminal-chat-side-by-side-dark")
        var splitCols: [Int] = []
        for share in [0.3, 0.7] {
            UserDefaults.standard.set(share, forKey: "terminalReviewSplit")
            try await Task.sleep(for: .milliseconds(800))
            splitCols.append(host.view.terminalDimensions.cols)
            await ptyFollows(host, "split at \(share)")
        }
        UserDefaults.standard.removeObject(forKey: "terminalReviewSplit")
        log("terminal: layout split dragged at 1440 × 900 — \(splitCols.map(String.init).joined(separator: " → ")) columns "
            + (splitCols.count == 2 && splitCols[0] < splitCols[1] && splitCols[0] >= 80 ? "(the terminal moved with it, never under 80)" : "— LOST (the split did not move the terminal, or cut it)"))
        // §34.11: split chosen — the review panel at its widest (the terminal at its floor, the sidebar hidden as the toggle's
        // reason says) shows the diff side by side at 1440 × 900.
        UserDefaults.standard.set(DiffLayoutMode.split.rawValue, forKey: DiffPrefsKeys.diffLayout)
        UserDefaults.standard.set(0.05, forKey: "terminalReviewSplit")
        let sidebar = Self.sidebarItem(window)
        sidebar?.isCollapsed = true
        try await Task.sleep(for: .milliseconds(1200))
        let wideDiff = model.debugDiffHeaderFrame.width
        log("diff layout: split chosen at 1440 × 900 (sidebar \(sidebar == nil ? "not found" : "hidden")) — review panel \(Int(wideDiff)) pt, split from \(Int(DiffCodeMetrics.splitMinimumWidth)) pt: "
            + (wideDiff >= DiffCodeMetrics.splitMinimumWidth ? "split" : "unified (too narrow — CUT)"))
        try write(try render(window), "diff-split-1440x900-dark")
        sidebar?.isCollapsed = false
        UserDefaults.standard.removeObject(forKey: "terminalReviewSplit")
        try await Task.sleep(for: .milliseconds(600))
        // Back to the laptop: one resize into the drawer layout (the terminal takes the width again).
        let backSignals = Self.reports(host, "winsize").count
        window.setFrame(NSRect(origin: window.frame.origin, size: laptop), display: true)
        _ = await waitFor(seconds: 5) { model.terminalReviewLayout == .overlay }
        try await Task.sleep(for: .milliseconds(800))
        log("terminal: layout back to 1000 × 637 — \(model.terminalReviewLayout == .overlay ? "a drawer again" : "— LOST (\(model.terminalReviewLayout))"), chat view \(size(host)), SIGWINCH ×\(Self.reports(host, "winsize").count - backSignals)")
        // §34.11: split still chosen — the drawer is too narrow for two columns, so its diff is unified (the toggle off with
        // the reason) until the window is wide again.
        let drawerDiff = model.debugDiffHeaderFrame.width
        log("diff layout: split chosen at 1000 × 637 — review drawer \(Int(drawerDiff)) pt: "
            + (drawerDiff < DiffCodeMetrics.splitMinimumWidth ? "unified (too narrow for split)" : "split"))
        try write(try render(window), "diff-unified-1000x637-dark")
        UserDefaults.standard.removeObject(forKey: DiffPrefsKeys.diffLayout)
        entry.model.toggleDiffTick += 1   // closed again: the next review must open it by itself
        _ = await waitFor(seconds: 5) { !model.reviewPanelOpen }

        // 3. Reject it; the next prompt's context says so.
        if reviewed, let file = store.changedFiles.first(where: { $0.path == "notes.txt" }) {
            store.reject(file)
            let rejected = await waitFor(seconds: 20) { [store] in !store.changedFiles.contains { $0.path == "notes.txt" && $0.state == .pending } }
            log("terminal: reject notes.txt → \(rejected ? "rejected" : "still pending")")
            host.send(text: "add another note\r")
            let told = await waitFor(seconds: 30) {
                let text = host.screenText()
                return text.contains("context: [Review gate]") && text.contains("Rejected")
            }
            log("terminal: second prompt's context " + (told ? "names the rejected file" : "— LOST (\(Self.lastLines(host, 6)))"))
            _ = await waitFor(seconds: 30) { [store] in store.gatePhase == .reviewing }
            let reopened = await waitFor(seconds: 5) { model.reviewPanelOpen }
            try await Task.sleep(for: .milliseconds(600))
            log("terminal: layout next review — " + (reopened ? "the drawer the user closed opened again, chat view \(size(host))" : "— LOST (it stayed closed: \(size(host)))"))
        } else {
            log("terminal: reject step skipped — LOST (no review to reject)")
        }

        // 4. The shell panel: ⌃` shows it, the shell's folder is the project's.
        entry.model.shell.toggle()
        let shellUp = await waitFor(seconds: 10) { [model = entry.model] in
            model.shell.visible && model.shell.selected?.host.screenText().isEmpty == false
        }
        guard shellUp, let shell = entry.model.shell.selected?.host else {
            return log("terminal: shell panel — SILENT (visible \(entry.model.shell.visible), tabs \(entry.model.shell.tabs.count))")
        }
        // A quiet window lays the new panel out lazily: until it has its height the shell has one row, and what it prints
        // then scrolls away before the shot.
        _ = await waitFor(seconds: 5) { shell.view.frame.height > 100 }
        shell.send(text: "pwd\r")
        let pwdOK = await waitFor(seconds: 10) { shell.screenLines().contains { $0.trimmingCharacters(in: .whitespaces) == demo } }
        log("terminal: shell pwd " + (pwdOK ? "is the project folder" : "— LOST (\(Self.lastLines(shell, 4)))"))
        try await Task.sleep(for: .milliseconds(800))
        log("terminal: INFO shell view \(size(shell)), chat view \(size(host))")
        // The panel took the chat terminal's height: both PTYs have their views' size; so after the window resizes.
        await ptyFollows(host, "shell panel open")
        await sttyFollows(shell, "shell panel open")
        try write(try render(window), "shell-panel-dark")
        try await bottomPanelTabs(entry: entry, window: window)
        for (name, frame) in [("window 1280 × 800", NSSize(width: 1280, height: 800)), ("window back to 1000 × 637", laptop)] {
            let before = host.view.terminalDimensions
            window.setFrame(NSRect(origin: window.frame.origin, size: frame), display: true)
            _ = await waitFor(seconds: 5) { host.view.terminalDimensions.cols != before.cols && host.view.terminalDimensions.rows != before.rows }
            try await Task.sleep(for: .milliseconds(600))
            log("terminal: layout \(name) — chat view \(size(host)), shell view \(size(shell)), review \(model.terminalReviewLayout), file list \(Self.sidebarItem(window)?.isCollapsed == true ? "hidden" : "shown")")
            if frame.width == 1280 { try write(try render(window), "terminal-chat-1280-dark") }
            await ptyFollows(host, name)
            await sttyFollows(shell, name)
        }

        // 5. The input method in the shell's `cat` (cooked mode: what the kernel's line editing makes of it).
        shell.send(text: "exec cat\r")
        try await Task.sleep(for: .milliseconds(600))
        await imeChecks(shell.view)
        _ = await waitFor(seconds: 5) { shell.screenLines().filter { $0 == "가韓" }.count >= 1 }
        let ime = imeResults(shell)
        for (name, ok) in ime { log("terminal: ime \(name) " + (ok ? "ok" : "— LOST")) }
        if ime.contains(where: { !$0.1 }) { log("terminal: INFO shell rows: \(Self.lastLines(shell, 12))") }
        let v = shell.view
        let copyItem = NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        v.selectNone()
        log("terminal: copy enabled without a selection " + (v.validateUserInterfaceItem(copyItem) ? "ok" : "— LOST"))
        v.selectAll()
        log("terminal: selection text " + ((v.getSelection() ?? "").contains("한글") ? "has 한글" : "— LOST"))
        v.selectNone()

        // 6. ⌃` again: the panel has the keyboard in a focused window, else it is focused first. Best effort through the
        // app's own event path (never CGEvent): logged INFO when this window is not key (a quiet run).
        let shellModel = entry.model.shell
        let before = shellModel.visible
        if let key = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .control, timestamp: ProcessInfo.processInfo.systemUptime,
                                      windowNumber: window.windowNumber, context: nil, characters: "\0", charactersIgnoringModifiers: "`",
                                      isARepeat: false, keyCode: 50) {
            NSApp.sendEvent(key)
        }
        try await Task.sleep(for: .milliseconds(300))
        log("terminal: INFO ⌃` key event — panel visible \(before) → \(shellModel.visible), window key \(window.isKeyWindow)")
        // The toggle itself: shown → (focus →) hidden → shown again with its shell still there.
        if shellModel.visible { shellModel.toggle() }
        if shellModel.visible { shellModel.toggle() }
        let hidden = !shellModel.visible
        shellModel.toggle()
        let back = shellModel.visible && shellModel.tabs.count == 1 && shellModel.selected?.host.state.isRunning == true
        log("terminal: toggle " + (hidden && back ? "hides and shows the panel, its shell kept" : "— LOST (hidden \(hidden), back \(back))"))

        // 7. /exit ends the fake; Restart resumes the same conversation.
        host.send(text: "/exit\r")
        let exited = await waitFor(seconds: 10) { if case .exited = host.state { true } else { false } }
        log("terminal: /exit → " + (exited ? "exited (\(host.state))" : "— SILENT (\(host.state))"))
        try await Task.sleep(for: .milliseconds(600))
        try write(try render(window), "terminal-chat-exited-dark")
        await hub.restart(chatId: chatId)
        let resumed = await waitFor(seconds: 15) { hub.host(for: chatId)?.screenText().contains("resume=true") == true }
        let second = hub.host(for: chatId).flatMap { Self.banner($0) }
        let sameId = second.map { Self.sessionId($0) } == firstBanner.map { Self.sessionId($0) }
        log("terminal: restart → " + (resumed && sameId ? "resumed \(second ?? "")" : "— LOST (\(second ?? "no banner"))"))
        try await Task.sleep(for: .milliseconds(800))
        try write(try render(window), "terminal-chat-restarted-dark")

        // 8. Settings' "Restart now" (`restartSession()`) in a terminal chat: never the engine's restart_session (that
        // would retire the live terminal's token) — the PTY restarts, resumes the same conversation, and its hooks still
        // reach the review.
        let pidBefore = hub.host(for: chatId).flatMap { Self.pid($0) }
        store.restartSession()
        let restartedNow = await waitFor(seconds: 15) {
            guard let h = hub.host(for: chatId), let pid = Self.pid(h), pid != pidBefore else { return false }
            return h.screenText().contains("resume=true")
        }
        let third = hub.host(for: chatId).flatMap { Self.banner($0) }
        let sameAgain = third.map { Self.sessionId($0) } == firstBanner.map { Self.sessionId($0) }
        log("terminal: Restart now → " + (restartedNow && sameAgain ? "the terminal restarted, \(third ?? "")" : "— LOST (\(third ?? "no banner"), pid \(pidBefore.map(String.init) ?? "-") → \(hub.host(for: chatId).flatMap { Self.pid($0) }.map(String.init) ?? "-"))"))
        if restartedNow, let h = hub.host(for: chatId) {
            h.send(text: "after the restart\r")
            let answered = await waitFor(seconds: 30) { h.screenText().contains("done") || h.screenText().contains("blocked:") }
            let ok = answered && !h.screenText().contains("blocked:")
            log("terminal: a prompt after Restart now " + (ok ? "is reviewed" : "— LOST (\(Self.lastLines(h, 4)))"))
            _ = await waitFor(seconds: 30) { [store] in store.gatePhase == .reviewing }
        }

        // 8b. Stage 2 (§57.10–57.15) on the live terminal.
        if let h = hub.host(for: chatId), h.state.isRunning { await terminalStage2(chatId: chatId, host: h) }

        // 9. The window closes: every PTY ends and none starts again, whatever the engine reports meanwhile (claude's
        // SessionEnd hook, the exit report — here the exit report, as the fake sends no SessionEnd).
        await entry.model.shell.stopAll()
        await hub.stopAll()
        store.terminalExited(sessionId: chatId, exitCode: nil)
        try await Task.sleep(for: .seconds(3))
        let respawned = hub.host(for: chatId).map { "\($0.state)" } ?? (hub.spawning.isEmpty ? nil : "spawning")
        log("terminal: window close → " + (respawned == nil ? "no claude started again" : "— LOST (\(respawned!))"))
    }

    // MARK: README demo (`SHOTS_LAYOUT=demo`)

    /// The README demo GIF's frames (`demo-<nn>-<step>.png`, put together by scripts/make-gif.swift): the project's terminal
    /// chat on the fake claude's demo script at 1360 × 850 (the file list, the diff and the terminal side by side), dark.
    /// A prompt typed, Claude editing four files, the review beside the terminal, src/pricing.ts accepted, package.json (a
    /// version bump nobody asked for) rejected, Accept N & Continue, and Claude carrying on with README.md. Every step is
    /// the app's own path — the hooks, the engine's review, the store's accept / reject, the button's action.
    private func demoOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window else { throw TourError("no window") }
        let size = NSSize(width: 1360, height: 850)
        window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
        // On a Retina screen when there is one (the shots have the screen's scale), and away from the mouse pointer when the
        // screen has room: the window lets clicks through, but a diff row under the pointer still shows its hover buttons.
        let screen = NSScreen.screens.filter { $0.visibleFrame.width >= size.width && $0.visibleFrame.height >= size.height }
            .max { $0.backingScaleFactor < $1.backingScaleFactor } ?? window.screen ?? NSScreen.main
        if let v = screen?.visibleFrame {
            let corners = [NSPoint(x: v.minX, y: v.maxY - size.height), NSPoint(x: v.maxX - size.width, y: v.maxY - size.height),
                           NSPoint(x: v.minX, y: v.minY), NSPoint(x: v.maxX - size.width, y: v.minY)]
            if let origin = corners.first(where: { !NSRect(origin: $0, size: size).contains(NSEvent.mouseLocation) }) {
                window.setFrameOrigin(origin)
            }
        }
        AppSettings.setAppearance(.dark)
        UserDefaults.standard.removeObject(forKey: "terminalReviewSplit")
        let hub = entry.model.terminals
        let model = entry.model
        let korean = Locale.preferredLanguages.first?.hasPrefix("ko") == true
        var n = 0
        func shoot(_ step: String, settle: Double = 0.9) async throws {
            try await Task.sleep(for: .milliseconds(Int(settle * 1000)))
            n += 1
            try write(try renderWithTerminals(window), String(format: "demo-%02d-", n) + step)
        }
        // The project's first chat is a terminal chat (§57.7); a new one when it shows no terminal (the start screen).
        let first = store.currentSessionId
        var found = await waitFor(seconds: 15) { first.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }
            ? first.flatMap { hub.host(for: $0) } : nil
        if found == nil {
            log("demo: the first chat shows no terminal — a new chat")
            guard await store.newChat() else { throw TourError("New Chat refused") }
            try await wait("a new chat", timeout: 30) { $0.currentSessionId != first }
            try await wait("terminal chat is the live chat", timeout: 30) { $0.isTerminalChat && $0.shownChatIsTerminal }
            let id = store.currentSessionId
            _ = await waitFor(seconds: 15) { id.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }
            found = id.flatMap { hub.host(for: $0) }
        }
        guard let host = found, host.screenText().contains("scripted demo") else { throw TourError("the demo script's banner never showed") }
        // A quiet window is never visible, and SwiftTerm draws a hidden terminal's text from the last frame it rendered
        // while visible: this terminal renders on, so each shot has what it shows now.
        host.view.suspendsRenderingWhenNotVisible = false
        host.focus()

        // 1. The prompt typed into Claude Code, 2. Claude at work.
        let prompt = korean ? "할인 코드를 넣어 줘: SAVE10은 10% 할인, FREESHIP은 배송비 무료"
                            : "Add discount codes: SAVE10 takes 10% off, FREESHIP removes shipping"
        host.send(text: prompt)
        try await shoot("prompt")
        host.send(text: "\r")
        _ = await waitFor(seconds: 20) { host.screenText().contains("Update(src/cart.ts)") }
        try await shoot("working", settle: 0.3)

        // 3. The turn ends: the review opens beside the terminal with the four files, src/pricing.ts first.
        let reviewed = await waitFor(seconds: 40) { [store] in store.gatePhase == .reviewing && store.pendingFiles.count >= 4 }
        guard reviewed else { throw TourError("no review of four files (phase \(store.gatePhase), \(store.changedFiles.map(\.path)))") }
        _ = await waitFor(seconds: 5) { model.reviewPanelOpen }
        log("demo: review \(store.changedFiles.map { "\($0.path) +\($0.added) -\($0.deleted)" }.joined(separator: ", ")), layout \(model.terminalReviewLayout), file list \(Self.sidebarItem(window)?.isCollapsed == true ? "hidden" : "shown")")
        func show(_ path: String) async throws {
            store.selectFile(path: path)
            guard await waitFor(seconds: 10, { [store] in store.selectedPath == path && store.selectedDiff != nil }) else {
                throw TourError("no diff of \(path)")
            }
        }
        try await show("src/pricing.ts")
        try await shoot("review")

        // 4. Accept src/pricing.ts (the diff header's Accept): the selection moves on to the next file.
        guard let pricing = store.changedFiles.first(where: { $0.path == "src/pricing.ts" }) else { throw TourError("no src/pricing.ts") }
        ReviewUndo.accept(pricing, store: store, window: window)
        _ = await waitFor(seconds: 10) { [store] in store.changedFiles.first { $0.path == "src/pricing.ts" }?.state == .accepted }
        try await show("src/cart.ts")
        try await shoot("accepted")

        // 5. package.json: a version bump nobody asked for — 6. rejected, put back on disk.
        try await show("test/cart.test.ts")
        try await show("package.json")
        try await shoot("unasked")
        guard let bump = store.changedFiles.first(where: { $0.path == "package.json" }) else { throw TourError("no package.json") }
        ReviewUndo.reject(bump, store: store, window: window)
        let rejected = await waitFor(seconds: 20) { [store] in store.changedFiles.first { $0.path == "package.json" }?.state != .pending }
        log("demo: package.json " + (rejected ? "rejected" : "— LOST (still pending)"))
        try await show("src/cart.ts")
        try await shoot("rejected")

        // 7. Accept 2 & Continue (the button above the terminal): the rest accepted, "Continue." typed into Claude Code, whose
        // next prompt carries the review's summary — 8. Claude carries on.
        let blocker = AcceptAllAction.continueBlocker(store: store)
        log("demo: Accept \(store.pendingFiles.count) & Continue " + (blocker.map { "— LOST (off: \($0))" } ?? "on")
            + (store.acceptAllNeedsSheet ? " — INFO the summary sheet would open first" : ""))
        // What the button runs in a terminal chat once no sheet is needed (AcceptAllAction.continueNow), with its answer.
        let why = await store.terminalAcceptAndContinue()
        log("demo: Accept & Continue " + (why.map { "— LOST (\($0))" } ?? "accepted the rest and typed Continue."))
        let carried = await waitFor(seconds: 30) { host.screenText().contains("Update(README.md)") }
        log("demo: Claude carried on " + (carried ? "with README.md" : "— LOST (\(Self.lastLines(host, 6)))"))
        let next = await waitFor(seconds: 30) { [store] in store.gatePhase == .reviewing && store.changedFiles.contains { $0.path == "README.md" && $0.state == .pending } }
        if next { try await show("README.md") }
        try await shoot("continued", settle: 1.2)
        await hub.stopAll()
    }

    /// MARK: file-tree — `SHOTS_LAYOUT=tree` (§84.5): the folder tree column at REVIEWGATE_SCREENSHOT_SIZE (default 1000 × 637),
    /// dark — open with no review (a folder opened, a long name cut in the middle), a review's panel open (the column steps
    /// aside), a file of the project opened from the tree (the sidebar steps aside instead), the column closed (the sidebar
    /// back). tree-<nn>-<step>.png; `tree:` lines in tour.log (WRONG: someone did not step aside as §84.5 says).
    private func treeOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window, let root = store.projectURL else { throw TourError("no window") }
        let dims = (ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_SIZE"] ?? "1000x637").split(separator: "x").compactMap { Double($0) }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: dims.first ?? 1000, height: dims.count > 1 ? dims[1] : 637)), display: true)
        AppSettings.setAppearance(.dark)
        let tree = store.fileTree
        let model = entry.model
        var n = 0
        func shoot(_ step: String, settle: Double = 1.0) async throws {
            try await Task.sleep(for: .milliseconds(Int(settle * 1000)))
            n += 1
            try write(try renderWithTerminals(window), String(format: "tree-%02d-", n) + step)
            log("tree: \(step) — column \(NSStringFromRect(model.debugFileTreeFrame)), sidebar \(model.debugSidebarHidden ? "hidden" : "shown"), "
                + "window \(NSStringFromSize(window.frame.size))")
        }
        func check(_ what: String, _ ok: Bool) { log("tree: \(what) " + (ok ? "ok" : "— WRONG")) }

        // A long name in a folder of its own, untracked: git lists it (Go to File's files). Removed at the end — only in the
        // script's demo project (its marker), only the folder this tour made.
        let long = "src/components/checkout"
        let made = root.appendingPathComponent("src/components")
        let ours = FileManager.default.fileExists(atPath: root.appendingPathComponent(".git/reviewgate-screenshots-demo").path)
            && !FileManager.default.fileExists(atPath: made.path)
        defer { if ours { try? FileManager.default.removeItem(at: made) } }
        try FileManager.default.createDirectory(at: root.appendingPathComponent(long), withIntermediateDirectories: true)
        try "export const step = 1;\n".write(to: root.appendingPathComponent(long + "/CheckoutShippingAddressFormValidationRules.ts"),
                                             atomically: true, encoding: .utf8)
        guard await waitFor(seconds: 30, { [tree] in tree.model.rootListing != nil }) else { throw TourError("no folder tree (\(String(describing: tree.model.rootState)))") }
        try await Task.sleep(for: .milliseconds(5_500))   // the engine reads git again for a listing older than 5 s
        tree.refresh()
        tree.expand("src")
        guard await waitFor(seconds: 15, { [tree] in tree.model.listings["src"]?.entries.contains { $0.name == "components" } == true }) else {
            throw TourError("src has no components folder")
        }
        tree.expand("src/components")
        tree.expand(long)
        _ = await waitFor(seconds: 15) { [tree] in tree.model.listings[long] != nil }
        try await shoot("open-no-review")
        check("the column shows at about 220 pt", abs(model.debugFileTreeFrame.width - 220) < 2)
        check("the sidebar stays beside it", !model.debugSidebarHidden)
        // A width the user left in a wider window (400 pt): here the column shows narrower — the chat keeps its 400 pt.
        UserDefaults.standard.set(400.0, forKey: AppSettings.Key.fileTreeWidth)
        _ = await waitFor(seconds: 5) { model.debugFileTreeFrame.width > 222 || model.debugFileTreeFrame.width == 0 }
        try await Task.sleep(for: .milliseconds(300))
        let narrowed = model.debugFileTreeFrame.width
        log("tree: a 400 pt width at \(Int(window.frame.width)) pt shows \(Int(narrowed)) pt")
        check("a width too wide for the window shows narrower, not hidden", narrowed > 222 && narrowed < 400)
        UserDefaults.standard.set(FileTreeColumnFit.defaultWidth, forKey: AppSettings.Key.fileTreeWidth)
        _ = await waitFor(seconds: 5) { abs(model.debugFileTreeFrame.width - 220) < 2 }

        // §79.7: no automatic guide (as a review restored after a restart): the files without one are said in the drawer.
        UserDefaults.standard.set(false, forKey: AppSettings.Key.guideAuto)
        store.pushGuideSettings()

        // A review: the demo script edits four files in the terminal chat; its review panel opens and the column steps aside.
        let first = store.currentSessionId
        let hub = model.terminals
        if await !waitFor(seconds: 15, { first.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }) {
            guard await store.newChat() else { throw TourError("New Chat refused") }
            try await wait("terminal chat is the live chat", timeout: 30) { $0.isTerminalChat && $0.shownChatIsTerminal }
            _ = await waitFor(seconds: 15) { [store] in store.currentSessionId.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }
        }
        guard let host = store.currentSessionId.flatMap({ hub.host(for: $0) }) else { throw TourError("no terminal chat") }
        host.view.suspendsRenderingWhenNotVisible = false
        host.send(text: "Add discount codes\r")
        guard await waitFor(seconds: 60, { [store] in store.gatePhase == .reviewing && store.pendingFiles.count >= 4 }) else {
            throw TourError("no review of four files (phase \(store.gatePhase))")
        }
        _ = await waitFor(seconds: 10) { model.reviewPanelOpen }
        try await shoot("review", settle: 1.5)
        check("the column steps aside for the review panel", model.debugFileTreeFrame == .zero)
        _ = await waitFor(seconds: 10) { [store] in store.guide.unwritten.count >= 4 }
        check("the drawer says the files without a guide (\(store.guide.unwritten.count))", store.guide.unwritten.count >= 4)

        // §79.7: a review file opened read-only in the code browser offers its guide in the review's diff ("해설 없음 · 쓰기").
        if let reviewed = store.changedFiles.first?.path {
            store.openProjectFile(path: reviewed)
            _ = await waitFor(seconds: 10) { [store] in store.codeBrowser.file?.path == reviewed }
            try await shoot("review-file-in-browser", settle: 1.5)
            check("the browser offers the review file's guide", store.guide.unwritten.contains(reviewed))
            store.closeProjectFile()
            _ = await waitFor(seconds: 5) { [store] in store.codeBrowser.selection == nil }
        }

        // A file of the project from the tree (as its click does) — one the review did not change, so it opens read-only, not
        // in its diff: the column stays, the sidebar steps aside.
        tree.collapse("src/components")
        let picked = "README.md"
        tree.selection = picked
        store.goToFile(path: picked)
        _ = await waitFor(seconds: 10) { [store] in store.codeBrowser.file?.path == picked }
        try await shoot("from-tree", settle: 1.5)
        check("the column stays for a file opened from it", model.debugFileTreeFrame.width > 0)
        check("the sidebar steps aside instead", model.debugSidebarHidden)

        // Back to the review, the panel closed (⌘⇧D): column and sidebar side by side again; then ⌃⌘E closes the column.
        store.closeProjectFile()
        model.toggleDiffTick += 1
        _ = await waitFor(seconds: 10) { !model.reviewPanelOpen }
        try await Task.sleep(for: .milliseconds(800))
        check("the column is back once the panel closed", model.debugFileTreeFrame.width > 0)
        model.toggleFileTreeTick += 1
        try await shoot("closed", settle: 1.2)
        check("the column is closed", model.debugFileTreeFrame == .zero)
        check("the sidebar is shown", !model.debugSidebarHidden)
        model.toggleFileTreeTick += 1   // as the user had it
        try await Task.sleep(for: .milliseconds(500))

        // §65.9: Search Everywhere (⇧⇧) — 전체 on an empty field (Recent Files: README.md was opened above), then "Cart"
        // typed (classes, files, symbols), then the 클래스 tab. The sheet renders itself; Esc closes it.
        store.codeBrowser.showSearchEverywhere(.all)
        _ = await waitFor(seconds: 5) { window.attachedSheet != nil }
        if let sheet = window.attachedSheet {
            func shootSheet(_ step: String) async throws {
                try await Task.sleep(for: .milliseconds(1500))
                n += 1
                try write(try render(sheet), String(format: "tree-%02d-", n) + step)
                log("tree: \(step) — tab \(store.codeBrowser.quickOpenTab.rawValue), recent \(store.codeBrowser.recentPaths.count)")
            }
            try await shootSheet("search-everywhere-recent")
            check("Recent Files lists the file opened from the tree", store.codeBrowser.recentPaths.first == picked)
            sheet.firstResponder?.insertText("Cart")
            try await shootSheet("search-everywhere-all")
            store.codeBrowser.quickOpenTab = .classes
            try await shootSheet("search-everywhere-classes")
            store.codeBrowser.quickOpenShown = false
            _ = await waitFor(seconds: 3) { window.attachedSheet == nil }
        } else {
            check("Search Everywhere opens", false)
        }
        await hub.stopAll()
    }

    /// `SHOTS_LAYOUT=diagnostics` (§85): at REVIEWGATE_SCREENSHOT_SIZE (default 1000 × 637), dark — a type error typed into a
    /// TypeScript file (the language server's answer, or the tour's own when the build has no server), the problems list over
    /// the header, the project's ESLint offered, its question and its mark beside the language server's (§85.10), then a Java
    /// file with the compile check running, failed with the build's output, failed with problems (the folder tree's dot), and
    /// the consent sheet. The compile check and ESLint are the tour's own (`debugShowBuildCheck`, `debugShowLint`): the demo
    /// project has neither a Gradle build nor an ESLint config. diag-<nn>-<step>.png; `diagnostics:` lines in tour.log.
    private func diagnosticsOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window, let root = store.projectURL else { throw TourError("no window") }
        let dims = (ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_SIZE"] ?? "1000x637").split(separator: "x").compactMap { Double($0) }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: dims.first ?? 1000, height: dims.count > 1 ? dims[1] : 637)), display: true)
        AppSettings.setAppearance(.dark)
        let model = entry.model, tree = store.fileTree, diagnostics = store.diagnostics
        var n = 0
        func name(_ step: String) -> String {
            n += 1
            return String(format: "diag-%02d-", n) + step
        }
        func shoot(_ step: String, settle: Double = 1.0) async throws {
            try await Task.sleep(for: .milliseconds(Int(settle * 1000)))
            try write(try renderWithTerminals(window), name(step))
        }
        func check(_ what: String, _ ok: Bool, _ detail: @autoclosure () -> String = "") { log("diagnostics: \(what) " + (ok ? "ok" : "— WRONG \(detail())")) }
        func open(_ path: String, line: Int) async throws {
            store.goToFile(path: path, line: line)
            _ = await waitFor(seconds: 10) { [store] in store.codeBrowser.file?.path == path }
            if let why = await store.startEditing(path: path, line: line, fromReview: false) { throw TourError("no editor for \(path): \(why)") }
            guard await waitFor(seconds: 10, { [store, model] in store.fileEditor.file?.path == path && model.codeEditor != nil }) else {
                throw TourError("the editor did not open \(path)")
            }
        }

        // Java files of our own, removed at the end — only in the script's demo project (its marker), only the folder made here.
        let made = root.appendingPathComponent("src/main")
        let ours = FileManager.default.fileExists(atPath: root.appendingPathComponent(".git/reviewgate-screenshots-demo").path)
            && !FileManager.default.fileExists(atPath: made.path)
        guard ours else { throw TourError("not the script's demo project, or src/main exists") }
        defer { try? FileManager.default.removeItem(at: made) }
        let java = "src/main/java/acme/App.java", order = "src/main/java/acme/OrderService.java"
        try FileManager.default.createDirectory(at: root.appendingPathComponent("src/main/java/acme"), withIntermediateDirectories: true)
        try "package acme;\n\npublic class App {\n    public static void main(String[] args) {\n        int total = cart.total();\n        System.out.println(total);\n    }\n}\n"
            .write(to: root.appendingPathComponent(java), atomically: true, encoding: .utf8)
        try "package acme;\n\nclass OrderService {\n    String id() { return 42; }\n}\n".write(to: root.appendingPathComponent(order), atomically: true, encoding: .utf8)
        if model.debugFileTreeFrame.width == 0 { model.toggleFileTreeTick += 1 }
        guard await waitFor(seconds: 30, { [tree] in tree.model.rootListing != nil }) else { throw TourError("no folder tree") }

        // (a) A type error typed into a TypeScript file: the squiggle, the gutter's dot.
        let ts = "src/cart.ts"
        try await open(ts, line: 1)
        guard let controller = model.codeEditor?.controller else { throw TourError("no editor") }
        let view = controller.view
        view.setSelectedRange(NSRange(location: (view.string as NSString).length, length: 0))
        view.insertText("\nexport const shipping: number = \"free\";\n", replacementRange: NSRange(location: NSNotFound, length: 0))
        let errorLine = controller.lines.count - 1
        let real = await waitFor(seconds: 45) { diagnostics.marks(for: ts).errors > 0 }
        if !real {
            let error = Diagnostic(line: errorLine, column: 14, endLine: errorLine, endColumn: 22, severity: .error,
                                   message: "Type 'string' is not assignable to type 'number'.", code: "2322")
            let hint = Diagnostic(line: 1, column: 1, endLine: 1, endColumn: 7, severity: .info, message: "'x' is declared but its value is never read.", code: "6133")
            check("the tour's own answer applied", store.debugAnswerDiagnostics([error, hint]))
        }
        log("diagnostics: the language server \(real ? "answered" : "did not answer in 45 s — the tour's own answer") — "
            + "\(diagnostics.marks(for: ts).errors) errors, status \(String(describing: diagnostics.liveStatus(for: ts)))")
        controller.reveal(errorLine, focus: false)
        try await shoot("ts-squiggle", settle: 1.2)
        check("marks drawn on screen", !controller.shownMarks.isEmpty)

        // (b) The problems list open under the header's count (a popover: drawn on the window where it opens).
        let marks = diagnostics.marks(for: ts)
        let list = NSHostingView(rootView: ProblemsList(path: ts, marks: marks, others: [], done: {})
            .environment(store).environment(store.pr).environment(model))
        let panel = NSWindow(contentRect: NSRect(origin: .zero, size: list.fittingSize), styleMask: [.borderless], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.backgroundColor = .windowBackgroundColor
        panel.contentView = list
        ScreenshotTour.hideIfQuiet(panel)
        panel.setFrameTopLeftPoint(NSPoint(x: window.frame.maxX - list.fittingSize.width - 150, y: window.frame.maxY - 92))
        panel.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(900))
        try composite(name("problems-list"), panel, on: window)
        panel.orderOut(nil)

        // (b2) §85.10: the project's ESLint — offered in the header, its question, then its mark beside the language server's.
        let lintConfig = "eslint.config.mjs"
        store.debugShowLint(LintState(config: lintConfig, version: "9.9.0", ts: true))
        try await shoot("eslint-offer")
        check("the header offers ESLint", diagnostics.offersLint(for: ts))
        store.askLintConsent()
        guard await waitFor(seconds: 10, { window.attachedSheet != nil }), let lintSheet = window.attachedSheet else { throw TourError("no ESLint consent sheet") }
        try await Task.sleep(for: .milliseconds(1200))
        try composite(name("eslint-consent"), lintSheet, on: window)
        diagnostics.lintConsent = nil
        _ = await waitFor(seconds: 10) { window.attachedSheet == nil }
        store.debugShowLint(LintState(config: lintConfig, version: "9.9.0", allowed: true, ts: true))
        let quotes = Diagnostic(line: errorLine, column: 33, endLine: errorLine, endColumn: 39, severity: .warning,
                                message: "Strings must use singlequote.", code: "quotes", source: "eslint")
        check("ESLint's answer applied", store.debugAnswerDiagnostics([quotes], source: "eslint"))
        controller.reveal(errorLine, focus: false)
        try await shoot("eslint-mark", settle: 1.2)
        check("both sources marked", Set(diagnostics.marks(for: ts).diagnostics.map(\.source)) == ["ts", "eslint"],
              "\(diagnostics.marks(for: ts).diagnostics.map(\.origin))")
        let both = NSHostingView(rootView: ProblemsList(path: ts, marks: diagnostics.marks(for: ts), others: [], done: {})
            .environment(store).environment(store.pr).environment(model))
        panel.contentView = both
        panel.setContentSize(both.fittingSize)
        panel.setFrameTopLeftPoint(NSPoint(x: window.frame.maxX - both.fittingSize.width - 150, y: window.frame.maxY - 92))
        panel.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(900))
        try composite(name("eslint-problems-list"), panel, on: window)
        panel.orderOut(nil)
        store.debugShowLint(nil)
        check("ESLint's marks go with it", !diagnostics.marks(for: ts).diagnostics.contains { $0.source == "eslint" })

        // (c) A Java file, its project's compile check running…
        _ = await store.settleUnsavedEdit(.discard)
        let command = "./gradlew -q --offline --console=plain compileJava compileTestJava"
        let started = Self.isoAgo(4)
        store.debugShowBuildCheck(BuildCheckState(tool: "gradle", command: command, allowed: true, running: true),
                                  run: BuildCheckEvent(runId: 1, command: command, state: .running, startedAt: started))
        try await open(java, line: 5)
        try await shoot("build-running")
        check("the bar says it runs", diagnostics.isBuildRunning)

        // … failed without a problem read: the build's own words …
        let tail = """
            FAILURE: Build failed with an exception.

            * What went wrong:
            Could not resolve all files for configuration ':compileClasspath'.
            > Could not find com.example:acme-core:1.4.0.
              Required by:
                  project :
            > No cached version available for offline mode

            BUILD FAILED in 3s
            """
        store.debugShowBuildCheck(BuildCheckState(tool: "gradle", command: command, allowed: true),
                                  run: BuildCheckEvent(runId: 1, command: command, state: .failed, startedAt: started, finishedAt: Self.isoAgo(0),
                                                       exitCode: 1, tail: tail))
        diagnostics.showsBuildOutput = true
        try await shoot("build-failed-tail")

        // … failed with problems: the file's marks, the list with the other file, the folder tree's dot.
        let symbol = Diagnostic(line: 5, column: 21, severity: .error, message: "cannot find symbol\n  symbol:   variable cart\n  location: class App", source: "javac")
        let types = Diagnostic(line: 4, column: 26, severity: .error, message: "incompatible types: int cannot be converted to String", source: "javac")
        store.debugShowBuildCheck(BuildCheckState(tool: "gradle", command: command, allowed: true),
                                  run: BuildCheckEvent(runId: 2, command: command, state: .failed, startedAt: Self.isoAgo(9), finishedAt: Self.isoAgo(0),
                                                       exitCode: 1, files: [BuildCheckFile(path: java, diagnostics: [symbol]),
                                                                            BuildCheckFile(path: order, diagnostics: [types])], errors: 2))
        try await Task.sleep(for: .milliseconds(5_500))   // the engine reads git again for a listing older than 5 s
        tree.refresh()
        for folder in ["src", "src/main", "src/main/java", "src/main/java/acme"] {
            tree.expand(folder)
            _ = await waitFor(seconds: 10) { [tree] in tree.model.listings[folder] != nil }
        }
        tree.selection = java
        try await shoot("build-failed-marks", settle: 1.5)
        check("the folder tree is drawn", model.debugFileTreeFrame.width > 0, NSStringFromRect(model.debugFileTreeFrame))
        check("both files have the dot", diagnostics.buildErrorPaths == [java, order])
        let javaMarks = diagnostics.marks(for: java)
        let others = diagnostics.otherBuildFiles(than: java)
        let javaList = NSHostingView(rootView: ProblemsList(path: java, marks: javaMarks, others: others, done: {})
            .environment(store).environment(store.pr).environment(model))
        panel.contentView = javaList
        panel.setContentSize(javaList.fittingSize)
        panel.setFrameTopLeftPoint(NSPoint(x: window.frame.maxX - javaList.fittingSize.width - 150, y: window.frame.maxY - 92))
        panel.orderFrontRegardless()
        try await Task.sleep(for: .milliseconds(900))
        try composite(name("java-problems-list"), panel, on: window)
        panel.orderOut(nil)

        // (d) The consent the first check asks for.
        diagnostics.consent = command
        guard await waitFor(seconds: 10, { window.attachedSheet != nil }), let sheet = window.attachedSheet else { throw TourError("no consent sheet") }
        try await Task.sleep(for: .milliseconds(1200))
        try composite(name("consent"), sheet, on: window)
        diagnostics.consent = nil
        _ = await waitFor(seconds: 10) { window.attachedSheet == nil }

        // (e) §47's read-only view: the Java file's build marks and bar, then a TypeScript file's problems (the tour's own
        // answer to the view's request — the file on disk has none).
        _ = await store.settleUnsavedEdit(.discard)
        guard await waitFor(seconds: 10, { [store] in store.fileEditor.file == nil && store.codeBrowser.file?.path == java }) else {
            throw TourError("the read-only view did not show \(java)")
        }
        try await shoot("readonly-java", settle: 1.5)
        store.goToFile(path: ts, line: 1)
        guard await waitFor(seconds: 10, { [store] in store.codeBrowser.file?.path == ts }) else { throw TourError("no read-only view of \(ts)") }
        try await Task.sleep(for: .seconds(3))   // the server's own answer first
        let unused = Diagnostic(line: 2, column: 10, endLine: 2, endColumn: 21, severity: .warning,
                                message: "'shippingFor' is declared but its value is never read.", code: "6133")
        let wrong = Diagnostic(line: 8, column: 14, endLine: 8, endColumn: 20, severity: .error, message: "Cannot find name 'number'.", code: "2304")
        check("the view's answer applied", store.debugAnswerDiagnostics([unused, wrong]))
        try await shoot("readonly-ts", settle: 1.2)
        check("the view shows its marks", diagnostics.marks(for: ts).errors == 1)

        store.debugShowBuildCheck(nil)
        store.closeProjectFile()
    }

    /// `SHOTS_LAYOUT=editor` (§83): a file of the review edited in the app at REVIEWGATE_SCREENSHOT_SIZE (default 1000 × 637),
    /// dark — opened from its diff, typed in (한글 composed, saved while composing), saved, the file changed on disk by
    /// another program, the version on disk, reloaded and undone, the unsaved question on the way to another file, a file
    /// that cannot be edited, a file of the project saved by hand in the changed-files list, and 20 000 lines.
    /// editor-<nn>-<step>.png; `editor:` lines in tour.log.
    private func editorOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window, let root = store.projectURL else { throw TourError("no window") }
        let dims = (ProcessInfo.processInfo.environment["REVIEWGATE_SCREENSHOT_SIZE"] ?? "1000x637").split(separator: "x").compactMap { Double($0) }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: dims.first ?? 1000, height: dims.count > 1 ? dims[1] : 637)), display: true)
        AppSettings.setAppearance(.dark)
        let editor = store.fileEditor
        var n = 0
        func shoot(_ step: String, settle: Double = 0.9) async throws {
            try await Task.sleep(for: .milliseconds(Int(settle * 1000)))
            n += 1
            try write(try renderWithTerminals(window), String(format: "editor-%02d-", n) + step)
        }
        func check(_ what: String, _ ok: Bool, _ detail: @autoclosure () -> String = "") { log("editor: \(what) " + (ok ? "ok" : "— LOST \(detail())")) }
        func disk(_ path: String) -> String { (try? String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)) ?? "" }
        func put(_ text: String, _ path: String) throws { try text.write(to: root.appendingPathComponent(path), atomically: false, encoding: .utf8) }
        func typing() throws -> CodeTextView {
            guard let view = entry.model.codeEditor?.controller.view else { throw TourError("no editor") }
            return view
        }
        func show(_ path: String) async throws {
            store.selectFile(path: path)
            guard await waitFor(seconds: 10, { [store] in store.selectedPath == path && store.selectedDiff != nil }) else { throw TourError("no diff of \(path)") }
        }
        /// The end of an event, where AppKit ends an undo step: this run has no key events.
        func eventEnds() async throws {
            if let event = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
                NSApp.postEvent(event, atStart: false)
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        /// An alert's texts and buttons: their words are not in a captured alert.
        func words(_ alert: NSWindow) throws -> String {
            let texts = try views(NSTextField.self, in: alert, minSize: 1).map(\.stringValue), buttons = try views(NSButton.self, in: alert, minSize: 1).map(\.title)
            return (texts + buttons.map { "[\($0)]" }).filter { !$0.isEmpty && $0 != "[]" }.joined(separator: " ")
        }
        /// Answers the app-modal alert, as a click on its button does.
        func answerModal(_ code: NSApplication.ModalResponse) async throws {
            NSApp.stopModal(withCode: code)
            try await eventEnds()
        }

        // A review of four files, from the demo script in the terminal chat.
        let first = store.currentSessionId
        let hub = entry.model.terminals
        if await !waitFor(seconds: 15, { first.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }) {
            guard await store.newChat() else { throw TourError("New Chat refused") }
            try await wait("terminal chat is the live chat", timeout: 30) { $0.isTerminalChat && $0.shownChatIsTerminal }
            _ = await waitFor(seconds: 15) { [store] in store.currentSessionId.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }
        }
        guard let host = store.currentSessionId.flatMap({ hub.host(for: $0) }) else { throw TourError("no terminal chat") }
        host.view.suspendsRenderingWhenNotVisible = false
        host.send(text: "Add discount codes\r")
        guard await waitFor(seconds: 60, { [store] in store.gatePhase == .reviewing && store.pendingFiles.count >= 4 }) else {
            throw TourError("no review of four files (phase \(store.gatePhase))")
        }
        let path = "src/cart.ts"
        try await show(path)
        let file = { [store] in store.changedFiles.first { $0.path == path } }
        check("Edit on in the diff header", await waitFor(seconds: 10) { [store] in file().map { store.editability(of: $0) } == .editable })
        try await shoot("diff")

        // Opened as ⌘E does.
        let line = store.editTarget?.line ?? 0
        FileEditing.toggle(store: store)
        guard await waitFor(seconds: 10, { [entry] in entry.model.codeEditor != nil }) else { throw TourError("the editor did not open: \(store.lastError ?? "?")") }
        var view = try typing()
        try await shoot("open")
        check("caret on the first changed line (\(line))", entry.model.codeEditor?.controller.caretLine == line, "line \(entry.model.codeEditor?.controller.caretLine ?? 0)")
        check("the text view takes the keys", window.firstResponder === view, window.firstResponder.map { String(describing: type(of: $0)) } ?? "nothing")
        check("nothing unsaved at first", !editor.isUnsaved && store.unsavedEditQuestion == nil)

        // Typed as the keys do: the end of the line, Return, Tab, then 한글 as an input method sends it.
        view.moveToEndOfParagraph(nil)
        view.insertNewline(nil)
        view.insertText("// 할인 ", replacementRange: NSRange(location: NSNotFound, length: 0))
        view.setMarkedText("코", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        view.setMarkedText("코드", selectedRange: NSRange(location: 2, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        check("a composed syllable counts as unsaved", editor.isUnsaved && view.hasMarkedText())
        try await shoot("unsaved")
        let saved = await store.saveEditedFile()
        check("saved while composing", saved && disk(path).contains("// 할인 코드"), disk(path))
        try await shoot("saved", settle: 0.4)
        view.undoManager?.undo()
        check("⌘Z after a save", editor.isUnsaved && !view.string.contains("코드"))
        try await eventEnds()
        view.undoManager?.redo()
        try await eventEnds()

        // Another program writes the file; ⌘S is refused and nothing is written.
        view.insertText(" (mine)", replacementRange: NSRange(location: NSNotFound, length: 0))
        try await eventEnds()
        let theirs = disk(path).replacingOccurrences(of: "quantity must be", with: "the quantity must be")
        try put(theirs, path)
        let refused = await store.saveEditedFile()
        check("a save over a changed file is refused", !refused && disk(path) == theirs && view.string.contains("(mine)"))
        try await shoot("conflict")
        await store.showDiskVersion()
        check("the version on disk is shown", editor.showsDisk && editor.disk?.changedLines.isEmpty == false)
        try await shoot("conflict-disk")
        editor.showsDisk = false
        await store.reloadEditedFile()
        try await Task.sleep(for: .milliseconds(300))
        try await eventEnds()
        check("reloaded", view.string == theirs && editor.trouble == nil && !editor.isUnsaved)
        view.undoManager?.undo()
        check("⌘Z brings the dropped text back", view.string.contains("(mine)") && editor.isUnsaved, String(view.string.prefix(400)))
        try await eventEnds()
        // "Full stop with double space" as AppKit sends it for the second space: asked of the system setting, not of the text view.
        check("no text checking in the editor", view.enabledTextCheckingTypes == 0, "\(view.enabledTextCheckingTypes)")
        view.setSelectedRange(NSRange(location: (view.string as NSString).length, length: 0))
        view.insertText("ok ", replacementRange: NSRange(location: NSNotFound, length: 0))
        view.insertText(". ", replacementRange: NSRange(location: view.selectedRange().location - 1, length: 1))
        check("two spaces stay two spaces", view.string.hasSuffix("ok  ") && view.selectedRange().location == (view.string as NSString).length, String(view.string.suffix(6)))
        // Anything else put in a space's place is text: dictation, a text expander.
        for text in [".", ".foo"] {
            view.insertText(text, replacementRange: NSRange(location: view.selectedRange().location - 1, length: 1))
            check("\"\(text)\" in a space's place is kept", view.string.hasSuffix(text), String(view.string.suffix(6)))
            view.insertText(" ", replacementRange: NSRange(location: NSNotFound, length: 0))
        }
        try await eventEnds()
        // The find bar's Replace All changes the text through these.
        await store.reloadEditedFile()
        try await Task.sleep(for: .milliseconds(300))
        let found = (view.string as NSString).range(of: "quantity")
        let before = editor.isUnsaved
        if view.shouldChangeText(inRanges: [NSValue(range: found)], replacementStrings: ["amount"]) {
            view.textStorage?.replaceCharacters(in: found, with: "amount")
            view.didChangeText()
        }
        check("a Replace All counts as unsaved", !before && editor.isUnsaved && editor.text.contains("amount"))
        try await eventEnds()

        // One key per menu item (⌘E is free: no "Use Selection for Find" in this app's menus).
        func items(_ menu: NSMenu) -> [NSMenuItem] { menu.items.flatMap { [$0] + ($0.submenu.map(items) ?? []) } }
        let commandE = NSApp.mainMenu.map(items)?.filter { $0.keyEquivalent == "e" && $0.keyEquivalentModifierMask == .command }.map(\.title) ?? []
        check("⌘E is one menu item", commandE.count == 1)
        log("editor: ⌘E → \(commandE)")

        // Nothing unsaved and the file changes: said, the text stays until Reload.
        await store.reloadEditedFile()
        try put(theirs + "// from a script\n", path)
        await store.lookAtEditedFile()
        try await Task.sleep(for: .milliseconds(300))
        check("a change under saved text is only said", editor.trouble != nil && !editor.isUnsaved && view.string == theirs)
        try await shoot("notice")
        try put(theirs, path)
        await store.lookAtEditedFile()
        view.insertText(" (mine)", replacementRange: NSRange(location: NSNotFound, length: 0))

        // The save notice goes away by itself when the save is done: as a sheet, and app-modal (quitting).
        guard let edited = editor.file else { throw TourError("the editor closed") }
        for (name, parent) in [("sheet", window), ("app-modal", nil)] as [(String, NSWindow?)] {
            let notice = Task { await UnsavedEditAlert.waitForSave(.waiting(edited), in: parent) }
            let up = await waitFor(seconds: 5) { parent == nil ? NSApp.modalWindow != nil : window.attachedSheet != nil }
            if let alert = window.attachedSheet ?? NSApp.modalWindow { log("editor: \(name): \(try words(alert))") }
            notice.cancel()
            let answer = await notice.value
            check("the saving notice (\(name)) comes and goes", up && answer == nil && NSApp.modalWindow == nil)
            _ = await waitFor(seconds: 5) { window.attachedSheet == nil }
        }
        check("⌘E acts in the editor, not in the terminal", FileEditing.keyActs(in: window) && {
            window.makeFirstResponder(host.view)
            defer { window.makeFirstResponder(view) }
            return !FileEditing.keyActs(in: window)
        }())
        // Quitting asks, app-modal; Cancel keeps the app and the text.
        RunLoop.main.perform { MainActor.assumeIsolated { NSApp.terminate(nil) } }
        let asked = await waitFor(seconds: 5) { NSApp.modalWindow != nil }
        if let alert = NSApp.modalWindow { log("editor: quitting: \(try words(alert))") }
        try await answerModal(.alertSecondButtonReturn)
        try await Task.sleep(for: .milliseconds(500))
        check("quitting asks about the text and Cancel keeps it", asked && NSApp.modalWindow == nil && editor.isUnsaved && view.string.contains("(mine)") && store.projectInfo != nil)

        // Another file picked with unsaved text: the question, stay, then leave without saving.
        for (step, code) in [("question", NSApplication.ModalResponse.alertSecondButtonReturn), ("question-discard", .alertThirdButtonReturn)] {
            store.selectFile(path: "src/pricing.ts")
            guard await waitFor(seconds: 5, { window.attachedSheet != nil }), let sheet = window.attachedSheet else { throw TourError("no unsaved question") }
            try await Task.sleep(for: .milliseconds(600))
            if step == "question" { log("editor: question: \(try words(sheet))"); n += 1; try composite(String(format: "editor-%02d-question", n), sheet, on: window) }
            window.endSheet(sheet, returnCode: code)
            _ = await waitFor(seconds: 5) { window.attachedSheet == nil }
            try await Task.sleep(for: .milliseconds(400))
            if step == "question" { check("Cancel keeps the text", editor.isOpen && store.selectedPath == path && view.string.contains("(mine)")) }
        }
        check("Discard goes on to the other file", !editor.isOpen && store.selectedPath == "src/pricing.ts" && disk(path) == theirs)

        // Done: back on the diff.
        try await show(path)
        await store.refresh(scope: [.review])
        FileEditing.toggle(store: store)
        _ = await waitFor(seconds: 10) { [entry] in entry.model.codeEditor != nil }
        // The PRs tab over a file with nothing unsaved: it waits there, its undo steps with it.
        view = try typing()
        view.moveToEndOfParagraph(nil)
        view.insertText(" // kept", replacementRange: NSRange(location: NSNotFound, length: 0))
        try await eventEnds()
        await store.saveEditedFile()
        entry.model.tab = .prs
        try await Task.sleep(for: .milliseconds(600))
        check("the PRs tab leaves a saved file open", entry.model.tab == .prs && editor.isOpen)
        entry.model.tab = .changes
        try await Task.sleep(for: .milliseconds(600))
        view.undoManager?.undo()
        check("⌘Z after the PRs tab", entry.model.codeEditor?.controller.view === view && view.window != nil && editor.isUnsaved && !view.string.contains("// kept"))
        entry.model.tab = .prs
        let held = await waitFor(seconds: 5) { window.attachedSheet != nil }
        check("the PRs tab asks about unsaved text", held && entry.model.tab == .changes)
        if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .alertSecondButtonReturn) }
        _ = await waitFor(seconds: 5) { window.attachedSheet == nil }
        try await eventEnds()
        await store.saveEditedFile()
        FileEditing.toggle(store: store)
        check("Done", await waitFor(seconds: 5) { !editor.isOpen })
        try await shoot("done")

        // A file that cannot be written: Edit off with its reason.
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: root.appendingPathComponent("test/cart.test.ts").path)
        try await show("test/cart.test.ts")   // not shown before: what Edit can do is asked once per content
        let locked = store.changedFiles.first { $0.path == "test/cart.test.ts" }
        _ = await waitFor(seconds: 5) { [store] in locked.map { store.editability(of: $0).reason != nil } == true }
        log("editor: test/cart.test.ts: " + (locked.flatMap { store.editability(of: $0).reason } ?? "— LOST (editable)"))
        try await shoot("not-editable")

        // A file of the project no one changed, saved by hand: "Edited by you" in the list.
        store.openProjectFile(path: "src/format.ts", line: 4)
        _ = await waitFor(seconds: 5) { [store] in store.codeBrowser.file != nil }
        try await shoot("project-file")
        FileEditing.toggle(store: store)
        _ = await waitFor(seconds: 10) { [entry] in entry.model.codeEditor != nil }
        view = try typing()
        view.moveToEndOfParagraph(nil)
        view.insertText(" // cents", replacementRange: NSRange(location: NSNotFound, length: 0))
        await store.saveEditedFile()
        await store.finishEditing()
        check("a file saved by hand is in the review as the user's",
              await waitFor(seconds: 10) { [store] in store.changedFiles.first { $0.path == "src/format.ts" }?.savedInApp == true })
        try await show("src/format.ts")
        try await shoot("edited-by-you")

        // 20 000 lines: opened at the end, typed in, scrolled.
        try put((1..<20_000).map { "export const value\($0) = \"line \($0)\"; // \($0)" }.joined(separator: "\n") + "\n", "src/long.ts")
        store.openProjectFile(path: "src/long.ts", line: 15_000)
        let clock = ContinuousClock()
        let shown = clock.now
        _ = await waitFor(seconds: 10) { [store] in store.codeBrowser.file?.path == "src/long.ts" }
        // The read-only view draws all its rows again when its colours arrive: not the editor's time.
        var quiet = 0
        while quiet < 30, clock.now - shown < .seconds(60) {
            let nap = try await clock.measure { try await Task.sleep(for: .milliseconds(100)) }
            quiet = nap < .milliseconds(200) ? quiet + 1 : 0
        }
        log("editor: 20 000 lines: the file view was still after \(clock.now - shown - .seconds(3))")
        let opened = clock.now
        if let why = await store.startEditing(path: "src/long.ts", line: 15_000, fromReview: false) { throw TourError(why) }
        let readTime = clock.now - opened
        _ = await waitFor(seconds: 10) { [entry] in entry.model.codeEditor != nil }
        let long = try typing()
        let openTime = clock.now - opened
        long.moveToEndOfParagraph(nil)
        var slowest = Duration.zero
        for letter in "const typed = 'fluid';" {
            let time = clock.measure {
                long.insertText(String(letter), replacementRange: NSRange(location: NSNotFound, length: 0))
                long.displayIfNeeded()
            }
            slowest = max(slowest, time)
            try await Task.sleep(for: .milliseconds(30))
        }
        let middle = entry.model.codeEditor.map { e in e.controller.lineRect(at: e.controller.lines.start(ofLine: 15_000)).map { $0.midY - long.visibleRect.midY } ?? 1e9 } ?? 1e9
        check("line 15 000 in the middle", abs(middle) < 60, "\(Int(middle)) pt off")
        log("editor: 20 000 lines: read \(readTime), open \(openTime), slowest key \(slowest)")
        check("a key in 20 000 lines under 50 ms", slowest < .milliseconds(50))
        let coloured = clock.now
        let colours = await waitFor(seconds: 30) { long.layoutManager?.temporaryAttributes(atCharacterIndex: long.selectedRange().location - 30, effectiveRange: nil).isEmpty == false }
        log("editor: 20 000 lines coloured " + (colours ? "after \(clock.now - coloured)" : "— LOST"))
        try await shoot("long")
        await store.saveEditedFile()
        // What a save makes the window do while the user types on.
        var freeze = Duration.zero
        for _ in 0..<80 { freeze = max(freeze, try await clock.measure { try await Task.sleep(for: .milliseconds(50)) }) }
        check("a save in 20 000 lines holds nothing up", freeze < .milliseconds(400), "\(freeze)")
        await store.finishEditing()

        // The engine is gone with unsaved text: the empty window copies it, "Reopen" asks nothing and the editor goes on.
        try await show(path)
        FileEditing.toggle(store: store)
        guard await waitFor(seconds: 10, { [entry, editor] in entry.model.codeEditor != nil && editor.file?.path == path }) else { throw TourError("the editor did not open again") }
        view = try typing()
        view.insertText("// not saved yet\n", replacementRange: NSRange(location: 0, length: 0))
        try await eventEnds()
        let mine = view.string
        var questions = 0
        let confirm = store.confirmUnsavedEdit
        store.confirmUnsavedEdit = { _ in questions += 1; return .cancel }
        guard let engine = store.enginePID else { throw TourError("no engine") }
        kill(engine, SIGKILL)
        check("the empty window keeps the unsaved text", await waitFor(seconds: 10) { [store] in store.unsavedTextWithoutProject?.path == path })
        try await shoot("engine-gone")
        let split = try views(NSSplitView.self, in: window, minSize: 100).map(\.frame.height).max() ?? 0
        check("the empty window's banners are inside the window", split > 0 && split <= window.frame.height, "\(split) of \(window.frame.height)")
        await store.reopenAfterEngineFailure()
        check("reopening asks nothing and the text is there", await waitFor(seconds: 20) { [store, entry] in store.projectURL != nil && entry.model.codeEditor != nil }
              && questions == 0 && editor.text == mine && editor.isUnsaved)
        try await shoot("reopened")
        let kept = await store.saveEditedFile()
        check("saved after the engine came back", kept && disk(path) == mine, store.lastError ?? "")
        store.confirmUnsavedEdit = confirm
        await store.finishEditing()
        await hub.stopAll()
    }

    /// `SHOTS_LAYOUT=flows` (the flow sweep, docs/M11-WINDOWS.md "Flow mode" is its Windows counterpart): the demo script's
    /// fake Claude in a terminal chat, walked with real state at REVIEWGATE_SCREENSHOT_SIZE (default 1000 × 637), dark —
    /// a first turn, its review, one accepted and one rejected; a second prompt over the half-reviewed first; everything
    /// accepted, the commit sheet, a commit pushed to the local bare remote; a teammate's commit and a hand edit, the
    /// fetch, the refused pull, a push the remote rejects, the pull over a diverged branch; a new chat and back.
    /// flows-<nn>-<step>.png; `flows:` lines in tour.log (what each refusal said).
    private func flowsOnly() async throws {
        try await wait("project open", timeout: 180) { $0.projectURL != nil && !$0.isStarting }
        guard let window = entry.window, let root = store.projectURL else { throw TourError("no window") }
        let env = ProcessInfo.processInfo.environment
        let dims = (env["REVIEWGATE_SCREENSHOT_SIZE"] ?? "1000x637").split(separator: "x").compactMap { Double($0) }
        let size = NSSize(width: dims.first ?? 1000, height: dims.count > 1 ? dims[1] : 637)
        window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
        AppSettings.setAppearance(.dark)
        let hub = entry.model.terminals
        let korean = Locale.preferredLanguages.first?.hasPrefix("ko") == true
        var n = 0
        func shoot(_ step: String, settle: Double = 0.9) async throws {
            try await Task.sleep(for: .milliseconds(Int(settle * 1000)))
            n += 1
            // renderWithTerminals paints each terminal's visible rect on top — beside the open drawer since sweep 2 m.1 (it
            // lay under the drawer before, and the plain render left the terminal light — a capture artefact).
            let drawer = entry.model.reviewPanelOpen
            log("flows: \(step) — review drawer \(drawer ? "open" : "closed"), layout \(entry.model.terminalReviewLayout)")
            try write(try renderWithTerminals(window), String(format: "flows-%02d-", n) + step)
        }
        func show(_ path: String) async throws {
            store.selectFile(path: path)
            guard await waitFor(seconds: 10, { [store] in store.selectedPath == path && store.selectedDiff != nil }) else {
                throw TourError("no diff of \(path)")
            }
        }
        func git(_ dir: URL, _ args: String...) throws {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = ["-C", dir.path] + args
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else { throw TourError("git \(args.joined(separator: " ")) failed in \(dir.lastPathComponent)") }
        }
        func notice() -> String { store.gitSyncNotice.map { "\($0.kind): \($0.text)" } ?? "none" }

        let first = store.currentSessionId
        var found = await waitFor(seconds: 15) { first.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }
            ? first.flatMap { hub.host(for: $0) } : nil
        if found == nil {
            guard await store.newChat() else { throw TourError("New Chat refused") }
            try await wait("terminal chat is the live chat", timeout: 30) { $0.isTerminalChat && $0.shownChatIsTerminal }
            let id = store.currentSessionId
            _ = await waitFor(seconds: 15) { id.flatMap { hub.host(for: $0) }?.screenText().contains("scripted demo") == true }
            found = id.flatMap { hub.host(for: $0) }
        }
        guard let host = found else { throw TourError("the demo script's banner never showed") }
        host.view.suspendsRenderingWhenNotVisible = false
        host.focus()

        // (a) The first turn: prompt, Claude at work, the review, one accepted, one rejected.
        host.send(text: korean ? "할인 코드를 넣어 줘: SAVE10은 10% 할인, FREESHIP은 배송비 무료"
                               : "Add discount codes: SAVE10 takes 10% off, FREESHIP removes shipping")
        try await shoot("prompt")
        host.send(text: "\r")
        _ = await waitFor(seconds: 20) { host.screenText().contains("Update(src/cart.ts)") }
        try await shoot("working", settle: 0.3)
        guard await waitFor(seconds: 40, { [store] in store.gatePhase == .reviewing && store.pendingFiles.count >= 4 }) else {
            throw TourError("no review of four files (phase \(store.gatePhase))")
        }
        try await show("src/pricing.ts")
        try await shoot("review")
        if let pricing = store.changedFiles.first(where: { $0.path == "src/pricing.ts" }) { ReviewUndo.accept(pricing, store: store, window: window) }
        _ = await waitFor(seconds: 10) { [store] in store.changedFiles.first { $0.path == "src/pricing.ts" }?.state == .accepted }
        try await shoot("accepted")
        if let bump = store.changedFiles.first(where: { $0.path == "package.json" }) { ReviewUndo.reject(bump, store: store, window: window) }
        _ = await waitFor(seconds: 20) { [store] in store.changedFiles.first { $0.path == "package.json" }?.state != .pending }
        try await shoot("rejected")

        // (b) A second prompt while src/cart.ts and the test still wait.
        host.send(text: korean ? "README에 할인 코드를 적어 줘\r" : "Document the codes in the README\r")
        let second = await waitFor(seconds: 40) { [store] in store.gatePhase == .reviewing && store.changedFiles.contains { $0.path == "README.md" && $0.state == .pending } }
        log("flows: second turn " + (second ? "reviewed: \(store.changedFiles.map { "\($0.path)=\($0.state)" }.joined(separator: ", "))" : "— LOST"))
        if second { try await show("README.md") }
        try await shoot("second-turn")

        // Everything accepted; the commit sheet; commit and push to the local remote.
        store.acceptAll()
        _ = await waitFor(seconds: 20) { [store] in store.pendingFiles.isEmpty }
        try await shoot("all-accepted")
        // Sweep 2 m.4: Commit… in the review panel's file list (the sidebar's is stepped aside with the list) opens the sheet.
        entry.model.showCommit = true
        let commitSheetUp = await waitFor(seconds: 5) { window.attachedSheet != nil }
        log("flows: Commit… beside the drawer (off: \(store.commitSheetBlocker ?? "no")) → "
            + (commitSheetUp ? "the commit sheet opened" : "— LOST (no sheet while the file list is stepped aside)"))
        entry.model.showCommit = false
        _ = await waitFor(seconds: 5) { window.attachedSheet == nil }
        try await sheetShot(String(format: "flows-%02d-commit-sheet", n + 1), on: window, CommitSheet())
        n += 1
        let committed = await store.commitAccepted(message: korean ? "할인 코드 추가" : "Add discount codes", push: true)
        log("flows: commit " + (committed.map { "\($0.shortSha) pushed=\($0.pushed)" } ?? "— LOST (\(store.lastError ?? "?"))"))
        try await shoot("committed-pushed", settle: 1.2)

        // (d) A teammate's commit to the same README, a hand edit of it here, then fetch, pull, commit + push, pull again.
        if let mate = env["REVIEWGATE_SCREENSHOT_TEAMMATE"].map({ URL(fileURLWithPath: $0) }) {
            try git(mate, "pull", "-q", "--ff-only")
            let theirs = mate.appendingPathComponent("README.md")
            try (String(contentsOf: theirs, encoding: .utf8) + "\nShipping is free from $50.\n").write(to: theirs, atomically: true, encoding: .utf8)
            try git(mate, "commit", "-qam", "Note free shipping")
            try git(mate, "push", "-q")
            let mine = root.appendingPathComponent("README.md")
            try (String(contentsOf: mine, encoding: .utf8) + "\nSee CHANGELOG.md for releases.\n").write(to: mine, atomically: true, encoding: .utf8)
            await store.fetch()
            log("flows: fetch → \(notice()); pull off: \(store.pullDisabledReason ?? "no")")
            try await shoot("fetched")
            await store.pull()
            log("flows: pull → \(notice())")
            try await shoot("pull-refused")
            let pushed = await store.commitAccepted(message: "Docs", paths: [], push: true, extraPaths: ["README.md"])
            log("flows: commit + push → \(pushed.map { "\($0.shortSha) pushed=\($0.pushed) error=\($0.pushError ?? "none")" } ?? "— none (\(store.lastError ?? "?"))")")
            try await shoot("push-rejected", settle: 1.2)
            // Sweep 2 d.1 / d.3 / a.9: the banner's way out and the menu's Push, as the window shows them.
            log("flows: banner offers pull=\(store.lastCommit.map { GitSyncRules.commitNeedsPull($0, current: store.currentBranch) } ?? false); sync notice after the commit: \(notice()); push item shown=\(store.pushItemShown) off=\(store.pushDisabledReason ?? "no")")
            await store.pull()
            log("flows: pull when diverged → \(notice()); rebase off: \(store.rebaseDisabledReason ?? "no")")
            try await shoot("pull-diverged")
            await store.pull(rebase: true)
            log("flows: rebase → \(notice())")
            try await shoot("rebase-result")
            await store.pull(merge: true)   // sweep 2 d.2: the other way out — the same conflict, said with its files
            log("flows: merge → \(notice()); terminal offered: \(store.gitSyncNotice?.offersTerminal == true)")
            try await shoot("merge-result")
        } else {
            log("flows: no REVIEWGATE_SCREENSHOT_TEAMMATE — the refused pull / push not walked")
        }

        // (e) A new chat while the first one's review is done, and back to it.
        let firstChat = store.currentSessionId
        if await store.newChat() {
            _ = await waitFor(seconds: 20) { [store] in store.currentSessionId != firstChat }
            try await shoot("new-chat", settle: 1.5)
            if let id = firstChat, await store.openChat(id: id) {
                _ = await waitFor(seconds: 20) { [store] in store.currentSessionId == id }
                try await shoot("back-to-first-chat", settle: 1.5)
            } else {
                log("flows: reopening the first chat — LOST")
            }
        } else {
            log("flows: New Chat refused — LOST")
        }
        await hub.stopAll()
    }

    /// `render`, with each terminal painted on its own background: SwiftTerm paints that with its layer's colour, which
    /// `cacheDisplay` leaves out (the terminal came out white, its light text faint on it). Only for a terminal nothing lies
    /// over — the review beside it, or the drawer the terminal moves right of (sweep 2 m.1).
    private func renderWithTerminals(_ window: NSWindow) throws -> NSBitmapImageRep {
        let rep = try render(window)
        guard let frame = window.contentView?.superview, let context = NSGraphicsContext(bitmapImageRep: rep) else { return rep }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        defer { NSGraphicsContext.restoreGraphicsState() }
        for terminal in try views(ReviewTerminalView.self, in: window, minSize: 40) {
            let visible = terminal.visibleRect
            guard !visible.isEmpty, let own = terminal.bitmapImageRepForCachingDisplay(in: visible) else { continue }
            terminal.cacheDisplay(in: visible, to: own)
            var rect = terminal.convert(visible, to: frame)
            if frame.isFlipped { rect.origin.y = frame.bounds.height - rect.maxY }
            terminal.nativeBackgroundColor.setFill()
            rect.fill()
            own.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        return rep
    }

    // MARK: terminal-stage2 (§57.10–57.15)

    /// Stage 2 on the live terminal chat (in a review with notes.txt pending): the status line's cost in the strip, a wait
    /// cleared by a WebFetch PostToolUse, a permission card answered from the app, Request changes reaching the next
    /// prompt's context, and a switch away and back keeping the same PTY (a write from the background denied meanwhile).
    /// The fake's lines: `status`, `wait`, `webfetch`, `perm`, `bgwrite` (scripts/screenshots.sh).
    private func terminalStage2(chatId: String, host: TerminalHost) async {
        let hub = entry.model.terminals
        let window = entry.window

        // 3. §57.13: the statusLine tee — the fake runs the settings' command (the tour's own `printf TOUR`, from its own
        // CLAUDE_CONFIG_DIR); its output passes through the tee and the strip shows the cost.
        host.send(text: "status\r")
        let ran = await waitFor(seconds: 15) { host.screenText().contains(#"status: ran the tee (exit 0), printed "TOUR""#) }
        let costCame = await waitFor(seconds: 10) { [store] in store.terminalInfo?.status?.costUsd == 0.0123 }
        let status = store.terminalInfo?.status
        let shown = status?.costUsd.map { HUDStrip.usd($0) }
        log("terminal: status line → " + (ran && costCame && shown == "$0.01"
            ? "the strip's cost shows \(shown ?? "?"), context \(status?.contextPercent.map { "\($0)%" } ?? "-"), model \(status?.modelName ?? "-")"
            : "— SILENT (\(Self.lastLines(host, 2)); status \(String(describing: status)))"))

        // 6. §57.16: a permission wait (a WebFetch dialog) clears with the tool's PostToolUse.
        host.send(text: "wait\r")
        let waiting = await waitFor(seconds: 10) { [store] in store.terminalWaiting != nil }
        host.send(text: "webfetch\r")
        let cleared = await waitFor(seconds: 10) { [store] in store.terminalWaiting == nil }
        log("terminal: WebFetch wait → " + (waiting && cleared ? "shown, then cleared by its PostToolUse" : "— LOST (shown \(waiting), cleared \(cleared))"))

        // 4. §57.15: a permission dialog shows as a card; Allow from the app reaches the fake.
        host.send(text: "perm\r")
        let carded = await waitFor(seconds: 10) { [store] in !store.terminalPermissions.isEmpty }
        if carded, let permission = store.terminalPermissions.first {
            try? await Task.sleep(for: .milliseconds(500))
            if let window { try? write(try render(window), "terminal-chat-permission-dark") }
            store.terminalPermissionResponse(requestId: permission.requestId, allow: true)
            let allowed = await waitFor(seconds: 10) { host.screenText().contains("perm: allow") }
            let gone = await waitFor(seconds: 5) { [store] in store.terminalPermissions.isEmpty }
            log("terminal: permission card → " + (allowed && gone ? "\"\(permission.summary)\" allowed from the app, the fake got allow"
                                                                   : "— LOST (\(Self.lastLines(host, 2)), cards \(store.terminalPermissions.count))"))
        } else {
            log("terminal: permission card — SILENT (\(Self.lastLines(host, 2)))")
        }

        // 5. §57.14: a note and Request changes in the review — staged for the next prompt, then in its context.
        if let file = store.changedFiles.first(where: { $0.state == .pending }) {
            store.addNote(path: file.path, line: 1, side: .new, excerpt: "", body: "Use a bullet list here")
            let noted = await waitFor(seconds: 10) { [store] in !store.unsentNotes.isEmpty && store.canRequestChanges }
            store.requestChanges(extraMessage: nil)
            let queued = await waitFor(seconds: 10) { [store] in store.terminalInfo?.requestQueued?.via == .nextPrompt }
            if let window { try? write(try render(window), "terminal-chat-request-dark") }
            host.send(text: "go on\r")
            let told = await waitFor(seconds: 30) {
                let text = host.screenText()
                return text.contains("Requested changes") && text.contains("Use a bullet list here")
            }
            log("terminal: request changes → " + (noted && queued && told ? "queued for the next prompt, then in its context"
                                                                         : "— LOST (noted \(noted), queued \(queued), \(Self.lastLines(host, 3)))"))
            _ = await waitFor(seconds: 30) { [store] in store.gatePhase == .reviewing || store.gatePhase == .idle }
        } else {
            log("terminal: request changes — LOST (no pending file to note)")
        }

        // 2 + 1. §57.10: a switch to a new chat keeps this terminal running in the background; its write is denied there;
        // text typed and not sent survives the switch back, with the same pid and no new spec.
        guard let pid = Self.pid(host) else { return log("terminal: background — SILENT (the terminal is not running)") }
        let spawnsBefore = host.screenText().components(separatedBy: "fake-claude session=").count
        guard await store.newChat() else { return log("terminal: background — SILENT (New Chat refused)") }
        let away = await waitFor(seconds: 30) { [store] in store.currentSessionId != chatId && store.isTerminalChat }
        let kept = await waitFor(seconds: 10) { [store] in store.backgroundTerminal(chatId: chatId)?.running == true }
        try? await Task.sleep(for: .milliseconds(500))
        let alive = hub.host(for: chatId) === host && Self.pid(host) == pid
        log("terminal: switch away → " + (away && kept && alive ? "background kept (pid \(pid))"
                                                                : "— LOST (away \(away), engine kept \(kept), host kept \(alive), \(host.state))"))
        host.send(text: "bgwrite\r")
        let denied = await waitFor(seconds: 10) { host.screenText().contains("bgwrite: deny") }
        let line = host.screenLines().last { $0.contains("bgwrite:") }?.trimmingCharacters(in: .whitespaces) ?? ""
        log("terminal: background write → " + (denied && host.screenText().contains("reviewing another chat") ? "denied — \(line.prefix(120))" : "— LOST (\(line))"))
        let second = store.currentSessionId
        _ = await waitFor(seconds: 15) { second.flatMap { hub.host(for: $0) }?.screenText().contains("fake-claude session=") == true }
        _ = await waitFor(seconds: 10) { [store] in store.terminalInfo?.running == true }
        host.send(text: "partial")
        try? await Task.sleep(for: .milliseconds(300))
        guard await store.openChat(id: chatId) else { return log("terminal: switch back — LOST (refused)") }
        let back = await waitFor(seconds: 15) { [store] in store.currentSessionId == chatId && store.terminalInfo?.running == true }
        try? await Task.sleep(for: .milliseconds(500))
        let samePid = hub.host(for: chatId) === host && Self.pid(host) == pid
        let noSpawn = host.screenText().components(separatedBy: "fake-claude session=").count == spawnsBefore && !host.disconnected
        let partial = host.screenText().contains("partial")
        let secondKept = second.map { store.backgroundTerminal(chatId: $0)?.running == true } ?? false
        log("terminal: switch back → " + (back && samePid && noSpawn && partial
            ? "background kept — same pid \(pid), \"partial\" still typed, no new spec; the other chat now runs in the background (\(secondKept))"
            : "— LOST (back \(back), same pid \(samePid), no new spawn \(noSpawn), partial \(partial), \(Self.lastLines(host, 2)))"))
        if let window { try? write(try render(window), "terminal-chat-background-back-dark") }
        host.send(text: "\u{15}")   // ^U: the typed line goes (the tty's kill character), nothing is sent
    }

    /// §57.5: the fake claude's own winsize (TIOCGWINSZ through Node's `stdout.columns`, asked with a `size` line) is the
    /// view's cells, and its last `winsize` line (SIGWINCH) says the same. `terminal: winsize` lines; LOST when they differ.
    /// MARK: c-panel (§57.18): the panel's 출력 and 실행 tabs and the bar under the window while it is hidden — a command
    /// the tour adds itself (the user's own: no question) runs in its own PTY to its exit code; back on 터미널 after.
    private func bottomPanelTabs(entry: WorkbenchWindowEntry, window: NSWindow) async throws {
        let shell = entry.model.shell
        shell.show(.output)
        try await Task.sleep(for: .milliseconds(600))
        let lines = entry.store.output.lines.count
        log("terminal: panel output " + (lines > 0 ? "has \(lines) lines" : "— SILENT (no line)"))
        try write(try render(window), "panel-output-dark")
        shell.show(.run)
        try await Task.sleep(for: .milliseconds(400))
        log("terminal: INFO panel run candidates \(shell.runs.configs.map(\.command))")
        if let config = shell.runs.add(name: "Tour", command: "echo run-ok; exit 3") {
            shell.runs.run(config)
            let ended = await waitFor(seconds: 10) {
                guard let run = shell.runs.run(of: config.id), case let .exited(code, _) = run.host.state else { return false }
                return code == 3
            }
            let shown = shell.runs.run(of: config.id)?.host.screenText().contains("run-ok") == true
            log("terminal: panel run " + (ended && shown ? "ran in its own terminal, exited (3)" : "— LOST (ended \(ended), output \(shown))"))
        } else {
            log("terminal: panel run — LOST (the command was not added)")
        }
        try await Task.sleep(for: .milliseconds(400))
        try write(try render(window), "panel-run-dark")
        shell.visible = false
        try await Task.sleep(for: .milliseconds(400))
        try write(try render(window), "panel-status-bar-dark")
        shell.show(.terminal)
        try await Task.sleep(for: .milliseconds(400))
    }

    private func ptyFollows(_ host: TerminalHost, _ step: String) async {
        let asked = Self.reports(host, "size").count
        host.send(text: "size\r")
        _ = await waitFor(seconds: 5) { Self.reports(host, "size").count > asked }
        let cells = host.view.terminalDimensions
        let view = "\(cells.cols)x\(cells.rows)"
        let pty = Self.reports(host, "size").last ?? "nothing"
        let signal = Self.reports(host, "winsize").last
        let ok = pty == view && (signal == nil || signal == view)
        log("terminal: winsize \(step) — view \(view), claude's PTY \(pty), last SIGWINCH \(signal ?? "none") " + (ok ? "(follows)" : "— LOST"))
    }

    /// `stty size` in a shell tab (rows cols) is its view's cells.
    private func sttyFollows(_ shell: TerminalHost, _ step: String) async {
        let rowsCols = { shell.screenLines().filter { $0.trimmingCharacters(in: .whitespaces).range(of: #"^\d+ \d+$"#, options: .regularExpression) != nil } }
        let before = rowsCols().count
        shell.send(text: "stty size\r")
        _ = await waitFor(seconds: 5) { rowsCols().count > before }
        let cells = shell.view.terminalDimensions
        let said = rowsCols().last?.trimmingCharacters(in: .whitespaces) ?? "nothing"
        log("terminal: stty size \(step) — view \(cells.rows) \(cells.cols), stty \(said) " + (said == "\(cells.rows) \(cells.cols)" ? "(follows)" : "— LOST"))
    }

    /// §34.11: the window's sidebar column (the split view item ⌃⌘S collapses), to give the review panel its width.
    private static func sidebarItem(_ window: NSWindow) -> NSSplitViewItem? {
        var stack: [NSViewController] = window.contentViewController.map { [$0] } ?? []
        while let controller = stack.popLast() {
            if let split = controller as? NSSplitViewController, let item = split.splitViewItems.first(where: { $0.behavior == .sidebar }) {
                return item
            }
            stack.append(contentsOf: controller.children)
        }
        // NavigationSplitView's controller may not be a child controller: find its split view instead.
        var views: [NSView] = window.contentView.map { [$0] } ?? []
        while let view = views.popLast() {
            if let split = (view as? NSSplitView)?.delegate as? NSSplitViewController,
               let item = split.splitViewItems.first(where: { $0.behavior == .sidebar }) {
                return item
            }
            views.append(contentsOf: view.subviews)
        }
        return nil
    }

    /// The `CxR` of each line the fake printed as `<prefix> CxR…`, oldest first.
    private static func reports(_ host: TerminalHost, _ prefix: String) -> [String] {
        host.screenLines().compactMap { line in
            let words = line.trimmingCharacters(in: .whitespaces).split(separator: " ")
            guard words.count >= 2, words[0] == prefix, words[1].contains("x") else { return nil }
            return String(words[1])
        }
    }

    private var imeOutcome: [(String, Bool)] = []

    /// M0's checks against `cat`: a mark / commit of 한글 (nothing sent while only marked), `unmarkText` committing, the
    /// Hanja reads and replacement before the caret, and the #825 mask over the composed cells only.
    private func imeChecks(_ v: ReviewTerminalView) async {
        imeOutcome = []
        let none = NSRange(location: NSNotFound, length: 0)
        func mark(_ s: String) { v.setMarkedText(s, selectedRange: NSRange(location: (s as NSString).length, length: 0), replacementRange: none) }
        func commit(_ s: String) { v.insertText(s, replacementRange: none) }
        for m in ["ㅎ", "하", "한"] { mark(m) }
        let cells = v.cellWidth
        let overlay = v.markedOverlay
        let exclusion = overlay?.textContainer?.exclusionPaths.first?.bounds.width ?? 0
        let maskWidth = overlay?.layer?.mask?.frame.width ?? -1
        imeOutcome.append(("#825 mask covers 2 cells", cells > 0 && abs(maskWidth - ceil(exclusion + 2 * cells)) < 1.5))
        commit("한"); mark("ㄱ"); mark("그"); mark("글"); commit("글")
        v.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        // cat answers each line after the tty echoed it: wait for the answer before typing on, or the next echo lands first.
        func rows(_ text: String) -> Int { (v.terminalContentSnapshot(region: .history(maximumScrollbackRows: 500))?.rows ?? []).filter { $0.text == text }.count }
        _ = await waitFor(seconds: 3) { rows("한글") >= 2 }
        mark("가"); v.unmarkText()
        imeOutcome.append(("unmarkText commits", !v.hasMarkedText()))
        v.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        _ = await waitFor(seconds: 3) { rows("가") >= 2 }
        commit("가"); mark("한"); commit("한")
        _ = await waitFor(seconds: 3) { v.textBeforeCursor().hasSuffix("가한") }
        let sel = v.selectedRange()
        let read = v.attributedSubstring(forProposedRange: NSRange(location: max(0, sel.location - 10), length: min(10, sel.location)), actualRange: nil)?.string ?? ""
        imeOutcome.append(("Hanja reads 가한 before the caret", read.hasSuffix("가한")))
        if !read.hasSuffix("가한") { log("terminal: INFO Hanja read \(read.debugDescription) at \(NSStringFromRange(sel)), row \(v.textBeforeCursor().debugDescription)") }
        v.insertText("韓", replacementRange: NSRange(location: sel.location - 1, length: 1))
        v.doCommand(by: #selector(NSResponder.insertNewline(_:)))
    }

    private func imeResults(_ shell: TerminalHost) -> [(String, Bool)] {
        let lines = shell.screenLines()
        return imeOutcome + [
            ("한글 typed and read back", lines.filter { $0 == "한글" }.count >= 2),
            ("unmarkText's 가 read back", lines.filter { $0 == "가" }.count >= 2),
            ("Hanja replaced 한 with 韓", lines.contains("가韓")),
        ]
    }

    private func waitFor(seconds: Double, _ done: () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now + .milliseconds(Int(seconds * 1000))
        while ContinuousClock.now < deadline {
            if done() { return true }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return done()
    }

    /// The fake's first line, `fake-claude session=<id> resume=<bool>`.
    private static func banner(_ host: TerminalHost) -> String? {
        let text = host.screenText()   // the line may wrap
        guard let start = text.range(of: "fake-claude session="), let flag = text[start.upperBound...].range(of: " resume=") else { return nil }
        let value = text[flag.upperBound...].hasPrefix("true") ? "true" : "false"
        return String(text[start.lowerBound..<flag.upperBound]) + value
    }

    /// The running PTY's pid (nil when it does not run).
    private static func pid(_ host: TerminalHost) -> Int32? {
        if case let .running(pid) = host.state { pid } else { nil }
    }

    private static func sessionId(_ banner: String) -> String {
        banner.components(separatedBy: "session=").last?.components(separatedBy: " ").first ?? ""
    }

    private static func lastLines(_ host: TerminalHost, _ n: Int) -> String {
        host.screenLines().filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.suffix(n).joined(separator: " ⏎ ")
    }

    // MARK: Ending

    func finish(_ error: Error?) {
        if let error {
            log("failed: \(error)")
            try? "\(error)\n".write(to: out.appendingPathComponent("tour-failed.txt"), atomically: true, encoding: .utf8)
        } else {
            log("done")
        }
        ProcessInfo.processInfo.endActivity(activity)
        // From the run loop, not from this main-queue job: Quit's `.terminateLater` waits for engine shutdown tasks that
        // need the main queue. polish p-lifecycle (§55.7): the app's own quit — "Quit ReviewGate?" never holds it.
        AppQuit.terminate()
    }

    private func log(_ line: String) {
        let entry = "\(Date().formatted(.iso8601)) \(line)\n"
        let url = out.appendingPathComponent("tour.log")
        if let handle = try? FileHandle(forWritingTo: url) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: Data(entry.utf8))
        } else {
            try? entry.write(to: url, atomically: true, encoding: .utf8)
        }
    }
}
#endif
