import Foundation

// MARK: wave4b w4b-files — docs/PROTOCOL.md §40.2: the review list's wire fields — the engine's risk badges
// (`changedFiles[].risks` / `riskScore`, also on `turn_summary.files[]`), file modes and a rename's similarity, and what a
// `file_diff` without lines is (`similarity`, `oldMode` / `newMode`, `binarySize`). Every field is optional and read
// leniently: an older engine sends none of them and the client's own rules apply.

enum FileListWire {
    struct ChangedFileFields {
        var risks: [String]?
        var riskScore: Int?
        var oldMode: String?
        var newMode: String?
        var similarity: Int?
        var uses: [FileUse] = []   // §76
    }

    private enum Keys: String, CodingKey { case risks, riskScore, oldMode, newMode, similarity, uses }

    static func changedFile(from decoder: Decoder) -> ChangedFileFields {
        guard let c = try? decoder.container(keyedBy: Keys.self) else { return ChangedFileFields() }
        return ChangedFileFields(
            risks: (try? c.decodeIfPresent([String].self, forKey: .risks)) ?? nil,
            riskScore: (try? c.decodeIfPresent(Int.self, forKey: .riskScore)) ?? nil,
            oldMode: (try? c.decodeIfPresent(String.self, forKey: .oldMode)) ?? nil,
            newMode: (try? c.decodeIfPresent(String.self, forKey: .newMode)) ?? nil,
            similarity: (try? c.decodeIfPresent(Int.self, forKey: .similarity)) ?? nil,
            uses: ((try? c.decodeIfPresent([LenientFileUse].self, forKey: .uses)) ?? nil)?.compactMap(\.use) ?? [])
    }

    /// One `uses` entry; a malformed one is dropped, not the list.
    private struct LenientFileUse: Decodable {
        var use: FileUse?
        init(from decoder: Decoder) throws {
            use = try? FileUse(from: decoder)
        }
    }
}

// MARK: - §76 Used code first

/// §76: another review file whose added or changed declarations `names` this file's added lines use.
public struct FileUse: Sendable, Hashable, Codable {
    public var path: String
    public var names: [String]
    // MARK: guide — §81.3 (nil: not sent, an older engine, or not one per name)
    /// The B line of each name's declaration in `path`.
    public var lines: [Int]?
    /// The first added line of the using file that uses each name.
    public var usedAt: [Int]?

    public init(path: String, names: [String], lines: [Int]? = nil, usedAt: [Int]? = nil) {
        self.path = path
        self.names = names
        self.lines = lines
        self.usedAt = usedAt
    }

    private enum CodingKeys: String, CodingKey { case path, names, lines, usedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let names = try c.decode([String].self, forKey: .names)
        func parallel(_ key: CodingKeys) -> [Int]? {
            guard let list = lenientValue([Int].self, c, key), list.count == names.count else { return nil }
            return list
        }
        self.init(path: try c.decode(String.self, forKey: .path), names: names, lines: parallel(.lines), usedAt: parallel(.usedAt))
    }
}

/// §76 "쓰이는 코드 먼저": each file after the review files it uses, in the incoming order otherwise — a file's uses are
/// placed right before it (depth first, cycles broken where they close), so the code a change calls is read before the
/// change. The same rule as Electron's `usesFirst`.
public enum FileUses {
    public static func ordered(_ files: [ChangedFile]) -> [ChangedFile] {
        let byPath = Dictionary(files.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
        var seen = Set<String>()
        var out: [ChangedFile] = []
        func visit(_ file: ChangedFile) {
            guard seen.insert(file.path).inserted else { return }
            for use in file.uses { if let used = byPath[use.path] { visit(used) } }
            out.append(file)
        }
        files.forEach(visit)
        return out
    }

    /// The review files whose added lines use `path`'s changed code, in `files`' order.
    public static func users(of path: String, in files: [ChangedFile]) -> [ChangedFile] {
        files.filter { $0.uses.contains { $0.path == path } }
    }
}

/// A binary file's size in bytes on each side (nil: that side has no file).
public struct FileDiffBinarySize: Sendable, Equatable, Codable {
    public var old: Int64?
    public var new: Int64?

    public init(old: Int64?, new: Int64?) {
        self.old = old
        self.new = new
    }
}

/// `FileDiff`'s §40.2 fields.
public struct FileDiffMeta: Sendable, Equatable {
    /// `old mode` / `deleted file mode` when the patch names it (`100644`, `100755`, `120000`).
    public var oldMode: String?
    /// `new mode`, or `new file mode` of a new executable file.
    public var newMode: String?
    /// A rename's similarity in percent (100: moved without a content change).
    public var similarity: Int?
    public var binarySize: FileDiffBinarySize?

    public init(oldMode: String? = nil, newMode: String? = nil, similarity: Int? = nil, binarySize: FileDiffBinarySize? = nil) {
        self.oldMode = oldMode
        self.newMode = newMode
        self.similarity = similarity
        self.binarySize = binarySize
    }

    private enum Keys: String, CodingKey { case oldMode, newMode, similarity, binarySize }

    static func lenient(from decoder: Decoder) -> FileDiffMeta {
        guard let c = try? decoder.container(keyedBy: Keys.self) else { return FileDiffMeta() }
        return FileDiffMeta(
            oldMode: (try? c.decodeIfPresent(String.self, forKey: .oldMode)) ?? nil,
            newMode: (try? c.decodeIfPresent(String.self, forKey: .newMode)) ?? nil,
            similarity: (try? c.decodeIfPresent(Int.self, forKey: .similarity)) ?? nil,
            binarySize: (try? c.decodeIfPresent(FileDiffBinarySize.self, forKey: .binarySize)) ?? nil)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encodeIfPresent(oldMode, forKey: .oldMode)
        try c.encodeIfPresent(newMode, forKey: .newMode)
        try c.encodeIfPresent(similarity, forKey: .similarity)
        try c.encodeIfPresent(binarySize, forKey: .binarySize)
    }
}
