import Foundation

// MARK: crash-report
// "Send the error after a crash": macOS writes ReviewGate's crash to ~/Library/Logs/DiagnosticReports/ReviewGate-*.ips
// and shows its own "quit unexpectedly" dialog, whose report goes to Apple only. At the next launch the app offers the
// newest report it has not offered yet — only the fields a bug needs, masked — as a GitHub issue whose title and body are
// already filled in (`IssueDraft`), so the user reviews and submits. The engine's stop banner offers the same.

/// What must not leave the machine in a crash report or an issue: `LogRedactor`'s rules plus any user's folder
/// (`/Users/<name>`, `C:\Users\<name>` → `~`) and UUID-like identifiers (`<id>`).
public enum CrashRedactor {
    private static let macUser = try? NSRegularExpression(pattern: #"/Users/(?!Shared\b)[^/\s"'\\:]+"#)
    private static let windowsUser = try? NSRegularExpression(pattern: #"\b[A-Za-z]:(?:\\\\|\\|/)+Users(?:\\\\|\\|/)+[^\\/\s"':]+"#,
                                                              options: [.caseInsensitive])
    private static let uuid = try? NSRegularExpression(
        pattern: #"\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b"#)

    /// Everything: secrets and opaque runs (`LogRedactor`), then the folders and ids. For messages, logs and diagnostics.
    public static func redact(_ text: String, home: String = NSHomeDirectory()) -> String {
        paths(LogRedactor.redact(text, home: home), home: home)
    }

    /// The folders and ids only — for stack frames, whose (mangled) symbol names are long runs that must stay readable.
    public static func paths(_ text: String, home: String = NSHomeDirectory()) -> String {
        var out = text
        if !home.isEmpty, home != "/" {
            let pattern = NSRegularExpression.escapedPattern(for: home) + #"(?![A-Za-z0-9._-])"#
            out = replace(try? NSRegularExpression(pattern: pattern), in: out, with: "~")
        }
        out = replace(macUser, in: out, with: "~")
        out = replace(windowsUser, in: out, with: "~")
        return replace(uuid, in: out, with: "<id>")
    }

    private static func replace(_ regex: NSRegularExpression?, in text: String, with template: String) -> String {
        guard let regex else { return text }
        return regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text),
                                              withTemplate: NSRegularExpression.escapedTemplate(for: template))
    }
}

/// A macOS crash report (`.ips`: a JSON header line, then the JSON body) reduced to what a bug needs, already masked:
/// versions, OS, hardware model, exception, termination, uptime, the Application Specific Information and the crashed
/// thread's frames. Register state, the VM summary, binary images and every identifier (incident, crashReporterKey,
/// sleepWakeUUID, bootSessionUUID, deviceIdentifierForVendor, …) are never read into it.
public struct CrashReport: Sendable, Equatable {
    public static let bundleID = "io.github.seunggulee1007.reviewgate"

    public var fileName: String
    public var appVersion: String?
    public var buildVersion: String?
    public var osVersion: String?
    public var hardwareModel: String?
    public var exceptionType: String?
    public var signal: String?
    public var exceptionCodes: String?
    public var termination: String?
    public var uptime: Int?
    public var time: String?
    /// The Application Specific Information: the messages (a Swift `fatalError`, an assertion) and the backtraces.
    public var applicationSpecific: [String]
    /// "Thread 0 (com.apple.main-thread)".
    public var crashedThread: String?
    /// The crashed thread's frames, top first: `0  ReviewGate  AppState.open(_:) + 120 (AppState.swift:42)`.
    public var frames: [String]

