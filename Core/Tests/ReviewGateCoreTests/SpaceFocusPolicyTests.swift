import Foundation
import Testing
@testable import ReviewGateCore

@Suite struct SpaceFocusPolicyTests {
    private typealias W = SpaceFocusPolicy.Window

    private static func win(_ n: Int, workbench: Bool = true, visible: Bool = true, here: Bool, key: Bool = false) -> W {
        W(number: n, isWorkbench: workbench, isVisible: visible, onActiveSpace: here, isKey: key)
    }

    @Test func syncsTheWindowThatBecomesKeyOnTheNewDesktopOnce() {
        var p = SpaceFocusPolicy()
        #expect(p.handle(.spaceChanged(key: Self.win(5, here: false, key: true), appActive: true), now: 10) == .none)
        let b = Self.win(8, here: true, key: true)
        #expect(p.handle(.windowBecameKey(b, appActive: true), now: 10.05) == .syncFront(window: 8))
        // At most once per desktop change.
        #expect(p.handle(.windowBecameKey(b, appActive: true), now: 10.1) == .none)
    }

    @Test func syncsAtTheChangeWhenTheKeyWindowIsAlreadyOnTheNewDesktop() {
        var p = SpaceFocusPolicy()
        let b = Self.win(8, here: true, key: true)
        #expect(p.handle(.spaceChanged(key: b, appActive: true), now: 3) == .syncFront(window: 8))
        #expect(p.handle(.windowBecameKey(b, appActive: true), now: 3.05) == .none)
    }

    @Test func aSecondChangeRestartsTheWaitAndAllowsAnotherSync() {
        var p = SpaceFocusPolicy()
        _ = p.handle(.spaceChanged(key: nil, appActive: true), now: 0)
        _ = p.handle(.spaceChanged(key: nil, appActive: true), now: 0.2)
        let b = Self.win(8, here: true, key: true)
        // 0.45 s after the first change, 0.25 s after the second: still counts.
        #expect(p.handle(.windowBecameKey(b, appActive: true), now: 0.45) == .syncFront(window: 8))
        _ = p.handle(.spaceChanged(key: nil, appActive: true), now: 2)
        let a = Self.win(5, here: true, key: true)
        #expect(p.handle(.windowBecameKey(a, appActive: true), now: 2.1) == .syncFront(window: 5))
    }

    @Test func neverSyncsAWindowThatIsNotOnTheActiveDesktop() {
        var p = SpaceFocusPolicy()
        let elsewhere = Self.win(5, here: false, key: true)
        #expect(p.handle(.spaceChanged(key: elsewhere, appActive: true), now: 1) == .none)
        #expect(p.handle(.windowBecameKey(elsewhere, appActive: true), now: 1.01) == .none)
        #expect(!SpaceFocusPolicy.maySyncFront(elsewhere, appActive: true))
    }

    @Test func noSyncForAHiddenWindowOrANonWorkbench() {
        var hidden = SpaceFocusPolicy()
        #expect(hidden.handle(.spaceChanged(key: Self.win(8, visible: false, here: true, key: true), appActive: true), now: 0) == .none)
        #expect(hidden.handle(.windowBecameKey(Self.win(8, visible: false, here: true, key: true), appActive: true), now: 0.1) == .none)

        var sheet = SpaceFocusPolicy()
        _ = sheet.handle(.spaceChanged(key: nil, appActive: true), now: 0)
        #expect(sheet.handle(.windowBecameKey(Self.win(9, workbench: false, here: true, key: true), appActive: true), now: 0.1) == .none)
    }

    @Test func noSyncWhenInactiveLateOrWithoutAChange() {
        let b = Self.win(8, here: true, key: true)
        var inactiveAtChange = SpaceFocusPolicy()
        #expect(inactiveAtChange.handle(.spaceChanged(key: b, appActive: false), now: 0) == .none)

        var inactiveOnKey = SpaceFocusPolicy()
        _ = inactiveOnKey.handle(.spaceChanged(key: nil, appActive: true), now: 0)
        #expect(inactiveOnKey.handle(.windowBecameKey(b, appActive: false), now: 0.1) == .none)

        var late = SpaceFocusPolicy()
        _ = late.handle(.spaceChanged(key: nil, appActive: true), now: 0)
        #expect(late.handle(.windowBecameKey(b, appActive: true), now: 0.31) == .none)

        var never = SpaceFocusPolicy()
        #expect(never.handle(.windowBecameKey(b, appActive: true), now: 5) == .none)
    }
}
