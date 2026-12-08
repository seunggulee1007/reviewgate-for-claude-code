import SwiftUI
import AppKit
import ReviewGateCore

// MARK: guide — docs/PROTOCOL.md §80 on the Mac: ask at the code. The composer under a line, a selection, a hunk or a guide
// row (four one-click questions and a field), and the cards of the threads asked there, their answers streaming in as the
// side panel shows them. The side panel lists the same threads; nothing here opens it unless asked to.

/// The cards and the open composer at one place of the diff, oldest card first, the composer last — near the pane's edge in a
/// narrow pane (`DiffPlanRow.guideInsets`).
struct InlineAskStack: View {
    @Environment(\.diffNarrow) private var narrow
    let file: ChangedFile
    let cards: [InlineCard]
    let composer: InlineComposer?
    let insets: EdgeInsets

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(cards) { card in InlineAnswerCard(file: file, card: card) }
            if let composer { InlineComposerView(file: file, composer: composer) }
        }
        .padding(DiffPlanRow.guideInsets(insets, narrow: narrow))
    }
}

/// ⇧↩ in the composer's and the follow-up's field: a new line where the caret is — the field editor's own ⌥↩ — not at
/// the end of the text; a syllable an input method still composes (Korean) is kept as typed first, as the chat's composer
/// does, never overwritten through the binding. False with no field editor (the caller appends one).
@MainActor
enum InlineFieldKeys {
    static func newLineAtCaret() -> Bool {
        guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView else { return false }
        if editor.hasMarkedText() {
            editor.inputContext?.discardMarkedText()
            editor.unmarkText()
        }
        editor.insertNewlineIgnoringFieldEditor(nil)
        return true
    }
}

/// §80.1: the composer — "뭐 하는 코드야?", "왜 이렇게 바꿨어?", "위험한 데 있어?", "문법 설명해 줘" (a chip asks at once) and a
/// field (↩ asks, ⇧↩ a new line, Esc closes). A refusal stays here with the reason.
struct InlineComposerView: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let file: ChangedFile
    let composer: InlineComposer
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "bubble.left.and.text.bubble.right").font(.caption).foregroundStyle(.teal)
                Text(verbatim: SideQuestionText.inlinePlace(path: file.path, line: composer.anchor.line, lastLine: composer.lastLine))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 4)
                if composer.isSending { ProgressView().controlSize(.mini) }
                Button {
                    store.side.closeInlineComposer()
                } label: {
                    Image(systemName: "xmark").font(.caption2.weight(.bold))
                }
                .buttonStyle(.borderless)
                .help("Close (Esc)")
                .accessibilityLabel("Close")
                .accessibilityIdentifier("Inline ask close")
            }
            FlowLayout(spacing: 4) {
                ForEach(InlineQuestion.allCases) { chip in
                    Button(Self.title(chip)) { Task { await store.side.sendInline(chip) } }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(composer.isSending)
                        .help(composer.isSending ? Text("Asking…") : Self.help(chip))
                        .accessibilityIdentifier("Inline ask \(chip.rawValue)")
                }
            }
            HStack(alignment: .bottom, spacing: 6) {
                TextField("Ask about this code…", text: $text, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.callout)
                    .lineLimit(1...5)
                    .focused($focused)
                    .padding(.horizontal, 8).padding(.vertical, 5)
                    .background(Color.cardFill(colorScheme), in: RoundedRectangle(cornerRadius: 7))
                    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(focused ? Color.teal.opacity(0.6) : Color.secondary.opacity(0.2)))
                    .onKeyPress(.return, phases: .down) { press in
                        guard press.modifiers.contains(.shift) else { return .ignored }
                        if !InlineFieldKeys.newLineAtCaret() { text += "\n" }   // ⇧↩: a new line; ↩ asks (onSubmit)
                        return .handled
                    }
                    .onSubmit(send)
                    .accessibilityLabel("Question about this code")
                    .accessibilityIdentifier("Inline ask field")
                Button(action: send) {
                    Image(systemName: "arrow.up.circle.fill").font(.title3)
                        .foregroundStyle(canSend ? Color.teal : Color.secondary.opacity(0.4))
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
                .help(canSend ? Text("Ask (↩)") : composer.isSending ? Text("Asking…") : Text("Type a question first"))
                .accessibilityLabel("Ask")
                .accessibilityIdentifier("Inline ask send")
            }
            if let refusal = composer.refusal {
                Label {
                    Text(verbatim: refusal).fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                }
                .font(.caption)
                .foregroundStyle(.orange)
                .accessibilityIdentifier("Inline ask refusal")
            }
        }
        .padding(8)
        .background(Color.teal.wash(colorScheme, light: 0.06, dark: 0.12), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.teal.opacity(0.3)))
        .onExitCommand { store.side.closeInlineComposer() }
        // The text lives in the store too (off observation): drawn again — the list scrolled, the drawer reopened, a
        // snapshot's close reopened here — the field starts with what was typed.
        .onAppear { if text.isEmpty { text = store.side.inlineDraft } }
        .onChange(of: text) { _, typed in store.side.inlineDraft = typed }
        // The keyboard once, as it opens: drawn again later (the list scrolled, the drawer opened again by itself) it leaves
        // the keyboard where it is — the terminal's, where what the user typed would have become a side question.
        .onChange(of: composer.takesFocus, initial: true) { _, takes in
            guard takes else { return }
            focused = true
            store.side.inlineComposerTookFocus()
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Ask here")
        .accessibilityIdentifier("Inline ask composer")
    }

    private var canSend: Bool { !composer.isSending && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        guard canSend else { return }
        let typed = text
        Task {
            if await store.side.sendInline(question: typed) { text = "" }
        }
    }

    static func title(_ chip: InlineQuestion) -> LocalizedStringKey {
        switch chip {
        case .what: "What does this do?"
        case .why: "Why this change?"
        case .risky: "Anything risky?"
        case .syntax: "Explain the syntax"
        }
    }

    private static func help(_ chip: InlineQuestion) -> Text {
        switch chip {
        case .what: Text("Ask what this code does and what it is for — the answer opens right here")
        case .why: Text("Ask why it was changed this way — from this conversation when it says so")
        case .risky: Text("Ask what could break here")
        case .syntax: Text("Ask to explain the syntax used here and how it works")
        }
    }
}

