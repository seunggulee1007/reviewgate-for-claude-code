import Foundation

// MARK: guide — docs/PROTOCOL.md §81.3 "Links keep your place" on the Mac: a link to another review file — a "↳ 쓰는 코드" /
// "↰ 쓰는 곳" chip, a turn-summary row, a guide risk — opens it at the right line and records Back history (⌃-), as Go to
// Definition does; a line the diff does not show lands on the first shown row after it.

public extension FileUse {
    /// "↳ 쓰는 코드": the B line of `names[i]`'s declaration in `path` (nil: not sent, or no such name).
    func declarationLine(_ i: Int = 0) -> Int? {
        guard let lines, lines.indices.contains(i) else { return nil }
        return lines[i]
    }

    /// "↰ 쓰는 곳": the using file's first added line that uses `names[i]` (nil: not sent, or no such name).
    func usedAtLine(_ i: Int = 0) -> Int? {
        guard let usedAt, usedAt.indices.contains(i) else { return nil }
        return usedAt[i]
    }
}

/// The row of a review diff a link lands on.
public enum DiffLinkTarget {
    /// The row a link to new-side line `line` lands on: the row that shows it; else the first shown row after it — a closed
    /// fold (a large diff's hunk, a mechanical hunk, the generated file) stands for its hunk's lines; else the last line row.
    /// `line` nil: the file's first change (Next Change's first stop). Nil when there is nowhere to go (no rows, no change).
    public static func row(line: Int?, items: [DiffDisplayItem], diff: FileDiff) -> String? {
        guard let line else { return DiffChangeNavigation.entry(.next, in: DiffChangeNavigation.rows(items: items)) }
        var lastLine: String?
        for item in items {
            switch item.kind {
            case let .line(shown), let .context(shown):
                guard shown.kind != .hunkHeader, let number = shown.newNo else { continue }
                if number >= line { return item.id }
                lastLine = item.id
            case let .foldedHunk(hunkId, _, open) where !open, let .mechanicalHunk(hunkId, _, _, open) where !open:
                let last = diff.hunks.first { $0.id == hunkId }?.lines.compactMap(\.newNo).max()
                if let last, last >= line { return item.id }
            case let .foldedFile(_, open) where !open:
                return item.id
            default:
                continue
            }
        }
        return lastLine
    }
}

public extension AppState {
    /// Where the user reads now, for Back: the project file in front (at the caret's line when the caret is in it), else the
    /// review file on screen (likewise), else the caret.
    var readingPlace: CodeNavLocation? {
        let caret = codeNav.caret
        if let shown = codeBrowser.selection {
            let line = caret?.view == .projectFile && caret?.path == shown.path ? caret?.line : shown.line
            return CodeNavLocation(view: .projectFile, path: shown.path, line: line)
        }
        guard let path = selectedPath else { return caret }
        return CodeNavLocation(view: .review, path: path, line: caret?.view == .review && caret?.path == path ? caret?.line : nil)
    }

    /// A link to `path` at `line` (nil: its first change): a review file opens in its diff there — a line the diff does not
    /// show, at the first shown row after it — and Back (⌃-) returns to where the user read; any other file opens read-only
    /// at the line (as Go to File).
    func openReviewLink(path: String, line: Int?) {
        codeNav.dismissPopup()
        guard changedFile(path: path) != nil else {
            goToFile(path: path, line: line)
            return
        }
        codeNav.openLink(path, line: line, from: readingPlace)
    }

    /// A chip's ⌥-click (§65.5's peek): the lines of `path` (B) around `line`, for a look without leaving the diff.
    func linePreview(path: String, line: Int) async throws -> SymbolPreviewReply {
        let event = try await reply(.definitionPreview(path: path, line: line))
        guard case let .definitionPreview(preview) = event else { throw EngineClientError.unexpectedReply(String(describing: event)) }
        return preview
    }
}
