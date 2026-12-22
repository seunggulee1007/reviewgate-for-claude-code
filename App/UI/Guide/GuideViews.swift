import SwiftUI
import ReviewGateCore

// MARK: guide — docs/PROTOCOL.md §79.7 on the Mac: the guide on screen. A level's mark before a file's name in the lists,
// the round's overview above them, the file's summary in the diff header's "Why it changed" slot, a compact row above each
// block of the diff (its risks and syntax notes open in place), a ▲ beside a line a risk names, and the guide's commands
// (write, stop, the quick actions). The model's text is plain text: never rendered as Markdown.

/// The words of a level (its mark's tooltip and accessibility).
enum GuideWords {
    static func level(_ level: GuideLevel) -> String {
        switch level {
        case .routine: String(localized: "Nothing notable")
        case .check: String(localized: "Check")
        case .risk: String(localized: "Risk")
        }
    }
}

/// A level's mark: routine a faint dot, check ●, risk ▲ — the risk colours.
struct GuideLevelMark: View {
    let level: GuideLevel

    var body: some View {
        Group {
            switch level {
            case .routine:
                Circle().fill(Color.secondary.opacity(0.4)).frame(width: 5, height: 5)
            case .check:
                Circle().fill(Color.orange).frame(width: 7, height: 7)
            case .risk:
                Image(systemName: "triangle.fill").font(.system(size: 8, weight: .bold)).foregroundStyle(.red)
            }
        }
        .frame(width: 10, height: 10)
        .accessibilityElement()
        .accessibilityLabel(Text(verbatim: GuideWords.level(level)))
    }
}

/// The lists' mark (sidebar and drawer rows): the file's level before its name — nothing for a routine one; its summary is
/// the tooltip.
struct GuideListMark: View {
    @Environment(AppState.self) private var store
    let path: String

    var body: some View {
        if let head = store.guide.head(for: path), head.level != .routine {
            GuideLevelMark(level: head.level)
                .help(Text(verbatim: head.summary))
                .accessibilityLabel(Text("Guide") + Text(verbatim: ": \(GuideWords.level(head.level)) — \(head.summary)"))
                .accessibilityIdentifier("Guide level \(path)")
        }
    }
}

// MARK: - The file header's line

