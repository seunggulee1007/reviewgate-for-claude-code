import SwiftUI
import ReviewGateCore

/// Diff header "Why it changed": the tool calls that touched the file (`ChangedFile.toolUseIds`) resolved against the
/// transcript — tool + short input, the assistant's rationale, the subagent it ran in. A click scrolls the chat there.
struct WhyChangedSection: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @AppStorage("whyChangedExpanded") private var expanded = true
    let file: ChangedFile

    var body: some View {
        // MARK: wave7 w7-chat — §45.1: the shared index (built once per row change), not a new one per draw
        let causes = ChangeCause.causes(for: file, in: store.transcriptIndex)
        // wave2 mac-diff (§34.8): the engine's sourced reason for the file, above the calls.
        let why = WhyDisplay.line(for: file)
        // MARK: guide — §81.5: a terminal chat has no transcript to show the calls in — its turn's reported why (taken at
        // Stop) is the section, one row, whenever it has text.
        if store.isTerminalChat {
            if let why, why.source != .noRecord {
                whyOnlyRow(why)
            } else if file.isExternal {
                noCauseRow
            }
        } else if causes.isEmpty {
            if let why, why.source != .noRecord {
                whyOnlyRow(why)
            } else if file.isExternal {
                noCauseRow   // where an outside change came from is worth a line; "no cause recorded" for Claude's is not
            }
        } else if !Self.hasContent(causes, why: why) {
            // Calls with no sentence of Claude's before them and no reason of the engine's: nothing to say — hidden, not
            // a panel of "No explanation was written…" (the calls are in the chat, the row's "Why?" asks about the file).
            EmptyView()
        } else {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                            .frame(width: 10)
                        Image(systemName: "questionmark.bubble")
                        Text("Why it changed").font(.caption.weight(.semibold))
                        Text(verbatim: "\(causes.count)")
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .padding(.horizontal, 5).padding(.vertical, 0.5)
                            .background(Color.secondary.opacity(0.15), in: Capsule())
                        Spacer()
                        if !expanded, let summary = collapsedSummary(why: why, causes: causes) {
                            Text(summary).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
                        }
                    }
                    .foregroundStyle(.secondary)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .accessibilityIdentifier("Why changed header")
                if expanded {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 2) {
                            if let why, WhyDisplay.showsAbove(why, causes: causes) {
                                WhyLineView(line: why, lineLimit: 3)
                                    .padding(.horizontal, 6).padding(.vertical, 4)
                                    .accessibilityIdentifier("Why changed reason")
                            }
                            ForEach(Array(causes.enumerated()), id: \.element.id) { offset, cause in
                                // r2-skills-side (§31.1, M35): a slash command's own work is no tool call to anchor on — the file is.
                                CauseRow(cause: cause, step: offset + 1, root: store.projectInfo?.root,
                                         anchor: SideAnchor(path: file.path, toolUseId: cause.command == nil ? cause.toolUseId : nil)) {
                                    model.reveal(toolUseId: cause.toolUseId)
                                }
                            }
                        }
                        .padding(.horizontal, 8).padding(.bottom, 6)
                    }
                    .frame(maxHeight: 168)
                    .fixedSize(horizontal: false, vertical: causes.count <= 3)
                }
            }
            .background(Color.accentColor.wash(colorScheme, light: 0.04, dark: 0.07))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Why changed")
        }
    }

    // MARK: wave2 mac-diff

    /// Real content: the engine's reason, or a call with its rationale, a slash command's own work, or a hand-over note.
    private static func hasContent(_ causes: [ChangeCause], why: WhyLine?) -> Bool {
        if let why, why.source != .noRecord { return true }
        return causes.contains { $0.rationale != nil || $0.command != nil || $0.delegation != nil }
    }

    /// Whether the panel draws anything for `file` — the diff view leaves out its divider when it does not.
    static func isShown(for file: ChangedFile, store: AppState) -> Bool {
        let why = WhyDisplay.line(for: file)
        if store.isTerminalChat { return (why != nil && why?.source != .noRecord) || file.isExternal }   // MARK: guide — §81.5
        let causes = ChangeCause.causes(for: file, in: store.transcriptIndex)
        if causes.isEmpty { return (why != nil && why?.source != .noRecord) || file.isExternal }
        return hasContent(causes, why: why)
    }

    /// The collapsed header's one line: the file's reason (an earlier one marked as such), else the first call's.
    private func collapsedSummary(why: WhyLine?, causes: [ChangeCause]) -> String? {
        if let why, let text = why.oneLine(limit: 200) {
            return why.source == .earlier ? WhyText.earlier(text) : text
        }
        guard let cause = causes.first(where: { $0.rationale != nil }), let rationale = cause.rationale else { return nil }
        return cause.isEarlierRationale ? WhyText.earlier(rationale) : rationale
    }

    /// No call in the list explains it, but the engine has a reason (the turn-end report, an earlier turn's sentence).
    private func whyOnlyRow(_ why: WhyLine) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "questionmark.bubble").foregroundStyle(.secondary)
            WhyLineView(line: why, lineLimit: 3)
            Spacer(minLength: 4)
            AskWhyButton(anchor: SideAnchor(path: file.path, toolUseId: why.toolUseId))
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.wash(colorScheme, light: 0.04, dark: 0.07))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Why changed reason only")
    }

    /// §31: no tool call explains the change — said in one line (with a side question for Claude's own changes)
    /// instead of hiding the section, so "no cause recorded" never looks like "nothing to explain".
    private var noCauseRow: some View {
        HStack(spacing: 6) {
            Image(systemName: file.isExternal ? (file.savedInApp ? "square.and.pencil" : "tray.and.arrow.down") : "questionmark.bubble")
            Text(verbatim: ReviewProvenanceText.noCause(external: file.isExternal, savedInApp: file.savedInApp))
                .font(.caption)
                .lineLimit(2)
            Spacer(minLength: 4)
            // wave4b w4b-files (comp-13): an outside change can be asked about too, as on Electron ("원인 기록 없음 — side question").
            AskWhyButton(anchor: SideAnchor(path: file.path))
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.wash(colorScheme, light: 0.04, dark: 0.07))
        .help(file.isExternal ? ReviewProvenanceText.badgeHelp(of: file) : ReviewProvenanceText.noCause(external: false))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Why changed none")
    }
}

