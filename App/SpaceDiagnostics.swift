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
        func observe(_ source: NotificationCenter, _ name: Notification.Name, _ event: String, window: Bool = false) {
            source.addObserver(forName: name, object: nil, queue: .main) { note in
                let object = window ? note.object as? NSWindow : nil   // delivered on the main queue
                MainActor.assumeIsolated {
                    let number = object?.windowNumber
                    log(event, number.map { [("win", String($0))] } ?? [])
                }
            }
        }
        observe(NSWorkspace.shared.notificationCenter, NSWorkspace.activeSpaceDidChangeNotification, "space-changed")
        observe(center, NSApplication.didBecomeActiveNotification, "app-active")
        observe(center, NSApplication.didResignActiveNotification, "app-inactive")
        observe(center, NSWindow.didBecomeKeyNotification, "win-key", window: true)
        observe(center, NSWindow.didResignKeyNotification, "win-resign-key", window: true)
    }

    /// `NSApp.activate(ignoringOtherApps: true)`, with `reason` (a static word) logged first.
    static func activate(_ reason: StaticString) {
        log("activate", [("why", "\(reason)")])
        NSApp.activate(ignoringOtherApps: true)
    }

    /// `window.makeKeyAndOrderFront(nil)`, with `reason` logged first.
    static func makeKeyAndOrderFront(_ window: NSWindow, _ reason: StaticString) {
        log("order-front", [("why", "\(reason)"), ("win", String(window.windowNumber))])
        window.makeKeyAndOrderFront(nil)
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
        let admit = limiter.admit(at: now)
        if admit.suppressedBefore > 0 {
            EngineLogFile.shared.write("suppressed \(admit.suppressedBefore)", tag: "space", at: now)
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
