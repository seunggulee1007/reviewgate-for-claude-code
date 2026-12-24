import Foundation
import Testing
@testable import ReviewGateCore

/// polish P1-chrome-02 / P5-sheets-52 (docs/PROTOCOL.md §55.7): closing the last window, then quitting, reopens its project.
@Suite struct OpenWindowListTests {
    private let api = AppSettings.OpenWindowState(path: "/work/acme-api", frame: nil)

    @Test func theWindowsWithAProjectInOrder() {
        #expect(OpenWindowList.toWrite([api, nil], terminating: false) == [api])
    }

    @Test func theLastWindowGoneOrQuittingKeepsTheListWritten() {
        #expect(OpenWindowList.toWrite([], terminating: false) == nil)
        #expect(OpenWindowList.toWrite([api], terminating: true) == nil)
    }

    @Test func aWindowThatClosedItsProjectWritesTheShorterList() {
        #expect(OpenWindowList.toWrite([nil], terminating: false) == [])
    }

    // MARK: §78 windows back on their desktops

    @Test func keepsEachWindowsDesktopAndReadsOldListsWithoutOne() throws {
        let defaults = UserDefaults(suiteName: "OpenWindowListTests.\(UUID().uuidString)")!
        let space = AppSettings.WindowSpace(id: 42, uuid: "B3F1-AAAA")
        AppSettings.setOpenWindows([.init(path: "/work/acme/api", frame: "{{0, 0}, {800, 600}}", space: space),
                                    .init(path: "/work/acme/web")], defaults: defaults)
        let back = AppSettings.openWindows(defaults: defaults)
        #expect(back.map(\.space) == [space, nil])
        // A list written by an older version (no `space`) still reads.
        defaults.set(Data(#"[{"path":"/work/acme/api","frame":"{{0, 0}, {800, 600}}"}]"#.utf8), forKey: AppSettings.Key.openWindows)
        #expect(AppSettings.openWindows(defaults: defaults) == [.init(path: "/work/acme/api", frame: "{{0, 0}, {800, 600}}")])
        // Off by default, also where the old name still says on; the user can turn it on.
        defaults.set(true, forKey: "restoreWindowSpaces")
        #expect(!AppSettings.restoreWindowSpaces(defaults: defaults))
        defaults.set(true, forKey: AppSettings.Key.restoreWindowSpaces)
        #expect(AppSettings.restoreWindowSpaces(defaults: defaults))
    }
}