private struct CauseRow: View {
    @Environment(\.colorScheme) private var colorScheme
    let cause: ChangeCause
    let step: Int
    let root: String?
    /// §21: the file + this call, for "Why?".
    let anchor: SideAnchor
    let onReveal: () -> Void
    @State private var hovering = false

    private var icon: String {
        switch cause.toolName {
        case "Write": "square.and.pencil"
        case "Edit", "MultiEdit", "NotebookEdit": "pencil.line"
        case "Bash": "terminal"
        case "Skill": "sparkle"   // MARK: r2-skills-side (§31.1, M35): as the chat's Skill rows
        default: "wrench"
        }
    }

    /// MARK: r2-skills-side — §31.1 (M35): the name the row shows — "/acme-verify" for a slash command's own work.
    private var title: String { cause.command.map { "/\($0)" } ?? cause.toolName }

    /// Why the row cannot show its call: a slash command's !`command` lines have none; else it is not in this chat.
    private var missingCallHelp: String {
        cause.command != nil
            ? String(localized: "A skill's !`command` lines run while Claude Code loads it — no tool call, so the chat has no row for them")
            : String(localized: "Not in this chat's transcript")
    }

    var body: some View {
        HStack(alignment: .top, spacing: 4) {
            revealButton
            AskWhyButton(anchor: anchor)
                .opacity(hovering ? 1 : 0)
                .padding(.top, 5)
                .accessibilityHidden(!hovering)
        }
        .onHover { hovering = $0 }
        .contextMenu { SideQuestionMenuItems(anchor: anchor) }
    }

