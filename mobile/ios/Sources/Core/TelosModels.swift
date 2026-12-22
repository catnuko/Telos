import Foundation
import UIKit

enum TelosIconResolver {
    private static let semanticMap: [String: String] = [
        "model": "cpu.fill",
        "cpu": "cpu.fill",
        "api_key": "key.fill",
        "key": "key.fill",
        "token": "key.fill",
        "device": "desktopcomputer",
        "desktop": "desktopcomputer",
        "server": "server.rack",
        "skill": "sparkles",
        "sparkles": "sparkles",
        "workflow": "point.3.connected.trianglepath.dotted",
        "mcp": "powerplug.fill",
        "plug": "powerplug.fill",
        "database": "cylinder.split.1x2.fill",
        "db": "cylinder.split.1x2.fill",
        "webhook": "bell.badge.fill",
        "bell": "bell.badge.fill",
        "bookmark": "Safari" == "" ? "globe" : "globe",
        "globe": "globe",
        "web": "globe",
        "link": "link",
        "dataset": "tablecells.fill",
        "chart": "chart.bar.xaxis",
        "prompt_template": "doc.text.fill",
        "doc": "doc.text.fill",
        "folder": "folder.fill",
        "cloud_storage": "icloud.fill",
        "cloud": "icloud.fill",
        "terminal": "terminal.fill",
        "check": "checkmark.seal.fill",
        "bolt": "bolt.fill",
        "shield": "lock.shield.fill",
        "tool": "wrench.and.screwdriver.fill",
        "agent": "person.crop.rectangle.stack.fill",
        "calendar": "calendar",
        "checklist": "checklist",
        "creditcard": "creditcard.fill",
        "ledger": "list.bullet.rectangle.portrait.fill",
        "space": "square.grid.2x2.fill",
        "side_chat": "bubble.left.and.bubble.right.fill",
        "chat": "bubble.left.and.bubble.right.fill",
        "app": "app.dashed",
        "monitor": "waveform.path.ecg",
        "clock": "clock.fill",
        "flame": "flame.fill",
        "star": "star.fill",
        "heart": "heart.fill",
        "book": "book.fill",
        "note": "note.text",
    ]

    static func symbol(iconHint: String?, kind: String = "") -> String {
        if let raw = iconHint?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            let lower = raw.lowercased()
            if let mapped = semanticMap[lower] { return mapped }
            if UIImage(systemName: raw) != nil { return raw }
            if UIImage(systemName: lower) != nil { return lower }
        }
        let k = kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let mapped = semanticMap[k] { return mapped }
        if k.contains("db") || k.contains("sql") || k.contains("mongo") || k.contains("redis") {
            return "cylinder.split.1x2.fill"
        }
        if k.contains("key") || k.contains("token") || k.contains("secret") || k.contains("auth") {
            return "key.fill"
        }
        if k.contains("hook") || k.contains("bot") || k.contains("notify") {
            return "bell.badge.fill"
        }
        if k.contains("url") || k.contains("site") || k.contains("web") || k.contains("account") {
            return "globe"
        }
        if k.contains("doc") || k.contains("prompt") || k.contains("template") {
            return "doc.text.fill"
        }
        if k.contains("cloud") || k.contains("bucket") || k.contains("s3") {
            return "icloud.fill"
        }
        return "cube.fill"
    }
}

// MARK: - Generic JSON Value

