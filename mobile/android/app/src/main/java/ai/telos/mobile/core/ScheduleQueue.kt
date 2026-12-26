package ai.telos.mobile.core

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.net.URLEncoder
import java.util.TimeZone
import java.util.UUID
import kotlin.math.min

/**
 * 手机侧对配对主机定时任务的待同步更改（离线队列）。
 *
 * 对应 iOS TelosNotices.ScheduleChange + 队列逻辑，额外补充本机「修改」和离线本机创建/启停/删除，
 * 并按 reference/schedule-contract.txt 的协议发送：
 * - 新建：POST /api/schedules/mobile，body 必须带 sch-ios-<uuid> 形式的 id 与当前配对主机 node；
 * - 修改：PATCH /api/schedules/{id}（name/prompt/cron/enabled）；
 * - 启停：PATCH /api/schedules/{id}（enabled）；
 * - 删除：DELETE /api/schedules/{id}（404 视为已删除成功）。
 *
 * 每条更改绑定入队时的主机 node，换主机后不会重放给新主机；历史记录（旧格式/旧 ID）会在加载时归一化。
 */
@Serializable
data class ScheduleChange(
    val id: String,
    val node: String = "",
    val action: String = "create",
    val name: String = "",
    val prompt: String = "",
    val cron: String = "",
    val enabled: Boolean = true,
    val revision: String = UUID.randomUUID().toString(),
    val timeZone: String? = null,
    val origin: String? = null,
    val createdAt: Double = 0.0,
    val updatedAt: Double = 0.0,
    val attempts: Int = 0,
    val lastError: String? = null
)

@Serializable
private data class ScheduleQueueFile(
    val version: Int = 1,
    val changes: List<ScheduleChange> = emptyList(),
    val legacyAliases: Map<String, String> = emptyMap(),
    val originNodeBindings: Map<String, String> = emptyMap()
)

class ScheduleQueueController(private val store: TelosStore) {
    companion object {
        private const val QUEUE_FILE_NAME = "schedule_queue_v1.json"
        const val MOBILE_ID_PREFIX = "sch-ios-"
        private val MOBILE_ID_REGEX = Regex("^sch-ios-[a-f0-9-]{36}$")
        private val VALID_ACTIONS = setOf("create", "update", "toggle", "delete")
        private val ACTION_ALIASES = mapOf(
            "edit" to "update",
            "patch" to "update",
            "modify" to "update",
            "enable" to "toggle",
            "disable" to "toggle",
            "set_enabled" to "toggle",
            "switch" to "toggle"
        )

        fun newMobileScheduleId(): String = MOBILE_ID_PREFIX + UUID.randomUUID().toString().lowercase()

        fun isValidMobileScheduleId(id: String): Boolean = MOBILE_ID_REGEX.matches(id)
    }

    private val queueFile = File(store.standalone.personaDisk.baseDir, QUEUE_FILE_NAME)
    private val changesList = mutableListOf<ScheduleChange>()
    private var legacyAliases: MutableMap<String, String> = linkedMapOf()
    private var originNodeBindings: MutableMap<String, String> = linkedMapOf()

    /** 最近一次从配对主机同步到的定时任务基线（不含本地待同步覆盖）。 */
    private var hostBase: Map<String, TelosSchedule> = emptyMap()

    /** 未配对时展示的本机缓存基线（来自 standalone.schedulesById）。 */
    private var standaloneBase: Map<String, TelosSchedule> = emptyMap()

    /** 当前主机视角下等待确认的更改（Compose 可观察）。 */
    var pendingChanges by mutableStateOf<List<ScheduleChange>>(emptyList())
        private set

    var syncing by mutableStateOf(false)
        private set

    var lastError by mutableStateOf<String?>(null)
        private set

    var lastValidationError by mutableStateOf<String?>(null)
        private set

    private var flushActive = false
    private var flushAgain = false
    private var flushJob: Job? = null
    private var retryJob: Job? = null

    init {
        loadFromDisk()
        normalizeLoaded()
        refreshPending()
    }

    // MARK: - 主机/网络节点作用域

