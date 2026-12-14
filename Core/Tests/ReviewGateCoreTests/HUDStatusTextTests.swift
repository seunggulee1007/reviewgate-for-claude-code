import Foundation
import Testing
@testable import ReviewGateCore

/// The status line under the composer: "Working · 12s" while a turn runs that the engine still reports idle, never "Idle".
@Suite struct HUDStatusTextTests {
    private let start = Date(timeIntervalSince1970: 1_000)

    @Test func aRunningTurnIsNeverIdle() {
        var hud = HUDState()
        hud.turnStartedAt = start
        #expect(hud.activityIsIdle)
        #expect(hud.statusText(isRunning: true, now: start.addingTimeInterval(12.4), language: "en") == "Working · 12s")
        #expect(hud.statusText(isRunning: true, now: start.addingTimeInterval(4.2), language: "en") == "Working · 4.2s")
        #expect(hud.statusText(isRunning: true) == "Working…")   // no clock: no seconds
        hud.turnStartedAt = nil
        #expect(hud.statusText(isRunning: true, now: start) == "Working…")
        #expect(hud.statusText(isRunning: false) == "Idle")
    }

    @Test func theEnginesOwnActivityIsShownAsItIs() {
        var hud = HUDState()
        hud.turnStartedAt = start
        hud.activity = "Running Bash: npm test"
        hud.activityIsIdle = false
        #expect(hud.statusText(isRunning: true, now: start.addingTimeInterval(30)) == "Running Bash: npm test")
        #expect(hud.statusText(isRunning: false) == "Running Bash: npm test")
    }

    /// §50: while Claude's question is open the line says it waits for the user; an unknown `waitingFor` reads as the kind.
    @Test func anOpenQuestionWaitsForTheAnswer() throws {
        func hud(_ activity: String) throws -> HUDState {
            HUDState(try NDJSON.decode(HUDWire.self, from: #"""
            {"contextTokens":0,"contextWindow":null,"sessionCostUSD":0,"turnCount":1,"lastTurnMs":0,"activity":\#(activity),
             "subagentDepth":0,"turnStartedAt":1000000,"agents":[]}
            """#))
        }
        let waiting = try hud(#"{"kind":"working","waitingFor":"answer"}"#)
        #expect(waiting.statusText(isRunning: true, now: start.addingTimeInterval(12)) == "Waiting for your answer…")
        #expect(waiting.activeTool == nil)
        #expect(try hud(#"{"kind":"working"}"#).statusText(isRunning: true) == "Claude is working…")
        #expect(try hud(#"{"kind":"working","waitingFor":"something-new"}"#).statusText(isRunning: true) == "Claude is working…")
    }

    @Test func wholeSecondsFromTen() {
        #expect(ElapsedFormat.text(seconds: 12.4, language: "ko", tenths: false) == "12초")
        #expect(ElapsedFormat.text(seconds: 9.5, language: "ko", tenths: false) == "9.5초")
        #expect(ElapsedFormat.text(seconds: 200, language: "ko", tenths: false) == "3분 20초")
        #expect(ElapsedFormat.text(seconds: 12.4, language: "ko") == "12.4초")   // the turn time keeps its tenths
    }

    @Test func aClockTickingEverySecondShowsWholeSeconds() {
        #expect(ElapsedFormat.ticking(seconds: 8.3, language: "ko") == "8초")   // not "8.3초" then "9.3초"
        #expect(ElapsedFormat.ticking(seconds: 0.4, language: "en") == "0s")
        #expect(ElapsedFormat.ticking(seconds: 59.9, language: "en") == "59s")
        #expect(ElapsedFormat.ticking(seconds: 200, language: "ko") == "3분 20초")
        #expect(ElapsedFormat.ticking(seconds: -2, language: "ko") == "0초")
    }
}