enum JSONValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let obj = try? container.decode([String: JSONValue].self) {
            self = .object(obj)
        } else if let arr = try? container.decode([JSONValue].self) {
            self = .array(arr)
        } else {
            self = .null
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .object(let o): try container.encode(o)
        case .array(let a): try container.encode(a)
        case .null: try container.encodeNil()
        }
    }

    var compactSummary: String {
        switch self {
        case .string(let s):
            return s
        case .number(let n):
            if n.rounded() == n { return String(Int64(n)) }
            return String(n)
        case .bool(let b):
            return b ? "true" : "false"
        case .null:
            return ""
        case .array(let arr):
            return "[" + arr.prefix(4).map(\.compactSummary).joined(separator: ", ") + (arr.count > 4 ? ", …" : "") + "]"
        case .object(let dict):
            let preferredKeys = ["command", "cmd", "path", "url", "query", "title", "name", "objective", "prompt"]
            for key in preferredKeys {
                if let v = dict[key], case .string(let text) = v, !text.isEmpty {
                    return "\(key): \(text)"
                }
            }
            let pairs = dict.keys.sorted().prefix(3).compactMap { k -> String? in
                guard let v = dict[k] else { return nil }
                let s = v.compactSummary
                return s.isEmpty ? nil : "\(k): \(s)"
            }
            return pairs.joined(separator: " · ")
        }
    }

    var prettyPrinted: String {
        guard let data = try? JSONEncoder.pretty.encode(self),
              let str = String(data: data, encoding: .utf8) else {
            return compactSummary
        }
        return str
    }
}

extension JSONEncoder {
    static let pretty: JSONEncoder = {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return enc
    }()
}

// MARK: - Core Domain Protocol Models (aligned with src/shared/protocol.ts)

enum BudgetPreset: String, Codable, CaseIterable, Identifiable, Sendable {
    case saver
    case balanced
    case max

    var id: String { rawValue }

    var label: String {
        switch self {
        case .saver: return "省钱"
        case .balanced: return "均衡"
        case .max: return "全力"
        }
    }

    var subtitle: String {
        switch self {
        case .saver: return "优先轻量高速模型，严格控制步数与开销"
        case .balanced: return "主对话使用默认主力模型，子代理自动高性价比分流"
        case .max: return "主对话升级高阶推理模型，放宽多步深挖上限"
        }
    }

    var symbolName: String {
        switch self {
        case .saver: return "leaf.fill"
        case .balanced: return "dial.medium.fill"
        case .max: return "bolt.fill"
        }
    }
}

struct TelosSession: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var title: String
    let createdAt: Double
    var updatedAt: Double
}

struct TelosAttachment: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let mimeType: String
    let size: Int
    let kind: String // "image" | "file"
    let workspacePath: String?
    let url: String
}

struct TelosMessage: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let seq: Int
    let sessionId: String
    let runId: String?
    let role: String // "user" | "assistant"
    let agent: String? // "dispatcher" | "worker"
    var text: String
    var attachments: [TelosAttachment]?
    var scheduleId: String? = nil
    var scheduleName: String? = nil
    var intermediate: Bool? = nil
    let createdAt: Double
}

struct GenerativeUIMetric: Codable, Equatable, Sendable {
    var label: String
    var value: String
    var trend: String?
}

struct GenerativeUIItem: Codable, Equatable, Sendable {
    var label: String
    var value: String
    var hint: String?
}

struct GenerativeUIAction: Codable, Equatable, Sendable {
    var label: String
    var prompt: String
    var style: String? // "primary" | "secondary" | "destructive"
}

struct GenerativeUIResourceSnapshot: Codable, Equatable, Sendable {
    var id: String?
    var kind: String
    var categoryLabel: String
    var icon: String?
    var name: String
    var description: String
    var fields: [String: String]?
    var envName: String?
    var hasSecret: Bool?
    var secretMask: String?
    var contentPreview: String?
    var online: Bool?
}

struct GenerativeUITaskSnapshot: Codable, Equatable, Sendable {
    var id: String
    var title: String
    var objective: String
    var phase: String
}

struct GenerativeUIScheduleSnapshot: Codable, Equatable, Sendable {
    var id: String
    var name: String
    var cron: String
    var enabled: Bool
    var nextRunAt: Double?
}

struct GenerativeUISpaceSnapshot: Codable, Equatable, Sendable {
    var id: String
    var name: String
    var description: String?
    var icon: String?
    var accent: String?
    var summary: String?
    var badge: String?
    var version: Int?
    var autoRefreshCron: String?
    var dataUpdatedAt: Double?
}

struct GenerativeUISideChatSnapshot: Codable, Equatable, Sendable {
    var id: String
    var title: String
    var preview: String?
}

