import Foundation
import Testing
@testable import ReviewGateCore

@Suite struct SpaceFocusPolicyTests {
    private typealias W = SpaceFocusPolicy.Window

    private static func win(_ n: Int, workbench: Bool = true, visible: Bool = true, here: Bool, key: Bool = false) -> W {
        W(number: n, isWorkbench: workbench, isVisible: visible, onActiveSpace: here, isKey: key)
    }

    // MARK: key sync

    @Test func syncsTheWindowThatBecomesKeyOnTheNewDesktopOnce() {
        var p = SpaceFocusPolicy()
        #expect(p.handle(.spaceChanged(key: Self.win(5, here: false, key: true), appActive: true), now: 10) == .none)
        let b = Self.win(8, here: true, key: true)
        #expect(p.handle(.windowBecameKey(b, appActive: true, candidates: []), now: 10.05) == .syncFront(window: 8))
        // At most once per desktop change.
        #expect(p.handle(.windowBecameKey(b, appActive: true, candidates: []), now: 10.1) == .none)
    }

    @Test func syncsAtTheChangeWhenTheKeyWindowIsAlreadyOnTheNewDesktop() {
        var p = SpaceFocusPolicy()
        let b = Self.win(8, here: true, key: true)
        #expect(p.handle(.spaceChanged(key: b, appActive: true), now: 3) == .syncFront(window: 8))
        #expect(p.handle(.windowBecameKey(b, appActive: true, candidates: []), now: 3.05) == .none)
    }

    @Test func neverSyncsAWindowThatIsNotOnTheActiveDesktop() {
        var p = SpaceFocusPolicy()
        #expect(p.handle(.spaceChanged(key: Self.win(5, here: false, key: true), appActive: true), now: 1) == .none)
        let elsewhere = Self.win(5, here: false, key: true)
        #expect(p.handle(.windowBecameKey(elsewhere, appActive: true, candidates: []), now: 1.01) == .none)
        #expect(!SpaceFocusPolicy.maySyncFront(elsewhere, appActive: true))
    }

    @Test func noSyncWhenInactiveLateNotAWorkbenchOrNoChange() {
        let b = Self.win(8, here: true, key: true)
        var inactive = SpaceFocusPolicy()
        #expect(inactive.handle(.spaceChanged(key: nil, appActive: false), now: 0) == .none)
        #expect(inactive.handle(.windowBecameKey(b, appActive: false, candidates: []), now: 0.1) == .none)

        var late = SpaceFocusPolicy()
        _ = late.handle(.spaceChanged(key: nil, appActive: true), now: 0)
        #expect(late.handle(.windowBecameKey(b, appActive: true, candidates: []), now: 0.31) == .none)

        var sheet = SpaceFocusPolicy()
        _ = sheet.handle(.spaceChanged(key: nil, appActive: true), now: 0)
        #expect(sheet.handle(.windowBecameKey(Self.win(9, workbench: false, here: true, key: true), appActive: true, candidates: []), now: 0.1) == .none)

        var never = SpaceFocusPolicy()
        #expect(never.handle(.windowBecameKey(b, appActive: true, candidates: []), now: 5) == .none)
    }

    // MARK: late activation

    @Test func lateActivationMakesTheWorkbenchOnTheActiveDesktopKey() {
        var p = SpaceFocusPolicy()
        _ = p.handle(.spaceChanged(key: nil, appActive: false), now: 20)
        let key = Self.win(5, here: false, key: true)
        let candidates = [key, Self.win(12, workbench: false, here: true), Self.win(8, here: true), Self.win(9, here: true)]
        #expect(p.handle(.appBecameActive(key: key, candidates: candidates), now: 20.8) == .makeKey(window: 8))
    }

    @Test func lateActivationDoesNothingWithoutAWorkbenchHereOrWithTheKeyHere() {
        var none = SpaceFocusPolicy()
        _ = none.handle(.spaceChanged(key: nil, appActive: false), now: 0)
        let key = Self.win(5, here: false, key: true)
        let onlyOthers = [key, Self.win(6, workbench: false, here: true), Self.win(7, visible: false, here: true)]
        #expect(none.handle(.appBecameActive(key: key, candidates: onlyOthers), now: 0.5) == .none)

        var here = SpaceFocusPolicy()
        _ = here.handle(.spaceChanged(key: nil, appActive: false), now: 0)
        let keyHere = Self.win(8, here: true, key: true)
        #expect(here.handle(.appBecameActive(key: keyHere, candidates: [keyHere, Self.win(9, here: true)]), now: 0.5) == .none)
    }

    @Test func lateActivationNeedsARecentChangeAndNoOwnRequest() {
        let key = Self.win(5, here: false, key: true)
        let candidates = [key, Self.win(8, here: true)]

        var noChange = SpaceFocusPolicy()
        #expect(noChange.handle(.appBecameActive(key: key, candidates: candidates), now: 9) == .none)

        var stale = SpaceFocusPolicy()
        _ = stale.handle(.spaceChanged(key: nil, appActive: false), now: 0)
        #expect(stale.handle(.appBecameActive(key: key, candidates: candidates), now: 1.6) == .none)

        // A notification click brings its own window forward: that is not undone.
        var asked = SpaceFocusPolicy()
        _ = asked.handle(.spaceChanged(key: nil, appActive: false), now: 0)
        _ = asked.handle(.appRequest, now: 0.2)
        #expect(asked.handle(.appBecameActive(key: key, candidates: candidates), now: 0.5) == .none)
    }

    @Test func lateActivationWithNoKeyWaitsForTheFirstKeyWindow() {
        var p = SpaceFocusPolicy()
        _ = p.handle(.spaceChanged(key: nil, appActive: false), now: 0)
        #expect(p.handle(.appBecameActive(key: nil, candidates: []), now: 0.6) == .none)
        let key = Self.win(5, here: false, key: true)
        #expect(p.handle(.windowBecameKey(key, appActive: true, candidates: [key, Self.win(8, here: true)]), now: 0.65)
            == .makeKey(window: 8))
        // Only the first one.
        #expect(p.handle(.windowBecameKey(key, appActive: true, candidates: [key, Self.win(8, here: true)]), now: 0.7) == .none)
    }

    @Test func mayMakeKeyNeverPicksAWindowOffTheActiveDesktop() {
        #expect(!SpaceFocusPolicy.mayMakeKey(Self.win(8, here: false), keyOnActiveSpace: false, appActive: true))
        #expect(!SpaceFocusPolicy.mayMakeKey(Self.win(8, here: true), keyOnActiveSpace: true, appActive: true))
        #expect(!SpaceFocusPolicy.mayMakeKey(Self.win(8, here: true), keyOnActiveSpace: false, appActive: false))
        #expect(SpaceFocusPolicy.mayMakeKey(Self.win(8, here: true), keyOnActiveSpace: false, appActive: true))
    }
}
