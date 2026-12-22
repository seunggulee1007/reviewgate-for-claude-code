import Foundation
import Testing
@testable import ReviewGateCore

@Suite struct SpaceDiagnosticLineTests {
    @Test func formatsFieldsAndNeverLetsFreeTextThrough() {
        #expect(SpaceDiagnosticLine.format("space-changed", [("active", "7"), ("app", "true")]) == "space-changed active=7 app=true")
        let line = SpaceDiagnosticLine.format("x", [("k", "/some/dir with space")])
        #expect(!line.contains("/") && !line.contains(" with"))
    }

    @Test func limiterCapsASecondAndReportsTheDropsAndTheirSecondInTheNext() {
        var limiter = SpaceDiagnosticLimiter(perSecond: 3)
        let wall = Date(timeIntervalSince1970: 1_000)
        let first = (0..<5).map { _ in limiter.admit(uptime: 50, epoch: wall) }
        #expect(first.map(\.allowed) == [true, true, true, false, false])
        let next = limiter.admit(uptime: 51.2, epoch: wall.addingTimeInterval(1))
        #expect(next.allowed && next.report?.count == 2 && next.report?.epochSecond == 1_000)
        #expect(limiter.admit(uptime: 51.3, epoch: wall.addingTimeInterval(1)).report == nil)
    }

    @Test func limiterIgnoresTheWallClockAndStillReportsAfterALongGap() {
        var limiter = SpaceDiagnosticLimiter(perSecond: 1)
        let wall = Date(timeIntervalSince1970: 5_000)
        _ = limiter.admit(uptime: 10, epoch: wall)
        _ = limiter.admit(uptime: 10.1, epoch: wall)   // dropped
        // The wall clock jumps back an hour; the uptime says the same second continues: still capped.
        #expect(limiter.admit(uptime: 10.5, epoch: wall.addingTimeInterval(-3_600)).allowed == false)
        // More than 2 s later the drops are reported once, with the second they happened in.
        let later = limiter.admit(uptime: 14, epoch: wall.addingTimeInterval(4))
        #expect(later.allowed && later.report?.count == 2 && later.report?.epochSecond == 5_000)
    }
}
