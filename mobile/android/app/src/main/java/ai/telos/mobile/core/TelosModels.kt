package ai.telos.mobile.core

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.ui.graphics.vector.ImageVector
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import java.net.URI
import java.util.UUID

val TelosJson = Json {
    ignoreUnknownKeys = true
    isLenient = true
    encodeDefaults = true
    explicitNulls = false
}

enum class MainTab {
    CHAT, GOALS, CAPABILITIES, SETTINGS
}

enum class CompanionMood(val raw: String) {
    IDLE("idle"),
    THINKING("thinking"),
    TALKING("talking"),
    HAPPY("happy"),
    SLEEPING("sleeping")
}

data class PendingAttachmentDraft(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val mimeType: String,
    val bytes: ByteArray
)

object TelosIconResolver {
    fun resolve(iconHint: String?, kind: String = ""): ImageVector {
        val raw = iconHint?.trim()?.lowercase().orEmpty()
        val k = kind.trim().lowercase()
        val probe = if (raw.isNotEmpty()) raw else k
        return when {
            probe.contains("cpu") || probe == "model" -> Icons.Rounded.Memory
            probe.contains("key") || probe.contains("token") || probe.contains("secret") || probe.contains("auth") -> Icons.Rounded.Key
            probe.contains("desktop") || probe == "device" -> Icons.Rounded.Computer
            probe.contains("server") -> Icons.Rounded.Dns
            probe.contains("sparkle") || probe == "skill" -> Icons.Rounded.AutoAwesome
            probe.contains("workflow") || probe.contains("triangle") -> Icons.Rounded.AccountTree
            probe.contains("plug") || probe == "mcp" -> Icons.Rounded.ElectricalServices
            probe.contains("db") || probe.contains("database") || probe.contains("sql") || probe.contains("cylinder") -> Icons.Rounded.Storage
            probe.contains("bell") || probe.contains("hook") || probe.contains("notify") -> Icons.Rounded.Notifications
            probe.contains("globe") || probe.contains("web") || probe.contains("bookmark") || probe.contains("url") -> Icons.Rounded.Language
            probe.contains("link") -> Icons.Rounded.Link
            probe.contains("table") || probe.contains("dataset") -> Icons.Rounded.TableChart
            probe.contains("chart") -> Icons.Rounded.BarChart
            probe.contains("doc") || probe.contains("prompt") || probe.contains("template") -> Icons.Rounded.Description
            probe.contains("folder") -> Icons.Rounded.Folder
            probe.contains("cloud") || probe.contains("bucket") || probe.contains("s3") -> Icons.Rounded.Cloud
            probe.contains("terminal") -> Icons.Rounded.Terminal
            probe.contains("check") -> Icons.Rounded.Verified
            probe.contains("bolt") -> Icons.Rounded.Bolt
            probe.contains("shield") -> Icons.Rounded.Shield
            probe.contains("tool") || probe.contains("wrench") -> Icons.Rounded.Build
            probe.contains("agent") || probe.contains("person") -> Icons.Rounded.Groups
            else -> Icons.Rounded.Inventory2
        }
    }
}

fun JsonElement?.compactSummary(): String {
    if (this == null || this is JsonNull) return ""
    return when (this) {
        is JsonPrimitive -> this.content
        is JsonArray -> {
            val head = this.take(4).joinToString(", ") { it.compactSummary() }
            "[$head${if (this.size > 4) ", …" else ""}]"
        }
        is JsonObject -> {
            val preferred = listOf("command", "cmd", "path", "url", "query", "title", "name", "objective", "prompt")
            for (k in preferred) {
                val v = (this[k] as? JsonPrimitive)?.contentOrNull
                if (!v.isNullOrEmpty()) return "$k: $v"
            }
            this.keys.sorted().take(3).mapNotNull { k ->
                val s = this[k].compactSummary()
                if (s.isEmpty()) null else "$k: $s"
            }.joinToString(" · ")
        }
    }
}