    private fun currentNode(): String = store.savedNodeId.trim().ifEmpty { store.activeOrigin.trim() }

    private fun isOriginLike(value: String): Boolean =
        value.startsWith("http://") || value.startsWith("https://")

    private fun isVisibleForCurrentNode(change: ScheduleChange): Boolean {
        val node = currentNode()
        return if (node.isEmpty()) change.node.isEmpty() else change.node == node
    }

    private fun refreshPending() {
        val visible = changesList.filter { isVisibleForCurrentNode(it) }
        if (pendingChanges != visible) pendingChanges = visible
    }

    /** 当前主机下某条定时任务的待同步更改（Compose 读取会订阅 pendingChanges）。 */
    fun changeFor(scheduleId: String): ScheduleChange? =
        pendingChanges.lastOrNull { it.id == scheduleId }

    // MARK: - 持久化

    private fun loadFromDisk() {
        if (!queueFile.exists()) return
        val decoded = runCatching {
            TelosJson.decodeFromString<ScheduleQueueFile>(queueFile.readText())
        }.getOrNull() ?: return
        changesList.clear()
        changesList.addAll(decoded.changes)
        legacyAliases = linkedMapOf<String, String>().apply { putAll(decoded.legacyAliases) }
        originNodeBindings = linkedMapOf<String, String>().apply { putAll(decoded.originNodeBindings) }
    }

    private fun persist() {
        runCatching {
            queueFile.parentFile?.mkdirs()
            val payload = TelosJson.encodeToString(
                ScheduleQueueFile(
                    changes = changesList.toList(),
                    legacyAliases = legacyAliases.toMap(),
                    originNodeBindings = originNodeBindings.toMap()
                )
            )
            val tmp = File(queueFile.parentFile, "$QUEUE_FILE_NAME.tmp")
            tmp.writeText(payload)
            if (!tmp.renameTo(queueFile)) {
                queueFile.writeText(payload)
                tmp.delete()
            }
        }
    }

    /**
     * 兼容历史记录：归一化旧动作名、合并去重同 (node,id) 的旧条目；
     * 旧版本遗留的 create 若 ID 不符合 sch-ios-<uuid36>，会迁移成合法 ID 并记录别名避免重复展示。
     */
    private fun normalizeLoaded() {
        var changed = false
        val deduped = LinkedHashMap<String, ScheduleChange>()
        for (raw in changesList) {
            var c = raw
            val action = when {
                c.action in VALID_ACTIONS -> c.action
                ACTION_ALIASES.containsKey(c.action) -> ACTION_ALIASES.getValue(c.action)
                else -> null
            }
            if (action == null) {
                changed = true
                continue
            }
            if (action != c.action) {
                c = c.copy(action = action)
                changed = true
            }
            if (c.id.isBlank() && c.action != "create") {
                changed = true
                continue
            }
            val key = c.node + "\u0000" + c.id
            // 同一 (node,id) 只保留最后一条（与 enqueue 的“后写覆盖”一致）。
            if (deduped.remove(key) != null) changed = true
            deduped[key] = c
        }
        val normalized = mutableListOf<ScheduleChange>()
        for (item in deduped.values) {
            var c = item
            if (c.action == "create" && !isValidMobileScheduleId(c.id)) {
                val migrated = newMobileScheduleId()
                if (c.id.isNotBlank()) legacyAliases[c.id] = migrated
                c = c.copy(id = migrated, revision = UUID.randomUUID().toString())
                changed = true
            }
            if (c.attempts < 0) {
                c = c.copy(attempts = 0)
                changed = true
            }
            normalized.add(c)
        }
        changesList.clear()
        changesList.addAll(normalized)
        if (changed) persist()
    }

    // MARK: - 有效视图合并（主机基线 + 当前主机待同步覆盖，按 id 去重）

