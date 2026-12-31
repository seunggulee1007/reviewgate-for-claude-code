import Foundation
import Testing
@testable import ReviewGateCore

@Suite struct ActivationRefreshMarksTests {
    private typealias M = ActivationRefreshMarks<Int>

    /// Visible, on the active desktop, not covered and not key unless said.
    private func w(_ id: Int, visible: Bool = true, here: Bool = true, uncovered: Bool = true, key: Bool = false) -> M.Window {
        M.Window(id: id, isVisible: visible, onActiveSpace: here, occlusionVisible: uncovered, isKey: key)
    }

    @Test func anActivationRefreshesEveryWindowTheUserCanSeeOnce() {
        var m = M()
        m.markAll([1, 2])
        #expect(m.take([w(1), w(2)]) == [.init(id: 1, activation: true, key: false), .init(id: 2, activation: true, key: false)])
        #expect(m.isEmpty)
        // Once: nothing left to run.
        #expect(m.take([w(1), w(2)]).isEmpty)
    }

    @Test func hiddenOrOffDesktopOrCoveredWindowsStayMarked() {
        var m = M()
        m.markAll([1, 2, 3, 4])
        let ran = m.take([w(1), w(2, here: false), w(3, uncovered: false), w(4, visible: false)])
        #expect(ran == [.init(id: 1, activation: true, key: false)])
        #expect(m.activation == [2, 3, 4])
        // The one on another desktop comes into view: it runs then.
        #expect(m.take([w(1), w(2), w(3, uncovered: false), w(4, visible: false)]) == [.init(id: 2, activation: true, key: false)])
        #expect(m.count == 2)
    }

    @Test func closedWindowsAreDropped() {
        var m = M()
        m.markAll([1, 2])
        m.markKey(2)
        #expect(m.take([w(1, here: false)]).isEmpty)
        #expect(m.activation == [1] && m.key.isEmpty && !m.isMarked(2))
    }

    @Test func theKeyRefreshRunsOnlyInTheWindowThatStillIsKey() {
        var m = M()
        m.markKey(1)
        // No longer key (another window took it): it stays marked.
        #expect(m.take([w(1), w(2, key: true)]).isEmpty)
        #expect(m.key == [1])
        #expect(m.take([w(1, key: true)]) == [.init(id: 1, activation: false, key: true)])
        #expect(m.isEmpty)
    }

    @Test func aWindowOwesTheActivationRefreshOrTheKeyRefreshOnlyWhileKey() {
        var m = M()
        m.markAll([1])
        m.markKey(2)
        #expect(m.owes(1, isKey: false) && m.owes(1, isKey: true))
        // Key-marked but not key: nothing to run now (it runs once it becomes key).
        #expect(!m.owes(2, isKey: false))
        #expect(m.owes(2, isKey: true))
        #expect(!m.owes(3, isKey: true))   // not marked
    }

    @Test func aKeyWindowRunsBothWhenMarkedForBoth() {
        var m = M()
        m.markAll([1])
        m.markKey(1)
        // Its occlusion says covered, but it is the key window.
        #expect(m.take([w(1, uncovered: false, key: true)]) == [.init(id: 1, activation: true, key: true)])
    }

    @Test func resigningKeepsTheMarksAndTheNextActivationMarksEveryWindowAgain() {
        var m = M()
        m.markAll([1, 2])
        m.markKey(3)
        // The app resigned before it settled: nothing ran, nothing is forgotten (the App does not touch the marks).
        #expect(m.isMarked(1) && m.isMarked(2) && m.isMarked(3))
        // Back again with window 1 closed meanwhile and 4 new: every open window again; the key mark stays.
        m.markAll([2, 3, 4])
        #expect(m.activation == [2, 3, 4] && m.key == [3])
    }
}
