import AppKit
import ReviewGateCore

/// §78 Diagnostics: an always-on trace of desktop (Space) and activation events in the app's own log file
/// (`~/Library/Logs/ReviewGate/engine-YYYY-MM-DD.log`, tag `space`), for a desktop-flip bug that cannot be reproduced.
/// Only window numbers, desktop ids, booleans and the static reason words below are written — no path, title or project name.
@MainActor
enum SpaceDiagnostics {
    private static var limiter = SpaceDiagnosticLimiter()
    private static var installed = false

    static func install() {
        guard !installed else { return }
        installed = true
        let center = NotificationCenter.default
        func observe(_ source: NotificationCenter, _ name: Notification.Name, _ event: String, window: Bool = false, displays: Bool = false) {
            source.addObserver(forName: name, object: nil, queue: .main) { note in
                let object = window ? note.object as? NSWindow : nil   // delivered on the main queue
                MainActor.assumeIsolated {
                    let number = object?.windowNumber
                    var fields = number.map { [("win", String($0))] } ?? []
                    if displays { fields.append(("displays", WindowSpaces.currentSpaceIDs().map(String.init).joined(separator: ">"))) }
                    log(event, fields)
                }
            }
        }
        observe(NSWorkspace.shared.notificationCenter, NSWorkspace.activeSpaceDidChangeNotification, "space-changed", displays: true)
        observe(center, NSApplication.didBecomeActiveNotification, "app-active")
        observe(center, NSApplication.didResignActiveNotification, "app-inactive")
        observe(center, NSWindow.didBecomeKeyNotification, "win-key", window: true)
        observe(center, NSWindow.didResignKeyNotification, "win-resign-key", window: true)
    }

    /// `NSApp.activate(ignoringOtherApps: true)`, with `reason` (a static word) logged first.
    static func activate(_ reason: StaticString) {
        log("activate", [("why", "\(reason)")])
        SpaceFocusSync.appRequested()
        NSApp.activate(ignoringOtherApps: true)
    }

    /// `window.makeKeyAndOrderFront(nil)`, with `reason` logged first.
    static func makeKeyAndOrderFront(_ window: NSWindow, _ reason: StaticString) {
        log("order-front", [("why", "\(reason)"), ("win", String(window.windowNumber))])
        SpaceFocusSync.appRequested()
        window.makeKeyAndOrderFront(nil)
    }

    /// `window.order(place, relativeTo:)`, with `reason` logged first.
    static func order(_ window: NSWindow, _ place: NSWindow.OrderingMode, relativeTo other: Int, _ reason: StaticString) {
        log("order", [("why", "\(reason)"), ("win", String(window.windowNumber)), ("rel", String(other))])
        window.order(place, relativeTo: other)
    }

    /// `window.orderFront(nil)`, with `reason` logged first.
    static func orderFront(_ window: NSWindow, _ reason: StaticString) {
        log("order-front-only", [("why", "\(reason)"), ("win", String(window.windowNumber))])
        window.orderFront(nil)
    }

    /// A line for something that is about to happen (a SwiftUI `openWindow`, which can bring a desktop forward).
    static func note(_ event: StaticString, _ reason: StaticString) {
        log("\(event)", [("why", "\(reason)")])
    }

    /// `WindowSpaces.move`, logging the window number, desktop before / wanted, and the result.
    @discardableResult
    static func move(_ window: NSWindow, to space: AppSettings.WindowSpace?) -> Bool {
        let from = WindowSpaces.space(of: window)?.id
        let moved = WindowSpaces.move(window, to: space)
        log("space-move", [("win", String(window.windowNumber)), ("from", from.map(String.init) ?? "?"),
                           ("to", space.map { String($0.id) } ?? "?"), ("moved", String(moved))])
        return moved
    }

    private static func log(_ event: String, _ fields: [(String, String)] = []) {
        let now = Date()
        let admit = limiter.admit(uptime: ProcessInfo.processInfo.systemUptime, epoch: now)
        if let report = admit.report {
            EngineLogFile.shared.write("suppressed \(report.count) at=\(report.epochSecond)", tag: "space", at: now)
        }
        guard admit.allowed else { return }
        let context: [(String, String)] = [
            ("activeSpace", WindowSpaces.activeSpaceID().map(String.init) ?? "?"),
            ("appActive", String(NSApp.isActive)),
            ("key", NSApp.keyWindow.map { String($0.windowNumber) } ?? "none"),
        ]
        EngineLogFile.shared.write(SpaceDiagnosticLine.format(event, fields + context), tag: "space", at: now)
    }
}
