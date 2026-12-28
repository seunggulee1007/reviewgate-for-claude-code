import SwiftUI
import ReviewGateCore

// MARK: code-browser — docs/PROTOCOL.md §47: the sidebar's Search tab (Find in Project ⇧⌘F). `project_search` (git grep over
// the project's files, a fixed string or with [.*] a regular expression, case ignored unless asked) a moment after the
// typing stops or on ↩; the matches by file, each opening the file read-only in the diff pane at its line.

struct ProjectSearchSidebar: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @FocusState private var focused: Bool

    /// Typing searches once the query is this long (↩ searches any).
    private static let autoSearchMinLength = 2

    var body: some View {
        @Bindable var browser = store.codeBrowser
        // [.*] on and ICU cannot compile the query: why under the field — the engine's reason once it refused this very query,
        // else "Invalid regex" (ICU's in the tooltip). Once the engine answered it with matches, its summary instead (the rows
        // then unmarked). A refusal of an earlier query never shows for this one.
        let typed = browser.regex ? FindPattern(browser.searchQuery, options: FindOptions(caseSensitive: browser.caseSensitive, wholeWord: browser.wholeWord, regex: true)) : .none
        let answered = browser.answeredKey == currentKey(browser)
        let regexProblem = typed.error.flatMap { answered && browser.searchReply != nil ? nil : $0 }
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Find in project", text: $browser.searchQuery)
                        .textFieldStyle(.plain)
                        .focused($focused)
                        .onSubmit { Task { await store.searchProject() } }
                        .accessibilityIdentifier("Find in project field")
                    if browser.isSearching {
                        ProgressView().controlSize(.small)
                    } else if !browser.searchQuery.isEmpty {
                        Button("Clear", systemImage: "xmark.circle.fill") { browser.searchQuery = "" }
                            .labelStyle(.iconOnly)
                            .buttonStyle(IconButtonStyle(padding: 2))
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 8).padding(.vertical, 5)
                .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                HStack(spacing: 6) {
                    Toggle(isOn: $browser.caseSensitive) { Text(verbatim: "Aa") }
                        .toggleStyle(.button)
                        .controlSize(.small)
                        .help("Match case")
                        .accessibilityLabel("Match case")
                        .accessibilityIdentifier("Find in project match case")
                    Toggle(isOn: $browser.wholeWord) { Text(verbatim: "W").underline() }
                        .toggleStyle(.button)
                        .controlSize(.small)
                        .help("Whole word")
                        .accessibilityLabel("Whole word")
                        .accessibilityIdentifier("Find in project whole word")
                    Toggle(isOn: $browser.regex) { Text(verbatim: ".*") }
                        .toggleStyle(.button)
                        .controlSize(.small)
                        .help("Use regular expression")
                        .accessibilityLabel("Use regular expression")
                        .accessibilityIdentifier("Find in project regex")
                    Spacer(minLength: 4)
                    if regexProblem == nil { statusText(browser).help(typed.error ?? "") }
                }
                if let problem = regexProblem {
                    Text(verbatim: (answered ? browser.searchError : nil) ?? CodeBrowserText.invalidRegex())
                        .font(.caption)
                        .foregroundStyle(.red)
                        .lineLimit(2)
                        .help(problem)
                        .accessibilityIdentifier("Find in project regex error")
                }
            }
            .padding(10)
            Divider()
            results(browser)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear { focused = true }
        .onChange(of: browser.searchPresentTick) { _, _ in focused = true }
        .task(id: SearchKey(query: browser.searchQuery, caseSensitive: browser.caseSensitive, wholeWord: browser.wholeWord, regex: browser.regex)) {
            let query = browser.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            guard query.isEmpty || query.count >= Self.autoSearchMinLength else { return }
            // This key was searched already, or is being searched (the tab shown again, a row's "Find in Project").
            if browser.searchedKey == currentKey(browser) { return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await store.searchProject()
        }
        .accessibilityIdentifier("Find in project")
    }

    private struct SearchKey: Equatable {
        let query: String
        let caseSensitive: Bool
        let wholeWord: Bool
        let regex: Bool
    }

    private func currentKey(_ browser: CodeBrowserStore) -> String {
        CodeBrowserStore.searchKey(query: browser.searchQuery, caseSensitive: browser.caseSensitive, wholeWord: browser.wholeWord, regex: browser.regex)
    }

    @ViewBuilder
    private func statusText(_ browser: CodeBrowserStore) -> some View {
        if let error = browser.searchError {
            Text(verbatim: error).font(.caption).foregroundStyle(.red).lineLimit(2)
        } else if let reply = browser.searchReply {
            Text(verbatim: CodeBrowserText.summary(reply, files: browser.searchGroups.count))
                .font(.caption)
                .foregroundStyle(reply.truncated || reply.timedOut ? Color.orange : Color.secondary)
                .lineLimit(2)
                .accessibilityIdentifier("Find in project summary")
        }
    }

    @ViewBuilder
    private func results(_ browser: CodeBrowserStore) -> some View {
        if browser.searchGroups.isEmpty {
            VStack(spacing: 6) {
                Image(systemName: "text.magnifyingglass").font(.title2).foregroundStyle(.tertiary)
                if browser.searchQuery.isEmpty {
                    Text("Search every file of the project — the results open the file at their line")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            // The reply's query marked with the switches it was searched with, whole words by the engine's rule, as a regex
            // when it was searched as one (no marks when ICU cannot compile it).
            let pattern = browser.searchPattern
            let current = browser.selection
            List {
                ForEach(browser.searchGroups) { group in
                    Section {
                        ForEach(group.matches, id: \.self) { match in
                            Button { store.openProjectFile(path: match.path, line: match.line) } label: {
                                matchRow(match, pattern: pattern, isCurrent: current?.path == match.path && current?.line == match.line)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .listRowInsets(EdgeInsets(top: 1, leading: 8, bottom: 1, trailing: 8))
                        }
                    } header: {
                        groupHeader(group)
                    }
                }
            }
            .listStyle(.plain)
            .environment(\.defaultMinListRowHeight, 1)
        }
    }

    private func groupHeader(_ group: ProjectSearchGroup) -> some View {
        let name = (group.path as NSString).lastPathComponent
        let folder = (group.path as NSString).deletingLastPathComponent
        return Button { store.openProjectFile(path: group.path, line: group.matches.first?.line) } label: {
            HStack(spacing: 6) {
                Image(systemName: "doc.text").foregroundStyle(.secondary)
                Text(verbatim: name).font(.callout.weight(.semibold)).lineLimit(1)
                Text(verbatim: folder).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
                Spacer(minLength: 4)
                Text(verbatim: String(group.matches.count))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(group.path)
    }

    private func matchRow(_ match: ProjectSearchMatch, pattern: FindPattern, isCurrent: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: String(match.line))
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(minWidth: 34, alignment: .trailing)
            Text(marked(match.text, pattern: pattern))
                .font(.system(.caption, design: .monospaced))
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2).padding(.horizontal, 4)
        .background(isCurrent ? Color.accentColor.wash(colorScheme, light: 0.18, dark: 0.28) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 4))
        .help(match.text)
    }

    /// The line without its indent, the pattern's matches marked — a regular expression within `FindBudget.rowLimit` per
    /// row (a backtracking pattern cannot stall the list); one that runs out leaves the row unmarked.
    private func marked(_ text: String, pattern: FindPattern) -> AttributedString {
        let shown = String(text.drop { $0 == " " || $0 == "\t" })
        var out = AttributedString(shown)
        var budget = FindBudget(FindBudget.rowLimit)
        let ranges = pattern.ranges(in: shown, budget: &budget)
        for range in budget.gaveUp ? [] : ranges {
            if let r = Range<AttributedString.Index>(range, in: out) {
                out[r].swiftUI.backgroundColor = Color.yellow.opacity(0.55)
                out[r].swiftUI.foregroundColor = .black
            }
        }
        return out
    }
}