    /// nil when `text` is not a crash report of ReviewGate's (another app's, or not an `.ips` at all).
    public static func parse(_ text: String, fileName: String, home: String = NSHomeDirectory()) -> CrashReport? {
        let parts = text.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
        guard let headerLine = parts.first, let header = object(String(headerLine)) else { return nil }
        let body = parts.count > 1 ? object(String(parts[1])) ?? [:] : [:]
        let bundleInfo = body["bundleInfo"] as? [String: Any] ?? [:]
        guard (header["bundleID"] as? String ?? bundleInfo["CFBundleIdentifier"] as? String) == bundleID else { return nil }

        let clean = { (value: String?) in value.map { CrashRedactor.redact($0, home: home) } }
        let exception = body["exception"] as? [String: Any] ?? [:]
        let osVersion = body["osVersion"] as? [String: Any]
        let os = header["os_version"] as? String
            ?? osVersion.map { "\($0["train"] as? String ?? "?") (\($0["build"] as? String ?? "?"))" }
        var report = CrashReport(
            fileName: fileName,
            appVersion: clean(header["app_version"] as? String ?? bundleInfo["CFBundleShortVersionString"] as? String),
            buildVersion: clean(header["build_version"] as? String ?? bundleInfo["CFBundleVersion"] as? String),
            osVersion: clean(os),
            hardwareModel: clean(body["modelCode"] as? String),
            exceptionType: clean(exception["type"] as? String),
            signal: clean(exception["signal"] as? String),
            exceptionCodes: clean(exception["codes"] as? String),
            termination: clean(terminationText(body["termination"] as? [String: Any])),
            uptime: (body["uptime"] as? NSNumber)?.intValue,
            time: clean(body["captureTime"] as? String ?? header["timestamp"] as? String),
            applicationSpecific: [],
            crashedThread: nil,
            frames: [])
        report.applicationSpecific = applicationSpecificLines(body, home: home)
        let threads = body["threads"] as? [[String: Any]] ?? []
        let faulting = (body["faultingThread"] as? NSNumber)?.intValue ?? threads.firstIndex { $0["triggered"] as? Bool == true }
        if let faulting, threads.indices.contains(faulting) {
            let thread = threads[faulting]
            let name = thread["queue"] as? String ?? thread["name"] as? String
            report.crashedThread = clean("Thread \(faulting)" + (name.map { " (\($0))" } ?? ""))
            let images = (body["usedImages"] as? [[String: Any]] ?? []).map { $0["name"] as? String ?? "???" }
            let frames = thread["frames"] as? [[String: Any]] ?? []
            report.frames = frames.enumerated().map { CrashRedactor.paths(frameText($0.offset, $0.element, images: images), home: home) }
        }
        return report
    }

    /// The summary lines: `app: 0.6.2 (700)`, `os: …`, `hardware: …`, `exception: …`, `termination: …`, `uptime: …`, `time: …`.
    public var summary: [String] {
        var lines = ["app: ReviewGate \(appVersion ?? "?") (\(buildVersion ?? "?"))", "os: \(osVersion ?? "?")"]
        if let hardwareModel { lines.append("hardware: \(hardwareModel)") }
        if let exceptionType {
            var line = "exception: \(exceptionType)" + (signal.map { " (\($0))" } ?? "")
            if let exceptionCodes { line += " · codes \(exceptionCodes)" }
            lines.append(line)
        }
        if let termination { lines.append("termination: \(termination)") }
        if let uptime { lines.append("uptime: \(uptime) s") }
        if let time { lines.append("time: \(time)") }
        return lines
    }

    /// "EXC_BREAKPOINT (SIGTRAP)" — the issue's title.
    public var headline: String {
        let type = exceptionType ?? "crash"
        return signal.map { "\(type) (\($0))" } ?? type
    }

    /// The whole masked report as text ("Copy Full Report").
    public var text: String {
        var lines = ["ReviewGate crash report (\(fileName))"] + summary
        if !applicationSpecific.isEmpty { lines += ["", "## Application Specific Information"] + applicationSpecific }
        if !frames.isEmpty { lines += ["", "## Crashed thread: \(crashedThread ?? "?")"] + frames }
        return lines.joined(separator: "\n") + "\n"
    }

    private static func object(_ line: String) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
    }

    private static func terminationText(_ termination: [String: Any]?) -> String? {
        guard let termination else { return nil }
        let parts = [termination["namespace"] as? String, (termination["code"] as? NSNumber).map { "\($0)" }]
            .compactMap { $0 }.joined(separator: " ")
        let indicator = termination["indicator"] as? String
        let text = [parts.isEmpty ? nil : parts, indicator].compactMap { $0 }.joined(separator: " · ")
        return text.isEmpty ? nil : text
    }

    /// `asi` (`{"libswiftCore.dylib": ["Fatal error: …"]}`) and `asiBacktraces` (one string of frames each).
    private static func applicationSpecificLines(_ body: [String: Any], home: String) -> [String] {
        var lines: [String] = []
        if let asi = body["asi"] as? [String: Any] {
            for key in asi.keys.sorted() {
                let messages = asi[key] as? [String] ?? (asi[key] as? String).map { [$0] } ?? []
                for message in messages {
                    lines += message.split(separator: "\n").map { CrashRedactor.redact("\(key): \($0)", home: home) }
                }
            }
        }
        for trace in body["asiBacktraces"] as? [String] ?? [] {
            lines += trace.split(separator: "\n").map { CrashRedactor.paths(String($0), home: home) }
        }
        return lines
    }

    private static func frameText(_ index: Int, _ frame: [String: Any], images: [String]) -> String {
        let imageIndex = (frame["imageIndex"] as? NSNumber)?.intValue
        let image = imageIndex.flatMap { images.indices.contains($0) ? images[$0] : nil } ?? "???"
        var line = "\(index)  \(image)  "
        if let symbol = frame["symbol"] as? String {
            line += symbol
            if let location = (frame["symbolLocation"] as? NSNumber)?.intValue { line += " + \(location)" }
        } else {
            line += "+ 0x" + String((frame["imageOffset"] as? NSNumber)?.intValue ?? 0, radix: 16)
        }
        if let file = frame["sourceFile"] as? String {
            // The file name only: the build machine's folders are nobody's business.
            let name = (file as NSString).lastPathComponent
            line += " (\(name)" + ((frame["sourceLine"] as? NSNumber).map { ":\($0)" } ?? "") + ")"
        }
        return line
    }
}