struct GenerativeUIPayload: Codable, Equatable, Sendable {
    var kind: String // "resource_card" | "task_card" | "schedule_card" | "space_card" | "side_chat_card" | "custom_card"
    var action: String?
    var title: String?
    var subtitle: String?
    var badge: String?
    var icon: String?
    var accent: String?
    var body: String?
    var resource: GenerativeUIResourceSnapshot?
    var tasks: [GenerativeUITaskSnapshot]?
    var schedule: GenerativeUIScheduleSnapshot?
    var space: GenerativeUISpaceSnapshot? = nil
    var sideChat: GenerativeUISideChatSnapshot? = nil
    var metrics: [GenerativeUIMetric]?
    var items: [GenerativeUIItem]?
    var actions: [GenerativeUIAction]?
}

struct ToolCallRecord: Codable, Equatable, Identifiable, Sendable {
    var id: String { callId }
    let callId: String
    let seq: Int
    let sessionId: String
    let runId: String
    let name: String
    let args: JSONValue?
    var status: String // "running" | "ok" | "error" | "denied"
    var result: String?
    var error: String?
    var ui: GenerativeUIPayload?
    let startedAt: Double
    var endedAt: Double?
    var durationMs: Double?
}

struct TaskAllocation: Codable, Equatable, Sendable {
    var modelId: String?
    var modelTier: String
    var resourceIds: [String]
    var maxSteps: Int
    var maxTokens: Int?
    var rationale: String?
}

struct TaskUsage: Codable, Equatable, Sendable {
    var steps: Int
    var tokenIn: Int
    var tokenOut: Int
    var runs: Int
}

struct TelosTask: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let sessionId: String
    let parentId: String?
    var title: String
    var objective: String
    var phase: String // "pending" | "running" | "blocked" | "completed" | "cancelled"
    var resourceId: String?
    var runId: String?
    var blockerCode: String?
    var blockerNote: String?
    var allocation: TaskAllocation?
    var usage: TaskUsage?
    let createdAt: Double
    var updatedAt: Double
    var revision: Int

    var phaseLabel: String {
        switch phase {
        case "running": return "执行中"
        case "blocked": return "待介入"
        case "pending": return "排队中"
        case "completed": return "已完成"
        case "cancelled": return "已取消"
        default: return phase
        }
    }

    var phaseRank: Int {
        switch phase {
        case "blocked": return 0
        case "running": return 1
        case "pending": return 2
        case "completed": return 3
        case "cancelled": return 4
        default: return 5
        }
    }
}

struct TelosResource: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var kind: String
    var categoryLabel: String?
    var icon: String?
    var fields: [String: String]?
    var name: String
    var description: String
    var content: String?
    var envName: String?
    var hasSecret: Bool?
    var secretMask: String?
    var tags: [String]
    var profile: String?
    var costTier: String?
    var needsApproval: Bool
    var online: Bool
    let createdAt: Double
    var updatedAt: Double

    static func defaultCategoryLabel(for kind: String) -> String {
        switch kind {
        case "model": return "单元模型的资源"
        case "api_key": return "API Key"
        case "device": return "远程电脑设备的资源"
        case "skill": return "技能以及工作流处理方法"
        case "mcp": return "连接器"
        case "tool": return "工具"
        case "agent": return "子代理配置"
        case "database": return "数据库连接"
        case "webhook": return "通知与机器人"
        case "bookmark": return "站点与账号入口"
        case "dataset": return "数据集与知识源"
        case "prompt_template": return "提示词与模板"
        case "cloud_storage": return "云存储资源"
        default: return kind
        }
    }

    var kindLabel: String {
        if let custom = categoryLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty {
            return custom
        }
        return Self.defaultCategoryLabel(for: kind)
    }

    var shortKindLabel: String {
        if let custom = categoryLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty {
            return custom
        }
        switch kind {
        case "model": return "单元模型"
        case "api_key": return "API Key"
        case "device": return "远程电脑设备"
        case "skill": return "技能与工作流"
        case "mcp": return "连接器"
        case "tool": return "工具"
        case "agent": return "子代理"
        default: return Self.defaultCategoryLabel(for: kind)
        }
    }

    var symbolName: String {
        TelosIconResolver.symbol(iconHint: icon, kind: kind)
    }
}