    private var revealButton: some View {
        Button(action: onReveal) {
            HStack(alignment: .top, spacing: 8) {
                Text(verbatim: "\(step)")
                    .font(.caption2.weight(.bold).monospacedDigit())
                    .foregroundStyle(.secondary)
                    .frame(width: 16, height: 16)
                    .background(Circle().fill(Color.secondary.opacity(0.12)))
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Image(systemName: icon).font(.caption).foregroundStyle(.secondary)
                        Text(verbatim: title).font(.caption.weight(.semibold))
                        // MARK: r2-skills-side (§31.1, M35): a Skill call names its skill, as a Bash call its command.
                        if cause.toolName == "Skill", let skill = cause.call?.input["skill"]?.stringValue, !skill.isEmpty {
                            Text(verbatim: skill)
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        if let input = cause.call?.shortInput(root: root), !input.isEmpty, cause.toolName == "Bash" {
                            Text(verbatim: input)
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        if let agent = cause.agentLabel {
                            TagChip(Text(verbatim: agent), systemImage: "person.2.fill", tint: .purple)
                                .help("Made by a subagent")
                        }
                        Spacer(minLength: 0)
                    }
                    if let rationale = cause.rationale {
                        // wave2 mac-diff (§34.8): an earlier sentence of the agent is not this call's own reason.
                        Text(cause.isEarlierRationale ? WhyText.earlier(rationale) : rationale)
                            .font(.caption)
                            .foregroundStyle(cause.isEarlierRationale ? Color.secondary : Color.primary.opacity(0.85))
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                            .helpIfPresent(cause.isEarlierRationale ? cause.rationaleAge.map(WhyText.callsEarlier) : nil)
                    } else if cause.command != nil {
                        // MARK: r2-skills-side (§31.1, M35): its own work, not a call that went missing.
                        Text("Its !`…` lines ran while the command loaded").font(.caption).foregroundStyle(.secondary)
                    } else if cause.call == nil {
                        Text("Not in this chat's transcript").font(.caption).foregroundStyle(.secondary)
                    } else {
                        Text("No explanation was written before this call").font(.caption).foregroundStyle(.secondary)
                    }
                    // agents-03: why the main agent handed the change to the subagent, apart from the subagent's own reason.
                    if let delegation = cause.delegation {
                        Text(verbatim: WhyText.delegated(delegation))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("Why changed delegation")
                    }
                }
                Image(systemName: "text.bubble")
                    .font(.caption)
                    .foregroundStyle(hovering ? Color.accentColor : .clear)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 6).padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 6).fill(hovering && cause.call != nil ? Color.secondary.opacity(0.10) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(cause.call == nil)
        .help(cause.call == nil ? missingCallHelp : String(localized: "Show this call in the chat"))
        .accessibilityIdentifier("Why changed row")
    }
}

// MARK: - §76 Code this change uses

/// Diff header: the review files whose changed code this file's added lines use ("쓰는 코드"), and the ones that use this
/// file's ("쓰는 곳") — a click opens that file, so a call can be read next to what it calls without hunting in the list.
struct FileUsesBar: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(AppState.self) private var store
    let file: ChangedFile

    static func isShown(for file: ChangedFile, store: AppState) -> Bool {
        !file.uses.isEmpty || !FileUses.users(of: file.path, in: store.changedFiles).isEmpty
    }

    var body: some View {
        let users = FileUses.users(of: file.path, in: store.changedFiles)
        VStack(alignment: .leading, spacing: 4) {
            // MARK: guide — §81.3: "쓰는 코드" opens at each name's declaration, "쓰는 곳" at the user's first line using it.
            if !file.uses.isEmpty {
                row(icon: "arrow.turn.down.right", label: String(localized: "Uses changed code in"),
                    help: String(localized: "This file's new lines call code another file of this review added or changed — read it first"),
                    items: file.uses.map { use in (use.path, use.names, use.names.indices.map { use.declarationLine($0) }) })
            }
            if !users.isEmpty {
                row(icon: "arrow.turn.up.left", label: String(localized: "Used by"),
                    help: String(localized: "Files of this review whose new lines call this file's changed code"),
                    items: users.map { user in
                        let use = user.uses.first { $0.path == file.path }
                        return (user.path, use?.names ?? [], use.map { use in use.names.indices.map { use.usedAtLine($0) } } ?? [])
                    })
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.wash(colorScheme, light: 0.03, dark: 0.06))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("File uses")
    }

    private func row(icon: String, label: String, help: String, items: [(String, [String], [Int?])]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Label(label, systemImage: icon)
                .font(.caption)
                .foregroundStyle(.secondary)
                .help(help)
                .fixedSize()
            FlowLayout(spacing: 4) {
                ForEach(items, id: \.0) { path, names, lines in
                    UseLinkChip(path: path, names: names, lines: lines)   // MARK: guide — §81.3 (ReviewLinkViews.swift)
                }
            }
        }
    }

    /// "OrderService.java · findPending, findAll".
    static func chip(_ path: String, _ names: [String]) -> String {
        let name = fileName(path)
        return names.isEmpty ? name : "\(name) · \(names.joined(separator: ", "))"
    }

    /// "OrderService.java" of "src/main/java/acme/OrderService.java".
    static func fileName(_ path: String) -> String {
        path.split(separator: "/").last.map(String.init) ?? path
    }
}
