// MARK: file-tree — docs/PROTOCOL.md §84: the folder tree on the wire — one folder's children per `list_dir`, and
// `state.files.treeVersion`, which changes when the open folders should be asked for again. Read leniently: an odd value
// never fails the whole reply.
import Foundation

/// §84: one child of a folder. `name` holds no `/`; the child's path is the folder's path + "/" + `name` (just `name` at the root).
public struct DirEntry: Sendable, Equatable, Hashable, Decodable {
    public enum Kind: String, Codable, Sendable { case dir, file }
    public var name: String
    /// A symlink is a `file`, as git lists it; an unknown kind reads as a file.
    public var kind: Kind

    public var isDirectory: Bool { kind == .dir }

    public init(name: String, kind: Kind = .file) {
        self.name = name
        self.kind = kind
    }

    private enum CodingKeys: String, CodingKey { case name, kind }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(name: try c.decode(String.self, forKey: .name), kind: lenientValue(Kind.self, c, .kind) ?? .file)
    }
}

/// §84: reply to `list_dir` — the folder's immediate children, folders first, then by name (natural, case-insensitive).
/// `truncated`: only the first 5 000 of `total`. `treeVersion`: the `state.files.treeVersion` it was read at.
public struct DirReply: Sendable, Equatable, Decodable {
    public var id: String?
    /// Repo-relative, "" for the root.
    public var path: String
    public var entries: [DirEntry]
    public var truncated: Bool
    public var total: Int
    public var treeVersion: Int

    public init(id: String? = nil, path: String, entries: [DirEntry], truncated: Bool = false, total: Int? = nil, treeVersion: Int = 0) {
        self.id = id
        self.path = path
        self.entries = entries
        self.truncated = truncated
        self.total = total ?? entries.count
        self.treeVersion = treeVersion
    }

    private enum CodingKeys: String, CodingKey { case id, path, entries, truncated, total, treeVersion }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: lenientValue(String.self, c, .id), path: lenientValue(String.self, c, .path) ?? "",
                  entries: lenientElements(DirEntry.self, c, .entries), truncated: lenientValue(Bool.self, c, .truncated) ?? false,
                  total: lenientValue(Int.self, c, .total), treeVersion: lenientValue(Int.self, c, .treeVersion) ?? 0)
    }
}

/// §84 `state.files`: `treeVersion` changes whenever what the folder tree lists may have changed — ask again for the shown
/// folders when it differs from the last value seen (a restarted engine starts at its start time in ms). Absent
/// without a project and from an older engine (no folder tree then).
public struct FileTreeState: Sendable, Equatable, Codable {
    public var treeVersion: Int

    public init(treeVersion: Int) {
        self.treeVersion = treeVersion
    }

    private enum CodingKeys: String, CodingKey { case treeVersion }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(treeVersion: lenientValue(Int.self, c, .treeVersion) ?? 0)
    }
}