@Serializable
data class TelosSession(
    val id: String,
    val title: String,
    val createdAt: Double,
    val updatedAt: Double
)

@Serializable
data class TelosAttachment(
    val id: String,
    val name: String,
    val mimeType: String,
    val size: Int,
    val kind: String,
    val workspacePath: String? = null,
    val url: String
)

@Serializable
data class TelosMessage(
    val id: String,
    val seq: Int,
    val sessionId: String,
    val runId: String? = null,
    val role: String,
    val agent: String? = null,
    val text: String,
    val attachments: List<TelosAttachment>? = null,
    val createdAt: Double,
    val scheduleId: String? = null,
    val scheduleName: String? = null,
    val intermediate: Boolean? = null
)

@Serializable
data class GenerativeUIMetric(
    val label: String,
    val value: String,
    val trend: String? = null
)

@Serializable
data class GenerativeUIItem(
    val label: String,
    val value: String,
    val hint: String? = null
)

@Serializable
data class GenerativeUIAction(
    val label: String,
    val prompt: String,
    val style: String? = null
)

@Serializable
data class GenerativeUIResourceSnapshot(
    val id: String? = null,
    val kind: String,
    val categoryLabel: String,
    val icon: String? = null,
    val name: String,
    val description: String,
    val fields: Map<String, String>? = null,
    val envName: String? = null,
    val hasSecret: Boolean? = null,
    val secretMask: String? = null,
    val contentPreview: String? = null,
    val online: Boolean? = null
)

@Serializable
data class GenerativeUITaskSnapshot(
    val id: String,
    val title: String,
    val objective: String,
    val phase: String
)

@Serializable
data class GenerativeUIScheduleSnapshot(
    val id: String,
    val name: String,
    val cron: String,
    val enabled: Boolean,
    val nextRunAt: Double? = null
)

@Serializable
data class GenerativeUIPayload(
    val kind: String,
    val action: String? = null,
    val title: String? = null,
    val subtitle: String? = null,
    val badge: String? = null,
    val icon: String? = null,
    val accent: String? = null,
    val body: String? = null,
    val resource: GenerativeUIResourceSnapshot? = null,
    val tasks: List<GenerativeUITaskSnapshot>? = null,
    val schedule: GenerativeUIScheduleSnapshot? = null,
    val metrics: List<GenerativeUIMetric>? = null,
    val items: List<GenerativeUIItem>? = null,
    val actions: List<GenerativeUIAction>? = null,
    val space: SpaceCardSnapshot? = null,
    val sideChat: SideChatCardSnapshot? = null
)

@Serializable
data class ToolCallRecord(
    val callId: String,
    val seq: Int,
    val sessionId: String,
    val runId: String,
    val name: String,
    val args: JsonElement? = null,
    val status: String,
    val result: String? = null,
    val error: String? = null,
    val ui: GenerativeUIPayload? = null,
    val startedAt: Double,
    val endedAt: Double? = null,
    val durationMs: Double? = null
)

@Serializable
data class TaskAllocation(
    val modelId: String? = null,
    val modelTier: String,
    val resourceIds: List<String> = emptyList(),
    val maxTokens: Int? = null,
    val rationale: String? = null
)

@Serializable
data class TaskUsage(
    val steps: Int = 0,
    val tokenIn: Int = 0,
    val tokenOut: Int = 0,
    val runs: Int = 0
)

@Serializable
data class TelosTask(
    val id: String,
    val sessionId: String,
    val parentId: String? = null,
    val title: String,
    val objective: String,
    val phase: String,
    val resourceId: String? = null,
    val runId: String? = null,
    val blockerCode: String? = null,
    val blockerNote: String? = null,
    val allocation: TaskAllocation? = null,
    val usage: TaskUsage? = null,
    val createdAt: Double,
    val updatedAt: Double,
    val revision: Int = 1
) {
    val phaseLabel: String
        get() = when (phase) {
            "running" -> "执行中"
            "blocked" -> "待介入"
            "pending" -> "排队中"
            "completed" -> "已完成"
            "cancelled" -> "已取消"
            else -> phase
        }

    val phaseRank: Int
        get() = when (phase) {
            "blocked" -> 0
            "running" -> 1
            "pending" -> 2
            "completed" -> 3
            "cancelled" -> 4
            else -> 5
        }
}

