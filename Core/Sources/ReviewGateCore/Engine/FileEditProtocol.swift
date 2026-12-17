// MARK: file-edit — docs/PROTOCOL.md §83: what `project_file` says about changing a file, and `save_file`'s reply.
import Foundation

/// Why a file cannot be changed here (`edit.blocked`, the `reason` of a `file_not_editable` refusal).
public enum FileEditBlock: Sendable, Equatable {
    case binary, tooLarge, notUTF8, symlink, readOnly, nestedRepository
    /// A newer engine's reason.
    case other(String)

    public init(raw: String) {
        self = switch raw {
        case "binary": .binary
        case "too_large": .tooLarge
        case "not_utf8": .notUTF8
        case "symlink": .symlink
        case "read_only": .readOnly
        case "nested_repository": .nestedRepository
        default: .other(raw)
        }
    }
}

/// `project_file`'s `edit`: the version a save names (opaque: compared, never computed), with the whole text when it was
/// asked for — or why the file cannot be changed. No `edit` at all: an engine before §83.
public struct FileEditInfo: Sendable, Equatable, Decodable {
    public var version: String?
    /// The whole file with its own line endings (`project_file {text: true}`).
    public var text: String?
    public var blocked: FileEditBlock?

    public init(version: String? = nil, text: String? = nil, blocked: FileEditBlock? = nil) {
        self.version = version
        self.text = text
        self.blocked = blocked
    }

    private enum CodingKeys: String, CodingKey { case version, text, blocked }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(version: lenientValue(String.self, c, .version), text: lenientValue(String.self, c, .text),
                  blocked: lenientValue(String.self, c, .blocked).map(FileEditBlock.init(raw:)))
    }
}

/// Reply to `save_file`: the file as it is on disk now.
public struct FileSavedReply: Sendable, Equatable, Decodable {
    public var id: String?
    public var path: String
    public var version: String
    public var size: Int

    public init(id: String? = nil, path: String, version: String, size: Int = 0) {
        self.id = id
        self.path = path
        self.version = version
        self.size = size
    }

    private enum CodingKeys: String, CodingKey { case id, path, version, size }

    /// `version` is needed: without it the next save could name nothing.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: lenientValue(String.self, c, .id), path: lenientValue(String.self, c, .path) ?? "",
                  version: try c.decode(String.self, forKey: .version), size: lenientValue(Int.self, c, .size) ?? 0)
    }
}

/// What a refused `save_file` adds to its code: the version on disk now (`file_changed_on_disk` — an overwrite names it), or
/// why the file cannot be changed (`file_not_editable`).
public struct FileSaveRefusal: Sendable, Equatable {
    public var code: String
    public var version: String?
    public var reason: FileEditBlock?

    public init(code: String, version: String? = nil, reason: FileEditBlock? = nil) {
        self.code = code
        self.version = version
        self.reason = reason
    }
}
