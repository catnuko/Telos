import Foundation

/// Local sandbox storage for AI-generated Spaces (Mini-Apps).
/// Mirrors `~/.telos/spaces/<id>/` on iOS (`Application Support/TelosStandalone/spaces/<id>/`)
/// so Spaces open instantaneously offline (Plan A) and merge seamlessly when reconnecting to Host.
enum SpaceLocalStorage {
    private static let maxSnapshots = 10
    private static let validAccents: Set<String> = ["cyan", "blue", "indigo", "purple", "green", "amber", "rose"]

    private static var rootDir: URL {
        let fm = FileManager.default
        let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fm.temporaryDirectory
        let dir = appSupport
            .appendingPathComponent("TelosStandalone", isDirectory: true)
            .appendingPathComponent("spaces", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func sanitizeId(_ raw: String?) -> String {
        let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if trimmed.isEmpty {
            return "spc-\(UUID().uuidString.prefix(8).lowercased())"
        }
        let cleaned = trimmed
            .replacingOccurrences(of: "[^a-z0-9_-]+", with: "-", options: .regularExpression)
            .replacingOccurrences(of: "-+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let clipped = String(cleaned.prefix(56))
        if clipped.isEmpty {
            return "spc-\(UUID().uuidString.prefix(8).lowercased())"
        }
        return clipped.hasPrefix("spc-") ? clipped : "spc-\(clipped)"
    }

    private static func dirForSpace(_ id: String) -> URL {
        rootDir.appendingPathComponent(sanitizeId(id), isDirectory: true)
    }

    static func listSpaces() -> [TelosSpaceSummary] {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: [.isDirectoryKey]) else {
            return []
        }
        let dec = JSONDecoder()
        var out: [TelosSpaceSummary] = []
        for url in entries {
            let manifestURL = url.appendingPathComponent("manifest.json")
            guard let data = try? Data(contentsOf: manifestURL),
                  var summary = try? dec.decode(TelosSpaceSummary.self, from: data) else {
                continue
            }
            let snaps = listSnapshots(in: url)
            if snaps.count > summary.snapshotCount {
                summary.snapshotCount = snaps.count
            }
            out.append(summary)
        }
        return out.sorted { $0.updatedAt > $1.updatedAt }
    }

    static func readBundle(id: String) -> TelosSpaceBundle? {
        let dir = dirForSpace(id)
        let manifestURL = dir.appendingPathComponent("manifest.json")
        guard let manifestData = try? Data(contentsOf: manifestURL),
              var summary = try? JSONDecoder().decode(TelosSpaceSummary.self, from: manifestData) else {
            return nil
        }
        let html = (try? String(contentsOf: dir.appendingPathComponent("index.html"), encoding: .utf8)) ?? ""
        let dataDict: [String: JSONValue]
        if let rawData = try? Data(contentsOf: dir.appendingPathComponent("data.json")),
           let decoded = try? JSONDecoder().decode([String: JSONValue].self, from: rawData) {
            dataDict = decoded
        } else {
            dataDict = [:]
        }
        let snaps = listSnapshots(in: dir)
        if !snaps.isEmpty {
            summary.snapshotCount = snaps.count
        }
        return TelosSpaceBundle(space: summary, html: html, data: dataDict, snapshots: snaps)
    }

    static func saveMirroredBundle(_ bundle: TelosSpaceBundle) {
        let fm = FileManager.default
        let dir = dirForSpace(bundle.space.id)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        if let mData = try? JSONEncoder.pretty.encode(bundle.space) {
            try? mData.write(to: dir.appendingPathComponent("manifest.json"), options: .atomic)
        }
        try? bundle.html.write(to: dir.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
        if let dData = try? JSONEncoder.pretty.encode(bundle.data) {
            try? dData.write(to: dir.appendingPathComponent("data.json"), options: .atomic)
        }
        if !bundle.snapshots.isEmpty {
            let snapDir = dir.appendingPathComponent("snapshots", isDirectory: true)
            try? fm.createDirectory(at: snapDir, withIntermediateDirectories: true)
            for snap in bundle.snapshots {
                if let sData = try? JSONEncoder.pretty.encode(snap) {
                    try? sData.write(to: snapDir.appendingPathComponent("v\(snap.version).meta.json"), options: .atomic)
                }
            }
        }
    }

    static func upsertLocalSpace(
        id: String?,
        name: String,
        description: String? = nil,
        icon: String? = nil,
        accent: String? = nil,
        summary: String? = nil,
        badge: String? = nil,
        html: String? = nil,
        data: [String: JSONValue]? = nil,
        autoRefreshCron: String? = nil,
        autoRefreshPrompt: String? = nil,
        note: String? = nil
    ) throws -> TelosSpaceBundle {
        let fm = FileManager.default
        let cleanId = sanitizeId(id)
        let dir = dirForSpace(cleanId)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)

        let existing = readBundle(id: cleanId)
        let now = Date().timeIntervalSince1970 * 1000
        let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanName.isEmpty else {
            throw NSError(domain: "Space", code: 400, userInfo: [NSLocalizedDescriptionKey: "空间名称不能为空"])
        }

        let nextHtml = html ?? existing?.html ?? ""
        guard !nextHtml.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw NSError(domain: "Space", code: 400, userInfo: [NSLocalizedDescriptionKey: "首次创建空间必须提供完整的 index.html"])
        }

        let nextData = data ?? existing?.data ?? [:]
        var nextVersion = existing?.space.version ?? 1
        var snaps = existing?.snapshots ?? []

        if let existing, let html, !existing.html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, existing.html != html {
            snaps = saveLocalSnapshot(in: dir, version: existing.space.version, html: existing.html, note: note)
            nextVersion = existing.space.version + 1
        }

        let accentRaw = (accent ?? existing?.space.accent ?? "blue").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let finalAccent = validAccents.contains(accentRaw) ? accentRaw : "blue"
        let cleanCron: String?
        if let autoRefreshCron {
            let t = autoRefreshCron.trimmingCharacters(in: .whitespacesAndNewlines)
            cleanCron = t.isEmpty ? nil : t
        } else {
            cleanCron = existing?.space.autoRefreshCron
        }
        let cleanPrompt: String?
        if let autoRefreshPrompt {
            let t = autoRefreshPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
            cleanPrompt = t.isEmpty ? nil : t
        } else {
            cleanPrompt = existing?.space.autoRefreshPrompt
        }

        let cleanSummary: String?
        if let summary {
            let t = summary.trimmingCharacters(in: .whitespacesAndNewlines)
            cleanSummary = t.isEmpty ? nil : String(t.prefix(120))
        } else {
            cleanSummary = existing?.space.summary
        }

        let cleanBadge: String?
        if let badge {
            let t = badge.trimmingCharacters(in: .whitespacesAndNewlines)
            cleanBadge = t.isEmpty ? nil : String(t.prefix(40))
        } else {
            cleanBadge = existing?.space.badge
        }

        let sp = TelosSpaceSummary(
            id: cleanId,
            name: String(cleanName.prefix(60)),
            description: String((description ?? existing?.space.description ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(240)),
            icon: (icon ?? existing?.space.icon ?? "sparkles").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "sparkles" : (icon ?? existing?.space.icon ?? "sparkles"),
            accent: finalAccent,
            summary: cleanSummary,
            badge: cleanBadge,
            autoRefreshCron: cleanCron,
            autoRefreshPrompt: cleanPrompt,
            scheduleId: existing?.space.scheduleId,
            version: nextVersion,
            snapshotCount: snaps.count,
            createdAt: existing?.space.createdAt ?? now,
            updatedAt: now,
            dataUpdatedAt: data != nil ? now : (existing?.space.dataUpdatedAt ?? now)
        )

        try nextHtml.write(to: dir.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
        let dBytes = try JSONEncoder.pretty.encode(nextData)
        try dBytes.write(to: dir.appendingPathComponent("data.json"), options: .atomic)
        let mBytes = try JSONEncoder.pretty.encode(sp)
        try mBytes.write(to: dir.appendingPathComponent("manifest.json"), options: .atomic)

        return TelosSpaceBundle(space: sp, html: nextHtml, data: nextData, snapshots: snaps)
    }

    static func updateLocalSpaceData(
        id: String,
        data: [String: JSONValue],
        mode: String = "merge",
        summary: String? = nil,
        badge: String? = nil
    ) throws -> TelosSpaceBundle {
        guard let existing = readBundle(id: id) else {
            throw NSError(domain: "Space", code: 404, userInfo: [NSLocalizedDescriptionKey: "空间不存在：\(id)"])
        }
        let dir = dirForSpace(id)
        var nextData = mode == "replace" ? data : existing.data
        if mode != "replace" {
            for (k, v) in data {
                nextData[k] = v
            }
        }
        let now = Date().timeIntervalSince1970 * 1000
        var sp = existing.space
        if let summary {
            let t = summary.trimmingCharacters(in: .whitespacesAndNewlines)
            sp.summary = t.isEmpty ? nil : String(t.prefix(120))
        }
        if let badge {
            let t = badge.trimmingCharacters(in: .whitespacesAndNewlines)
            sp.badge = t.isEmpty ? nil : String(t.prefix(40))
        }
        sp.updatedAt = now
        sp.dataUpdatedAt = now

        let dBytes = try JSONEncoder.pretty.encode(nextData)
        try dBytes.write(to: dir.appendingPathComponent("data.json"), options: .atomic)
        let mBytes = try JSONEncoder.pretty.encode(sp)
        try mBytes.write(to: dir.appendingPathComponent("manifest.json"), options: .atomic)

        return TelosSpaceBundle(space: sp, html: existing.html, data: nextData, snapshots: existing.snapshots)
    }

    static func rollbackLocalSpace(id: String, targetVersion: Int? = nil) throws -> TelosSpaceBundle {
        guard let existing = readBundle(id: id) else {
            throw NSError(domain: "Space", code: 404, userInfo: [NSLocalizedDescriptionKey: "空间不存在：\(id)"])
        }
        let dir = dirForSpace(id)
        let localHtmlSnaps = listSnapshots(in: dir).filter {
            FileManager.default.fileExists(atPath: dir.appendingPathComponent("snapshots/v\($0.version).html").path)
        }
        guard !localHtmlSnaps.isEmpty else {
            throw NSError(domain: "Space", code: 400, userInfo: [NSLocalizedDescriptionKey: "暂无可回滚的本地历史快照"])
        }
        let chosen = targetVersion.flatMap { v in localHtmlSnaps.first { $0.version == v } } ?? localHtmlSnaps[0]
        let snapURL = dir.appendingPathComponent("snapshots/v\(chosen.version).html")
        let restoredHtml = try String(contentsOf: snapURL, encoding: .utf8)
        let snaps = saveLocalSnapshot(in: dir, version: existing.space.version, html: existing.html, note: "回滚至 v\(chosen.version) 前备份")
        var sp = existing.space
        sp.version += 1
        sp.snapshotCount = snaps.count
        sp.updatedAt = Date().timeIntervalSince1970 * 1000

        try restoredHtml.write(to: dir.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
        let mBytes = try JSONEncoder.pretty.encode(sp)
        try mBytes.write(to: dir.appendingPathComponent("manifest.json"), options: .atomic)
        return TelosSpaceBundle(space: sp, html: restoredHtml, data: existing.data, snapshots: snaps)
    }

    @discardableResult
    static func deleteLocalSpace(id: String) -> Bool {
        let dir = dirForSpace(id)
        guard FileManager.default.fileExists(atPath: dir.path) else { return false }
        try? FileManager.default.removeItem(at: dir)
        return true
    }

    static func pruneToHostIds(_ hostIds: Set<String>, preservingDirty dirtyIds: Set<String>) {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: nil) else { return }
        for url in entries {
            let sid = url.lastPathComponent
            if !hostIds.contains(sid) && !dirtyIds.contains(sid) {
                try? fm.removeItem(at: url)
            }
        }
    }

    static func jsonValue(from raw: Any) -> JSONValue {
        if let dict = raw as? [String: Any] {
            var out: [String: JSONValue] = [:]
            for (k, v) in dict {
                out[k] = jsonValue(from: v)
            }
            return .object(out)
        }
        if let arr = raw as? [Any] {
            return .array(arr.map { jsonValue(from: $0) })
        }
        if let num = raw as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return .bool(num.boolValue)
            }
            return .number(num.doubleValue)
        }
        if let str = raw as? String {
            return .string(str)
        }
        return .null
    }

    static func jsonDict(from raw: Any?) -> [String: JSONValue]? {
        guard let dict = raw as? [String: Any] else { return nil }
        var out: [String: JSONValue] = [:]
        for (k, v) in dict {
            out[k] = jsonValue(from: v)
        }
        return out
    }

    private static func listSnapshots(in dir: URL) -> [TelosSpaceSnapshotMeta] {
        let snapDir = dir.appendingPathComponent("snapshots", isDirectory: true)
        guard let entries = try? FileManager.default.contentsOfDirectory(at: snapDir, includingPropertiesForKeys: nil) else {
            return []
        }
        let dec = JSONDecoder()
        var byVersion: [Int: TelosSpaceSnapshotMeta] = [:]
        for url in entries where url.lastPathComponent.hasSuffix(".meta.json") {
            if let raw = try? Data(contentsOf: url),
               let meta = try? dec.decode(TelosSpaceSnapshotMeta.self, from: raw) {
                byVersion[meta.version] = meta
            }
        }
        return byVersion.values.sorted { $0.version > $1.version }
    }

    private static func saveLocalSnapshot(in dir: URL, version: Int, html: String, note: String?) -> [TelosSpaceSnapshotMeta] {
        let fm = FileManager.default
        let snapDir = dir.appendingPathComponent("snapshots", isDirectory: true)
        try? fm.createDirectory(at: snapDir, withIntermediateDirectories: true)
        try? html.write(to: snapDir.appendingPathComponent("v\(version).html"), atomically: true, encoding: .utf8)
        let meta = TelosSpaceSnapshotMeta(
            version: version,
            createdAt: Date().timeIntervalSince1970 * 1000,
            note: note?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? note : nil
        )
        if let mData = try? JSONEncoder.pretty.encode(meta) {
            try? mData.write(to: snapDir.appendingPathComponent("v\(version).meta.json"), options: .atomic)
        }
        let all = listSnapshots(in: dir)
        for stale in all.dropFirst(maxSnapshots) {
            try? fm.removeItem(at: snapDir.appendingPathComponent("v\(stale.version).html"))
            try? fm.removeItem(at: snapDir.appendingPathComponent("v\(stale.version).meta.json"))
        }
        return listSnapshots(in: dir)
    }
}
