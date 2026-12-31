import AppKit
import ReviewGateCore

/// §78 Diagnostics: an always-on trace of desktop (Space) and activation events in the app's own log file
/// (`~/Library/Logs/ReviewGate/engine-YYYY-MM-DD.log`, tag `space`), for a desktop-flip bug that cannot be reproduced.
/// Only window numbers, desktop ids, booleans and the static reason words below are written — no path, title or project name.
@MainActor
enum SpaceDiagnostics {
    private static var limiter = SpaceDiagnosticLimiter()
    private static var installed = false
    /// When the main run loop last woke up: the current pass has been running since (no timer, no extra wake-ups).
    private static var lastWake: TimeInterval = 0

    static func install() {
        guard !installed else { return }
        installed = true
        let center = NotificationCenter.default
        func observe(_ source: NotificationCenter, _ name: Notification.Name, _ event: String, window: Bool = false, displays: Bool = false,
                     lag: Bool = false) {
            source.addObserver(forName: name, object: nil, queue: .main) { note in
                let object = window ? note.object as? NSWindow : nil   // delivered on the main queue
                MainActor.assumeIsolated {
                    var fields = object.map(windowFields) ?? []
                    if displays {
                        fields.append(("displays", WindowSpaces.currentSpaceIDs().map(String.init).joined(separator: ">")))
                        fields.append(("appWinsHere", String(NSApp.windows.filter { $0.isVisible && $0.isOnActiveSpace }.count)))
                    }
                    if lag { fields += lagFields() }
                    log(event, fields)
                }
            }
        }
        lastWake = ProcessInfo.processInfo.systemUptime
        let wake = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.afterWaiting.rawValue, true, 0) { _, _ in
            MainActor.assumeIsolated { lastWake = ProcessInfo.processInfo.systemUptime }   // called on the main run loop
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), wake, .commonModes)
        log("dock-prefs", [("swoosh", dockPref("workspaces-auto-swoosh")), ("mru", dockPref("mru-spaces"))])
        observe(NSWorkspace.shared.notificationCenter, NSWorkspace.activeSpaceDidChangeNotification, "space-changed", displays: true, lag: true)
        observe(center, NSApplication.didBecomeActiveNotification, "app-active", lag: true)
        observe(center, NSApplication.didResignActiveNotification, "app-inactive")
        observe(center, NSWindow.didBecomeKeyNotification, "win-key", window: true)
        observe(center, NSWindow.didResignKeyNotification, "win-resign-key", window: true)
    }

    /// What kind of app window this is; the raw value is the log's static word (`cls=`).
    enum WindowClass: String {
        case sheet, workbench, board, panel, settings, shortcuts, other
    }

    static func windowClass(_ window: NSWindow) -> WindowClass {
        if window.sheetParent != nil || window.isSheet { return .sheet }
        if WorkbenchRegistry.shared.entries.contains(where: { $0.window === window }) { return .workbench }
        let id = window.identifier?.rawValue ?? ""
        if id == "ReviewGate.AgentBoard" { return .board }
        if window is NSPanel { return .panel }
        if id.localizedCaseInsensitiveContains("settings") { return .settings }   // SwiftUI's Settings scene
        if id.hasPrefix(keyboardShortcutsWindowID) { return .shortcuts }
        return .other
    }

    /// win-key / win-resign-key: the window number, its desktop, kind, sheet / parent window, whether it is on the active
    /// desktop, and the kind of the event being handled.
    private static func windowFields(_ window: NSWindow) -> [(String, String)] {
        var fields = [("win", String(window.windowNumber)),
                      ("home", WindowSpaces.space(of: window).map { String($0.id) } ?? "?"),
                      ("cls", windowClass(window).rawValue)]
        if let parent = window.sheetParent ?? window.parent { fields.append(("parent", String(parent.windowNumber))) }
        fields.append(("onActive", String(window.isOnActiveSpace)))
        fields.append(("ev", NSApp.currentEvent.map { eventWord($0.type) } ?? "none"))
        return fields
    }

    /// space-changed / app-active: `lagMs` — how long the main run loop's current pass has been busy before this handler;
    /// `evAgeMs` / `evKind` — how long ago the event being handled was made.
    private static func lagFields() -> [(String, String)] {
        let now = ProcessInfo.processInfo.systemUptime
        var fields = [("lagMs", String(max(0, Int(((now - lastWake) * 1000).rounded()))))]
        if let event = NSApp.currentEvent {
            fields.append(("evAgeMs", String(max(0, Int(((now - event.timestamp) * 1000).rounded())))))
            fields.append(("evKind", eventWord(event.type)))
        }
        return fields
    }

    private static func eventWord(_ type: NSEvent.EventType) -> String {
        switch type {
        case .leftMouseDown, .rightMouseDown, .otherMouseDown: "mouse-down"
        case .leftMouseUp, .rightMouseUp, .otherMouseUp: "mouse-up"
        case .leftMouseDragged, .rightMouseDragged, .otherMouseDragged: "mouse-drag"
        case .mouseMoved, .mouseEntered, .mouseExited: "mouse-move"
        case .keyDown: "key-down"
        case .keyUp: "key-up"
        case .flagsChanged: "flags"
        case .scrollWheel: "scroll"
        case .gesture, .swipe, .magnify, .rotate, .beginGesture, .endGesture, .smartMagnify, .pressure: "gesture"
        case .appKitDefined: "appkit"
        case .systemDefined: "system"
        case .applicationDefined: "app"
        case .periodic: "periodic"
        default: "raw\(type.rawValue)"
        }
    }

    /// A Dock preference (read only, `com.apple.dock`): `on`, `off`, `default` (not set) or `other` (set, not a boolean).
    private static func dockPref(_ key: String) -> String {
        guard let value = CFPreferencesCopyAppValue(key as CFString, "com.apple.dock" as CFString) else { return "default" }
        return (value as? Bool).map { $0 ? "on" : "off" } ?? "other"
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

    /// The settled activation refresh (`ActivationRefresh`): `event` and the policy's static reason word, the wait in ms and,
    /// when it ran, how many windows it refreshed and how many stay marked.
    static func deferredRefresh(_ event: StaticString, why: String, waitedMs: Int, ran: Int? = nil, stale: Int? = nil) {
        var fields = [("why", why), ("waitedMs", String(waitedMs))]
        if let ran { fields.append(("ran", String(ran))) }
        if let stale { fields.append(("stale", String(stale))) }
        log("\(event)", fields)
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