@Serializable
data class TelosResource(
    val id: String,
    val kind: String,
    val categoryLabel: String? = null,
    val icon: String? = null,
    val fields: Map<String, String>? = null,
    val name: String,
    val description: String,
    val content: String? = null,
    val envName: String? = null,
    val hasSecret: Boolean? = null,
    val secretMask: String? = null,
    val tags: List<String> = emptyList(),
    val profile: String? = null,
    val costTier: String? = null,
    val needsApproval: Boolean = false,
    val online: Boolean = true,
    val createdAt: Double,
    val updatedAt: Double
) {
    val kindLabel: String
        get() {
            val custom = categoryLabel?.trim()
            return if (!custom.isNullOrEmpty()) custom else defaultCategoryLabel(kind)
        }

    companion object {
        fun defaultCategoryLabel(kind: String): String = when (kind) {
            "model" -> "单元模型的资源"
            "api_key" -> "API Key"
            "device" -> "远程电脑设备的资源"
            "skill" -> "技能以及工作流处理方法"
            "mcp" -> "连接器"
            "tool" -> "工具"
            "agent" -> "子代理配置"
            "database" -> "数据库连接"
            "webhook" -> "通知与机器人"
            "bookmark" -> "站点与账号入口"
            "dataset" -> "数据集与知识源"
            "prompt_template" -> "提示词与模板"
            "cloud_storage" -> "云存储资源"
            else -> kind
        }
    }
}

@Serializable
data class PatchResourcePayload(
    val kind: String? = null,
    val categoryLabel: String? = null,
    val icon: String? = null,
    val fields: Map<String, String>? = null,
    val name: String? = null,
    val description: String? = null,
    val content: String? = null,
    val envName: String? = null,
    val secret: String? = null,
    val tags: List<String>? = null,
    val online: Boolean? = null,
    val needsApproval: Boolean? = null
)

@Serializable
data class TelosRun(
    val id: String,
    val sessionId: String,
    val agent: String,
    val parentRunId: String? = null,
    val title: String,
    val status: String,
    val modelId: String? = null,
    val model: String? = null,
    val startedAt: Double,
    val endedAt: Double? = null,
    val error: String? = null,
    val stepCount: Int = 0,
    val tokenIn: Int = 0,
    val tokenOut: Int = 0,
    val scheduleId: String? = null,
    val scheduleName: String? = null
)

@Serializable
data class TelosApproval(
    val id: String,
    val seq: Int,
    val sessionId: String,
    val runId: String,
    val callId: String,
    val tool: String,
    val title: String,
    val detail: String,
    val ui: GenerativeUIPayload? = null,
    val status: String,
    val createdAt: Double
)

@Serializable
data class TelosSchedule(
    val id: String,
    val name: String,
    val prompt: String,
    val cron: String,
    val enabled: Boolean,
    val sessionId: String? = null,
    val lastRunAt: Double? = null,
    val nextRunAt: Double? = null,
    val lastStatus: String = "idle",
    val lastError: String? = null,
    val runCount: Int = 0,
    val createdAt: Double,
    val updatedAt: Double,
    val missedAt: Long? = null,
    val timeZone: String? = null
)

@Serializable
data class WireState(
    val seq: Int = 0,
    val sessions: List<TelosSession> = emptyList(),
    val messages: List<TelosMessage> = emptyList(),
    val tools: List<ToolCallRecord> = emptyList(),
    val tasks: List<TelosTask> = emptyList(),
    val resources: List<TelosResource> = emptyList(),
    val runs: List<TelosRun> = emptyList(),
    val approvals: List<TelosApproval> = emptyList(),
    val spaces: List<TelosSpaceSummary>? = null,
    val schedules: List<TelosSchedule>? = null
)

