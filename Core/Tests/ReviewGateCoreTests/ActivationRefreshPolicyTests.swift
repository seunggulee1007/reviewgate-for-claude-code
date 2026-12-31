import Foundation
import Testing
@testable import ReviewGateCore

@Suite struct ActivationRefreshPolicyTests {
    private typealias P = ActivationRefreshPolicy

    @Test func runsOnceTheAppHasStayedActiveForTheSettleTime() {
        var p = P()
        #expect(p.handle(.appActivated, now: 10, appActive: true) == .schedule(after: P.settle))
        #expect(p.fire(now: 11, appActive: true) == .run(why: .activate, waitedMs: 1000))
        // Once: nothing waits after the run.
        #expect(!p.isPending)
        #expect(p.fire(now: 12, appActive: true) == .idle)
    }

    @Test func aKeyChangeOrADesktopChangeMeanwhileStartsTheWaitAgain() {
        var p = P()
        _ = p.handle(.appActivated, now: 0, appActive: true)
        #expect(p.handle(.windowBecameKey, now: 0.6, appActive: true) == .schedule(after: P.settle))
        // The first timer goes off: not settled — the rest of the new wait.
        guard case let .wait(left) = p.fire(now: 1, appActive: true) else { Issue.record("not a wait"); return }
        #expect(abs(left - 0.6) < 0.0001)
        #expect(p.handle(.spaceChanged(marked: true), now: 1.2, appActive: true) == .schedule(after: P.settle))
        guard case .wait = p.fire(now: 1.6, appActive: true) else { Issue.record("not a wait"); return }
        // The activation is still the reason; the wait counts from the first ask.
        #expect(p.fire(now: 2.2, appActive: true) == .run(why: .activate, waitedMs: 2200))
    }

    @Test func resigningActiveCancelsTheWaitingRefresh() {
        var p = P()
        _ = p.handle(.appActivated, now: 5, appActive: true)
        #expect(p.handle(.appResigned, now: 5.4, appActive: false) == .cancel(why: .inactive, waitedMs: 400))
        #expect(p.fire(now: 6, appActive: false) == .idle)
        // A timer going off while the app is not active cancels too.
        _ = p.handle(.appActivated, now: 7, appActive: true)
        #expect(p.fire(now: 8, appActive: false) == .cancel(why: .inactive, waitedMs: 1000))
    }

    @Test func aKeyChangeAloneAsksWithItsOwnReason() {
        var p = P()
        #expect(p.handle(.windowBecameKey, now: 1, appActive: true) == .schedule(after: P.settle))
        #expect(p.fire(now: 2, appActive: true) == .run(why: .key, waitedMs: 1000))
    }

    @Test func doesNotAskWhenNothingWaitsOrTheAppIsNotActive() {
        var p = P()
        // A key window while the app is not active: the activation that follows asks.
        #expect(p.handle(.windowBecameKey, now: 0, appActive: false) == .none)
        // A desktop change with no window marked, or a resign with nothing waiting: nothing to do.
        #expect(p.handle(.spaceChanged(marked: false), now: 0.1, appActive: true) == .none)
        #expect(p.handle(.appResigned, now: 0.2, appActive: false) == .none)
        #expect(!p.isPending)
    }

    @Test func aDesktopChangeWithWindowsStillMarkedAsksTheSameWait() {
        var p = P()
        // Another display's desktop changed: a marked window may be in view now, with the same key window.
        #expect(p.handle(.spaceChanged(marked: true), now: 0, appActive: true) == .schedule(after: P.settle))
        // Further desktop changes start the wait again.
        #expect(p.handle(.spaceChanged(marked: true), now: 0.5, appActive: true) == .schedule(after: P.settle))
        guard case .wait = p.fire(now: 1, appActive: true) else { Issue.record("not a wait"); return }
        #expect(p.fire(now: 1.5, appActive: true) == .run(why: .space, waitedMs: 1500))
        // Resigning active drops it, as any waiting refresh.
        _ = p.handle(.spaceChanged(marked: true), now: 3, appActive: true)
        #expect(p.handle(.appResigned, now: 3.2, appActive: false) == .cancel(why: .inactive, waitedMs: 200))
    }

    @Test func aDesktopChangeDoesNotAskWhileTheAppIsNotActive() {
        var p = P()
        // The activation that follows marks every window and asks.
        #expect(p.handle(.spaceChanged(marked: true), now: 0, appActive: false) == .none)
        #expect(!p.isPending)
    }

    @Test func aMarkedWindowUncoveredAsksTheSameWaitOnlyWhenNothingWaits() {
        var p = P()
        #expect(p.handle(.windowUncovered, now: 0, appActive: false) == .none)
        #expect(p.handle(.windowUncovered, now: 0, appActive: true) == .schedule(after: P.settle))
        #expect(p.fire(now: 1, appActive: true) == .run(why: .uncovered, waitedMs: 1000))
        // A refresh waits already: it looks at the window when it runs; the wait does not start again.
        _ = p.handle(.appActivated, now: 2, appActive: true)
        #expect(p.handle(.windowUncovered, now: 2.5, appActive: true) == .none)
        #expect(p.fire(now: 3, appActive: true) == .run(why: .activate, waitedMs: 1000))
    }

    @Test func refreshesOnlyWindowsTheUserCanSeeNow() {
        #expect(P.refreshesNow(isVisible: true, onActiveSpace: true, occlusionVisible: true, isKey: false))
        #expect(!P.refreshesNow(isVisible: true, onActiveSpace: false, occlusionVisible: true, isKey: false))   // another desktop
        #expect(!P.refreshesNow(isVisible: true, onActiveSpace: true, occlusionVisible: false, isKey: false))   // covered / minimized
        #expect(!P.refreshesNow(isVisible: false, onActiveSpace: true, occlusionVisible: true, isKey: false))   // closed / ordered out
    }

    @Test func theKeyWindowRefreshesEvenWhenItsOcclusionSaysCovered() {
        // Occlusion lagging after a desktop change, or another app's floating window over it: still the user's window.
        #expect(P.refreshesNow(isVisible: true, onActiveSpace: true, occlusionVisible: false, isKey: true))
        // Never a hidden window or one on another desktop, key or not.
        #expect(!P.refreshesNow(isVisible: false, onActiveSpace: true, occlusionVisible: false, isKey: true))
        #expect(!P.refreshesNow(isVisible: true, onActiveSpace: false, occlusionVisible: false, isKey: true))
    }
}
