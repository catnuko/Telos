package ai.telos.mobile.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import java.io.File
import java.util.TimeZone

@Serializable
data class FollowUpItem(
    val id: String,
    val topic: String,
    val known: String = "",
    val missing: String = "",
    val due: Double = 0.0,
    val asked: Boolean = false,
    val important: Boolean = false
)

@Serializable
data class FollowUpStatus(
    val mode: String = "natural",
    val zone: String = "",
    val items: List<FollowUpItem> = emptyList()
)

@Serializable
data class FollowUpChange(
    val mode: String? = null,
    val zone: String? = null,
    val dismiss: String? = null
)

@Serializable
private data class FollowUpReceipt(
    val next: Double? = null,
    val closed: Boolean? = null
)

@Serializable
private data class LocalFollowUpDisk(
    val mode: String = "natural",
    val receipts: Map<String, FollowUpReceipt> = emptyMap()
)

/**
 * 手机本机跟进状态。主机模式下来自 /api/settings/follow-ups，
 * 本机模式下从 follow_up 工具调用记录与事务列表推导并按策略生成待跟进条目。
 * 规则：只读取本会话已成功执行的 follow_up 记录，不执行任何聊天或模型文本。
 */
class LocalFollowUps(private val store: TelosStore) {
    private val file: File
        get() = File(store.standalone.personaDisk.baseDir, "follow_ups_local.json")

    private fun readDisk(): LocalFollowUpDisk = runCatching {
        if (file.exists()) TelosJson.decodeFromString<LocalFollowUpDisk>(file.readText()) else LocalFollowUpDisk()
    }.getOrElse { LocalFollowUpDisk() }

    private fun writeDisk(disk: LocalFollowUpDisk) {
        runCatching { file.writeText(TelosJson.encodeToString(disk)) }
    }

    fun mode(): String = readDisk().mode

    fun configure(change: FollowUpChange) {
        val disk = readDisk()
        var mode = disk.mode
        val nextMode = change.mode?.trim()
        if (!nextMode.isNullOrEmpty() && nextMode != mode) mode = nextMode
        val receipts = disk.receipts.toMutableMap()
        change.dismiss?.trim()?.takeIf { it.isNotEmpty() }?.let { id ->
            receipts[id] = FollowUpReceipt(closed = true)
        }
        writeDisk(LocalFollowUpDisk(mode = mode, receipts = receipts))
    }

    fun status(): FollowUpStatus {
        val disk = readDisk()
        return FollowUpStatus(
            mode = disk.mode,
            zone = TimeZone.getDefault().id,
            items = items(disk)
        )
    }

    private fun items(disk: LocalFollowUpDisk): List<FollowUpItem> {
        val mainId = store.mainSession?.id
            ?: store.sessions.minByOrNull { it.createdAt }?.id
            ?: return emptyList()
        val tasks = store.tasksById.values.filter { it.sessionId == mainId }
        val tools = store.toolsById.values
            .filter { it.sessionId == mainId && it.name == "follow_up" && it.status == "ok" }
            .sortedBy { it.seq }
        if (tools.isEmpty() && tasks.isEmpty()) return emptyList()
        val taskById = tasks.associateBy { it.id }

        // 同一主题以最新一次 track 记录为准；close 按主题移除。
        val tracked = LinkedHashMap<String, FollowUpItem>()
        for (call in tools) {
            val args = call.args as? JsonObject ?: continue
            val action = args.stringValue("action")?.trim()?.lowercase() ?: "track"
            val topic = args.stringValue("topic")?.trim().orEmpty()
            if (topic.isEmpty()) continue
            val topicKey = AffairFollowUps.key(topic).ifEmpty { topic.lowercase() }
            if (action == "close") {
                tracked.remove(topicKey)
                continue
            }
            if (action != "track") continue
            val known = args.stringValue("known")?.trim().orEmpty()
            val missing = args.stringValue("missing")?.trim().orEmpty()
            val hours = args.doubleValue("hours") ?: 24.0
            val important = args.boolValue("important") ?: false
            val taskId = args.stringValue("taskId")?.trim().orEmpty()
            val task = taskId.takeIf { it.isNotEmpty() }?.let { taskById[it] }
            val baseMs = call.endedAt ?: call.startedAt
            val due = baseMs + hours.coerceAtLeast(0.0) * 3_600_000.0
            val id = if (task != null) "t-${task.id}-${task.revision}" else "$topicKey-${call.callId}"
            tracked[topicKey] = FollowUpItem(
                id = id,
                topic = topic,
                known = known,
                missing = missing,
                due = due,
                asked = false,
                important = important
            )
        }

        val out = mutableListOf<FollowUpItem>()
        for (raw in tracked.values) {
            val receipt = disk.receipts[raw.id]
            if (receipt?.closed == true) continue
            val due = receipt?.next ?: raw.due
            val asked = store.messagesById.containsKey("follow-${raw.id}")
            out += raw.copy(due = due, asked = asked)
        }
        return out.sortedWith(compareBy<FollowUpItem> { !it.important }.thenBy { it.due })
    }
}