struct PatchResourcePayload: Encodable, Sendable {
    var kind: String?
    var categoryLabel: String?
    var icon: String?
    var fields: [String: String]?
    var name: String?
    var description: String?
    var content: String?
    var envName: String?
    var secret: String?
    var tags: [String]?
    var online: Bool?
    var needsApproval: Bool?
}

struct TelosRun: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let sessionId: String
    let agent: String
    let parentRunId: String?
    let title: String
    var scheduleId: String? = nil
    var scheduleName: String? = nil
    var status: String // "running" | "completed" | "failed" | "cancelled"
    var modelId: String?
    var model: String?
    var startedAt: Double
    var endedAt: Double?
    var error: String?
    var stepCount: Int
    var tokenIn: Int
    var tokenOut: Int
}

struct TelosApproval: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let seq: Int
    let sessionId: String
    let runId: String
    let callId: String
    let tool: String
    let title: String
    let detail: String
    var ui: GenerativeUIPayload?
    var status: String // "pending" | "approved" | "denied"
    let createdAt: Double
}

struct TelosSchedule: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var name: String
    var prompt: String
    var cron: String
    var enabled: Bool
    var budgetPreset: BudgetPreset?
    var sessionId: String?
    var lastRunAt: Double?
    var nextRunAt: Double?
    var lastStatus: String // "idle" | "running" | "ok" | "error"
    var lastError: String?
    var runCount: Int
    let createdAt: Double
    var updatedAt: Double
}

// MARK: - AI-Generated Interactive Spaces (Mini-Apps)

struct TelosSpaceSnapshotMeta: Codable, Equatable, Identifiable, Sendable {
    var id: Int { version }
    let version: Int
    let createdAt: Double
    var note: String?
}

struct TelosSpaceSummary: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var name: String
    var description: String
    var icon: String
    var accent: String?
    var summary: String?
    var badge: String?
    var autoRefreshCron: String?
    var autoRefreshPrompt: String?
    var scheduleId: String?
    var version: Int
    var snapshotCount: Int
    let createdAt: Double
    var updatedAt: Double
    var dataUpdatedAt: Double

    var symbolName: String {
        TelosIconResolver.symbol(iconHint: icon, kind: "space")
    }
}

struct TelosSpaceBundle: Codable, Equatable, Sendable {
    var space: TelosSpaceSummary
    var html: String
    var data: [String: JSONValue]
    var snapshots: [TelosSpaceSnapshotMeta]
}

struct UpdateSpaceDataPayload: Encodable, Sendable {
    var data: [String: JSONValue]
    var mode: String?
    var summary: String?
    var badge: String?
}

struct SpaceActionPayload: Encodable, Sendable {
    var action: String
    var payload: [String: JSONValue]?
}

struct SpaceActionResponse: Decodable, Sendable {
    let ok: Bool
    let runId: String?
    let message: String?
}

struct SpaceRollbackPayload: Encodable, Sendable {
    var version: Int?
}

struct WireState: Codable, Equatable, Sendable {
    var seq: Int
    var sessions: [TelosSession]
    var messages: [TelosMessage]
    var tools: [ToolCallRecord]
    var tasks: [TelosTask]
    var resources: [TelosResource]
    var runs: [TelosRun]
    var approvals: [TelosApproval]
    var schedules: [TelosSchedule]?
    var spaces: [TelosSpaceSummary]? = nil
}

struct DaemonMeta: Codable, Equatable, Sendable {
    var version: String
    var provider: String
    var model: String
    var approval: String
    var budgetPreset: BudgetPreset
    var workspace: String
    var startedAt: Double
    var assistantName: String?
    var ready: Bool
}

// MARK: - Persona & Memory Models

struct PersonaFileView: Codable, Equatable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let title: String
    let subtitle: String
    var content: String
    var size: Int
    var updatedAt: Double
}

struct RelationshipEntry: Codable, Equatable, Identifiable, Sendable {
    var id: String { slug }
    let kind: String // "person" | "group"
    let slug: String
    let target: String
    var title: String
    var summary: String
    var content: String
    var updatedAt: Double
}

