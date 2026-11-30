import SwiftUI
import ReviewGateCore

/// wave1 mac-perms (client handoff §2.8): the first time a project is opened, when the terminal starts Claude Code in a
/// mode ReviewGate offers (`permissions.defaultMode`, via `permission_rules`) and this session runs in another one:
/// "터미널처럼 auto 모드로 시작할까요?" with what the mode does under it — [예] switches and remembers it for the project, [아니요]
/// is not asked again (§56.6: no settings key in the text; sweep 2.10: the consequence, and No in words).
struct DefaultModeOfferBanner: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store

    var body: some View {
        VStack(spacing: 0) {
            Color.clear.frame(width: 0, height: 0)   // keeps the `.task` alive while nothing is offered
            if let mode = store.defaultModeOffer, mode != store.permissionMode {
                // §56.6: the question, then (sweep 2.10) what the mode lets Claude do, and [Yes] [No] in words — × read as
                // "close" with no hint it meant no.
                HStack(spacing: 8) {
                    Image(systemName: mode.symbolName).foregroundStyle(Color.accentColor)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Start in \(mode.displayName) mode like the terminal?")
                            .font(.callout)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .help(String(localized: "Claude Code starts in this mode in your terminal: \(mode.helpText)"))
                        Text(verbatim: mode.helpText)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("Default mode offer consequence")
                    }
                    Spacer(minLength: 8)
                    Button("Yes") { store.acceptDefaultModeOffer() }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(!store.canSetPermissionMode)
                        .help(store.canSetPermissionMode
                              ? String(localized: "Switch this session and remember the mode for this project")
                              : String(localized: "The mode can be changed once Claude is idle"))
                        .accessibilityIdentifier("Default mode offer yes")
                    Button("No") { store.declineDefaultModeOffer() }
                        .controlSize(.small)
                        .help("Keep the current mode; this project will not be asked again")
                        .accessibilityIdentifier("Default mode offer no")
                }
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Color.accentColor.wash(colorScheme, light: 0.08, dark: 0.16), in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor.wash(colorScheme, light: 0.35, dark: 0.45)))
                .padding(.horizontal, 12).padding(.top, 8)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("Default mode offer")
            }
        }
        .task(id: store.projectInfo?.path) { await store.checkDefaultModeOffer() }
    }
}
