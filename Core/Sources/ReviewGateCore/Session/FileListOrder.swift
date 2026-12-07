import Foundation

// MARK: guide — docs/PROTOCOL.md §79.7 "추천 순서" and §81.2 "mechanical-only files last": the Changes list's orders. The base
// order (추천 순서, 위험 우선, git 순서, 쓰이는 코드 먼저), then the mechanical-only files at the end (stable), then the groups
// (설정·hook / Claude / 앱 밖) and "묶기" — the list, the drawer's list, ⌘] / ⌘[ and the move after a verdict all follow it.

/// The Changes list's order.
public enum FileListOrder: String, Sendable, Hashable, CaseIterable {
    /// §79.7: the guide's suggested reading order, then the other files riskiest first — offered while the round's guide has one.
    case suggested
    /// Riskiest first (`FileRisk.ordered`), git's order among equals.
    case risk
    /// As git lists them.
    case git
    /// §76: each file after the review files it uses (`FileUses.ordered`).
    case uses
}

/// §79.7: the order picked from the list's order menu, for the round it was picked in (`gate.turnStartTree`).
public struct FileListOrderPick: Sendable, Equatable {
    public var round: String?
    public var order: FileListOrder

    public init(round: String?, order: FileListOrder) {
        self.round = round
        self.order = order
    }
}

public enum FileListOrdering {
    /// §79.7 "추천 순서": the guide's `order` — its paths that are listed, each once, in its order — then the other files
    /// riskiest first.
    public static func suggested(_ files: [ChangedFile], order: [String]) -> [ChangedFile] {
        let byPath = Dictionary(files.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
        var placed = Set<String>()
        var out: [ChangedFile] = []
        for path in order {
            guard let file = byPath[path], placed.insert(path).inserted else { continue }
            out.append(file)
        }
        return out + FileRisk.ordered(files.filter { !placed.contains($0.path) })
    }

    /// §81.2: the mechanical-only files (generated, whitespace or imports only) after the others; both parts keep their order.
    public static func mechanicalLast(_ files: [ChangedFile]) -> [ChangedFile] {
        files.filter { $0.mechanical == nil } + files.filter { $0.mechanical != nil }
    }

    /// The files in `order` (`suggested`: the guide's order), the mechanical-only ones last.
    public static func ordered(_ files: [ChangedFile], order: FileListOrder, suggested: [String] = []) -> [ChangedFile] {
        let base: [ChangedFile] = switch order {
        case .suggested: Self.suggested(files, order: suggested)
        case .risk: FileRisk.ordered(files)
        case .git: files
        case .uses: FileUses.ordered(files)
        }
        return mechanicalLast(base)
    }
}

public extension AppState {
    /// The order saved in the settings (`changedFilesRiskOrder` / `changedFilesUsesOrder`): the list's order in a round without
    /// a suggested order or a pick of the user's.
    var savedFileListOrder: FileListOrder { fileListUsesOrder ? .uses : fileListRiskOrder ? .risk : .git }

    /// §79.7: the reading order the round's guide suggests (empty: none — no guide yet, or an engine before §79).
    var suggestedFileOrder: [String] { gate.guide?.order ?? [] }

    /// The order menu offers 추천 순서.
    var offersSuggestedOrder: Bool { !suggestedFileOrder.isEmpty }

    /// The list's order now: the one picked this round; else 추천 순서 while the guide suggests one; else the saved one.
    var fileListOrder: FileListOrder {
        if let pick = fileListOrderPick, pick.round == gate.turnStartTree, pick.order != .suggested || offersSuggestedOrder {
            return pick.order
        }
        return offersSuggestedOrder ? .suggested : savedFileListOrder
    }

    /// A pick from the order menu: kept in memory for this round; 위험 우선 / git 순서 / 쓰이는 코드 먼저 are also saved for the
    /// rounds after it (as the menu always did).
    func setFileListOrder(_ order: FileListOrder) {
        fileListOrderPick = FileListOrderPick(round: gate.turnStartTree, order: order)
        switch order {
        case .suggested:
            break
        case .risk, .git:
            settingsDefaults.set(order == .risk, forKey: AppSettings.Key.changedFilesRiskOrder)
            settingsDefaults.set(false, forKey: AppSettings.Key.changedFilesUsesOrder)
        case .uses:
            settingsDefaults.set(true, forKey: AppSettings.Key.changedFilesUsesOrder)
        }
    }
}