    private fun rebuildEffective() {
        refreshPending()
        val base = if (store.isPaired) hostBase else standaloneBase
        val effective = LinkedHashMap<String, TelosSchedule>(base)
        if (legacyAliases.isNotEmpty()) {
            for (oldId in legacyAliases.keys) effective.remove(oldId)
        }
        for (c in pendingChanges) {
            when (c.action) {
                "create" -> {
                    val existing = effective[c.id]
                    if (existing != null) {
                        effective[c.id] = existing.copy(
                            name = c.name,
                            prompt = c.prompt,
                            cron = c.cron,
                            enabled = c.enabled,
                            nextRunAt = if (c.enabled && existing.enabled && existing.cron == c.cron) existing.nextRunAt else null,
                            timeZone = c.timeZone ?: existing.timeZone,
                            updatedAt = maxOf(existing.updatedAt, c.updatedAt)
                        )
                    } else {
                        effective[c.id] = c.toSchedule()
                    }
                }
                "update" -> {
                    val existing = effective[c.id] ?: continue
                    val keepNext = c.enabled && existing.enabled && existing.cron == c.cron
                    effective[c.id] = existing.copy(
                        name = c.name,
                        prompt = c.prompt,
                        cron = c.cron,
                        enabled = c.enabled,
                        nextRunAt = if (keepNext) existing.nextRunAt else null,
                        timeZone = c.timeZone ?: existing.timeZone,
                        updatedAt = maxOf(existing.updatedAt, c.updatedAt)
                    )
                }
                "toggle" -> {
                    val existing = effective[c.id] ?: continue
                    effective[c.id] = existing.copy(
                        enabled = c.enabled,
                        nextRunAt = if (!c.enabled) null else if (existing.enabled) existing.nextRunAt else null,
                        timeZone = c.timeZone ?: existing.timeZone,
                        updatedAt = maxOf(existing.updatedAt, c.updatedAt)
                    )
                }
                "delete" -> effective.remove(c.id)
            }
        }
        store.schedulesById = effective
    }

    private fun publishSchedulesChanged(saveCache: Boolean = true) {
        rebuildEffective()
        if (saveCache) store.scheduleDiskCacheSave()
    }

    private fun ScheduleChange.toSchedule(): TelosSchedule {
        val now = System.currentTimeMillis().toDouble()
        return TelosSchedule(
            id = id,
            name = name,
            prompt = prompt,
            cron = cron,
            enabled = enabled,
            sessionId = null,
            lastRunAt = null,
            nextRunAt = null,
            lastStatus = "idle",
            lastError = null,
            runCount = 0,
            createdAt = if (createdAt > 0.0) createdAt else now,
            updatedAt = if (updatedAt > 0.0) updatedAt else now,
            missedAt = null,
            timeZone = timeZone ?: TimeZone.getDefault().id
        )
    }

    private fun upsertChange(change: ScheduleChange) {
        changesList.removeAll { it.node == change.node && it.id == change.id }
        changesList.add(change)
        persist()
        publishSchedulesChanged()
    }

    private fun nowMs(): Double = System.currentTimeMillis().toDouble()

    private fun validateScheduleFields(name: String, prompt: String, cron: String): String? {
        if (name.isEmpty()) return "定时任务名称不能为空"
        if (prompt.isEmpty()) return "定时任务指令不能为空"
        if (cron.isEmpty()) return "周期（Cron）不能为空"
        if (cron.split(Regex("\\s+")).size != 5) return "周期格式应为 5 段 Cron（例如 0 9 * * *）"
        return null
    }

    // MARK: - 本机增删改启停（离线可用，全部进入持久化队列）

    fun createSchedule(name: String, prompt: String, cron: String, enabled: Boolean = true): Boolean {
        val cleanName = name.trim()
        val cleanPrompt = prompt.trim()
        val cleanCron = cron.trim()
        validateScheduleFields(cleanName, cleanPrompt, cleanCron)?.let {
            lastValidationError = it
            return false
        }
        lastValidationError = null
        val now = nowMs()
        val change = ScheduleChange(
            id = newMobileScheduleId(),
            node = currentNode(),
            action = "create",
            name = cleanName,
            prompt = cleanPrompt,
            cron = cleanCron,
            enabled = enabled,
            revision = UUID.randomUUID().toString(),
            timeZone = TimeZone.getDefault().id,
            origin = store.activeOrigin.trim().ifEmpty { null },
            createdAt = now,
            updatedAt = now
        )
        upsertChange(change)
        flush()
        return true
    }