@Serializable
data class DaemonMeta(
    val version: String = "0.1.0",
    val provider: String = "standalone",
    val model: String = "未配置模型",
    val approval: String = "ask",
    val workspace: String = "",
    val startedAt: Double = 0.0,
    val assistantName: String? = null,
    val ready: Boolean = false
)

@Serializable
data class PersonaFileView(
    val key: String,
    val title: String,
    val subtitle: String,
    val content: String,
    val size: Int,
    val updatedAt: Double
)

@Serializable
data class RelationshipEntry(
    val kind: String,
    val slug: String,
    val target: String,
    val title: String,
    val summary: String,
    val content: String,
    val updatedAt: Double
)

@Serializable
data class PersonaSnapshot(
    val assistantName: String,
    val avatarUpdatedAt: Double? = null,
    val files: List<PersonaFileView> = emptyList(),
    val relationships: List<RelationshipEntry> = emptyList(),
    val systemPromptPath: String = ""
)

@Serializable
data class TelosRoute(
    val kind: String,
    val label: String,
    val url: String,
    val priority: Int
) {
    val isLoopback: Boolean
        get() {
            val host = runCatching { URI(url).host?.lowercase() }.getOrNull() ?: return false
            return host == "localhost" || host == "::1" || host.startsWith("127.") || host == "10.0.2.2"
        }

    val tierRank: Int
        get() = when {
            isLoopback -> 0
            kind == "lan" -> 1
            kind == "tailscale" -> 2
            kind == "public" -> 3
            kind == "relay" -> 4
            else -> 5
        }

    val shortBadge: String
        get() = when {
            isLoopback -> "本机直连"
            kind == "lan" -> "局域网直连"
            kind == "tailscale" -> "Tailscale"
            kind == "public" -> "公网隧道"
            kind == "relay" -> "远程中继"
            else -> label
        }
}

@Serializable
data class HealthProbeResponse(
    val ok: Boolean? = null,
    val nodeId: String? = null,
    val assistantName: String? = null
)

@Serializable
data class AuthStatusBody(
    val required: Boolean = false,
    val authenticated: Boolean = false
)

@Serializable
data class PairExchangeResponse(
    val ok: Boolean? = null,
    val nodeId: String? = null,
    val sessionCookieName: String? = null,
    val sessionCookieValue: String? = null,
    val routes: List<TelosRoute>? = null
)

@Serializable
data class RoutesSyncResponse(
    val nodeId: String? = null,
    val routes: List<TelosRoute>? = null
)

@Serializable
data class PairCodeEndpoint(
    val label: String,
    val url: String,
    val kind: String? = null,
    val pairUrl: String
)

@Serializable
data class PairCodeResult(
    val code: String,
    val expiresAt: Double,
    val nodeId: String,
    val universalPairUrl: String,
    val routes: List<TelosRoute> = emptyList(),
    val endpoints: List<PairCodeEndpoint> = emptyList()
)

@Serializable
data class DiscoveredModelOption(
    val id: String,
    val label: String,
    val source: String = "gateway",
    val provider: String? = null
)

@Serializable
data class ModelEndpointView(
    val id: String,
    val name: String,
    @SerialName("protocol") val protocolType: String,
    val baseUrl: String,
    val apiKeyMask: String = "",
    val hasApiKey: Boolean = false,
    val model: String,
    val tier: String = "balanced",
    val enabled: Boolean = true,
    val availableModels: List<DiscoveredModelOption> = emptyList()
)

@Serializable
data class ModelEndpointInput(
    val id: String? = null,
    val name: String,
    @SerialName("protocol") val protocolType: String,
    val baseUrl: String,
    val apiKey: String? = null,
    val model: String,
    val tier: String = "balanced",
    val enabled: Boolean? = true,
    val availableModels: List<DiscoveredModelOption>? = null
)