/// §80.2: one thread asked at the code — its question on one line, the answer streaming in (at most about 220 pt, its own
/// scroll); a click on the head folds it to one line. Ask more, Open in panel, ×; Stop while it answers.
struct InlineAnswerCard: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let file: ChangedFile
    let card: InlineCard
    @State private var followUp = ""
    @State private var askingMore = false
    @State private var refusal: String?
    /// The answer's own height: the card hugs it, up to about 220 pt (then it scrolls).
    @State private var answerHeight: CGFloat = 0
    @FocusState private var followUpFocused: Bool

    var body: some View {
        let thread = store.side.thread(card.id) ?? card.thread
        let messages = store.side.displayMessages(thread)
        let folded = InlineCardMemory.shared.isFolded(card)
        VStack(alignment: .leading, spacing: 6) {
            head(thread, messages: messages, folded: folded)
            if !folded {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(messages.dropFirst()) { item in message(item) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { answerHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(max(answerHeight, 16), 220))
                actions(thread)
                if askingMore { followUpField(thread) }
                if let refusal = refusal ?? store.side.errors[thread.id] {
                    Text(verbatim: refusal).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(8)
        .background(Color.cardFill(colorScheme), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.teal.opacity(0.25)))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: firstLine(messages.first?.message.text ?? thread.title)))   // VoiceOver: the card is its question
        .accessibilityIdentifier("Inline answer \(card.id)")
    }

    /// The question on one line (folded: and the answer's first words); a click folds or opens the card.
    private func head(_ thread: SideThread, messages: [SideDisplayMessage], folded: Bool) -> some View {
        let question = messages.first?.message.text ?? thread.title
        let answer = messages.dropFirst().first { $0.message.role == .assistant }?.message.text ?? ""
        return HStack(spacing: 6) {
            Button {
                InlineCardMemory.shared.toggleFold(card)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.bold))
                        .rotationEffect(.degrees(folded ? 0 : 90))
                        .foregroundStyle(.secondary)
                    if thread.isRunning {
                        PulseDot(color: .teal, size: 4).frame(width: 8, height: 8)
                    }
                    Text(verbatim: firstLine(question)).font(.caption.weight(.semibold)).lineLimit(1).truncationMode(.tail)
                    if folded, !answer.isEmpty {
                        Text(verbatim: firstLine(answer)).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
                    }
                    if card.stale {
                        Text("Asked about an earlier version").font(.caption2).foregroundStyle(.orange).lineLimit(1).fixedSize()
                    }
                    Spacer(minLength: 2)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(Text(verbatim: question))
            // The label stands in for the head's texts: the stale tag is said too.
            .accessibilityLabel(card.stale
                ? Text(verbatim: "\(firstLine(question)), ") + Text("Asked about an earlier version")
                : Text(verbatim: firstLine(question)))
            .accessibilityHint(folded ? Text("Shows the answer") : Text("Folds the answer to one line"))
            Button {
                InlineCardMemory.shared.hide(card.id)
            } label: {
                Image(systemName: "xmark").font(.caption2.weight(.bold))
            }
            .buttonStyle(.borderless)
            .help("Hide this card — the question stays in the side panel")
            .accessibilityLabel("Hide card")
            .accessibilityIdentifier("Inline answer hide")
        }
    }

    @ViewBuilder
    private func message(_ item: SideDisplayMessage) -> some View {
        let message = item.message
        if message.role == .user {
            Text(verbatim: firstLine(message.text))
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .help(Text(verbatim: message.text))
        } else if message.text.isEmpty {
            if item.streaming {
                HStack(spacing: 6) {
                    PulseDot(color: .teal, size: 4).frame(width: 8, height: 8)
                    Text(message.toolCalls.isEmpty ? "Thinking…" : "Reading the code…").font(.caption).foregroundStyle(.secondary)
                }
            } else if message.wasInterrupted {
                Text("Stopped").font(.caption).foregroundStyle(.secondary)
            }
        } else {
            MarkdownText(text: message.text).font(.callout)   // as the side panel shows an answer
        }
    }

    private func actions(_ thread: SideThread) -> some View {
        HStack(spacing: 8) {
            if thread.isRunning {
                Button("Stop", systemImage: "stop.fill") { Task { await store.side.cancel(thread.id) } }
                    .help("Stop this answer; the question stays")
                    .accessibilityIdentifier("Inline answer stop")
            } else {
                Button("Ask more", systemImage: "arrowshape.turn.up.right") {
                    askingMore = true
                    followUpFocused = true
                }
                .help("Ask a follow-up here")
                .accessibilityIdentifier("Inline answer ask more")
            }
            Button("Open in panel", systemImage: "sidebar.right") { store.side.select(thread.id) }
                .help("Open this question in the side panel")
                .accessibilityIdentifier("Inline answer open in panel")
            Spacer(minLength: 0)
        }
        .buttonStyle(.borderless)
        .controlSize(.small)
        .font(.caption)
    }

    private func followUpField(_ thread: SideThread) -> some View {
        let busy = thread.isRunning || store.side.busyThreadIds.contains(thread.id)
        let ready = !busy && !followUp.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return HStack(alignment: .bottom, spacing: 6) {
            TextField("Ask a follow-up…", text: $followUp, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.callout)
                .lineLimit(1...4)
                .focused($followUpFocused)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(Color.panelFill(colorScheme), in: RoundedRectangle(cornerRadius: 6))
                .onKeyPress(.return, phases: .down) { press in
                    guard press.modifiers.contains(.shift) else { return .ignored }
                    if !InlineFieldKeys.newLineAtCaret() { followUp += "\n" }
                    return .handled
                }
                .onSubmit { askMore(thread.id, ready: ready) }
                .onExitCommand { askingMore = false }
                .accessibilityIdentifier("Inline answer follow-up field")
            Button {
                askMore(thread.id, ready: ready)
            } label: {
                Image(systemName: "arrow.up.circle.fill").font(.title3)
                    .foregroundStyle(ready ? Color.teal : Color.secondary.opacity(0.4))
            }
            .buttonStyle(.plain)
            .disabled(!ready)
            .help(ready ? Text("Ask (↩)") : busy ? Text("Wait for the answer to finish") : Text("Type a question first"))
            .accessibilityLabel("Ask")
            .accessibilityIdentifier("Inline answer follow-up send")
        }
    }

    private func askMore(_ threadId: String, ready: Bool) {
        guard ready else { return }
        let typed = followUp
        followUp = ""
        refusal = nil
        Task {
            if let reason = await store.side.askInline(typed, threadId: threadId) {
                refusal = reason
                followUp = typed
            } else {
                askingMore = false
            }
        }
    }

    private func firstLine(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
    }
}