struct PersonaSnapshot: Codable, Equatable, Sendable {
    var assistantName: String
    var avatarUpdatedAt: Double?
    var files: [PersonaFileView]
    var relationships: [RelationshipEntry]
    var systemPromptPath: String
}

// MARK: - Network Routes, Pairing & Settings Models

struct TelosRoute: Codable, Equatable, Identifiable, Sendable {
    var id: String { url }
    let kind: String   // "lan" | "tailscale" | "public" | "relay"
    let label: String
    let url: String
    let priority: Int

    var isLoopback: Bool {
        guard let host = URL(string: url)?.host?.lowercased() else { return false }
        return host == "localhost" || host == "::1" || host.hasPrefix("127.")
    }

    var tierRank: Int {
        if isLoopback { return 0 }
        switch kind {
        case "lan": return 1
        case "tailscale": return 2
        case "public": return 3
        case "relay": return 4
        default: return 5
        }
    }

    var shortBadge: String {
        if isLoopback { return "本机直连" }
        switch kind {
        case "lan": return "局域网直连"
        case "tailscale": return "Tailscale"
        case "public": return "公网隧道"
        case "relay": return "远程中继"
        default: return label
        }
    }
}

struct HealthProbeResponse: Decodable, Sendable {
    let ok: Bool?
    let nodeId: String?
    let assistantName: String?
}

struct AuthStatusBody: Decodable, Sendable {
    let required: Bool
    let authenticated: Bool
}

struct PairExchangeResponse: Decodable, Sendable {
    let ok: Bool?
    let nodeId: String?
    let sessionCookieName: String?
    let sessionCookieValue: String?
    let routes: [TelosRoute]?
}

struct RoutesSyncResponse: Decodable, Sendable {
    let nodeId: String?
    let routes: [TelosRoute]?
}

struct PairCodeEndpoint: Codable, Equatable, Identifiable, Sendable {
    var id: String { url }
    let label: String
    let url: String
    let kind: String?
    let pairUrl: String
}

struct PairCodeResult: Codable, Equatable, Sendable {
    let code: String
    let expiresAt: Double
    let nodeId: String
    let universalPairUrl: String
    let routes: [TelosRoute]
    let endpoints: [PairCodeEndpoint]
}

struct DiscoveredModelOption: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let source: String
    let provider: String?
}

struct ModelEndpointView: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var name: String
    var protocolType: String
    var baseUrl: String
    var apiKeyMask: String
    var hasApiKey: Bool
    var model: String
    var tier: String
    var enabled: Bool
    var availableModels: [DiscoveredModelOption]

    enum CodingKeys: String, CodingKey {
        case id, name, baseUrl, apiKeyMask, hasApiKey, model, tier, enabled, availableModels
        case protocolType = "protocol"
    }
}

struct ModelEndpointInput: Codable, Equatable, Sendable {
    var id: String?
    var name: String
    var protocolType: String
    var baseUrl: String
    var apiKey: String?
    var model: String
    var tier: String
    var enabled: Bool?
    var availableModels: [DiscoveredModelOption]?

    enum CodingKeys: String, CodingKey {
        case id, name, baseUrl, apiKey, model, tier, enabled, availableModels
        case protocolType = "protocol"
    }
}

struct McpToolSummary: Codable, Equatable, Identifiable, Sendable {
    var id: String { name }
    let name: String
    let description: String
}

struct ExternalServerView: Codable, Equatable, Identifiable, Sendable {
    let id: String
    var kind: String // "mcp" | "device"
    var name: String
    var description: String
    var url: String
    var tokenMask: String
    var hasToken: Bool
    var costTier: String
    var needsApproval: Bool
    var enabled: Bool
    var tools: [McpToolSummary]
    var lastProbedAt: Double?
    var lastError: String?
}

struct ExternalServerInput: Codable, Equatable, Sendable {
    var id: String?
    var kind: String
    var name: String
    var description: String
    var url: String
    var bearerToken: String?
    var costTier: String?
    var needsApproval: Bool?
    var enabled: Bool?
}

