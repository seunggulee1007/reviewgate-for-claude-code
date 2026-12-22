import Foundation
import Testing
@testable import ReviewGateCore

@Suite struct SpaceDiagnosticLineTests {
    @Test func formatsFieldsAndNeverLetsFreeTextThrough() {
        #expect(SpaceDiagnosticLine.format("space-changed", [("active", "7"), ("app", "true")]) == "space-changed active=7 app=true")
        let line = SpaceDiagnosticLine.format("x", [("k", "/some/dir with space")])
        #expect(!line.contains("/") && !line.contains(" with"))
    }

    @Test func limiterCapsASecondAndReportsTheDropsInTheNext() {
        var limiter = SpaceDiagnosticLimiter(perSecond: 3)
        let t = Date(timeIntervalSince1970: 1_000)
        let first = (0..<5).map { _ in limiter.admit(at: t) }
        #expect(first.map(\.allowed) == [true, true, true, false, false])
        let next = limiter.admit(at: t.addingTimeInterval(1))
        #expect(next.allowed && next.suppressedBefore == 2)
        #expect(limiter.admit(at: t.addingTimeInterval(1)).suppressedBefore == 0)
    }
}