    fun updateSchedule(
        schedule: TelosSchedule,
        name: String,
        prompt: String,
        cron: String,
        enabled: Boolean = schedule.enabled
    ): Boolean {
        val cleanName = name.trim()
        val cleanPrompt = prompt.trim()
        val cleanCron = cron.trim()
        validateScheduleFields(cleanName, cleanPrompt, cleanCron)?.let {
            lastValidationError = it
            return false
        }
        val node = currentNode()
        val existing = changesList.lastOrNull { it.node == node && it.id == schedule.id }
        if (existing == null && schedule.id !in hostBase && schedule.id !in standaloneBase) {
            lastValidationError = "定时任务不存在或已被删除"
            return false
        }
        if (existing?.action == "delete") {
            lastValidationError = "任务正在等待删除，无法修改"
            return false
        }
        lastValidationError = null
        val now = nowMs()
        val revision = UUID.randomUUID().toString()
        val timeZone = TimeZone.getDefault().id
        val origin = store.activeOrigin.trim().ifEmpty { null }
        val next: ScheduleChange = if (existing != null && existing.action == "create") {
            existing.copy(
                name = cleanName,
                prompt = cleanPrompt,
                cron = cleanCron,
                enabled = enabled,
                revision = revision,
                timeZone = existing.timeZone ?: timeZone,
                origin = existing.origin ?: origin,
                updatedAt = now,
                attempts = 0,
                lastError = null
            )
        } else {
            ScheduleChange(
                id = schedule.id,
                node = node,
                action = "update",
                name = cleanName,
                prompt = cleanPrompt,
                cron = cleanCron,
                enabled = enabled,
                revision = revision,
                timeZone = timeZone,
                origin = origin,
                createdAt = existing?.createdAt?.takeIf { it > 0.0 } ?: now,
                updatedAt = now
            )
        }
        upsertChange(next)
        flush()
        return true
    }

    fun toggleSchedule(schedule: TelosSchedule, enabled: Boolean) {
        val node = currentNode()
        val existing = changesList.lastOrNull { it.node == node && it.id == schedule.id }
        if (existing == null && schedule.id !in hostBase && schedule.id !in standaloneBase) return
        if (existing?.action == "delete") return
        val now = nowMs()
        val revision = UUID.randomUUID().toString()
        val next: ScheduleChange = if (existing != null) {
            when (existing.action) {
                "create" -> existing.copy(
                    enabled = enabled,
                    revision = revision,
                    updatedAt = now,
                    attempts = 0,
                    lastError = null
                )
                "update" -> existing.copy(
                    enabled = enabled,
                    revision = revision,
                    updatedAt = now,
                    attempts = 0,
                    lastError = null
                )
                "toggle" -> existing.copy(
                    enabled = enabled,
                    revision = revision,
                    timeZone = existing.timeZone ?: TimeZone.getDefault().id,
                    updatedAt = now,
                    attempts = 0,
                    lastError = null
                )
                else -> existing
            }
        } else {
            ScheduleChange(
                id = schedule.id,
                node = node,
                action = "toggle",
                name = schedule.name,
                prompt = schedule.prompt,
                cron = schedule.cron,
                enabled = enabled,
                revision = revision,
                timeZone = TimeZone.getDefault().id,
                origin = store.activeOrigin.trim().ifEmpty { null },
                createdAt = now,
                updatedAt = now
            )
        }
        upsertChange(next)
        flush()
    }

    fun deleteSchedule(schedule: TelosSchedule) {
        val node = currentNode()
        val existing = changesList.lastOrNull { it.node == node && it.id == schedule.id }
        changesList.removeAll { it.node == node && it.id == schedule.id }
        val now = nowMs()
        val deletion = ScheduleChange(
            id = schedule.id,
            node = existing?.node ?: node,
            action = "delete",
            name = schedule.name.ifBlank { existing?.name ?: "" },
            prompt = schedule.prompt.ifBlank { existing?.prompt ?: "" },
            cron = schedule.cron.ifBlank { existing?.cron ?: "" },
            enabled = false,
            revision = UUID.randomUUID().toString(),
            timeZone = schedule.timeZone ?: existing?.timeZone ?: TimeZone.getDefault().id,
            origin = existing?.origin ?: store.activeOrigin.trim().ifEmpty { null },
            createdAt = existing?.createdAt?.takeIf { it > 0.0 } ?: now,
            updatedAt = now
        )
        changesList.add(deletion)
        persist()
        publishSchedulesChanged()
        TelosNotices.setScheduleDue(schedule.id, false)
        flush()
    }

