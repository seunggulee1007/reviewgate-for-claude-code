import SwiftUI
import AppKit
import ReviewGateCore

// MARK: guide — docs/PROTOCOL.md §81.3 "Links keep your place" on the Mac: the diff header's "↳ 쓰는 코드" / "↰ 쓰는 곳" chips
// open the other review file at the line (the first name's; each name in the chip's menu at its own line) and record Back
// (⌃-); ⌥-click shows the lines here instead (§65.5's peek). The rules are Core `AppState.openReviewLink`.

/// One file of a "쓰는 코드" / "쓰는 곳" row: its name and the names it shares; `lines[i]` is where `names[i]` lands (nil:
/// an engine before §81.3 — the file opens at its first change).
struct UseLinkChip: View {
    @Environment(AppState.self) private var store
    let path: String
    let names: [String]
    let lines: [Int?]
    @State private var peeking = false

    var body: some View {
        let chip = FileUsesBar.chip(path, names)
        HStack(spacing: 1) {
            Button {
                if NSApp.currentEvent?.modifierFlags.contains(.option) == true, line(0) != nil {
                    peeking = true
                } else {
                    open(0)
                }
            } label: {
                Text(verbatim: chip)
                    .font(.caption)
                    .lineLimit(1)
            }
            .buttonStyle(.link)
            .help(help)
            .accessibilityLabel(Text(verbatim: chip))
            .accessibilityHint(Text("Opens it at the line — Option-click shows the lines here"))
            .accessibilityAction(named: Text("Show the lines here")) { if line(0) != nil { peeking = true } }
            .contextMenu { nameItems }
            .popover(isPresented: $peeking, arrowEdge: .bottom) {
                if let line = line(0) {
                    LinePeekView(path: path, line: line) {
                        peeking = false
                        open(0)
                    }
                }
            }
            if names.count > 1 {
                Menu { nameItems } label: {
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help(String(localized: "Open it at one of the names"))
                .accessibilityLabel(Text("Names in \(FileUsesBar.fileName(path))"))
            }
        }
    }

    @ViewBuilder
    private var nameItems: some View {
        ForEach(names.indices, id: \.self) { i in
            Button(names[i]) { open(i) }
                .help(line(i).map { String(localized: "Open \(path) at line \($0)") } ?? String(localized: "Open \(path)"))
        }
    }

    private var help: String {
        let open = line(0).map { String(localized: "Open \(path) at line \($0)") } ?? String(localized: "Open \(path)")
        let names = names.isEmpty ? "" : " — " + names.joined(separator: ", ")
        return open + names + "\n" + String(localized: "Option-click shows the lines here")
    }

    private func line(_ i: Int) -> Int? { lines.indices.contains(i) ? lines[i] : nil }

    private func open(_ i: Int) {
        store.openReviewLink(path: path, line: line(i))
    }
}

/// §65.5's peek for a link: the lines of `path` around `line` (B), its name at the line marked, and Open.
struct LinePeekView: View {
    @Environment(AppState.self) private var store
    let path: String
    let line: Int
    let open: () -> Void
    @State private var preview: SymbolPreviewReply?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(verbatim: "\(FileUsesBar.fileName(path)):\(line)")
                    .font(.callout.weight(.semibold).monospaced())
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .help(path)
                Spacer(minLength: 8)
                Button("Open", action: open)
                    .controlSize(.small)
                    .keyboardShortcut(.defaultAction)
                    .help(String(localized: "Open \(path) at line \(line)"))
            }
            if let preview {
                CodeNavPreviewLines(preview: preview, marked: line, visible: 12)
            } else if let failure {
                Text(verbatim: failure)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            } else {
                ProgressView()
                    .controlSize(.small)
                    .frame(maxWidth: .infinity, minHeight: 60)
            }
        }
        .padding(10)
        .frame(width: 460)
        .task(id: "\(path):\(line)") {
            do {
                preview = try await store.linePreview(path: path, line: line)
            } catch {
                failure = String(localized: "Could not show the lines: \(error.localizedDescription)")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Lines of \(path)"))
    }
}