struct ExternalServerProbeResult: Decodable, Sendable {
    let ok: Bool
    let latencyMs: Double
    let tools: [McpToolSummary]
    let error: String?
}

struct ModelTestResult: Decodable, Sendable {
    let ok: Bool
    let latencyMs: Double
    let reply: String?
    let error: String?
}

struct ModelDiscoverResult: Decodable, Sendable {
    let ok: Bool
    let latencyMs: Double
    let models: [DiscoveredModelOption]
    let gatewayCount: Int
    let mcpCount: Int
    let warnings: [String]?
    let error: String?
}

struct LanEndpoint: Codable, Equatable, Identifiable, Sendable {
    var id: String { url }
    let label: String
    let host: String
    let url: String
    let kind: String?
    let priority: Int?
}

struct RelayTunnelStatus: Codable, Equatable, Sendable {
    var enabled: Bool
    var connected: Bool
    var relayServerUrl: String
    var nodeId: String?
    var publicRelayUrl: String?
    var hasAuthToken: Bool?
    var lastConnectedAt: Double?
    var lastError: String?
}

struct BrowserStatusInfo: Codable, Equatable, Sendable {
    var available: Bool
    var path: String?
}

struct SettingsState: Codable, Equatable, Sendable {
    var version: String
    var home: String
    var workspace: String
    var models: [ModelEndpointView]
    var defaultModelId: String?
    var externalServers: [ExternalServerView]
    var browser: BrowserStatusInfo
    var budgetPreset: BudgetPreset
    var approval: String // "ask" | "auto"
    var maxSteps: Int
    var accessTokenEnabled: Bool
    var accessTokenMask: String
    var lanEnabled: Bool
    var lanEndpoints: [LanEndpoint]
    var publicUrl: String
    var relay: RelayTunnelStatus
    var vaultBackend: String
    var listenHost: String
    var listenPort: Int
    var missing: [String]
    var ready: Bool
}

struct SettingsPatch: Encodable, Sendable {
    var models: [ModelEndpointInput]?
    var defaultModelId: String?
    var encodeNullDefaultModel: Bool = false
    var externalServers: [ExternalServerInput]?
    var budgetPreset: BudgetPreset?
    var approval: String?
    var maxSteps: Int?
    var accessToken: String?
    var lanEnabled: Bool?
    var publicUrl: String?
    var relayEnabled: Bool?
    var relayServerUrl: String?
    var relayAuthToken: String?

    enum CodingKeys: String, CodingKey {
        case models, defaultModelId, externalServers, budgetPreset, approval, maxSteps
        case accessToken, lanEnabled, publicUrl, relayEnabled, relayServerUrl, relayAuthToken
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let models { try c.encode(models, forKey: .models) }
        if encodeNullDefaultModel {
            try c.encodeNil(forKey: .defaultModelId)
        } else if let defaultModelId {
            try c.encode(defaultModelId, forKey: .defaultModelId)
        }
        if let externalServers { try c.encode(externalServers, forKey: .externalServers) }
        if let budgetPreset { try c.encode(budgetPreset, forKey: .budgetPreset) }
        if let approval { try c.encode(approval, forKey: .approval) }
        if let maxSteps { try c.encode(maxSteps, forKey: .maxSteps) }
        if let accessToken { try c.encode(accessToken, forKey: .accessToken) }
        if let lanEnabled { try c.encode(lanEnabled, forKey: .lanEnabled) }
        if let publicUrl { try c.encode(publicUrl, forKey: .publicUrl) }
        if let relayEnabled { try c.encode(relayEnabled, forKey: .relayEnabled) }
        if let relayServerUrl { try c.encode(relayServerUrl, forKey: .relayServerUrl) }
        if let relayAuthToken { try c.encode(relayAuthToken, forKey: .relayAuthToken) }
    }
}

struct ConnectedClientView: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let kind: String
    let os: String
    let app: String
    let ip: String
    let isLocal: Bool
    let isCurrent: Bool
    let online: Bool
    let wsCount: Int
    let firstSeenAt: Double
    let lastSeenAt: Double
}

struct DevicesResponse: Decodable, Sendable {
    let devices: [ConnectedClientView]
}