    /** 取消一条待同步更改。取消尚未确认的新建时转为 delete（与 iOS 一致，清理可能已到达主机的记录，404 容忍）。 */
    fun cancelChange(change: ScheduleChange) {
        val removed = changesList.removeAll { it.revision == change.revision }
        if (!removed) return
        if (change.action == "create") {
            val deletion = change.copy(
                action = "delete",
                enabled = false,
                revision = UUID.randomUUID().toString(),
                updatedAt = nowMs(),
                attempts = 0,
                lastError = null
            )
            changesList.removeAll { it.node == deletion.node && it.id == deletion.id }
            changesList.add(deletion)
        }
        persist()
        publishSchedulesChanged()
        if (change.action == "create") flush()
    }

    /** 手动重试当前主机下所有失败/待确认更改。 */
    fun retryNow() {
        val node = currentNode()
        var changed = false
        for (i in changesList.indices) {
            val c = changesList[i]
            if (c.node == node && (c.attempts != 0 || c.lastError != null)) {
                changesList[i] = c.copy(attempts = 0, lastError = null)
                changed = true
            }
        }
        if (changed) {
            persist()
            refreshPending()
        }
        lastError = null
        flush(force = true)
    }

    // MARK: - 主机数据入口（拉取/事件合并去重）

    fun onHostWire(schedules: List<TelosSchedule>, authoritative: Boolean = true) {
        hostBase = schedules.associateBy { it.id }
        if (authoritative) {
            val node = currentNode()
            val hostIds = hostBase.keys
            // 主机完整快照里已不存在目标：待修改/启停项已失效，去掉以免无限 400。
            val removed = changesList.removeAll { c ->
                c.node == node && (c.action == "update" || c.action == "toggle") && c.id !in hostIds
            }
            if (removed) persist()
        }
        rebuildEffective()
    }

    fun onStandaloneBase(schedules: List<TelosSchedule>) {
        standaloneBase = schedules.associateBy { it.id }
        rebuildEffective()
    }

    fun onHostUpsert(schedule: TelosSchedule) {
        hostBase = hostBase + (schedule.id to schedule)
        val node = currentNode()
        val pending = changesList.lastOrNull { it.node == node && it.id == schedule.id }
        if (pending != null && pending.action != "delete" && pending.matchesHost(schedule)) {
            changesList.removeAll { it.revision == pending.revision }
            persist()
        }
        rebuildEffective()
    }

    fun onHostRemoved(scheduleId: String) {
        hostBase = hostBase - scheduleId
        val node = currentNode()
        val pending = changesList.lastOrNull { it.node == node && it.id == scheduleId }
        if (pending != null && pending.action != "create") {
            changesList.removeAll { it.revision == pending.revision }
            persist()
        }
        rebuildEffective()
    }

