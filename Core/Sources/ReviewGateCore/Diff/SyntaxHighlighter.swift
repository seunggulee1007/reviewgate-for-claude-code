import AppKit
import Foundation
import Highlightr
import SwiftUI

/// Highlight.js-based syntax colouring for diff rows and the full-file view (docs/M8-API.md).
/// All Highlightr / JavaScriptCore state lives inside the actor; callers only ever receive `AttributedString`s
/// carrying SwiftUI `foregroundColor` / `font` attributes (light theme "intellij-light", dark theme "darcula" — IntelliJ's colours,
/// monospaced system font 12).
public actor SyntaxHighlighter {
    public static let shared = SyntaxHighlighter()

    public static let fontSize: CGFloat = 12
    public static let lightTheme = "intellij-light"
    public static let darkTheme = "darcula"
    /// `highlightDocument` gives up on documents longer than this and returns plain lines.
    public static let maxDocumentLines = 20_000
    /// A line longer than this (a minified svg or json) is not run through highlight.js: it stays plain, and so does a document that has one.
    public static let maxLineLength = 10_000

    static func hasLongLine(_ text: String) -> Bool {
        var run = 0
        for unit in text.utf16 {
            if unit == 10 { run = 0 } else { run += 1; if run > maxLineLength { return true } }
        }
        return false
    }

    /// Names are highlight.js's, as bundled in Highlightr 2.3.0 (highlight.js 11.11). The same paths map on Windows to Monaco
    /// ids: docs/syntax-language-spec.json is the spec both sides' tests check. No grammar in the bundle: zig, hcl (ini stands
    /// in for it), svelte / vue (xml stands in).
    static let languageByExtension: [String: String] = [
        "swift": "swift",
        "ts": "typescript", "tsx": "typescript", "mts": "typescript", "cts": "typescript",
        "js": "javascript", "jsx": "javascript", "mjs": "javascript", "cjs": "javascript",
        "json": "json", "jsonc": "json", "json5": "json", "geojson": "json", "webmanifest": "json",
        "java": "java", "kt": "kotlin", "kts": "kotlin", "groovy": "groovy", "gvy": "groovy", "gradle": "groovy",
        "py": "python", "pyi": "python", "pyw": "python", "go": "go", "rs": "rust",
        "rb": "ruby", "rake": "ruby", "gemspec": "ruby", "podspec": "ruby", "php": "php",
        "c": "c", "h": "c", "cpp": "cpp", "cc": "cpp", "cxx": "cpp", "c++": "cpp", "hpp": "cpp", "hh": "cpp", "hxx": "cpp", "h++": "cpp",
        "m": "objectivec", "mm": "objectivec", "cs": "csharp", "csx": "csharp",
        "fs": "fsharp", "fsx": "fsharp", "fsi": "fsharp", "dart": "dart", "lua": "lua", "pl": "perl", "pm": "perl", "r": "r",
        "scala": "scala", "sc": "scala", "sbt": "scala", "ex": "elixir", "exs": "elixir", "erl": "erlang", "hrl": "erlang",
        "hs": "haskell", "lhs": "haskell", "ml": "ocaml", "mli": "ocaml", "clj": "clojure", "cljs": "clojure", "cljc": "clojure", "edn": "clojure",
        "jl": "julia", "vb": "vbnet", "pas": "delphi", "tcl": "tcl", "tex": "latex", "vim": "vim",
        "sh": "bash", "zsh": "bash", "bash": "bash", "ksh": "bash", "fish": "bash",
        "ps1": "powershell", "psm1": "powershell", "psd1": "powershell", "bat": "dos", "cmd": "dos",
        "yaml": "yaml", "yml": "yaml", "toml": "ini", "ini": "ini", "cfg": "ini", "conf": "ini", "properties": "properties",
        "env": "ini", "editorconfig": "ini", "npmrc": "ini", "gitconfig": "ini", "tf": "ini", "tfvars": "ini", "hcl": "ini",
        "xml": "xml", "plist": "xml", "xib": "xml", "storyboard": "xml", "svg": "xml", "xsd": "xml", "xsl": "xml", "xslt": "xml",
        "xaml": "xml", "csproj": "xml", "props": "xml", "targets": "xml", "entitlements": "xml", "xcconfig": "properties",
        "html": "xml", "htm": "xml", "xhtml": "xml", "vue": "xml", "svelte": "xml",
        "css": "css", "scss": "scss", "sass": "scss", "less": "less", "hbs": "handlebars", "erb": "erb", "twig": "twig",
        "md": "markdown", "markdown": "markdown", "sql": "sql", "graphql": "graphql", "gql": "graphql", "proto": "protobuf",
        "nix": "nix", "cmake": "cmake", "mk": "makefile", "dockerfile": "dockerfile", "nginx": "nginx",
        "diff": "diff", "patch": "diff",
    ]
    static let languageByFileName: [String: String] = [
        "dockerfile": "dockerfile", "containerfile": "dockerfile", "makefile": "makefile", "gnumakefile": "makefile",
        "cmakelists.txt": "cmake", "nginx.conf": "nginx", "jenkinsfile": "groovy",
        "rakefile": "ruby", "gemfile": "ruby", "podfile": "ruby", "fastfile": "ruby", "brewfile": "ruby",
        ".gitignore": "bash", ".gitattributes": "bash", ".dockerignore": "bash", ".npmignore": "bash",
        ".editorconfig": "ini", ".npmrc": "ini", ".prettierrc": "json", ".babelrc": "json", "pipfile": "ini", "vagrantfile": "ruby", ".gitconfig": "ini", ".env": "ini",
        ".bashrc": "bash", ".bash_profile": "bash", ".bash_aliases": "bash", ".zshrc": "bash", ".zprofile": "bash",
        ".zshenv": "bash", ".profile": "bash",
    ]
    /// Names that start a family: `Dockerfile.dev`, `.env.local`.
    static let languageByNamePrefix: [(prefix: String, language: String)] = [("dockerfile.", "dockerfile"), (".env.", "ini")]

    private final class Box { let value: AttributedString; init(_ v: AttributedString) { value = v } }

    private var light: Highlightr?
    private var dark: Highlightr?
    private let cache = NSCache<NSString, Box>()
    // MARK: wave7 w7-state — §45.2: the line cache is bounded by bytes, not only by count
    /// The cache's byte budget (`entryCost` per line); NSCache evicts beyond it.
    public static let cacheCostLimit = 24 * 1024 * 1024

    /// The app uses `shared`; a test makes its own so nothing else queues on it while it measures.
    init() {
        cache.countLimit = 50_000
        cache.totalCostLimit = Self.cacheCostLimit
    }

    /// About what one cached line holds: the key (UTF-16), the text and its runs' attribute containers.
    static func entryCost(line: String, runs: Int) -> Int {
        64 + line.utf16.count * 2 + line.utf8.count + runs * 96
    }

    /// Drops every cached line (a project closed, a review round ended): the next diff colours its lines anew.
    public func clear() {
        cache.removeAllObjects()
    }

    /// Test seams: the byte budget, and whether a line is cached.
    var costLimit: Int { cache.totalCostLimit }

    func isCached(_ line: String, language: String, dark: Bool) -> Bool {
        cache.object(forKey: "\(language)|\(dark ? 1 : 0)|\(line)" as NSString) != nil
    }

    // MARK: - Language

    /// Highlight.js language name for a path, by extension (or `Dockerfile`, `Makefile`, dotfiles ... by name); nil => plain.
    public func language(forPath path: String) -> String? {
        let name = (path as NSString).lastPathComponent
        let lower = name.lowercased()
        if let byName = Self.languageByFileName[lower] { return byName }
        let ext = (name as NSString).pathExtension.lowercased()
        if let byExt = Self.languageByExtension[ext] { return byExt }   // the real extension wins over a prefix: `.env.d.ts` is TypeScript
        return Self.languageByNamePrefix.first(where: { lower.hasPrefix($0.prefix) })?.language
    }

    // MARK: - Highlighting

    /// Per-line highlighting (each line on its own, so multi-line tokens are not carried over). Results are
    /// cached by (language, theme, line); unknown language or a highlighter failure yields plain text.
    public func highlightLines(_ lines: [String], language: String?, dark: Bool) async -> [AttributedString] {
        highlightLinesNow(lines, language: language, dark: dark)
    }

    /// wave2 mac-diff: `highlightLines` with the CPU time this thread spent on it — not the wall clock, so a loaded machine
    /// or another caller queued on the actor does not count (SyntaxHighlighterTests' regression bound).
    func cpuTimedHighlightLines(_ lines: [String], language: String?, dark: Bool) -> (lines: [AttributedString], cpuSeconds: Double) {
        _ = highlighter(dark: dark)   // the one-time Highlightr / theme setup is not per-line cost
        let start = Self.threadCPUSeconds()
        let out = highlightLinesNow(lines, language: language, dark: dark)
        return (out, Self.threadCPUSeconds() - start)
    }

    /// CPU time of the calling thread.
    static func threadCPUSeconds() -> Double {
        var ts = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts)
        return Double(ts.tv_sec) + Double(ts.tv_nsec) / 1e9
    }

    /// The body of `highlightLines`, synchronous: one actor job from the first line to the last.
    private func highlightLinesNow(_ lines: [String], language: String?, dark: Bool) -> [AttributedString] {
        guard let language, let hl = highlighter(dark: dark) else {
            return lines.map { Self.plain($0) }
        }
        var out: [AttributedString] = []
        out.reserveCapacity(lines.count)
        for (i, line) in lines.enumerated() {
            if i % 64 == 0, Task.isCancelled {
                out.append(contentsOf: lines[i...].map { Self.plain($0) })
                break
            }
            if line.isEmpty || line.utf16.count > Self.maxLineLength { out.append(Self.plain(line)); continue }
            let key = "\(language)|\(dark ? 1 : 0)|\(line)" as NSString
            if let hit = cache.object(forKey: key) { out.append(hit.value); continue }
            // wave2 mac-diff: each line's JavaScriptCore / AppKit temporaries go when the line is done, not at the end of a
            // 3 000-line job.
            let value = autoreleasepool { hl.highlight(line, as: language).map { Self.convert($0, dark: dark) } ?? Self.plain(line) }
            cache.setObject(Box(value), forKey: key, cost: Self.entryCost(line: line, runs: value.runs.count))   // wave7: by bytes
            out.append(value)
        }
        return out
    }

    /// Whole-document highlighting split into lines, so tokens spanning lines (block comments, multi-line
    /// strings) keep their colour. Falls back to plain lines for unknown languages, huge documents, or when
    /// the highlighter's output does not line up with the input.
    public func highlightDocument(_ text: String, language: String?, dark: Bool) async -> [AttributedString] {
        let lines = Self.splitLines(text)
        guard let language, lines.count <= Self.maxDocumentLines, !Self.hasLongLine(text), let hl = highlighter(dark: dark),
              let ns = hl.highlight(text, as: language) else {
            return lines.map { Self.plain($0) }
        }
        let str = ns.string as NSString
        var result: [AttributedString] = []
        result.reserveCapacity(lines.count)
        var start = 0
        let length = str.length
        while start <= length {
            let nl = str.range(of: "\n", options: [], range: NSRange(location: start, length: length - start))
            let end = nl.location == NSNotFound ? length : nl.location
            if end == length, start == length, !result.isEmpty { break }   // trailing newline: no extra empty line
            result.append(Self.convert(ns.attributedSubstring(from: NSRange(location: start, length: end - start)), dark: dark))
            if nl.location == NSNotFound { break }
            start = nl.location + nl.length
        }
        guard result.count == lines.count else {
            return lines.map { Self.plain($0) }
        }
        return result
    }

    /// MARK: file-edit (§83): the same colours as `highlightDocument` for the text view of the editor, as offsets in `text`;
    /// empty where that one gives plain lines.
    public func colorRuns(_ text: String, language: String?, dark: Bool) -> SyntaxRuns {
        guard let language, !Self.hasLongLine(text), let hl = highlighter(dark: dark), let ns = hl.highlight(text, as: language),
              ns.length == (text as NSString).length else { return SyntaxRuns() }
        var runs: [SyntaxRuns.Run] = []
        ns.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: ns.length)) { value, range, _ in
            guard let color = value as? NSColor, let c = (dark ? Self.legibleOnDark(color) : color).usingColorSpace(.sRGB) else { return }
            let rgb = UInt32((c.redComponent * 255).rounded()) << 16 | UInt32((c.greenComponent * 255).rounded()) << 8
                | UInt32((c.blueComponent * 255).rounded())
            if let last = runs.last, last.rgb == rgb, last.end == range.location { runs[runs.count - 1].end = NSMaxRange(range) }
            else { runs.append(SyntaxRuns.Run(start: range.location, end: NSMaxRange(range), rgb: rgb)) }
        }
        return SyntaxRuns(runs: runs)
    }

    // MARK: - Internals

    private func highlighter(dark: Bool) -> Highlightr? {
        if dark, let dark = self.dark { return dark }
        if !dark, let light = self.light { return light }
        guard let hl = Highlightr() else { return nil }
        hl.ignoreIllegals = true
        guard hl.setTheme(to: dark ? Self.darkTheme : Self.lightTheme) else { return nil }
        hl.theme.setCodeFont(NSFont.monospacedSystemFont(ofSize: Self.fontSize, weight: .regular))
        if dark { self.dark = hl } else { self.light = hl }
        return hl
    }

    private static let plainFont = Font.system(size: fontSize, design: .monospaced)

    static func plain(_ line: String) -> AttributedString {
        var s = AttributedString(line)
        s.swiftUI.font = plainFont
        return s
    }

    /// Rebuilds the AppKit-attributed result with SwiftUI `foregroundColor` / `font` attributes only, so
    /// `Text(AttributedString)` renders it and nothing non-Sendable is carried along.
    static func convert(_ ns: NSAttributedString, dark: Bool = false) -> AttributedString {
        var attr = AttributedString()
        let text = ns.string as NSString
        ns.enumerateAttributes(in: NSRange(location: 0, length: ns.length)) { attrs, range, _ in
            var piece = AttributedString(text.substring(with: range))
            if let color = attrs[.foregroundColor] as? NSColor {
                piece.swiftUI.foregroundColor = Color(nsColor: dark ? legibleOnDark(color) : color)
            }
            if let font = attrs[.font] as? NSFont { piece.swiftUI.font = Font(font) } else { piece.swiftUI.font = plainFont }
            attr.append(piece)
        }
        return attr
    }

    /// The least luminance a grey (a comment) keeps in the dark theme. Darcula's #808080 comments sat at ~3 : 1 on an
    /// added or removed line's green / red tint and under 2 : 1 on a changed part's mark; lifted to this they read on both.
    static let darkGreyMinLuminance: CGFloat = 0.34

    /// `color`, or for a grey darker than `darkGreyMinLuminance` the lighter grey at it. Coloured tokens keep their colour.
    static func legibleOnDark(_ color: NSColor) -> NSColor {
        guard let c = color.usingColorSpace(.sRGB) else { return color }
        let r = c.redComponent, g = c.greenComponent, b = c.blueComponent
        guard max(r, g, b) - min(r, g, b) < 0.08 else { return color }   // not a grey
        let lum = relativeLuminance(r, g, b)
        guard lum < darkGreyMinLuminance else { return color }
        // sRGB level whose linear value is the target luminance (a grey's luminance is its linear level).
        let target = darkGreyMinLuminance
        let level = target <= 0.0031308 ? target * 12.92 : 1.055 * pow(target, 1 / 2.4) - 0.055
        return NSColor(srgbRed: level, green: level, blue: level, alpha: c.alphaComponent)
    }

    static func relativeLuminance(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGFloat {
        func lin(_ v: CGFloat) -> CGFloat { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }

    static func splitLines(_ text: String) -> [String] {
        var lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        if lines.count > 1, lines.last == "" { lines.removeLast() }
        return lines
    }
}
