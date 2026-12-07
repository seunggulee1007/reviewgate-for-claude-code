import SwiftUI
import ReviewGateCore

// MARK: guide — docs/PROTOCOL.md §79.7 / §81.2 on the Mac: the Changes list's order named in its header (the sidebar's and
// the terminal drawer's) as a small menu — 추천 순서 (AI's suggestion) while the round's guide has one, one click to another
// order — and the tag of a mechanical-only file. The rules are Core `FileListOrdering` / `AppState.fileListOrder`.

enum FileListOrderText {
    static func title(_ order: FileListOrder) -> String {
        switch order {
        case .suggested: String(localized: "Suggested order")
        case .risk: String(localized: "Risk first")
        case .git: String(localized: "Git order")
        case .uses: String(localized: "Used code first")
        }
    }

    /// The menu button's tooltip: 추천 순서 says it is AI's; the others name the order.
    static func help(_ order: FileListOrder) -> String {
        order == .suggested ? String(localized: "Suggested by AI — click to change")
            : String(localized: "Order: \(title(order)) — click to change")
    }

    static func systemImage(_ order: FileListOrder) -> String {
        order == .suggested ? "sparkles" : "arrow.up.arrow.down"
    }
}

/// The list's order as a small menu button: its name (icon only where the header has no room), the orders on a click —
/// 추천 순서 only while the round's guide suggests one.
struct FileListOrderMenu: View {
    @Environment(AppState.self) private var store
    /// Where it sits, for its accessibility identifier ("sidebar" / "drawer").
    let place: String

    var body: some View {
        let order = store.fileListOrder
        ViewThatFits(in: .horizontal) {
            menu(order, iconOnly: false)
            menu(order, iconOnly: true)
        }
    }

    private func menu(_ order: FileListOrder, iconOnly: Bool) -> some View {
        Menu {
            Picker(selection: Binding(get: { store.fileListOrder }, set: { store.setFileListOrder($0) })) {
                if store.offersSuggestedOrder {
                    Label(FileListOrderText.title(.suggested), systemImage: FileListOrderText.systemImage(.suggested)).tag(FileListOrder.suggested)
                }
                Text(FileListOrderText.title(.risk)).tag(FileListOrder.risk)
                Text(FileListOrderText.title(.git)).tag(FileListOrder.git)
                Text(FileListOrderText.title(.uses)).tag(FileListOrder.uses)
            } label: {
                Text("Order")
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            HStack(spacing: 3) {
                Image(systemName: FileListOrderText.systemImage(order))
                if !iconOnly { Text(verbatim: FileListOrderText.title(order)).lineLimit(1) }
            }
            .font(.caption)
            .foregroundStyle(order == .suggested ? Color.accentColor : Color.secondary)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(iconOnly ? .hidden : .visible)
        .fixedSize()
        .help(FileListOrderText.help(order))
        .accessibilityLabel(Text("Order of the files"))
        .accessibilityValue(Text(verbatim: FileListOrderText.title(order)))
        .accessibilityIdentifier("Changed files order menu \(place)")
    }
}

/// §81.2: "import만" / "공백만" / "생성됨" on a mechanical-only file's row (it sorts last).
struct MechanicalFileTag: View {
    let kind: FileMechanical
    /// The drawer's compact rows: the words only, dimmed.
    var compact = false

    var body: some View {
        Group {
            if compact {
                Text(verbatim: Self.title(kind))
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .fixedSize()
            } else {
                TagChip(Text(verbatim: Self.title(kind)), systemImage: systemImage, tint: .secondary)
            }
        }
        .help(help)
        .accessibilityLabel(Text(verbatim: Self.title(kind)))
    }

    static func title(_ kind: FileMechanical) -> String {
        switch kind {
        case .import: String(localized: "Imports only")
        case .whitespace: String(localized: "Whitespace only")
        case .generated: String(localized: "Generated")
        }
    }

    private var systemImage: String {
        switch kind {
        case .import: "shippingbox"
        case .whitespace: "space"
        case .generated: "gearshape.2"
        }
    }

    private var help: String {
        switch kind {
        case .import: String(localized: "Only import lines changed in this file — it is listed last")
        case .whitespace: String(localized: "Only whitespace changed in this file — it is listed last")
        case .generated: String(localized: "A generated file or lockfile — it is listed last")
        }
    }
}