    /**
     * 主机身份/路由变化后调用：
     * - 记录 origin -> nodeId 绑定；
     * - 旧版本无 node 的记录在当前配对主机确定后归入当前 node；
     * - 仅知 origin 时入队的记录重绑到该 origin 对应的 nodeId（不跨主机）；
     * - 重新计算当前主机的待同步列表和合并视图。
     */
    fun onHostContextChanged() {
        var changed = false
        val savedNode = store.savedNodeId.trim()
        val origin = store.activeOrigin.trim()
        if (savedNode.isNotEmpty() && origin.isNotEmpty() && originNodeBindings[origin] != savedNode) {
            originNodeBindings[origin] = savedNode
            changed = true
        }
        val node = currentNode()
        if (node.isNotEmpty()) {
            for (i in changesList.indices) {
                val c = changesList[i]
                var next = c
                if (next.node.isEmpty()) {
                    // 从未绑定过主机的本机任务：首次配对后归入当前主机。
                    next = next.copy(node = node, origin = origin.ifEmpty { null })
                } else if (isOriginLike(next.node)) {
                    val bound = originNodeBindings[next.node]
                    if (!bound.isNullOrEmpty()) {
                        next = next.copy(
                            node = bound,
                            origin = next.origin?.takeIf { it.isNotEmpty() } ?: next.node
                        )
                    }
                }
                if (next != c) {
                    changesList[i] = next
                    changed = true
                }
            }
        }
        if (changed) persist()
        rebuildEffective()
        if (changed) store.scheduleDiskCacheSave()
    }

    fun onDisconnected() {
        retryJob?.cancel()
        retryJob = null
    }

    // MARK: - 队列同步（重试 + 配对主机恢复连接后自动发送）

    fun onConnectionReady() {
        onHostContextChanged()
        flush(force = true)
    }

    fun flush(force: Boolean = false) {
        if (force) {
            retryJob?.cancel()
            retryJob = null
            lastError = null
        }
        if (flushActive) {
            flushAgain = true
            return
        }
        if (store.api == null || store.authLocked) return
        val node = currentNode()
        if (node.isEmpty()) return
        if (changesList.none { it.node == node }) return
        flushActive = true
        syncing = true
        val job = store.scope.launch(start = CoroutineStart.LAZY) {
            try {
                runFlushLoop(node)
            } finally {
                flushActive = false
                syncing = false
                flushJob = null
                if (flushAgain) {
                    flushAgain = false
                    flush()
                }
            }
        }
        flushJob = job
        job.start()
    }

    /** 供「立即运行」等场景等待当前队列同步结束（最多等待 12 秒，超时不取消后台同步）。 */
    suspend fun flushAndWait(force: Boolean = true) {
        flush(force = force)
        val job = flushJob ?: return
        withTimeoutOrNull(12_000L) { job.join() }
    }