/// Which crash report to offer at launch: the newest `ReviewGate-*.ips` newer than the last one offered (remembered in the
/// app's own defaults), never older than `maxAge`. Only the folder's names and dates are read here; only the picked file
/// is opened — and dropped when it is not ReviewGate's.
public enum CrashReportOffer {
    public struct Candidate: Sendable, Equatable {
        public var name: String
        public var modified: Date

        public init(name: String, modified: Date) {
            self.name = name
            self.modified = modified
        }
    }

    /// macOS's own folder of crash reports.
    public static var defaultDirectory: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DiagnosticReports", isDirectory: true)
    }

    /// A crash older than this is not brought up any more (the first launch with this feature, a long pause).
    public static let maxAge: TimeInterval = 7 * 24 * 3600
    /// The modification date of the last report offered (seconds since 1970).
    public static let lastOfferedKey = "lastOfferedCrashReport"

    public static func isOurs(_ name: String) -> Bool {
        name.hasPrefix("ReviewGate-") && name.hasSuffix(".ips")
    }

    /// The newest candidate newer than `lastOffered` and at most `maxAge` old; nil = nothing to offer. Compared as seconds
    /// since 1970, the way `lastOffered` is kept: a `Date` counts from 2001 in finer steps, so a file's own date read back
    /// from the defaults could be a hair older than the file, and the same report was offered at every launch.
    public static func pick(_ candidates: [Candidate], lastOffered: Date?, now: Date) -> Candidate? {
        candidates
            .filter { isOurs($0.name) && now.timeIntervalSince($0.modified) <= maxAge }
            .filter { candidate in lastOffered.map { candidate.modified.timeIntervalSince1970 > $0.timeIntervalSince1970 } ?? true }
            .max { $0.modified < $1.modified }
    }

    /// ReviewGate's reports in `directory` (names and dates; the files are not opened).
    public static func candidates(in directory: URL) -> [Candidate] {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: directory.path) else { return [] }
        return names.filter(isOurs).compactMap { name in
            let attributes = try? fm.attributesOfItem(atPath: directory.appendingPathComponent(name).path)
            return (attributes?[.modificationDate] as? Date).map { Candidate(name: name, modified: $0) }
        }
    }

    /// At launch: the report to offer, parsed and masked — remembered as offered, so it is offered once (also when it
    /// turns out not to be ours or not readable).
    public static func next(in directory: URL = defaultDirectory, defaults: UserDefaults = .standard, now: Date = Date(),
                            home: String = NSHomeDirectory()) -> CrashReport? {
        let last = defaults.object(forKey: lastOfferedKey) as? Double
        guard let picked = pick(candidates(in: directory), lastOffered: last.map(Date.init(timeIntervalSince1970:)), now: now)
        else { return nil }
        defaults.set(picked.modified.timeIntervalSince1970, forKey: lastOfferedKey)
        guard let text = try? String(contentsOf: directory.appendingPathComponent(picked.name), encoding: .utf8) else { return nil }
        return CrashReport.parse(text, fileName: picked.name, home: home)
    }
}

/// A GitHub issue the app fills in: the title and body go in the new-issue link (`title`, `body`), trimmed so the link
/// stays under `maxURLLength` — the newest log lines and the top frames stay longest — and the whole of it for
/// "Copy Full Report". Every line is masked when the draft is made.
public struct IssueDraft: Sendable, Equatable {
    public struct Block: Sendable, Equatable {
        public var heading: String
        public var lines: [String]
        /// A log keeps its end (the newest lines); frames keep their start (the top of the stack).
        public var keepsEnd: Bool
        /// Lines trimming leaves.
        public var minLines: Int
        /// How many lines trimming took out.
        public var trimmed = 0

        public init(heading: String, lines: [String], keepsEnd: Bool = false, minLines: Int = 0) {
            self.heading = heading
            self.lines = lines
            self.keepsEnd = keepsEnd
            self.minLines = minLines
        }
    }

    /// GitHub's new-issue page takes about 8 KB of link; this leaves room.
    public static let maxURLLength = 7000

    public var title: String
    public var summary: [String]
    /// In order of importance: trimming starts at the last.
    public var blocks: [Block]