@Serializable
data class McpToolSummary(
    val name: String,
    val description: String = ""
)

@Serializable
data class ExternalServerView(
    val id: String,
    val kind: String,
    val name: String,
    val description: String = "",
    val url: String,
    val tokenMask: String = "",
    val hasToken: Boolean = false,
    val costTier: String = "low",
    val needsApproval: Boolean = false,
    val enabled: Boolean = true,
    val tools: List<McpToolSummary> = emptyList(),
    val lastProbedAt: Double? = null,
    val lastError: String? = null
)

@Serializable
data class ExternalServerInput(
    val id: String? = null,
    val kind: String,
    val name: String,
    val description: String = "",
    val url: String,
    val bearerToken: String? = null,
    val costTier: String? = "low",
    val needsApproval: Boolean? = false,
    val enabled: Boolean? = true
)

@Serializable
data class ExternalServerProbeResult(
    val ok: Boolean,
    val latencyMs: Double = 0.0,
    val tools: List<McpToolSummary> = emptyList(),
    val error: String? = null
)

@Serializable
data class ModelTestResult(
    val ok: Boolean,
    val latencyMs: Double = 0.0,
    val reply: String? = null,
    val error: String? = null
)

@Serializable
data class ModelDiscoverResult(
    val ok: Boolean,
    val latencyMs: Double = 0.0,
    val models: List<DiscoveredModelOption> = emptyList(),
    val gatewayCount: Int = 0,
    val mcpCount: Int = 0,
    val warnings: List<String>? = null,
    val error: String? = null
)

@Serializable
data class LanEndpoint(
    val label: String,
    val host: String,
    val url: String,
    val kind: String? = null,
    val priority: Int? = null
)

@Serializable
data class RelayTunnelStatus(
    val enabled: Boolean = false,
    val connected: Boolean = false,
    val relayServerUrl: String = "",
    val nodeId: String? = null,
    val publicRelayUrl: String? = null,
    val hasAuthToken: Boolean? = false,
    val lastConnectedAt: Double? = null,
    val lastError: String? = null
)

@Serializable
data class BrowserStatusInfo(
    val available: Boolean = false,
    val path: String? = null
)

@Serializable
data class SettingsState(
    val version: String = "0.1.0",
    val home: String = "",
    val workspace: String = "",
    val models: List<ModelEndpointView> = emptyList(),
    val defaultModelId: String? = null,
    val externalServers: List<ExternalServerView> = emptyList(),
    val browser: BrowserStatusInfo = BrowserStatusInfo(),
    val approval: String = "ask",
    val accessTokenEnabled: Boolean = false,
    val accessTokenMask: String = "",
    val lanEnabled: Boolean = true,
    val lanEndpoints: List<LanEndpoint> = emptyList(),
    val publicUrl: String = "",
    val relay: RelayTunnelStatus = RelayTunnelStatus(),
    val vaultBackend: String = "android-keystore",
    val listenHost: String = "android-local",
    val listenPort: Int = 0,
    val missing: List<String> = emptyList(),
    val ready: Boolean = false
)

@Serializable
data class SettingsPatch(
    val models: List<ModelEndpointInput>? = null,
    val defaultModelId: String? = null,
    val externalServers: List<ExternalServerInput>? = null,
    val approval: String? = null,
    val accessToken: String? = null,
    val lanEnabled: Boolean? = null,
    val publicUrl: String? = null,
    val relayEnabled: Boolean? = null,
    val relayServerUrl: String? = null,
    val relayAuthToken: String? = null
)

@Serializable
data class ConnectedClientView(
    val id: String,
    val name: String,
    val kind: String,
    val os: String = "",
    val app: String = "",
    val ip: String = "",
    val isLocal: Boolean = false,
    val isCurrent: Boolean = false,
    val online: Boolean = false,
    val wsCount: Int = 0,
    val firstSeenAt: Double = 0.0,
    val lastSeenAt: Double = 0.0
)