/// §79.7: the file's guide in the diff header, in the "Why it changed" slot — its level and summary on up to two lines (the
/// whole text as the tooltip; a click shows all of it, another two lines again). Without a guide: "Writing the guide…" while it is written, "Couldn't
/// write the guide · Retry" when the latest run on this version left it out (a `stale` run: "The code changed while it was
/// writing, so no guide was written · Retry"), "No guide · Write" when nothing wrote it (a
/// review restored after a restart, files that came outside a turn: no automatic guide, §79.1).
struct GuideHeaderLine: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let file: ChangedFile
    @State private var expanded = false
    @State private var refusal: String?

    static func isShown(for file: ChangedFile, store: AppState) -> Bool {
        guard store.guide.isAvailable else { return false }
        return store.guide.head(for: file.path) != nil || store.guide.status(for: file.path) != .none || store.guide.isUnwritten(file.path)
    }

    var body: some View {
        Group {
            if let head = store.guide.head(for: file.path) {
                summary(head)
            } else {
                switch store.guide.status(for: file.path) {
                case .writing: writing
                case .failed: failed
                case .none:
                    if store.guide.isUnwritten(file.path) {
                        GuideUnwrittenLink(path: file.path, refusal: $refusal)
                            .padding(.horizontal, 12).padding(.vertical, 5)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.wash(colorScheme, light: 0.04, dark: 0.07))
        .onChange(of: file.path) { _, _ in
            expanded = false
            refusal = nil
        }
    }

    private func summary(_ head: GuideFileHead) -> some View {
        Button {
            expanded.toggle()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                GuideLevelMark(level: head.level)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                Text(verbatim: head.summary)
                    .font(.caption)
                    .lineLimit(expanded ? nil : 2)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if head.known {
                    Text("Risks only").font(.caption2).foregroundStyle(.secondary).fixedSize()
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12).padding(.vertical, 5)
        .help(Text(verbatim: head.summary))
        .contextMenu { GuideFileMenuItems(path: file.path) }
        .accessibilityLabel(Text("Guide") + Text(verbatim: ": \(GuideWords.level(head.level)) — \(head.summary)"))
        .accessibilityHint(expanded ? Text("Shows two lines") : Text("Shows the whole summary"))
        .accessibilityIdentifier("Guide summary")
    }

    /// Quiet: no spinner.
    private var writing: some View {
        Text("Writing the guide…")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .help("The guide of this file is being written beside your work")
            .accessibilityIdentifier("Guide writing")
    }

    private var failed: some View {
        let blocker = store.guideFileBlocker
        let reason = GuideText.runError(store.guide.run?.error)
        // A run that wrote none of its files because the code changed under it (`stale`, §79.2) says so in its own words.
        let stale = store.guide.run?.error == "stale"
        return HStack(spacing: 6) {
            Button(stale ? LocalizedStringKey("The code changed while it was writing, so no guide was written · Retry")
                         : LocalizedStringKey("Couldn't write the guide · Retry")) {
                Task { refusal = await store.guide.start(paths: [file.path]) }
            }
            .buttonStyle(.link)
            .font(.caption)
            .disabled(blocker != nil)
            .help(blocker ?? reason.map { String(localized: "Write this file's guide again — \($0)") } ?? String(localized: "Write this file's guide again"))
            .accessibilityIdentifier("Guide retry")
            if let refusal {
                Text(verbatim: refusal).font(.caption).foregroundStyle(.orange).lineLimit(1).help(Text(verbatim: refusal))
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 5)
    }
}

// MARK: - Files without a guide

/// The guide's words for a file nothing wrote a guide for.
enum GuideUnwrittenWords {
    /// Why there is none: the automatic guide comes only after a turn (§79.1).
    static var why: String {
        String(localized: "Guides are written by themselves only when a turn ends — not for a review restored after a restart, files that came in outside a turn, or with automatic guides off")
    }

    /// "해설 없음 · 쓰기" / "해설 없는 파일 N개 · 모두 쓰기": what is said, and the link.
    static func parts(_ line: String) -> (said: String, link: String) {
        let parts = line.components(separatedBy: " · ")
        return (parts.first ?? line, parts.count > 1 ? parts[parts.count - 1] : line)
    }
}

/// "No guide · Write" — quiet: the file has no guide and nothing writes it; the link writes it (`guide_start {paths}`), off
/// with its reason. `select`: the code browser's, which shows the file in the review first ("해설 쓰는 중…" there).
struct GuideUnwrittenLink: View {
    @Environment(AppState.self) private var store
    let path: String
    @Binding var refusal: String?
    var select = false

    var body: some View {
        let blocker = store.guideFileBlocker
        let words = GuideUnwrittenWords.parts(String(localized: "No guide · Write"))
        HStack(spacing: 4) {
            Text(verbatim: words.said).foregroundStyle(.secondary).help(GuideUnwrittenWords.why)
            Text(verbatim: "·").foregroundStyle(.tertiary).accessibilityHidden(true)
            Button {
                if select { store.selectFile(path: path) }
                Task { refusal = await store.guide.start(paths: [path]) }
            } label: { Text(verbatim: words.link) }
                .buttonStyle(.link)
                .disabled(blocker != nil)
                .help(blocker ?? String(localized: "Write this file's guide — beside your work, read-only"))
                .accessibilityLabel(Text("Write the file's guide"))
                .accessibilityIdentifier("Guide write unwritten")
            if let refusal {
                Text(verbatim: refusal).foregroundStyle(.orange).lineLimit(1).help(Text(verbatim: refusal))
            }
        }
        .font(.caption)
        .lineLimit(1)
        .fixedSize(horizontal: select, vertical: false)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Guide unwritten")
    }
}

/// §79.7: under the overview above the lists (sidebar and drawer) — the files without a guide while no run is live,
/// "해설 없는 파일 N개 · 모두 쓰기" (`guide_start {}`); the tooltip says why none was written. Hidden with none.
struct GuideUnwrittenLine: View {
    @Environment(AppState.self) private var store
    @State private var refusal: String?
    var horizontalPadding: CGFloat = 10

    var body: some View {
        let count = store.guide.unwritten.count
        if count > 0 {
            let blocker = store.guideStartBlocker
            let words = GuideUnwrittenWords.parts(String(localized: "\(count) files without a guide · Write all"))
            HStack(spacing: 4) {
                Image(systemName: "text.book.closed").font(.caption2).foregroundStyle(.secondary).accessibilityHidden(true)
                Text(verbatim: words.said).foregroundStyle(.secondary).help(GuideUnwrittenWords.why)
                Text(verbatim: "·").foregroundStyle(.tertiary).accessibilityHidden(true)
                Button { Task { refusal = await store.guide.start() } } label: { Text(verbatim: words.link) }
                    .buttonStyle(.link)
                    .disabled(blocker != nil)
                    .help(blocker ?? String(localized: "Write a guide for the files that have none — beside your work, read-only"))
                    .accessibilityIdentifier("Guide write all unwritten")
                if let refusal {
                    Text(verbatim: refusal).foregroundStyle(.orange).lineLimit(1).help(Text(verbatim: refusal))
                }
                Spacer(minLength: 0)
            }
            .font(.caption)
            .lineLimit(1)
            .padding(.horizontal, horizontalPadding).padding(.vertical, 3)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Guide unwritten files")
            .onChange(of: count) { _, _ in refusal = nil }
        }
    }
}

/// §79.7: a review file opened in the code browser (the folder tree, Go to File, Search Everywhere, Recent Files) — its
/// guide is read in the review's diff: "리뷰 diff에서 해설 보기" selects it there; with none, "해설 없음 · 쓰기" writes it
/// and shows it there.
struct GuideBrowserLink: View {
    @Environment(AppState.self) private var store
    let path: String
    @State private var refusal: String?

    var body: some View {
        if store.guide.isAvailable, let file = store.changedFile(path: path) {
            if store.guide.head(for: file.path) != nil {
                Button("See the guide in the review diff", systemImage: "text.book.closed") { store.selectFile(path: file.path) }
                    .buttonStyle(.link)
                    .font(.caption)
                    .fixedSize()
                    .help("This file is in the review — its guide (what each change does, its risks and syntax notes) is read in the review's diff")
                    .accessibilityIdentifier("Guide in review diff")
            } else if store.guide.unwritten.contains(file.path) {   // none written, or the last run failed on it
                GuideUnwrittenLink(path: file.path, refusal: $refusal, select: true)
            }
        }
    }
}

// MARK: - The round's overview

/// §79.7: what the turn's change was about as a whole, above the lists (sidebar and drawer) — its first line; a click shows
/// every line. Hidden when there is none. §81.3: opened, a file name in it that names one review file is a link to that
/// file's first change (Back returns), and the line's book icon shows the first line again, as a click on the text no
/// longer can (as Windows: the folded line is one button, its names plain).
struct GuideOverviewLine: View {
    @Environment(AppState.self) private var store
    @State private var expanded = false
    var horizontalPadding: CGFloat = 10

    var body: some View {
        let lines = store.guide.overview
        if !lines.isEmpty {
            let paths = store.changedFiles.map(\.path)
            let pieces = lines.map { GuideOverviewLinks.pieces($0, paths: paths) }
            let named = GuideOverviewLinks.files(pieces)
            Group {
                if named.isEmpty || !expanded {
                    // Nothing to open, or folded: the whole line shows every line or the first one.
                    Button { expanded.toggle() } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            icon
                            text(pieces, links: false)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(Text(verbatim: lines.joined(separator: "\n")))
                    .accessibilityLabel(Text("Guide") + Text(verbatim: ": " + lines.joined(separator: " ")))
                    .accessibilityHint(expanded ? Text("Shows the first line") : Text("Shows every line"))
                } else {
                    // The names are links (a SwiftUI `Text`'s, as a table cell's in the chat): the text is no button, the
                    // book is the line's toggle. Each part keeps its own tooltip (none on the row, which would hide them).
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Button { expanded.toggle() } label: { icon.contentShape(Rectangle()) }
                            .buttonStyle(.plain)
                            .help(expanded ? Text("Shows the first line") : Text("Shows every line"))
                            .accessibilityLabel(expanded ? Text("Shows the first line") : Text("Shows every line"))
                        text(pieces, links: true)
                            .environment(\.openURL, OpenURLAction { url in
                                guard let target = ChatLinks.fileTarget(url) else { return .discarded }
                                store.openReviewLink(path: target.path, line: nil)   // its first change; Back (⌃-) returns
                                return .handled
                            })
                            .help(Text(verbatim: lines.joined(separator: "\n")))
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(Text("Guide") + Text(verbatim: ": " + lines.joined(separator: " ")))
                            .accessibilityActions {
                                ForEach(named, id: \.self) { path in
                                    Button(String(localized: "Open \(path)")) { store.openReviewLink(path: path, line: nil) }
                                }
                            }
                    }
                }
            }
            .padding(.horizontal, horizontalPadding).padding(.vertical, 4)
            .contextMenu {
                GuideListMenuItems()
                if !named.isEmpty {
                    Divider()
                    ForEach(named, id: \.self) { path in
                        Button(String(localized: "Open \(path)"), systemImage: "arrow.right.circle") {
                            store.openReviewLink(path: path, line: nil)
                        }
                        .help(String(localized: "Opens it at its first change — Back (⌃-) returns"))
                    }
                }
            }
            .accessibilityIdentifier("Guide overview")
        }
    }

    private var icon: some View {
        Image(systemName: "text.book.closed")
            .font(.caption2)
            .foregroundStyle(.secondary)
    }

    /// The first line (cut), or every line; with `links`, a name of one review file in it is a link (its file at its first
    /// change).
    private func text(_ pieces: [[GuideOverviewLinks.Piece]], links: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if expanded {
                ForEach(Array(pieces.enumerated()), id: \.offset) { _, line in
                    Text(Self.linked(line, links: links)).fixedSize(horizontal: false, vertical: true)
                }
            } else if let first = pieces.first {
                Text(Self.linked(first, links: links)).lineLimit(1).truncationMode(.tail)
            }
        }
        .font(.caption)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The model's text as plain text (never Markdown), its names linked in-app (`ChatLinks.fileURL`).
    static func linked(_ pieces: [GuideOverviewLinks.Piece], links: Bool = true) -> AttributedString {
        var out = AttributedString()
        for piece in pieces {
            var part = AttributedString(piece.text)
            if links, let path = piece.path { part.link = ChatLinks.fileURL(path: path, line: nil) }
            out += part
        }
        return out
    }
}

// MARK: - Commands

/// A guide action from a menu ("해설 쓰기", "해설 다시 쓰기", "해설 멈추기"). The menu is gone by the time the engine answers,
/// so a refusal the blockers could not see (another side run holds its place, a run started meanwhile…) says why in a
/// toast — as the header's "다시" says it on its line.
@MainActor
enum GuideMenuAction {
    /// `refusal`: what `GuideStore.start` / `cancel` answered (nil: it went ahead).
    static func say(_ refusal: String?) {
        guard let refusal else { return }
        Toast.show(refusal, systemImage: "exclamationmark.triangle.fill")
    }
}

/// The list's "⋯": Write the guide (the files without one) or, while it is written, Stop the guide.
struct GuideListMenuItems: View {
    @Environment(AppState.self) private var store

    var body: some View {
        if store.guide.isRunning {
            Button("Stop the guide", systemImage: "stop.circle") { Task { GuideMenuAction.say(await store.guide.cancel()) } }
                .help("Stop writing the guide — the files it wrote keep theirs")
                .accessibilityIdentifier("Stop the guide")
        } else {
            let blocker = store.guideStartBlocker
            Button("Write the guide", systemImage: "text.book.closed") { Task { GuideMenuAction.say(await store.guide.start()) } }
                .disabled(blocker != nil)
                .help(blocker ?? String(localized: "Write a guide for the files that have none — beside your work, read-only"))
                .accessibilityIdentifier("Write the guide")
        }
    }
}

/// §79.7's quick actions on a file's guide (its header line, its block rows' menu, the diff header's "⋯").
struct GuideFileMenuItems: View {
    @Environment(AppState.self) private var store
    @AppStorage(AppSettings.Key.guideShowInDiff) private var showInDiff = true
    let path: String

    /// Whether "이 언어는 잘 알아요" is in the menu: the file's language is one the guide names and not known yet.
    static func offersKnow(_ store: AppState, path: String) -> Bool {
        guard let language = store.guide.state?.head(for: path)?.language, GuideLanguage.named(language) != nil else { return false }
        return !store.guide.isKnown(language)
    }

    var body: some View {
        if let language = store.guide.state?.head(for: path)?.language, let known = GuideLanguage.named(language),
           !store.guide.isKnown(language) {
            Button("I know this language", systemImage: "checkmark.seal") { Self.know(language) }
                .help(String(localized: "Files in \(known.name) get only their summary and risks from now on (Settings › Review › Guide)"))
                .accessibilityIdentifier("Guide know language")
        }
        GuideKnownLanguageItems(path: path)
        let blocker = store.guideFileBlocker
        Button("Rewrite the guide", systemImage: "arrow.clockwise") {
            Task { GuideMenuAction.say(await store.guide.start(paths: [path])) }
        }
            .disabled(blocker != nil)
            .help(blocker ?? String(localized: "Write this file's guide again"))
            .accessibilityIdentifier("Guide rewrite")
        if showInDiff {
            Button("Hide the guide", systemImage: "eye.slash") { showInDiff = false }
                .help("No guide rows or marks in the diff — the summary and the list's marks stay (Settings › Review › Guide)")
                .accessibilityIdentifier("Guide hide")
        }
    }

    /// "이 언어는 잘 알아요": the language joins the known ones, and every window shows by it at once.
    static func know(_ language: String) {
        guard AppSettings.addGuideKnownLanguage(language) else { return }
        for store in WorkbenchRegistry.shared.allStores { store.pushGuideSettings() }
    }
}

/// A file in a language the user knows: the menu says so ("Python — 잘 아는 언어: 위험만 보여요") and takes it back — "이 언어도
/// 해설해 주세요" takes the language off the known ones, and every window shows by it at once (the file's guide header and
/// block rows' menus, and the diff header's "⋯" of a file "해설 안 함" left without a guide).
struct GuideKnownLanguageItems: View {
    @Environment(AppState.self) private var store
    let path: String

    var body: some View {
        if let language = store.guide.knownLanguage(of: path) {
            Text(store.guide.knownDetail == .off ? "\(language.name) — a language you know: no guide" : "\(language.name) — a language you know: risks only")
            Button("Explain this language too", systemImage: "text.book.closed") { Self.unknow(language.id) }
                .help(String(localized: "Takes \(language.name) off the languages you know: its files get what each change does and syntax notes again — a guide written before shows them once it is written again (Settings › Review › Guide)"))
                .accessibilityIdentifier("Guide unknow language")
        }
    }

    static func unknow(_ language: String) {
        AppSettings.setGuideKnownLanguage(language, known: false)
        for store in WorkbenchRegistry.shared.allStores { store.pushGuideSettings() }
    }
}

/// The diff header's "⋯": the file's guide — write it when it has none, else the quick actions; the guide back in the diff.
struct GuideHeaderMenuItems: View {
    @Environment(AppState.self) private var store
    @AppStorage(AppSettings.Key.guideShowInDiff) private var showInDiff = true
    let file: ChangedFile

    /// Whether the items draw anything for `file` (the header's "⋯" tooltip names "해설" only then): its guide's actions, a
    /// "해설 쓰기" for a file the guide is missing, a known language's "이 언어도 해설해 주세요", or "diff에 해설 보이기".
    static func hasItems(_ store: AppState, file: ChangedFile, showInDiff: Bool) -> Bool {
        guard store.guide.isAvailable else { return false }
        return store.guide.head(for: file.path) != nil
            || (store.guide.missing.contains(file.path) && store.guide.status(for: file.path) == .none)
            || store.guide.knownLanguage(of: file.path) != nil
            || !showInDiff
    }

    var body: some View {
        if store.guide.isAvailable {
            if store.guide.head(for: file.path) != nil {
                GuideFileMenuItems(path: file.path)
            } else if store.guide.missing.contains(file.path), store.guide.status(for: file.path) == .none {
                let blocker = store.guideFileBlocker
                Button("Write the guide", systemImage: "text.book.closed") {
                    Task { GuideMenuAction.say(await store.guide.start(paths: [file.path])) }
                }
                    .disabled(blocker != nil)
                    .help(blocker ?? String(localized: "Write this file's guide — beside your work, read-only"))
                    .accessibilityIdentifier("Write the file's guide")
            }
            if store.guide.head(for: file.path) == nil {
                GuideKnownLanguageItems(path: file.path)   // "해설 안 함" left it without a guide: the way back
            }
            if !showInDiff {
                Button("Show the guide in the diff", systemImage: "eye") { showInDiff = true }
                    .help("The guide's rows above the code and its marks beside the lines")
                    .accessibilityIdentifier("Guide show")
            }
        }
    }
}

// MARK: - The diff's rows

/// Which block rows are open (per file and block), for the window's life: a row drawn again keeps it. A row the user never
/// clicked follows Core `GuideBlock.opensByDefault(known:)`; the clicks (opens and closes) are remembered (`GuideRowOpenness`).
@MainActor
@Observable
final class GuideRowMemory {
    static let shared = GuideRowMemory()
    private(set) var rows = GuideRowOpenness()

    func isOpen(_ path: String, _ block: GuideBlock, known: Bool) -> Bool { rows.isOpen(path, block, known: known) }

    func toggle(_ path: String, _ block: GuideBlock, known: Bool) { rows.toggle(path, block, known: known) }
}

/// §79.7: one compact row above a block — its level, what it does (a known language's block: its first risk), its risk and
/// syntax counts (all of them); open, the risks (a click goes to the line) and syntax notes that stayed in it — those naming
/// another shown line are drawn above that line (`GuideLineNotesRow`). Open by default unless it is routine with no risks
/// (and, in a language the user does not know, no syntax notes);
/// a click opens or closes it, and its notes at their lines with it.
struct GuideBlockRow: View {
    @Environment(AppState.self) private var store
    /// A narrow pane (the drawer, a classic diff beside the chat): the chips are their icon and count, so `does` keeps the room.
    @Environment(\.diffNarrow) private var narrow
    let file: ChangedFile
    /// The block's own row (`GuidePlacement.rows`): its block and the notes that stayed in it.
    let row: GuideRow
    let known: Bool
    let insets: EdgeInsets

    private var block: GuideBlock { row.block }

    var body: some View {
        let open = GuideRowMemory.shared.isOpen(file.path, block, known: known)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top, spacing: 4) {
                toggle(open: open)
                // The row's menu in sight, as Windows' "⋯": "여기에 묻기" first (§80.1), then the quick actions.
                Menu { menuItems } label: {
                    Image(systemName: "ellipsis")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help(moreHelp)
                .accessibilityLabel("More guide actions")
                .accessibilityIdentifier("Guide block more \(block.start)")
            }
            if open, !row.risks.isEmpty || !row.syntax.isEmpty { GuideNoteLines(file: file, risks: row.risks, syntax: row.syntax) }
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background { GuideRowBackground(risk: block.level == .risk) }
        .padding(insets)
        .contextMenu { menuItems }
    }

    /// The "⋯" tooltip: what its menu holds now ("여기에 묻기" only where side questions run, "이 언어는 잘 알아요" only for a
    /// language not known yet, "이 언어도 해설해 주세요" for a known one; "해설 숨기기" always — a block row shows only while the guide shows in the diff).
    private var moreHelp: LocalizedStringKey {
        if store.guide.knownLanguage(of: file.path) != nil {
            return store.side.isSupported ? "More: Ask here, Explain this language too, Rewrite the guide, Hide the guide"
                : "More: Explain this language too, Rewrite the guide, Hide the guide"
        }
        switch (store.side.isSupported, GuideFileMenuItems.offersKnow(store, path: file.path)) {
        case (true, true): return "More: Ask here, I know this language, Rewrite the guide, Hide the guide"
        case (true, false): return "More: Ask here, Rewrite the guide, Hide the guide"
        case (false, true): return "More: I know this language, Rewrite the guide, Hide the guide"
        case (false, false): return "More: Rewrite the guide, Hide the guide"
        }
    }

    /// The row's menu ("⋯" and the context menu): "여기에 묻기", then the file's quick actions.
    @ViewBuilder
    private var menuItems: some View {
        if store.side.isSupported {
            Button("Ask here", systemImage: "bubble.left.and.text.bubble.right") {
                store.side.openInlineComposer(SideAnchor(inlineAt: file.path, line: block.start, side: .new, blob: file.blob))
            }
            .help("Ask about this part of the code — the answer opens right here")
            Divider()
        }
        GuideFileMenuItems(path: file.path)
    }

    /// The row's head: a click opens or closes its risks and syntax notes (and the whole line).
    private func toggle(open: Bool) -> some View {
        Button {
            GuideRowMemory.shared.toggle(file.path, block, known: known)
        } label: {
            // The mark and the chips sit on the headline's first line, however many lines it wraps to.
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                GuideLevelMark(level: block.level)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                Text(verbatim: headline)   // closed: up to two lines, then cut; open: the whole line, wrapped
                    .font(.callout)
                    .lineLimit(open ? nil : 2)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !block.risks.isEmpty {
                    TagChip(narrow ? Text(verbatim: "\(block.risks.count)") : Text("Risks \(block.risks.count)"),
                            systemImage: narrow ? "exclamationmark.triangle.fill" : nil, tint: .red).fixedSize()
                }
                if !block.syntax.isEmpty {
                    TagChip(narrow ? Text(verbatim: "\(block.syntax.count)") : Text("Syntax \(block.syntax.count)"),
                            systemImage: narrow ? "character.book.closed" : nil, tint: .secondary).fixedSize()
                }
                if !block.risks.isEmpty || !block.syntax.isEmpty {
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(Text(verbatim: headline))   // the whole line; the row cuts it
        .accessibilityLabel(speech)
        .accessibilityHint(open ? Text("Hides its risks and syntax notes") : Text("Shows its risks and syntax notes"))
        .accessibilityIdentifier("Guide block \(block.start)")
    }

    /// VoiceOver: the level, the line and the chips' counts ("해설: 위험 — …, 위험 2, 문법 1"), which the label stands in for.
    private var speech: Text {
        var text = Text("Guide") + Text(verbatim: ": \(GuideWords.level(block.level)) — \(headline)")
        if !block.risks.isEmpty { text = text + Text(verbatim: ", ") + Text("Risks \(block.risks.count)") }
        if !block.syntax.isEmpty { text = text + Text(verbatim: ", ") + Text("Syntax \(block.syntax.count)") }
        return text
    }

    /// `does`; a known language's block (only its risks are kept) shows its first risk.
    private var headline: String {
        if known || block.does == nil { return block.risks.first?.text ?? GuideWords.level(block.level) }
        return block.does ?? ""
    }
}

/// §79.7: a block row's background — the accent wash, and a thin red bar at the leading edge of a risk block's (seen while
/// scrolling, not only at its ▲); a block's notes at their line wear it too.
private struct GuideRowBackground: View {
    @Environment(\.colorScheme) private var colorScheme
    let risk: Bool

    var body: some View {
        ZStack(alignment: .leading) {
            Color.accentColor.wash(colorScheme, light: 0.05, dark: 0.09)
            if risk { Color.red.frame(width: 2) }
        }
        .clipShape(RoundedRectangle(cornerRadius: 5))
    }
}

/// §79.7: a block's notes on one shown line, in a compact row right above it — drawn while their block's row is open
/// (`GuideRowMemory`), hidden with it.
struct GuideLineNotesRow: View {
    let file: ChangedFile
    /// `GuidePlacement.rows`' row of the block's notes on its `line`.
    let row: GuideRow
    let known: Bool
    let insets: EdgeInsets

    var body: some View {
        if GuideRowMemory.shared.isOpen(file.path, row.block, known: known) {
            GuideNoteLines(file: file, risks: row.risks, syntax: row.syntax, indent: 0)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background { GuideRowBackground(risk: !row.risks.isEmpty) }
                .padding(insets)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("Guide notes \(row.line ?? 0)")
        }
    }
}

/// §79.7: a guide row's risks, then its syntax notes — in a block's row under its head (indented), or alone above their line.
private struct GuideNoteLines: View {
    @Environment(AppState.self) private var store
    let file: ChangedFile
    let risks: [GuideRisk]
    let syntax: [GuideSyntax]
    var indent: CGFloat = 16

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(risks.enumerated()), id: \.offset) { _, risk in riskRow(risk) }
            ForEach(Array(syntax.enumerated()), id: \.offset) { _, note in syntaxRow(note) }
        }
    }

    /// A risk that names a line is a link to it; one about the whole block is plain text (selectable, never dimmed — a risk is
    /// what should stand out most).
    @ViewBuilder
    private func riskRow(_ risk: GuideRisk) -> some View {
        if let line = risk.line {
            Button {
                // §81.3: as every link to a review file — its line (or the first shown row after it), Back (⌃-) returns.
                store.openReviewLink(path: file.path, line: line)
            } label: {
                riskText(risk)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, indent)
            .help(String(localized: "Go to line \(line)"))
            .accessibilityIdentifier("Guide risk")
        } else {
            riskText(risk)
                .textSelection(.enabled)
                .padding(.leading, indent)
                .accessibilityIdentifier("Guide risk")
        }
    }

    private func riskText(_ risk: GuideRisk) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: "triangle.fill").font(.system(size: 8, weight: .bold)).foregroundStyle(.red)
            Text(verbatim: risk.line.map { "\($0)  " } ?? "").font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                + Text(verbatim: risk.text).font(.callout)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// A syntax note: its term in code type, set apart, then what it means — as readable as a risk (never faint); before
    /// it the book of the "문법" chip.
    private func syntaxRow(_ note: GuideSyntax) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: "character.book.closed").font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
            Text(verbatim: note.term).font(.callout.monospaced().weight(.semibold))
                + Text(verbatim: " — \(note.text)").font(.callout)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.leading, indent)
        .textSelection(.enabled)
    }
}

/// §79.7: ▲ in the gutter of a line a risk names (its left edge, as Windows'); the risks as its tooltip.
struct GuideRiskMark: View {
    let texts: [String]

    var body: some View {
        Image(systemName: "triangle.fill")
            .font(.system(size: 8, weight: .bold))
            .foregroundStyle(.red)
            .padding(.leading, 3)
            .help(Text(verbatim: texts.joined(separator: "\n")))
            .accessibilityLabel(Text("Risk") + Text(verbatim: ": " + texts.joined(separator: " ")))
    }
}