    public init(title: String, summary: [String], blocks: [Block]) {
        self.title = title
        self.summary = summary
        self.blocks = blocks
    }

    /// The crash of the previous run, with the diagnostics (`EngineDiagnostics.text()`) after it.
    public static func crash(_ report: CrashReport, diagnostics: String, home: String = NSHomeDirectory()) -> IssueDraft {
        var blocks = [Block(heading: "Application Specific Information", lines: report.applicationSpecific, minLines: 3),
                      Block(heading: "Crashed thread: \(report.crashedThread ?? "?")", lines: report.frames, minLines: 8)]
        blocks += diagnosticsBlocks(diagnostics, home: home)
        return IssueDraft(title: "Crash: \(report.headline) — ReviewGate \(report.appVersion ?? "?") (\(report.buildVersion ?? "?"))",
                          summary: report.summary, blocks: blocks)
    }

    /// The engine stopped or did not start (the window's banner): what it said, then the diagnostics.
    public static func engineStopped(app: String, message: String, detail: String?, code: String?, diagnostics: String,
                                     home: String = NSHomeDirectory()) -> IssueDraft {
        var summary = ["app: \(app)", "message: \(message)"]
        if let detail, !detail.isEmpty { summary.append("detail: \(detail)") }
        if let code { summary.append("code: \(code)") }
        return IssueDraft(title: "Engine stopped — \(app)", summary: summary.map { CrashRedactor.redact($0, home: home) },
                          blocks: diagnosticsBlocks(diagnostics, home: home))
    }

    /// The diagnostics text as two blocks: the versions and state, then the recent log (trimmed first, oldest lines first).
    static func diagnosticsBlocks(_ text: String, home: String) -> [Block] {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map { CrashRedactor.redact(String($0), home: home) }
        let trimmed = lines.last == "" ? Array(lines.dropLast()) : lines
        guard let logStart = trimmed.firstIndex(where: { $0.hasPrefix("## recent log") }) else {
            return [Block(heading: "Diagnostics", lines: trimmed)]
        }
        var head = Array(trimmed[..<logStart])
        while head.last == "" { head.removeLast() }   // the blank line before "## recent log"
        return [Block(heading: "Diagnostics", lines: head),
                Block(heading: "Recent log", lines: Array(trimmed[(logStart + 1)...]), keepsEnd: true)]
    }

    /// The issue's text (Markdown): a note, the summary, then each block in a code fence.
    public var body: String {
        var out = ["_Filled in by ReviewGate — home folders and identifiers are masked. Review it, add what you were doing, then submit._",
                   ""]
        out += summary.map { "- \($0)" }
        var anyTrimmed = false
        for block in blocks where !block.lines.isEmpty || block.trimmed > 0 {
            out += ["", "### \(block.heading)", "```"]
            if block.trimmed > 0, block.keepsEnd { out.append("… (\(block.trimmed) earlier lines)") }
            out += block.lines.map { $0.replacingOccurrences(of: "```", with: "'''") }
            if block.trimmed > 0, !block.keepsEnd { out.append("… (\(block.trimmed) more lines)") }
            out.append("```")
            anyTrimmed = anyTrimmed || block.trimmed > 0
        }
        if anyTrimmed { out += ["", "_Trimmed to fit the link — ReviewGate's “Copy Full Report” has all of it._"] }
        return out.joined(separator: "\n") + "\n"
    }

    /// The whole draft, untrimmed ("Copy Full Report").
    public var fullText: String { "\(title)\n\n\(body)" }

    /// The new-issue link with `title` and `body` filled in, at most `maxLength` characters.
    public func url(newIssue: URL, maxLength: Int = maxURLLength) -> URL {
        var draft = self
        var link = draft.link(newIssue)
        var index = draft.blocks.count - 1
        while link.count > maxLength, index >= 0 {
            if draft.blocks[index].lines.count > draft.blocks[index].minLines {
                if draft.blocks[index].keepsEnd { draft.blocks[index].lines.removeFirst() } else { draft.blocks[index].lines.removeLast() }
                draft.blocks[index].trimmed += 1
                link = draft.link(newIssue)
            } else {
                index -= 1
            }
        }
        // Still too long (very long lines): the body is cut.
        var body = draft.body
        while link.count > maxLength, !body.isEmpty {
            body = String(body.prefix(body.count * 9 / 10))
            link = Self.link(newIssue, title: draft.title, body: body + "\n…")
        }
        return URL(string: link) ?? newIssue
    }

    private func link(_ newIssue: URL) -> String { Self.link(newIssue, title: title, body: body) }

    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    private static func link(_ newIssue: URL, title: String, body: String) -> String {
        let encode = { (value: String) in value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? "" }
        return "\(newIssue.absoluteString)?title=\(encode(title))&body=\(encode(body))"
    }
}