private fun JsonObject.stringValue(name: String): String? =
    (this[name] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.doubleValue(name: String): Double? =
    (this[name] as? JsonPrimitive)?.let { it.doubleOrNull ?: it.contentOrNull?.toDoubleOrNull() }

private fun JsonObject.boolValue(name: String): Boolean? =
    (this[name] as? JsonPrimitive)?.let {
        it.booleanOrNull ?: when (it.contentOrNull?.lowercase()) {
            "true" -> true
            "false" -> false
            else -> null
        }
    }

/**
 * 将跟进条目折叠回已有事务：优先按事务版本 ID、其次按 follow_up 调用的 taskId 关联，
 * 老版本主机只保留 callId 时从工具日志恢复关联；无法关联的作为独立跟进展示。
 */
object AffairFollowUps {
    data class Groups(
        val linked: Map<String, List<FollowUpItem>> = emptyMap(),
        val standalone: List<FollowUpItem> = emptyList()
    )

    fun key(value: String): String = value.take(80).lowercase()
        .filter { !it.isWhitespace() && it !in "，。？！、,.?!" }

    fun group(
        items: List<FollowUpItem>,
        tasks: List<TelosTask>,
        tools: List<ToolCallRecord>,
        mainId: String?
    ): Groups {
        val main = tasks.filter { it.sessionId == mainId }
        val byId = main.associateBy { it.id }
        val linkedTools = tools.filter { it.sessionId == mainId && it.name == "follow_up" && it.status == "ok" }
        val linked = LinkedHashMap<String, MutableList<FollowUpItem>>()
        val standalone = mutableListOf<FollowUpItem>()

        for (item in items) {
            var target: TelosTask? = null
            var invalidated = false
            if (item.id.startsWith("t-")) {
                target = main.firstOrNull { item.id == "t-${it.id}-${it.revision}" }
                // 刚重命名、删除或完成的事务会让旧回执失效。
                if (target == null) invalidated = true
            } else {
                val call = linkedTools.firstOrNull { item.id.endsWith("-${it.callId}") }
                val callTaskId = (call?.args as? JsonObject)?.stringValue("taskId")?.trim().orEmpty()
                if (call != null && callTaskId.isNotEmpty()) {
                    target = byId[callTaskId]
                    if (target == null) invalidated = true
                } else {
                    val topicKey = key(item.topic)
                    target = main.firstOrNull { key(it.title) == topicKey }
                }
            }
            if (invalidated) continue
            val resolved = target
            if (resolved == null) {
                standalone += item
                continue
            }
            var root: TelosTask = resolved
            val seen = mutableSetOf<String>()
            while (true) {
                val parentId = root.parentId ?: break
                val parent = byId[parentId] ?: break
                if (!seen.add(root.id)) break
                root = parent
            }
            val rootDone = root.phase == "completed" || root.phase == "cancelled"
            val targetDone = resolved.phase == "completed" || resolved.phase == "cancelled"
            if (!rootDone && !targetDone) {
                linked.getOrPut(root.id) { mutableListOf() }.add(item)
            }
        }
        return Groups(linked = linked, standalone = standalone)
    }
}

/** 拉取主机跟进状态（已配对时 GET/POST 主机接口，本机模式使用本地推导）。 */
suspend fun TelosStore.fetchFollowUpStatus(change: FollowUpChange? = null): FollowUpStatus {
    if (!isPaired) {
        return if (change != null) standalone.configureFollowUps(change) else standalone.followUpStatus()
    }
    val client = api ?: throw IllegalStateException("未连接主机")
    val state: FollowUpStatus = client.request(
        path = "/api/settings/follow-ups",
        method = if (change == null) "GET" else "POST",
        jsonBody = change?.let { TelosJson.encodeToString(it) },
        timeoutSec = 8
    )
    standalone.configureFollowUps(FollowUpChange(mode = state.mode, dismiss = change?.dismiss))
    return state
}

fun TelosStore.localFollowUpMode(): String = standalone.followUpStatus().mode