    private suspend fun runFlushLoop(nodeAtStart: String) {
        val snapshot = changesList.filter { it.node == nodeAtStart }
        var networkFailed = false
        for (item in snapshot) {
            if (!store.isPaired || store.authLocked) break
            if (currentNode() != nodeAtStart) break
            val live = changesList.firstOrNull { it.revision == item.revision } ?: continue
            if (live.node != currentNode()) continue
            val client = store.api ?: break
            try {
                when (live.action) {
                    "delete" -> {
                        try {
                            client.requestVoid("/api/schedules/${pathId(live.id)}", "DELETE")
                        } catch (e: TelosApiError.ServerError) {
                            if (e.status != 404) throw e
                        }
                        if (!store.isPaired || currentNode() != live.node) return
                        changesList.removeAll { it.revision == live.revision }
                        hostBase = hostBase - live.id
                        persist()
                        publishSchedulesChanged()
                    }
                    "create" -> {
                        if (!isValidMobileScheduleId(live.id) || live.node != currentNode()) {
                            markItemFailure(live, "手机任务 ID 或配对主机不匹配，已停止发送")
                            continue
                        }
                        if (isOriginLike(live.node)) {
                            // 尚未从主机拿到真实 nodeId，发出去会被服务端以 node 不匹配拒绝；等路由同步重绑后再试。
                            markItemFailure(live, "正在核对配对主机身份")
                            lastError = "正在核对配对主机身份，更改仍在等待同步。"
                            networkFailed = true
                            break
                        }
                        val payload = buildJsonObject {
                            put("id", live.id)
                            put("node", live.node)
                            put("action", "create")
                            put("name", live.name.trim())
                            put("prompt", live.prompt.trim())
                            put("cron", live.cron.trim())
                            put("enabled", live.enabled)
                            put("revision", live.revision)
                        }
                        val created: TelosSchedule = client.request("/api/schedules/mobile", "POST", payload.toString())
                        if (!store.isPaired || currentNode() != live.node) return
                        val wasCurrent = changesList.removeAll { it.revision == live.revision }
                        hostBase = hostBase + (created.id to created)
                        if (wasCurrent && !live.matchesHost(created) && isValidMobileScheduleId(created.id)) {
                            // 幂等新建返回了旧记录（例如上次请求已写入主机但响应丢失，随后本机又改了字段）：
                            // 补一条 update 把本地期望值同步过去，避免静默丢改动。
                            changesList.removeAll { it.node == live.node && it.id == live.id }
                            changesList.add(
                                live.copy(
                                    action = "update",
                                    revision = UUID.randomUUID().toString(),
                                    updatedAt = nowMs(),
                                    attempts = 0,
                                    lastError = null
                                )
                            )
                            flushAgain = true
                        }
                        persist()
                        publishSchedulesChanged()
                    }
                    "update", "toggle" -> {
                        val payload = if (live.action == "update") {
                            buildJsonObject {
                                put("name", live.name.trim())
                                put("prompt", live.prompt.trim())
                                put("cron", live.cron.trim())
                                put("enabled", live.enabled)
                            }
                        } else {
                            buildJsonObject { put("enabled", live.enabled) }
                        }
                        val updated: TelosSchedule =
                            client.request("/api/schedules/${pathId(live.id)}", "PATCH", payload.toString())
                        if (!store.isPaired || currentNode() != live.node) return
                        changesList.removeAll { it.revision == live.revision }
                        hostBase = hostBase + (updated.id to updated)
                        persist()
                        publishSchedulesChanged()
                    }
                    else -> {
                        changesList.removeAll { it.revision == live.revision }
                        persist()
                        publishSchedulesChanged()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (!store.isPaired || currentNode() != live.node) break
                val message = e.localizedMessage ?: "网络请求失败"
                markItemFailure(live, message)
                lastError = "主机未确认「${live.name}」，更改仍在等待同步。$message"
                if (e is TelosApiError.Unauthorized) {
                    store.authLocked = true
                    store.authLockMessage = e.message
                    store.stopWebSocket()
                    break
                }
                if (e is TelosApiError.ServerError) {
                    // 主机明确拒绝（周期不合法 / 任务不存在 / node 不匹配等）：保留待处理项供修改或取消，继续处理其它项。
                    continue
                }
                networkFailed = true
                break
            }
        }
        if (networkFailed) {
            if (store.isPaired && !store.authLocked && changesList.any { it.node == currentNode() && it.lastError != null }) {
                scheduleRetry()
            }
        } else {
            val remainingWithError = changesList.filter { it.node == currentNode() && it.lastError != null }
            if (remainingWithError.isEmpty()) {
                lastError = null
            } else {
                val latest = remainingWithError.last()
                lastError = "主机未确认「${latest.name}」，更改仍在等待同步。${latest.lastError ?: ""}"
            }
        }
    }

    private fun markItemFailure(live: ScheduleChange, message: String) {
        val idx = changesList.indexOfFirst { it.revision == live.revision }
        if (idx >= 0) {
            changesList[idx] = live.copy(attempts = live.attempts + 1, lastError = message)
            persist()
            refreshPending()
        }
    }

    private fun scheduleRetry() {
        if (retryJob?.isActive == true) return
        val attempts = changesList.filter { it.node == currentNode() }.maxOfOrNull { it.attempts } ?: 1
        val shift = (attempts - 1).coerceIn(0, 5)
        val delayMs = min(60_000L, 2_000L * (1L shl shift))
        retryJob = store.scope.launch {
            delay(delayMs)
            retryJob = null
            if (!store.isPaired || store.authLocked) return@launch
            flush()
        }
    }

    private fun pathId(id: String): String =
        runCatching { URLEncoder.encode(id, "UTF-8").replace("+", "%20") }.getOrDefault(id)

    private fun ScheduleChange.matchesHost(sc: TelosSchedule): Boolean = when (action) {
        "toggle" -> enabled == sc.enabled
        else -> name.trim() == sc.name.trim() &&
            prompt.trim() == sc.prompt.trim() &&
            cron.trim() == sc.cron.trim() &&
            enabled == sc.enabled
    }
}