struct BrowserFocusedInput: Codable, Equatable, Sendable {
    var tag: String
    var inputType: String // "text" | "email" | "password" | "tel" | "number" | "search" | "url" | "otp"
    var autocomplete: String?
    var label: String?
    var placeholder: String?
    var value: String?
    var domain: String?
}

struct BrowserCookieInput: Codable, Equatable, Sendable {
    var name: String
    var value: String
    var domain: String
    var path: String
    var secure: Bool
    var httpOnly: Bool
    var sameSite: String?
    var expires: Double?
}

struct LiveBrowserState: Codable, Equatable, Sendable {
    var available: Bool
    var active: Bool
    var controlMode: String // "agent" | "user"
    var url: String
    var title: String
    var loading: Bool
    var viewportWidth: Int
    var viewportHeight: Int
    var updatedAt: Double
    var frameSeq: Int
    var lastAction: String?
    var focusedInput: BrowserFocusedInput?
    var error: String?
}

struct LiveBrowserActionPayload: Encodable, Sendable {
    var action: String
    var url: String?
    var xRatio: Double?
    var yRatio: Double?
    var text: String?
    var submit: Bool?
    var key: String?
    var deltaY: Double?
    var cookies: [BrowserCookieInput]?
    var autoHandback: Bool?
}

// MARK: - Realtime WebSocket Envelope

struct RawHarnessEvent: Decodable, Sendable {
    let seq: Int
    let ts: Double
    let type: String
    let sessionId: String?
    let payload: JSONValue
}

struct RawServerMessage: Decodable, Sendable {
    let t: String
    let state: WireState?
    let meta: DaemonMeta?
    let event: RawHarnessEvent?
    let reason: String?
    let ts: Double?
}

struct BrowserPushEnvelope: Decodable, Sendable {
    let t: String
    let state: LiveBrowserState?
}

struct ToastBanner: Identifiable, Equatable, Sendable {
    let id: String
    let level: String // "info" | "warn" | "error"
    let text: String
}

// MARK: - Bidirectional Mobile <-> Host Continuity Sync Payloads

struct PortableModelEndpoint: Decodable, Sendable {
    let id: String
    let name: String
    let protocolType: String
    let baseUrl: String
    let apiKey: String?
    let model: String
    let tier: String
    let enabled: Bool
    let availableModels: [DiscoveredModelOption]?

    enum CodingKeys: String, CodingKey {
        case id, name, baseUrl, apiKey, model, tier, enabled, availableModels
        case protocolType = "protocol"
    }
}

struct PortableExternalServer: Decodable, Sendable {
    let id: String
    let kind: String
    let name: String
    let description: String
    let url: String
    let bearerToken: String?
    let costTier: String?
    let needsApproval: Bool
    let enabled: Bool
    let tools: [McpToolSummary]?
}

struct PortableCredentialsBundle: Decodable, Sendable {
    let models: [PortableModelEndpoint]
    let defaultModelId: String?
    let externalServers: [PortableExternalServer]
    let resourceSecrets: [String: String]?
    let budgetPreset: BudgetPreset
    let approval: String
    let maxSteps: Int
}

struct StandaloneMergeResourceItem: Encodable, Sendable {
    let id: String
    let kind: String
    let categoryLabel: String?
    let icon: String?
    let fields: [String: String]?
    let name: String
    let description: String
    let content: String?
    let envName: String?
    let secret: String?
    let tags: [String]
    let needsApproval: Bool
    let online: Bool
    let createdAt: Double
    let updatedAt: Double
}

struct StandaloneMergePersonaItem: Encodable, Sendable {
    let target: String
    let content: String
}

struct StandaloneDeltaMergePayload: Encodable, Sendable {
    let sessions: [TelosSession]
    let messages: [TelosMessage]
    let tools: [ToolCallRecord]
    let tasks: [TelosTask]
    let resources: [StandaloneMergeResourceItem]
    let personaFiles: [StandaloneMergePersonaItem]
    let spaces: [TelosSpaceBundle]
}

struct StandaloneDeltaMergeResponse: Decodable, Sendable {
    let ok: Bool
    let state: WireState?
}