@Serializable
data class DevicesResponse(
    val devices: List<ConnectedClientView> = emptyList()
)

@Serializable
data class LiveBrowserState(
    val taskId: String? = null,
    val macControl: Boolean = false,
    val available: Boolean = false,
    val active: Boolean = false,
    val controlMode: String = "agent",
    val url: String = "",
    val title: String = "",
    val loading: Boolean = false,
    val viewportWidth: Int = 1280,
    val viewportHeight: Int = 800,
    val updatedAt: Double = 0.0,
    val frameSeq: Int = 0,
    val lastAction: String? = null,
    val error: String? = null
)

@Serializable
data class LiveBrowserActionPayload(
    val action: String,
    val url: String? = null,
    val xRatio: Double? = null,
    val yRatio: Double? = null,
    val text: String? = null,
    val submit: Boolean? = null,
    val key: String? = null,
    val deltaY: Double? = null,
    val taskId: String? = null
)

@Serializable
data class RawHarnessEvent(
    val seq: Int = 0,
    val ts: Double = 0.0,
    val type: String,
    val sessionId: String? = null,
    val payload: JsonElement = JsonNull
)

@Serializable
data class RawServerMessage(
    val t: String,
    val state: WireState? = null,
    val meta: DaemonMeta? = null,
    val event: RawHarnessEvent? = null,
    val reason: String? = null,
    val ts: Double? = null
)

@Serializable
data class BrowserPushEnvelope(
    val t: String,
    val state: LiveBrowserState? = null
)

data class ToastBanner(
    val id: String = UUID.randomUUID().toString(),
    val level: String = "info",
    val text: String
)

@Serializable
data class PortableModelEndpoint(
    val id: String,
    val name: String,
    @SerialName("protocol") val protocolType: String,
    val baseUrl: String,
    val apiKey: String? = null,
    val model: String,
    val tier: String = "balanced",
    val enabled: Boolean = true,
    val availableModels: List<DiscoveredModelOption>? = null
)

@Serializable
data class PortableExternalServer(
    val id: String,
    val kind: String,
    val name: String,
    val description: String = "",
    val url: String,
    val bearerToken: String? = null,
    val costTier: String? = "low",
    val needsApproval: Boolean = false,
    val enabled: Boolean = true,
    val tools: List<McpToolSummary>? = null
)

@Serializable
data class PortableCredentialsBundle(
    val models: List<PortableModelEndpoint> = emptyList(),
    val defaultModelId: String? = null,
    val externalServers: List<PortableExternalServer> = emptyList(),
    val resourceSecrets: Map<String, String>? = null,
    val approval: String = "ask",
)

@Serializable
data class StandaloneMergeResourceItem(
    val id: String,
    val kind: String,
    val categoryLabel: String? = null,
    val icon: String? = null,
    val fields: Map<String, String>? = null,
    val name: String,
    val description: String,
    val content: String? = null,
    val envName: String? = null,
    val secret: String? = null,
    val tags: List<String> = emptyList(),
    val needsApproval: Boolean = false,
    val online: Boolean = true,
    val createdAt: Double,
    val updatedAt: Double
)

@Serializable
data class StandaloneMergePersonaItem(
    val target: String,
    val content: String
)

@Serializable
data class StandaloneDeltaMergePayload(
    val sessions: List<TelosSession>,
    val messages: List<TelosMessage>,
    val tools: List<ToolCallRecord>,
    val tasks: List<TelosTask>,
    val resources: List<StandaloneMergeResourceItem>,
    val personaFiles: List<StandaloneMergePersonaItem>
)

@Serializable
data class StandaloneDeltaMergeResponse(
    val ok: Boolean = false,
    val state: WireState? = null
)

@Serializable
data class SpaceCardSnapshot(
    val id: String, val name: String, val description: String? = null,
    val summary: String? = null, val badge: String? = null
)

@Serializable
data class SideChatCardSnapshot(val id: String, val title: String, val preview: String? = null)
