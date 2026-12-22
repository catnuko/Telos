package ai.telos.mobile.core

import android.util.Base64
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.net.URI
import java.util.UUID
import java.util.concurrent.TimeUnit

@Serializable
private data class StandalonePersistedBundle(
    val seq: Int = 1,
    val sessions: List<TelosSession> = emptyList(),
    val messages: List<TelosMessage> = emptyList(),
    val tools: List<ToolCallRecord> = emptyList(),
    val tasks: List<TelosTask> = emptyList(),
    val resources: List<TelosResource> = emptyList(),
    val runs: List<TelosRun> = emptyList(),
    val approvals: List<TelosApproval> = emptyList(),
    val schedules: List<TelosSchedule> = emptyList(),
    val models: List<ModelEndpointView> = emptyList(),
    val defaultModelId: String? = null,
    val externalServers: List<ExternalServerView> = emptyList(),
    val budgetPreset: BudgetPreset = BudgetPreset.BALANCED,
    val approval: String = "ask",
    val maxSteps: Int = 16,
    val activeSessionId: String? = null,
    val dirtySessionIds: List<String> = emptyList(),
    val dirtyMessageIds: List<String> = emptyList(),
    val dirtyToolIds: List<String> = emptyList(),
    val dirtyTaskIds: List<String> = emptyList(),
    val dirtyResourceIds: List<String> = emptyList(),
    val dirtyPersonaTargets: List<String> = emptyList()
)

private data class StandaloneToolCall(
    var id: String,
    var name: String,
    var rawArgs: String
)

private sealed class ConversationTurn {
    data class User(val text: String, val attachments: List<TelosAttachment>) : ConversationTurn()
    data class Assistant(val text: String, val calls: List<StandaloneToolCall>) : ConversationTurn()
    data class Tool(val callId: String, val name: String, val content: String) : ConversationTurn()
}

class LocalStandaloneEngine(
    private val vault: TelosVault,
    val personaDisk: StandalonePersonaDisk,
    private val diskCache: TelosDiskCache,
    private val scope: CoroutineScope
) {
    private val llmHttp = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val bundleFile: File = File(personaDisk.baseDir, "standalone_state_v1.json")

    private var seq: Int = 1
    var sessions: MutableList<TelosSession> = mutableListOf()
    val messagesById: MutableMap<String, TelosMessage> = linkedMapOf()
    val toolsById: MutableMap<String, ToolCallRecord> = linkedMapOf()
    val tasksById: MutableMap<String, TelosTask> = linkedMapOf()
    val resourcesById: MutableMap<String, TelosResource> = linkedMapOf()
    val runsById: MutableMap<String, TelosRun> = linkedMapOf()
    val approvalsById: MutableMap<String, TelosApproval> = linkedMapOf()
    val schedulesById: MutableMap<String, TelosSchedule> = linkedMapOf()

    var models: MutableList<ModelEndpointView> = mutableListOf()
    var defaultModelId: String? = null
    var externalServers: MutableList<ExternalServerView> = mutableListOf()
    var budgetPreset: BudgetPreset = BudgetPreset.BALANCED
    var approvalPolicy: String = "ask"
    var maxSteps: Int = 16
    var activeSessionId: String? = null

    val dirtySessionIds: MutableSet<String> = linkedSetOf()
    val dirtyMessageIds: MutableSet<String> = linkedSetOf()
    val dirtyToolIds: MutableSet<String> = linkedSetOf()
    val dirtyTaskIds: MutableSet<String> = linkedSetOf()
    val dirtyResourceIds: MutableSet<String> = linkedSetOf()
    val dirtyPersonaTargets: MutableSet<String> = linkedSetOf()

    var onStateChanged: (() -> Unit)? = null
    var onToast: ((String, String) -> Unit)? = null
    var onCelebrate: (() -> Unit)? = null

    private val activeRunJobs: MutableMap<String, Job> = linkedMapOf()
    private val approvalWaiters: MutableMap<String, CompletableDeferred<Boolean>> = linkedMapOf()
    private var saveJob: Job? = null

    init {
        personaDisk.ensureSeeded()
        loadFromDisk()
        if (messagesById.isEmpty()) {
            diskCache.load()?.let { cached ->
                absorbHostWireState(cached.state, cached.activeSessionId, transitionToStandalone = true)
            }
        }
        reconcileInterruptedRuns()
        ensureMainSession()
    }

    val hasDirtyStandaloneDelta: Boolean
        get() = dirtySessionIds.isNotEmpty() || dirtyMessageIds.isNotEmpty() ||
            dirtyTaskIds.isNotEmpty() || dirtyResourceIds.isNotEmpty() || dirtyPersonaTargets.isNotEmpty()

    private fun nextSeq(): Int {
        seq += 1
        return seq
    }

    private fun newId(prefix: String): String {
        val short = UUID.randomUUID().toString().replace("-", "").lowercase().take(10)
        return "$prefix-$short"
    }

    private fun nowMs(): Double = System.currentTimeMillis().toDouble()

    private fun loadFromDisk() {
        if (!bundleFile.exists()) return
        val decoded = runCatching { TelosJson.decodeFromString<StandalonePersistedBundle>(bundleFile.readText()) }.getOrNull() ?: return
        seq = maxOf(1, decoded.seq)
        sessions = decoded.sessions.sortedByDescending { it.updatedAt }.toMutableList()
        messagesById.clear(); decoded.messages.forEach { messagesById[it.id] = it }
        toolsById.clear(); decoded.tools.forEach { toolsById[it.callId] = it }
        tasksById.clear(); decoded.tasks.forEach { tasksById[it.id] = it }
        resourcesById.clear(); decoded.resources.forEach { resourcesById[it.id] = it }
        runsById.clear(); decoded.runs.forEach { runsById[it.id] = it }
        approvalsById.clear(); decoded.approvals.forEach { approvalsById[it.id] = it }
        schedulesById.clear(); decoded.schedules.forEach { schedulesById[it.id] = it }
        models = decoded.models.toMutableList()
        defaultModelId = decoded.defaultModelId
        externalServers = decoded.externalServers.toMutableList()
        budgetPreset = decoded.budgetPreset
        approvalPolicy = decoded.approval
        maxSteps = decoded.maxSteps.coerceIn(4, 40)
        activeSessionId = decoded.activeSessionId
        dirtySessionIds.clear(); dirtySessionIds.addAll(decoded.dirtySessionIds)
        dirtyMessageIds.clear(); dirtyMessageIds.addAll(decoded.dirtyMessageIds)
        dirtyToolIds.clear(); dirtyToolIds.addAll(decoded.dirtyToolIds)
        dirtyTaskIds.clear(); dirtyTaskIds.addAll(decoded.dirtyTaskIds)
        dirtyResourceIds.clear(); dirtyResourceIds.addAll(decoded.dirtyResourceIds)
        dirtyPersonaTargets.clear(); dirtyPersonaTargets.addAll(decoded.dirtyPersonaTargets)
    }

    fun scheduleSave() {
        saveJob?.cancel()
        saveJob = scope.launch {
            delay(350)
            saveNow()
        }
    }

    fun saveNow() {
        val bundle = StandalonePersistedBundle(
            seq = seq,
            sessions = sessions.toList(),
            messages = messagesById.values.toList(),
            tools = toolsById.values.toList(),
            tasks = tasksById.values.toList(),
            resources = resourcesById.values.toList(),
            runs = runsById.values.toList(),
            approvals = approvalsById.values.toList(),
            schedules = schedulesById.values.toList(),
            models = models.toList(),
            defaultModelId = defaultModelId,
            externalServers = externalServers.toList(),
            budgetPreset = budgetPreset,
            approval = approvalPolicy,
            maxSteps = maxSteps,
            activeSessionId = activeSessionId,
            dirtySessionIds = dirtySessionIds.toList(),
            dirtyMessageIds = dirtyMessageIds.toList(),
            dirtyToolIds = dirtyToolIds.toList(),
            dirtyTaskIds = dirtyTaskIds.toList(),
            dirtyResourceIds = dirtyResourceIds.toList(),
            dirtyPersonaTargets = dirtyPersonaTargets.toList()
        )
        runCatching {
            val tmp = File(bundleFile.parentFile, "standalone_state_v1.tmp")
            tmp.writeText(TelosJson.encodeToString(bundle))
            tmp.renameTo(bundleFile)
        }
    }

    fun absorbHostWireState(wire: WireState, hostActiveSessionId: String?, transitionToStandalone: Boolean = false) {
        seq = maxOf(seq, wire.seq + 10)

        val sessionMap = wire.sessions.associateBy { it.id }.toMutableMap()
        for (sid in dirtySessionIds) {
            val dirtyS = sessions.firstOrNull { it.id == sid } ?: continue
            val hostS = sessionMap[sid]
            sessionMap[sid] = if (hostS == null || dirtyS.updatedAt >= hostS.updatedAt) dirtyS else hostS
        }
        sessions = sessionMap.values.sortedByDescending { it.updatedAt }.toMutableList()
        if (sessions.isEmpty()) ensureMainSession()

        val mergedMessages = wire.messages.associateBy { it.id }.toMutableMap()
        for (mid in dirtyMessageIds) {
            if (mid !in mergedMessages) messagesById[mid]?.let { mergedMessages[mid] = it }
        }
        messagesById.clear(); messagesById.putAll(mergedMessages)

        val mergedTools = wire.tools.associateBy { it.callId }.toMutableMap()
        for (tid in dirtyToolIds) {
            if (tid !in mergedTools) toolsById[tid]?.let { mergedTools[tid] = it }
        }
        toolsById.clear(); toolsById.putAll(mergedTools)

        val mergedTasks = wire.tasks.associateBy { it.id }.toMutableMap()
        for (tid in dirtyTaskIds) {
            val dirtyTask = tasksById[tid] ?: continue
            val hostTask = mergedTasks[tid]
            if (hostTask == null || dirtyTask.updatedAt >= hostTask.updatedAt) mergedTasks[tid] = dirtyTask
        }
        tasksById.clear(); tasksById.putAll(mergedTasks)

        val mergedResources = wire.resources.associateBy { it.id }.toMutableMap()
        for (rid in dirtyResourceIds) {
            val dirtyRes = resourcesById[rid] ?: continue
            val hostRes = mergedResources[rid]
            if (hostRes == null || dirtyRes.updatedAt >= hostRes.updatedAt) mergedResources[rid] = dirtyRes
        }
        resourcesById.clear(); resourcesById.putAll(mergedResources)

        schedulesById.clear()
        (wire.schedules ?: emptyList()).forEach { schedulesById[it.id] = it }

        val mergedRuns = wire.runs.associateBy { it.id }.toMutableMap()
        if (transitionToStandalone) {
            val now = nowMs()
            for ((rid, r) in mergedRuns.toMap()) {
                if (r.status == "running" && rid !in activeRunJobs) {
                    mergedRuns[rid] = r.copy(status = "cancelled", endedAt = now)
                }
            }
        }
        runsById.clear(); runsById.putAll(mergedRuns)

        val mergedApprovals = wire.approvals.associateBy { it.id }.toMutableMap()
        if (transitionToStandalone) {
            for ((aid, a) in mergedApprovals.toMap()) {
                if (a.status == "pending" && aid !in approvalWaiters) {
                    mergedApprovals[aid] = a.copy(status = "denied")
                }
            }
        }
        approvalsById.clear(); approvalsById.putAll(mergedApprovals)

        activeSessionId = when {
            hostActiveSessionId != null && sessions.any { it.id == hostActiveSessionId } -> hostActiveSessionId
            activeSessionId != null && sessions.any { it.id == activeSessionId } -> activeSessionId
            else -> sessions.minByOrNull { it.createdAt }?.id ?: sessions.firstOrNull()?.id
        }
        scheduleSave()
    }

    private fun adaptLoopbackBaseUrl(rawUrl: String, preferredLanHost: String?): String {
        val trimmed = rawUrl.trim()
        val lanHost = preferredLanHost?.trim().orEmpty()
        if (lanHost.isEmpty()) return trimmed
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return trimmed
        val h = uri.host?.lowercase() ?: return trimmed
        val isLoopback = (h == "localhost" || h == "::1" || h == "0.0.0.0" || h.startsWith("127."))
        if (!isLoopback) return trimmed
        return runCatching {
            URI(uri.scheme, uri.userInfo, lanHost, uri.port, uri.path, uri.query, uri.fragment).toString()
        }.getOrDefault(trimmed)
    }

    fun absorbPortableCredentials(bundle: PortableCredentialsBundle, preferredLanHost: String?) {
        val hostModelIds = mutableSetOf<String>()
        val updatedModels = mutableListOf<ModelEndpointView>()
        for (m in bundle.models) {
            hostModelIds += m.id
            val adapted = adaptLoopbackBaseUrl(m.baseUrl, preferredLanHost)
            val cleanKey = m.apiKey?.trim().orEmpty()
            var hasKey = false
            var keyMask = ""
            if (cleanKey.isNotEmpty()) {
                vault.saveSecret("model", m.id, cleanKey)
                hasKey = true
                keyMask = vault.mask(cleanKey)
            } else {
                val existing = vault.loadSecret("model", m.id).orEmpty()
                if (existing.isNotEmpty()) {
                    hasKey = true
                    keyMask = vault.mask(existing)
                }
            }
            updatedModels += ModelEndpointView(
                id = m.id,
                name = m.name,
                protocolType = if (m.protocolType == "anthropic") "anthropic" else "openai",
                baseUrl = adapted,
                apiKeyMask = keyMask,
                hasApiKey = hasKey,
                model = m.model,
                tier = m.tier,
                enabled = m.enabled,
                availableModels = m.availableModels ?: emptyList()
            )
        }
        models.filter { it.id !in hostModelIds }.forEach { updatedModels += it }
        models = updatedModels

        defaultModelId = when {
            bundle.defaultModelId != null && models.any { it.id == bundle.defaultModelId } -> bundle.defaultModelId
            defaultModelId != null && models.any { it.id == defaultModelId } -> defaultModelId
            else -> models.firstOrNull { it.enabled }?.id ?: models.firstOrNull()?.id
        }

        val hostExtIds = mutableSetOf<String>()
        val updatedExt = mutableListOf<ExternalServerView>()
        for (s in bundle.externalServers) {
            hostExtIds += s.id
            val adapted = adaptLoopbackBaseUrl(s.url, preferredLanHost)
            val cleanTok = s.bearerToken?.trim().orEmpty()
            var hasTok = false
            var tokMask = ""
            if (cleanTok.isNotEmpty()) {
                vault.saveSecret("ext", s.id, cleanTok)
                hasTok = true
                tokMask = vault.mask(cleanTok)
            } else {
                val existing = vault.loadSecret("ext", s.id).orEmpty()
                if (existing.isNotEmpty()) {
                    hasTok = true
                    tokMask = vault.mask(existing)
                }
            }
            updatedExt += ExternalServerView(
                id = s.id,
                kind = s.kind,
                name = s.name,
                description = s.description,
                url = adapted,
                tokenMask = tokMask,
                hasToken = hasTok,
                costTier = s.costTier ?: "low",
                needsApproval = s.needsApproval,
                enabled = s.enabled,
                tools = s.tools ?: emptyList()
            )
        }
        externalServers.filter { it.id !in hostExtIds }.forEach { updatedExt += it }
        externalServers = updatedExt

        bundle.resourceSecrets?.forEach { (rid, sec) ->
            if (sec.isNotEmpty()) vault.saveSecret("res", rid, sec)
        }

        budgetPreset = bundle.budgetPreset
        approvalPolicy = bundle.approval
        maxSteps = bundle.maxSteps.coerceIn(4, 40)
        scheduleSave()
    }

    fun buildPendingMergePayload(): StandaloneDeltaMergePayload? {
        if (!hasDirtyStandaloneDelta) return null
        val dSessions = sessions.filter { it.id in dirtySessionIds }
        val dMessages = dirtyMessageIds.mapNotNull { messagesById[it] }.sortedBy { it.createdAt }
        val dTools = dirtyToolIds.mapNotNull { toolsById[it] }.sortedBy { it.seq }
        val dTasks = dirtyTaskIds.mapNotNull { tasksById[it] }
        val dResources = dirtyResourceIds.mapNotNull { rid ->
            val r = resourcesById[rid] ?: return@mapNotNull null
            if (r.id.startsWith("mcp-")) return@mapNotNull null
            StandaloneMergeResourceItem(
                id = r.id,
                kind = r.kind,
                categoryLabel = r.categoryLabel,
                icon = r.icon,
                fields = r.fields,
                name = r.name,
                description = r.description,
                content = r.content,
                envName = r.envName,
                secret = vault.loadSecret("res", r.id),
                tags = r.tags,
                needsApproval = r.needsApproval,
                online = r.online,
                createdAt = r.createdAt,
                updatedAt = r.updatedAt
            )
        }
        val dPersonas = dirtyPersonaTargets.mapNotNull { target ->
            val content = personaDisk.readTarget(target)
            if (content.startsWith("（档案尚未创建") || content.startsWith("不支持的档案")) null
            else StandaloneMergePersonaItem(target, content)
        }
        return StandaloneDeltaMergePayload(dSessions, dMessages, dTools, dTasks, dResources, dPersonas)
    }

    fun clearDirtyStandaloneDelta() {
        dirtySessionIds.clear()
        dirtyMessageIds.clear()
        dirtyToolIds.clear()
        dirtyTaskIds.clear()
        dirtyResourceIds.clear()
        dirtyPersonaTargets.clear()
        saveNow()
    }

    private fun reconcileInterruptedRuns() {
        val now = nowMs()
        for ((id, r) in runsById.toMap()) {
            if (r.status == "running") runsById[id] = r.copy(status = "cancelled", endedAt = now)
        }
        for ((id, a) in approvalsById.toMap()) {
            if (a.status == "pending") approvalsById[id] = a.copy(status = "denied")
        }
    }

    fun ensureMainSession(): TelosSession {
        sessions.minByOrNull { it.createdAt }?.let { first ->
            if (activeSessionId == null || sessions.none { it.id == activeSessionId }) {
                activeSessionId = first.id
            }
            return first
        }
        val now = nowMs()
        val main = TelosSession(id = newId("ses"), title = "主聊", createdAt = now, updatedAt = now)
        sessions = mutableListOf(main)
        activeSessionId = main.id
        saveNow()
        return main
    }

    fun buildMeta(assistantName: String): DaemonMeta {
        val activeModel = resolveEndpoint()
        return DaemonMeta(
            version = "0.1.0",
            provider = activeModel?.protocolType ?: "standalone",
            model = activeModel?.model ?: "未配置模型",
            approval = approvalPolicy,
            budgetPreset = budgetPreset,
            workspace = "仅手机本机（已共享电脑端记忆与模型接口）",
            startedAt = nowMs(),
            assistantName = assistantName,
            ready = activeModel != null
        )
    }

    fun buildSettingsState(): SettingsState {
        val ready = resolveEndpoint() != null
        return SettingsState(
            version = "0.1.0",
            home = "Android 本机存储",
            workspace = "仅手机本机（已保留电脑端对话、记忆与模型网关）",
            models = models.toList(),
            defaultModelId = defaultModelId,
            externalServers = externalServers.toList(),
            browser = BrowserStatusInfo(available = false),
            budgetPreset = budgetPreset,
            approval = approvalPolicy,
            maxSteps = maxSteps,
            vaultBackend = "android-keystore",
            listenHost = "android-local",
            listenPort = 0,
            missing = if (ready) emptyList() else listOf("model"),
            ready = ready
        )
    }

    fun applySettingsPatch(patch: SettingsPatch) {
        patch.models?.let { incoming ->
            val existingById = models.associateBy { it.id }
            val next = mutableListOf<ModelEndpointView>()
            val nextIds = mutableSetOf<String>()
            for (item in incoming) {
                val id = if (!item.id.isNullOrEmpty()) item.id else newId("mdl")
                nextIds += id
                val prev = existingById[id]
                var hasKey = prev?.hasApiKey ?: false
                var mask = prev?.apiKeyMask ?: ""
                val rawKey = item.apiKey?.trim().orEmpty()
                if (rawKey.isNotEmpty()) {
                    vault.saveSecret("model", id, rawKey)
                    hasKey = true
                    mask = vault.mask(rawKey)
                }
                next += ModelEndpointView(
                    id = id,
                    name = item.name.trim().ifEmpty { item.model },
                    protocolType = if (item.protocolType == "anthropic") "anthropic" else "openai",
                    baseUrl = item.baseUrl.trim(),
                    apiKeyMask = mask,
                    hasApiKey = hasKey,
                    model = item.model.trim(),
                    tier = item.tier,
                    enabled = item.enabled ?: true,
                    availableModels = item.availableModels ?: prev?.availableModels ?: emptyList()
                )
            }
            existingById.keys.filter { it !in nextIds }.forEach { vault.deleteSecret("model", it) }
            models = next
            if (defaultModelId == null || models.none { it.id == defaultModelId }) {
                defaultModelId = models.firstOrNull { it.enabled }?.id ?: models.firstOrNull()?.id
            }
        }
        patch.defaultModelId?.let { defaultModelId = it }

        patch.externalServers?.let { incoming ->
            val existingExt = externalServers.associateBy { it.id }
            val next = mutableListOf<ExternalServerView>()
            val validIds = mutableSetOf<String>()
            for (item in incoming) {
                val id = if (!item.id.isNullOrEmpty()) item.id else newId(if (item.kind == "device") "dev" else "mcp")
                validIds += id
                val prev = existingExt[id]
                var hasTok = prev?.hasToken ?: false
                var tokMask = prev?.tokenMask ?: ""
                val rawTok = item.bearerToken?.trim().orEmpty()
                if (rawTok.isNotEmpty()) {
                    vault.saveSecret("ext", id, rawTok)
                    hasTok = true
                    tokMask = vault.mask(rawTok)
                }
                next += ExternalServerView(
                    id = id,
                    kind = item.kind,
                    name = item.name,
                    description = item.description,
                    url = item.url.trim(),
                    tokenMask = tokMask,
                    hasToken = hasTok,
                    costTier = item.costTier ?: "low",
                    needsApproval = item.needsApproval ?: false,
                    enabled = item.enabled ?: true,
                    tools = prev?.tools ?: emptyList(),
                    lastProbedAt = prev?.lastProbedAt,
                    lastError = prev?.lastError
                )
            }
            existingExt.keys.filter { it !in validIds }.forEach { vault.deleteSecret("ext", it) }
            externalServers = next
            syncExternalConnectorsToResources()
        }

        patch.budgetPreset?.let { budgetPreset = it }
        patch.approval?.let { approvalPolicy = it }
        patch.maxSteps?.let { maxSteps = it.coerceIn(4, 40) }
        scheduleSave()
        onStateChanged?.invoke()
    }

    private fun syncExternalConnectorsToResources() {
        val validIds = externalServers.map { it.id }.toSet()
        resourcesById.keys.filter { it.startsWith("mcp-") && it !in validIds }.forEach { resourcesById.remove(it) }
        val now = nowMs()
        for (srv in externalServers) {
            val prev = resourcesById[srv.id]
            resourcesById[srv.id] = TelosResource(
                id = srv.id,
                kind = srv.kind,
                categoryLabel = if (srv.kind == "device") "远程电脑设备的资源" else "连接器",
                icon = if (srv.kind == "device") "desktop" else "plug",
                fields = mapOf("URL" to srv.url),
                name = srv.name,
                description = srv.description,
                hasSecret = srv.hasToken,
                secretMask = if (srv.hasToken) srv.tokenMask else null,
                tags = listOf(if (srv.kind == "device") "远程设备" else "MCP"),
                costTier = srv.costTier,
                needsApproval = srv.needsApproval,
                online = srv.enabled && srv.lastError == null,
                createdAt = prev?.createdAt ?: now,
                updatedAt = now
            )
        }
    }

    fun createSession(title: String): TelosSession {
        val now = nowMs()
        val s = TelosSession(id = newId("ses"), title = title, createdAt = now, updatedAt = now)
        sessions.add(0, s)
        activeSessionId = s.id
        dirtySessionIds += s.id
        scheduleSave()
        onStateChanged?.invoke()
        return s
    }

    fun deleteSession(id: String) {
        sessions.removeAll { it.id == id }
        dirtySessionIds.remove(id)
        messagesById.entries.removeAll { it.value.sessionId == id }
        toolsById.entries.removeAll { it.value.sessionId == id }
        tasksById.entries.removeAll { it.value.sessionId == id }
        runsById.entries.removeAll { it.value.sessionId == id }
        approvalsById.entries.removeAll { it.value.sessionId == id }
        if (sessions.isEmpty()) ensureMainSession()
        else if (activeSessionId == id) activeSessionId = sessions.minByOrNull { it.createdAt }?.id ?: sessions.firstOrNull()?.id
        scheduleSave()
        onStateChanged?.invoke()
    }

    fun createTask(sessionId: String, title: String, objective: String, parentId: String? = null): TelosTask {
        val now = nowMs()
        val t = TelosTask(
            id = newId("tsk"),
            sessionId = sessionId,
            parentId = parentId,
            title = title,
            objective = objective,
            phase = "pending",
            createdAt = now,
            updatedAt = now,
            revision = 1
        )
        tasksById[t.id] = t
        dirtyTaskIds += t.id
        scheduleSave()
        onStateChanged?.invoke()
        return t
    }

    fun patchTask(id: String, title: String? = null, objective: String? = null, phase: String? = null): TelosTask? {
        val cur = tasksById[id] ?: return null
        val updated = cur.copy(
            title = if (!title.isNullOrEmpty()) title else cur.title,
            objective = if (!objective.isNullOrEmpty()) objective else cur.objective,
            phase = if (!phase.isNullOrEmpty()) phase else cur.phase,
            updatedAt = nowMs(),
            revision = cur.revision + 1
        )
        tasksById[id] = updated
        dirtyTaskIds += id
        scheduleSave()
        onStateChanged?.invoke()
        return updated
    }

    fun deleteTask(id: String) {
        tasksById.values.filter { it.parentId == id }.map { it.id }.forEach {
            tasksById.remove(it); dirtyTaskIds.remove(it)
        }
        tasksById.remove(id)
        dirtyTaskIds.remove(id)
        scheduleSave()
        onStateChanged?.invoke()
    }

    fun toggleSchedule(id: String, enabled: Boolean) {
        val cur = schedulesById[id] ?: return
        schedulesById[id] = cur.copy(enabled = enabled, updatedAt = nowMs())
        scheduleSave()
        onStateChanged?.invoke()
    }

    fun deleteSchedule(id: String) {
        schedulesById.remove(id)
        scheduleSave()
        onStateChanged?.invoke()
    }

    fun createResource(
        kind: String,
        categoryLabel: String?,
        icon: String?,
        fields: Map<String, String>?,
        name: String,
        description: String,
        content: String?,
        envName: String?,
        secret: String?,
        tags: List<String>,
        needsApproval: Boolean
    ): TelosResource {
        val id = newId("res")
        val now = nowMs()
        val cleanKind = kind.trim().lowercase().replace(" ", "_").ifEmpty { "custom" }
        val cleanSec = secret?.trim().orEmpty()
        var hasSec = false
        var secMask: String? = null
        if (cleanSec.isNotEmpty()) {
            vault.saveSecret("res", id, cleanSec)
            hasSec = true
            secMask = vault.mask(cleanSec)
        }
        val res = TelosResource(
            id = id,
            kind = cleanKind,
            categoryLabel = categoryLabel?.trim()?.ifEmpty { null } ?: TelosResource.defaultCategoryLabel(cleanKind),
            icon = icon?.trim()?.ifEmpty { null },
            fields = fields?.ifEmpty { null },
            name = name.trim(),
            description = description.trim(),
            content = content?.trim()?.ifEmpty { null },
            envName = envName?.trim()?.uppercase()?.ifEmpty { null },
            hasSecret = if (hasSec) true else null,
            secretMask = secMask,
            tags = tags,
            costTier = "free",
            needsApproval = needsApproval,
            online = true,
            createdAt = now,
            updatedAt = now
        )
        resourcesById[id] = res
        dirtyResourceIds += id
        scheduleSave()
        onStateChanged?.invoke()
        return res
    }

    fun updateResource(id: String, payload: PatchResourcePayload): TelosResource? {
        val cur = resourcesById[id] ?: return null
        val nextKind = payload.kind?.trim()?.lowercase()?.replace(" ", "_")?.ifEmpty { null } ?: cur.kind
        val nextCat = payload.categoryLabel?.let { it.trim().ifEmpty { TelosResource.defaultCategoryLabel(nextKind) } } ?: cur.categoryLabel
        var hasSec = cur.hasSecret
        var secMask = cur.secretMask
        if (payload.secret != null) {
            val clean = payload.secret.trim()
            if (clean.isNotEmpty()) {
                vault.saveSecret("res", id, clean)
                hasSec = true
                secMask = vault.mask(clean)
            } else {
                vault.deleteSecret("res", id)
                hasSec = null
                secMask = null
            }
        }
        val updated = cur.copy(
            kind = nextKind,
            categoryLabel = nextCat,
            icon = payload.icon?.let { it.trim().ifEmpty { null } } ?: cur.icon,
            fields = payload.fields?.ifEmpty { null } ?: cur.fields,
            name = payload.name?.trim()?.ifEmpty { null } ?: cur.name,
            description = payload.description?.trim()?.ifEmpty { null } ?: cur.description,
            content = payload.content?.let { it.trim().ifEmpty { null } } ?: cur.content,
            envName = payload.envName?.let { it.trim().uppercase().ifEmpty { null } } ?: cur.envName,
            hasSecret = hasSec,
            secretMask = secMask,
            tags = payload.tags ?: cur.tags,
            online = payload.online ?: cur.online,
            needsApproval = payload.needsApproval ?: cur.needsApproval,
            updatedAt = nowMs()
        )
        resourcesById[id] = updated
        dirtyResourceIds += id
        scheduleSave()
        onStateChanged?.invoke()
        return updated
    }

    fun deleteResource(id: String) {
        vault.deleteSecret("res", id)
        if (id.startsWith("mcp-")) {
            vault.deleteSecret("ext", id)
            externalServers.removeAll { it.id == id }
        }
        resourcesById.remove(id)
        dirtyResourceIds.remove(id)
        scheduleSave()
        onStateChanged?.invoke()
    }

    fun markPersonaDirty(target: String) {
        dirtyPersonaTargets += target
        scheduleSave()
    }

    fun resolveApproval(id: String, approved: Boolean) {
        val app = approvalsById[id] ?: return
        approvalsById[id] = app.copy(status = if (approved) "approved" else "denied")
        approvalWaiters.remove(id)?.complete(approved)
        scheduleSave()
        onStateChanged?.invoke()
    }

    fun cancelRun(runId: String) {
        activeRunJobs.remove(runId)?.cancel()
        runsById[runId]?.let { runsById[runId] = it.copy(status = "cancelled", endedAt = nowMs()) }
        for ((aid, app) in approvalsById.toMap()) {
            if (app.runId == runId && app.status == "pending") {
                approvalsById[aid] = app.copy(status = "denied")
                approvalWaiters.remove(aid)?.complete(false)
            }
        }
        scheduleSave()
        onStateChanged?.invoke()
    }

    private suspend fun askUserApproval(
        sessionId: String,
        runId: String,
        callId: String,
        tool: String,
        title: String,
        detail: String,
        ui: GenerativeUIPayload? = null,
        alwaysAsk: Boolean = false
    ): Boolean {
        if (!alwaysAsk && approvalPolicy == "auto") return true
        val app = TelosApproval(
            id = newId("apr"),
            seq = nextSeq(),
            sessionId = sessionId,
            runId = runId,
            callId = callId,
            tool = tool,
            title = title,
            detail = detail,
            ui = ui,
            status = "pending",
            createdAt = nowMs()
        )
        val deferred = CompletableDeferred<Boolean>()
        approvalsById[app.id] = app
        approvalWaiters[app.id] = deferred
        onStateChanged?.invoke()
        return deferred.await()
    }

    private fun resolveEndpoint(): ModelEndpointView? {
        val enabledList = models.filter { it.enabled }
        if (enabledList.isEmpty()) return null
        when (budgetPreset) {
            BudgetPreset.SAVER -> enabledList.firstOrNull { it.tier == "fast" }?.let { return it }
            BudgetPreset.MAX -> enabledList.firstOrNull { it.tier == "strong" }?.let { return it }
            BudgetPreset.BALANCED -> Unit
        }
        defaultModelId?.let { defId -> enabledList.firstOrNull { it.id == defId }?.let { return it } }
        return enabledList.first()
    }

    private fun normalizeOpenAIBase(raw: String): String {
        var clean = raw.trim().trimEnd('/')
        if (clean.endsWith("/chat/completions")) clean = clean.removeSuffix("/chat/completions")
        return clean
    }

    private fun normalizeAnthropicUrl(raw: String): String {
        val clean = raw.trim().trimEnd('/')
        return when {
            clean.endsWith("/v1/messages") -> clean
            clean.endsWith("/v1") -> "$clean/messages"
            else -> "$clean/v1/messages"
        }
    }

    suspend fun discoverModels(
        protocolType: String,
        baseUrl: String,
        apiKey: String?,
        endpointId: String?
    ): ModelDiscoverResult = withContext(Dispatchers.IO) {
        val start = System.currentTimeMillis()
        val key = apiKey?.takeIf { it.isNotBlank() } ?: endpointId?.let { vault.loadSecret("model", it) }.orEmpty()
        val urlStr = if (protocolType == "anthropic") {
            val clean = baseUrl.trim().trimEnd('/')
            if (clean.endsWith("/v1")) "$clean/models" else "$clean/v1/models"
        } else {
            "${normalizeOpenAIBase(baseUrl)}/models"
        }
        runCatching {
            val rb = Request.Builder().url(urlStr).get()
            if (key.isNotEmpty()) {
                if (protocolType == "anthropic") {
                    rb.header("x-api-key", key).header("anthropic-version", "2023-06-01")
                } else {
                    rb.header("Authorization", "Bearer $key")
                }
            }
            llmHttp.newCall(rb.build()).execute().use { resp ->
                val ms = (System.currentTimeMillis() - start).toDouble()
                if (!resp.isSuccessful) {
                    return@use ModelDiscoverResult(false, ms, error = "HTTP ${resp.code}")
                }
                val root = TelosJson.parseToJsonElement(resp.body?.string().orEmpty()) as? JsonObject
                val arr = (root?.get("data") as? JsonArray) ?: (root?.get("models") as? JsonArray) ?: JsonArray(emptyList())
                val opts = arr.mapNotNull { el ->
                    val obj = el as? JsonObject ?: return@mapNotNull null
                    val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: obj["name"]?.jsonPrimitive?.contentOrNull
                    if (id.isNullOrEmpty()) null else DiscoveredModelOption(id = id, label = id)
                }
                ModelDiscoverResult(
                    ok = opts.isNotEmpty(),
                    latencyMs = ms,
                    models = opts,
                    gatewayCount = opts.size,
                    error = if (opts.isEmpty()) "接口未返回模型列表，可手动输入模型 ID" else null
                )
            }
        }.getOrElse {
            ModelDiscoverResult(false, (System.currentTimeMillis() - start).toDouble(), error = it.localizedMessage ?: "请求失败")
        }
    }

    suspend fun testModel(
        protocolType: String,
        baseUrl: String,
        apiKey: String?,
        endpointId: String?,
        model: String
    ): ModelTestResult = withContext(Dispatchers.IO) {
        val start = System.currentTimeMillis()
        val key = apiKey?.takeIf { it.isNotBlank() } ?: endpointId?.let { vault.loadSecret("model", it) }.orEmpty()
        runCatching {
            val (urlStr, bodyObj) = if (protocolType == "anthropic") {
                normalizeAnthropicUrl(baseUrl) to buildJsonObject {
                    put("model", model)
                    put("max_tokens", 24)
                    putJsonArray("messages") {
                        addJsonObject { put("role", "user"); put("content", "Reply with OK") }
                    }
                }
            } else {
                "${normalizeOpenAIBase(baseUrl)}/chat/completions" to buildJsonObject {
                    put("model", model)
                    put("max_tokens", 24)
                    putJsonArray("messages") {
                        addJsonObject { put("role", "user"); put("content", "Reply with OK") }
                    }
                }
            }
            val rb = Request.Builder()
                .url(urlStr)
                .post(bodyObj.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            if (key.isNotEmpty()) {
                if (protocolType == "anthropic") {
                    rb.header("x-api-key", key).header("anthropic-version", "2023-06-01")
                } else {
                    rb.header("Authorization", "Bearer $key")
                }
            }
            llmHttp.newCall(rb.build()).execute().use { resp ->
                val ms = (System.currentTimeMillis() - start).toDouble()
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    return@use ModelTestResult(false, ms, error = "HTTP ${resp.code} ${text.take(200)}")
                }
                val root = runCatching { TelosJson.parseToJsonElement(text) as? JsonObject }.getOrNull()
                val reply = if (protocolType == "anthropic") {
                    ((root?.get("content") as? JsonArray)?.firstOrNull() as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull ?: "OK"
                } else {
                    ((((root?.get("choices") as? JsonArray)?.firstOrNull() as? JsonObject)?.get("message") as? JsonObject)?.get("content")?.jsonPrimitive?.contentOrNull) ?: "OK"
                }
                ModelTestResult(true, ms, reply = reply.take(60))
            }
        }.getOrElse {
            ModelTestResult(false, (System.currentTimeMillis() - start).toDouble(), error = it.localizedMessage ?: "连接失败")
        }
    }

    private suspend fun sendMcpRpc(
        url: String,
        token: String,
        method: String,
        params: JsonObject,
        mcpSessionId: String? = null
    ): Pair<JsonObject, String?> = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", System.currentTimeMillis().toString())
            put("method", method)
            put("params", params)
        }
        val rb = Request.Builder()
            .url(url)
            .header("Accept", "application/json, text/event-stream")
            .post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        if (token.isNotEmpty()) rb.header("Authorization", "Bearer $token")
        if (!mcpSessionId.isNullOrEmpty()) rb.header("Mcp-Session-Id", mcpSessionId)
        llmHttp.newCall(rb.build()).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) error("HTTP ${resp.code}: ${raw.take(180)}")
            val nextSid = resp.header("Mcp-Session-Id") ?: mcpSessionId
            val jsonText = if (raw.trimStart().startsWith("{")) raw else {
                raw.lines().lastOrNull { it.trimStart().startsWith("data:") }?.substringAfter("data:")?.trim() ?: "{}"
            }
            val parsed = (TelosJson.parseToJsonElement(jsonText) as? JsonObject) ?: JsonObject(emptyMap())
            parsed to nextSid
        }
    }

    suspend fun probeExternalServer(
        serverId: String?,
        rawUrl: String,
        bearerToken: String?
    ): ExternalServerProbeResult {
        val start = System.currentTimeMillis()
        val cleanUrl = rawUrl.trim()
        val tok = bearerToken?.takeIf { it.isNotBlank() } ?: serverId?.let { vault.loadSecret("ext", it) }.orEmpty()
        return runCatching {
            val initParams = buildJsonObject {
                put("protocolVersion", "2024-11-05")
                putJsonObject("capabilities") {}
                putJsonObject("clientInfo") { put("name", "TelosAndroid"); put("version", "0.1.0") }
            }
            val (_, sid) = sendMcpRpc(cleanUrl, tok, "initialize", initParams)
            val (listResp, _) = sendMcpRpc(cleanUrl, tok, "tools/list", JsonObject(emptyMap()), sid)
            val resultObj = listResp["result"] as? JsonObject
            val arr = resultObj?.get("tools") as? JsonArray ?: JsonArray(emptyList())
            val tools = arr.mapNotNull { el ->
                val o = el as? JsonObject ?: return@mapNotNull null
                val n = o["name"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                val d = o["description"]?.jsonPrimitive?.contentOrNull ?: ""
                McpToolSummary(n, d)
            }
            serverId?.let { id ->
                val idx = externalServers.indexOfFirst { it.id == id }
                if (idx >= 0) {
                    externalServers[idx] = externalServers[idx].copy(
                        tools = tools,
                        lastProbedAt = nowMs(),
                        lastError = null
                    )
                    scheduleSave()
                    onStateChanged?.invoke()
                }
            }
            ExternalServerProbeResult(true, (System.currentTimeMillis() - start).toDouble(), tools)
        }.getOrElse {
            ExternalServerProbeResult(false, (System.currentTimeMillis() - start).toDouble(), error = it.localizedMessage ?: "探测失败")
        }
    }

    fun sendUserMessage(sessionId: String, text: String, drafts: List<PendingAttachmentDraft>): Boolean {
        val cleanText = text.trim()
        if (cleanText.isEmpty() && drafts.isEmpty()) return false
        val now = nowMs()
        val storedAttachments = drafts.mapNotNull { draft ->
            val attId = newId("att")
            val safeName = draft.name.replace("/", "_")
            val file = File(personaDisk.attachmentsDir, "${attId}_$safeName")
            runCatching { file.writeBytes(draft.bytes) }.getOrNull() ?: return@mapNotNull null
            TelosAttachment(
                id = attId,
                name = draft.name,
                mimeType = draft.mimeType,
                size = draft.bytes.size,
                kind = if (draft.mimeType.startsWith("image/")) "image" else "file",
                url = file.toURI().toString()
            )
        }
        val userMsg = TelosMessage(
            id = newId("msg"),
            seq = nextSeq(),
            sessionId = sessionId,
            role = "user",
            text = cleanText,
            attachments = storedAttachments.ifEmpty { null },
            createdAt = now
        )
        messagesById[userMsg.id] = userMsg
        dirtyMessageIds += userMsg.id
        dirtySessionIds += sessionId

        val sIdx = sessions.indexOfFirst { it.id == sessionId }
        if (sIdx >= 0) {
            val s = sessions[sIdx]
            val nextTitle = if (s.title == "新旁聊" && cleanText.isNotEmpty()) cleanText.take(22) else s.title
            sessions[sIdx] = s.copy(title = nextTitle, updatedAt = now)
        }

        val endpoint = resolveEndpoint()
        if (endpoint == null) {
            emitSetupGuidanceReply(sessionId)
            scheduleSave()
            onStateChanged?.invoke()
            return true
        }
        val apiKey = vault.loadSecret("model", endpoint.id).orEmpty()
        val runId = newId("run")
        runsById[runId] = TelosRun(
            id = runId,
            sessionId = sessionId,
            agent = "dispatcher",
            title = cleanText.lines().firstOrNull()?.take(36) ?: "对话处理",
            status = "running",
            modelId = endpoint.id,
            model = endpoint.model,
            startedAt = now,
            stepCount = 1
        )
        onStateChanged?.invoke()

        activeRunJobs[runId] = scope.launch {
            executeAgentLoop(sessionId, runId, endpoint, apiKey)
        }
        return true
    }

    private fun emitSetupGuidanceReply(sessionId: String) {
        val msg = TelosMessage(
            id = newId("msg"),
            seq = nextSeq(),
            sessionId = sessionId,
            role = "assistant",
            agent = "dispatcher",
            text = "当前处于「仅手机本机模式」，还没有可用的模型接口哦。\n\n你可以任选一种方式立刻开始：\n1. 打开底部 **设置 → 模型接口**，填入任意 OpenAI / Anthropic / 局域网模型网关与 API Key，即可在手机上免电脑独立运行；\n2. 或打开 **设置 → 主机与连接**，扫码连接电脑端 Telos，连上后会自动同步电脑端的模型网关、对话历史与记忆。",
            createdAt = nowMs()
        )
        messagesById[msg.id] = msg
    }

    private fun standaloneSystemPrompt(): String {
        val resSummary = if (resourcesById.isEmpty()) {
            "当前资源库为空（可在对话中调用 resource_create 询问用户并动态创建任意类型的资源）"
        } else {
            resourcesById.values.joinToString("、") { res ->
                val hostOnly = if (res.kind == "device") "(需连电脑)" else if (res.online) "" else "(停用)"
                "${res.id}[${res.kindLabel}:${res.kind}]「${res.name}」$hostOnly"
            }
        }
        return listOf(
            "你是运行在用户 Android 手机本机上的随身个人智能伙伴（当前处于「仅手机本机模式」，已完整保留与电脑端共享的聊天记录、个人记忆、事务与资源）。",
            "- 你直接拥有：长期记忆与人脉档案（memory_read / memory_write / memory_search）、开放式动态资源库（resource_list / resource_read / resource_create / resource_update / resource_delete）、长期事务管理（task_create / task_update / task_list）、聊天流原生 Generative UI 动态交互卡片（render_ui_card）、网页阅读抓取（web_fetch）以及云端连接器（mcp_list_tools / mcp_call）。",
            "- 实事求是：当前已与电脑断开连接，依赖电脑终端、桌面浏览器或远程电脑设备（device 资源）的操作此刻无法直接执行；若用户提到这些操作，自然提醒去「设置 → 主机与连接」点一下重连电脑即可恢复。",
            "- 动态资源与 Generative UI：识别到值得沉淀的 API Key、单元模型、远程设备、工作流 SOP 或任何新类型资源时，调用 resource_create 弹出确认卡片；需要展示结构化对比或快捷按钮时可调用 render_ui_card。",
            "- 语言自然亲切，隐去内部工具名黑话。",
            "- 当前统一资源：$resSummary",
            "",
            personaDisk.promptContextBlock()
        ).joinToString("\n")
    }

    private fun standaloneToolDeclarations(): List<JsonObject> = listOf(
        toolDef("memory_read", "读取个人灵魂、身份、主人画像、长期记忆或人脉档案", listOf("target"), mapOf("target" to "string")),
        toolDef("memory_write", "写入或追加个人记忆与人脉档案", listOf("target", "content"), mapOf("target" to "string", "content" to "string", "mode" to "string")),
        toolDef("memory_search", "按关键词检索手机本地个人记忆与人脉档案", listOf("query"), mapOf("query" to "string")),
        toolDef("resource_list", "查看手机统一资源库中的全部动态资源", emptyList(), mapOf("kind" to "string")),
        toolDef("resource_read", "读取某条资源的完整详情、动态字段或工作流正文", listOf("id"), mapOf("id" to "string")),
        buildJsonObject {
            put("name", "resource_create")
            put("description", "向用户询问并动态创建任意类型的统一资源（自动弹出确认卡并生成资源小卡片）")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    listOf("kind", "categoryLabel", "icon", "name", "description", "content", "envName", "secret").forEach { k ->
                        putJsonObject(k) { put("type", "string") }
                    }
                    putJsonObject("fields") { put("type", "object") }
                    putJsonObject("tags") { put("type", "array"); putJsonObject("items") { put("type", "string") } }
                }
                putJsonArray("required") { add("kind"); add("name"); add("description") }
            }
        },
        buildJsonObject {
            put("name", "resource_update")
            put("description", "修改已有动态资源的分类、名称、字段、正文、密钥或启停状态")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    listOf("id", "kind", "categoryLabel", "icon", "name", "description", "content", "envName", "secret").forEach { k ->
                        putJsonObject(k) { put("type", "string") }
                    }
                    putJsonObject("fields") { put("type", "object") }
                    putJsonObject("online") { put("type", "boolean") }
                }
                putJsonArray("required") { add("id") }
            }
        },
        toolDef("resource_delete", "删除一条指定资源", listOf("id"), mapOf("id" to "string")),
        toolDef("task_create", "登记需要跟进的长期事务，自动在聊天流生成原生事务卡片", listOf("title", "objective"), mapOf("title" to "string", "objective" to "string")),
        toolDef("task_update", "更新事务状态（pending/running/blocked/completed/cancelled）", listOf("id"), mapOf("id" to "string", "phase" to "string")),
        toolDef("task_list", "查看当前登记的事务列表", emptyList(), mapOf("phase" to "string")),
        toolDef("web_fetch", "直接通过手机抓取公开网页正文", listOf("url"), mapOf("url" to "string")),
        toolDef("mcp_list_tools", "查看已启用的云端连接器（MCP）上有哪些可调用工具", listOf("resourceId"), mapOf("resourceId" to "string")),
        buildJsonObject {
            put("name", "mcp_call")
            put("description", "直接从手机调用云端连接器（MCP）上的指定工具")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    putJsonObject("resourceId") { put("type", "string") }
                    putJsonObject("toolName") { put("type", "string") }
                    putJsonObject("arguments") { put("type", "object") }
                }
                putJsonArray("required") { add("resourceId"); add("toolName") }
            }
        },
        buildJsonObject {
            put("name", "render_ui_card")
            put("description", "在聊天流动态生成原生交互式毛玻璃小卡片（支持 metrics、items 与快捷回复 actions）")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    listOf("title", "subtitle", "badge", "icon", "accent", "body").forEach { k ->
                        putJsonObject(k) { put("type", "string") }
                    }
                    putJsonObject("metrics") { put("type", "array"); putJsonObject("items") { put("type", "object") } }
                    putJsonObject("items") { put("type", "array"); putJsonObject("items") { put("type", "object") } }
                    putJsonObject("actions") { put("type", "array"); putJsonObject("items") { put("type", "object") } }
                }
                putJsonArray("required") { add("title") }
            }
        }
    )

    private fun toolDef(name: String, desc: String, req: List<String>, props: Map<String, String>): JsonObject = buildJsonObject {
        put("name", name)
        put("description", desc)
        putJsonObject("parameters") {
            put("type", "object")
            putJsonObject("properties") {
                props.forEach { (k, t) -> putJsonObject(k) { put("type", t) } }
            }
            if (req.isNotEmpty()) putJsonArray("required") { req.forEach { add(it) } }
        }
    }

    private suspend fun executeAgentLoop(sessionId: String, runId: String, endpoint: ModelEndpointView, apiKey: String) {
        val history = messagesById.values
            .filter { it.sessionId == sessionId }
            .sortedBy { it.seq }
            .takeLast(24)

        val turns = mutableListOf<ConversationTurn>()
        for (m in history) {
            if (m.role == "user") {
                turns += ConversationTurn.User(m.text, m.attachments ?: emptyList())
            } else if (m.role == "assistant" && m.text.trim().isNotEmpty()) {
                turns += ConversationTurn.Assistant(m.text, emptyList())
            }
        }

        val limit = maxSteps.coerceIn(4, 30)
        var step = 0
        try {
            while (step < limit) {
                currentCoroutineContext().ensureActive()
                step += 1
                runsById[runId]?.let { runsById[runId] = it.copy(stepCount = step) }
                onStateChanged?.invoke()

                var currentMsgId: String? = null
                val acc = StringBuilder()

                val onDelta: (String) -> Unit = { delta ->
                    if (delta.isNotEmpty()) {
                        acc.append(delta)
                        val mid = currentMsgId
                        if (mid != null && messagesById[mid] != null) {
                            messagesById[mid] = messagesById[mid]!!.copy(text = acc.toString())
                        } else {
                            val newMid = newId("msg")
                            currentMsgId = newMid
                            messagesById[newMid] = TelosMessage(
                                id = newMid,
                                seq = nextSeq(),
                                sessionId = sessionId,
                                runId = runId,
                                role = "assistant",
                                agent = "dispatcher",
                                text = acc.toString(),
                                createdAt = nowMs()
                            )
                            dirtyMessageIds += newMid
                            dirtySessionIds += sessionId
                        }
                        onStateChanged?.invoke()
                    }
                }

                val calls = if (endpoint.protocolType == "anthropic") {
                    streamAnthropic(endpoint, apiKey, turns, onDelta)
                } else {
                    streamOpenAI(endpoint, apiKey, turns, onDelta)
                }

                if (calls.isEmpty()) break
                turns += ConversationTurn.Assistant(acc.toString(), calls)
                for (call in calls) {
                    currentCoroutineContext().ensureActive()
                    val out = runStandaloneTool(call, sessionId, runId)
                    turns += ConversationTurn.Tool(call.id, call.name, out)
                }
            }
            runsById[runId]?.let { runsById[runId] = it.copy(status = "completed", endedAt = nowMs()) }
            onCelebrate?.invoke()
        } catch (_: CancellationException) {
            runsById[runId]?.let { runsById[runId] = it.copy(status = "cancelled", endedAt = nowMs()) }
        } catch (e: Exception) {
            val now = nowMs()
            runsById[runId]?.let { runsById[runId] = it.copy(status = "failed", error = e.localizedMessage, endedAt = now) }
            val errMsg = TelosMessage(
                id = newId("msg"),
                seq = nextSeq(),
                sessionId = sessionId,
                runId = runId,
                role = "assistant",
                agent = "dispatcher",
                text = "模型请求遇到问题：${e.localizedMessage ?: "网络异常"}",
                createdAt = now
            )
            messagesById[errMsg.id] = errMsg
            dirtyMessageIds += errMsg.id
        } finally {
            activeRunJobs.remove(runId)
            scheduleSave()
            onStateChanged?.invoke()
        }
    }

    private suspend fun streamOpenAI(
        endpoint: ModelEndpointView,
        apiKey: String,
        turns: List<ConversationTurn>,
        onDelta: (String) -> Unit
    ): List<StandaloneToolCall> = withContext(Dispatchers.IO) {
        val url = "${normalizeOpenAIBase(endpoint.baseUrl)}/chat/completions"
        val messagesJson = buildJsonArray {
            addJsonObject { put("role", "system"); put("content", standaloneSystemPrompt()) }
            for (t in turns) {
                when (t) {
                    is ConversationTurn.User -> {
                        val imgs = t.attachments.filter { it.kind == "image" }
                        if (imgs.isEmpty()) {
                            addJsonObject { put("role", "user"); put("content", t.text) }
                        } else {
                            addJsonObject {
                                put("role", "user")
                                putJsonArray("content") {
                                    if (t.text.isNotEmpty()) addJsonObject { put("type", "text"); put("text", t.text) }
                                    imgs.forEach { img ->
                                        runCatching { File(URI(img.url)).readBytes() }.getOrNull()?.let { bytes ->
                                            val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                                            addJsonObject {
                                                put("type", "image_url")
                                                putJsonObject("image_url") { put("url", "data:${img.mimeType};base64,$b64") }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    is ConversationTurn.Assistant -> {
                        addJsonObject {
                            put("role", "assistant")
                            if (t.text.isNotEmpty()) put("content", t.text)
                            if (t.calls.isNotEmpty()) {
                                putJsonArray("tool_calls") {
                                    t.calls.forEach { c ->
                                        addJsonObject {
                                            put("id", c.id)
                                            put("type", "function")
                                            putJsonObject("function") {
                                                put("name", c.name)
                                                put("arguments", c.rawArgs.ifEmpty { "{}" })
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    is ConversationTurn.Tool -> {
                        addJsonObject { put("role", "tool"); put("tool_call_id", t.callId); put("content", t.content) }
                    }
                }
            }
        }
        val toolsJson = buildJsonArray {
            standaloneToolDeclarations().forEach { decl ->
                addJsonObject { put("type", "function"); put("function", decl) }
            }
        }
        val payload = buildJsonObject {
            put("model", endpoint.model)
            put("stream", true)
            put("messages", messagesJson)
            put("tools", toolsJson)
        }
        val rb = Request.Builder()
            .url(url)
            .post(payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        if (apiKey.isNotEmpty()) rb.header("Authorization", "Bearer $apiKey")

        val callsByIndex = linkedMapOf<Int, StandaloneToolCall>()
        llmHttp.newCall(rb.build()).execute().use { resp ->
            if (!resp.isSuccessful) {
                error("HTTP ${resp.code}: ${resp.body?.string()?.take(220).orEmpty()}")
            }
            val reader = resp.body?.charStream()?.buffered() ?: return@use
            var line = reader.readLine()
            while (line != null) {
                currentCoroutineContext().ensureActive()
                val trimmed = line.trim()
                if (trimmed.startsWith("data:")) {
                    val dataStr = trimmed.removePrefix("data:").trim()
                    if (dataStr == "[DONE]") break
                    val obj = runCatching { TelosJson.parseToJsonElement(dataStr) as? JsonObject }.getOrNull()
                    val delta = (((obj?.get("choices") as? JsonArray)?.firstOrNull() as? JsonObject)?.get("delta") as? JsonObject)
                    delta?.get("content")?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotEmpty() }?.let { chunk ->
                        withContext(Dispatchers.Main) { onDelta(chunk) }
                    }
                    (delta?.get("tool_calls") as? JsonArray)?.forEach { tcEl ->
                        val tc = tcEl as? JsonObject ?: return@forEach
                        val idx = tc["index"]?.jsonPrimitive?.intOrNull ?: 0
                        val cur = callsByIndex.getOrPut(idx) { StandaloneToolCall(newId("call"), "", "") }
                        tc["id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotEmpty() }?.let { cur.id = it }
                        val fn = tc["function"] as? JsonObject
                        fn?.get("name")?.jsonPrimitive?.contentOrNull?.let { cur.name += it }
                        fn?.get("arguments")?.jsonPrimitive?.contentOrNull?.let { cur.rawArgs += it }
                    }
                }
                line = reader.readLine()
            }
        }
        callsByIndex.keys.sorted().mapNotNull { callsByIndex[it]?.takeIf { c -> c.name.isNotEmpty() } }
    }

    private suspend fun streamAnthropic(
        endpoint: ModelEndpointView,
        apiKey: String,
        turns: List<ConversationTurn>,
        onDelta: (String) -> Unit
    ): List<StandaloneToolCall> = withContext(Dispatchers.IO) {
        val url = normalizeAnthropicUrl(endpoint.baseUrl)
        val messagesJson = buildJsonArray {
            for (t in turns) {
                when (t) {
                    is ConversationTurn.User -> {
                        val imgs = t.attachments.filter { it.kind == "image" }
                        if (imgs.isEmpty()) {
                            addJsonObject { put("role", "user"); put("content", t.text) }
                        } else {
                            addJsonObject {
                                put("role", "user")
                                putJsonArray("content") {
                                    imgs.forEach { img ->
                                        runCatching { File(URI(img.url)).readBytes() }.getOrNull()?.let { bytes ->
                                            addJsonObject {
                                                put("type", "image")
                                                putJsonObject("source") {
                                                    put("type", "base64")
                                                    put("media_type", img.mimeType)
                                                    put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
                                                }
                                            }
                                        }
                                    }
                                    if (t.text.isNotEmpty()) addJsonObject { put("type", "text"); put("text", t.text) }
                                }
                            }
                        }
                    }
                    is ConversationTurn.Assistant -> {
                        addJsonObject {
                            put("role", "assistant")
                            putJsonArray("content") {
                                if (t.text.isNotEmpty()) addJsonObject { put("type", "text"); put("text", t.text) }
                                t.calls.forEach { c ->
                                    val inputObj = runCatching { TelosJson.parseToJsonElement(c.rawArgs) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())
                                    addJsonObject {
                                        put("type", "tool_use")
                                        put("id", c.id)
                                        put("name", c.name)
                                        put("input", inputObj)
                                    }
                                }
                            }
                        }
                    }
                    is ConversationTurn.Tool -> {
                        addJsonObject {
                            put("role", "user")
                            putJsonArray("content") {
                                addJsonObject { put("type", "tool_result"); put("tool_use_id", t.callId); put("content", t.content) }
                            }
                        }
                    }
                }
            }
        }
        val toolsJson = buildJsonArray {
            standaloneToolDeclarations().forEach { decl ->
                addJsonObject {
                    put("name", decl["name"]!!)
                    put("description", decl["description"]!!)
                    put("input_schema", decl["parameters"]!!)
                }
            }
        }
        val payload = buildJsonObject {
            put("model", endpoint.model)
            put("max_tokens", 4096)
            put("stream", true)
            put("system", standaloneSystemPrompt())
            put("messages", messagesJson)
            put("tools", toolsJson)
        }
        val req = Request.Builder()
            .url(url)
            .header("x-api-key", apiKey)
            .header("anthropic-version", "2023-06-01")
            .post(payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()

        val blocksByIndex = linkedMapOf<Int, StandaloneToolCall>()
        llmHttp.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP ${resp.code}: ${resp.body?.string()?.take(220).orEmpty()}")
            val reader = resp.body?.charStream()?.buffered() ?: return@use
            var line = reader.readLine()
            while (line != null) {
                currentCoroutineContext().ensureActive()
                val trimmed = line.trim()
                if (trimmed.startsWith("data:")) {
                    val dataStr = trimmed.removePrefix("data:").trim()
                    val obj = runCatching { TelosJson.parseToJsonElement(dataStr) as? JsonObject }.getOrNull()
                    when (obj?.get("type")?.jsonPrimitive?.contentOrNull) {
                        "content_block_start" -> {
                            val idx = obj["index"]?.jsonPrimitive?.intOrNull ?: 0
                            val cb = obj["content_block"] as? JsonObject
                            if (cb?.get("type")?.jsonPrimitive?.contentOrNull == "tool_use") {
                                blocksByIndex[idx] = StandaloneToolCall(
                                    id = cb["id"]?.jsonPrimitive?.contentOrNull ?: newId("call"),
                                    name = cb["name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                                    rawArgs = ""
                                )
                            }
                        }
                        "content_block_delta" -> {
                            val idx = obj["index"]?.jsonPrimitive?.intOrNull ?: 0
                            val delta = obj["delta"] as? JsonObject
                            when (delta?.get("type")?.jsonPrimitive?.contentOrNull) {
                                "text_delta" -> delta["text"]?.jsonPrimitive?.contentOrNull?.let { chunk ->
                                    withContext(Dispatchers.Main) { onDelta(chunk) }
                                }
                                "input_json_delta" -> delta["partial_json"]?.jsonPrimitive?.contentOrNull?.let { part ->
                                    blocksByIndex[idx]?.let { it.rawArgs += part }
                                }
                            }
                        }
                    }
                }
                line = reader.readLine()
            }
        }
        blocksByIndex.keys.sorted().mapNotNull { blocksByIndex[it]?.takeIf { c -> c.name.isNotEmpty() } }
    }

    private suspend fun runStandaloneTool(call: StandaloneToolCall, sessionId: String, runId: String): String {
        val rawObj = runCatching { TelosJson.parseToJsonElement(call.rawArgs) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())
        val sanitized = JsonObject(rawObj.mapValues { (k, v) -> if (k == "secret") JsonPrimitive("••••") else v })
        val started = nowMs()
        var rec = ToolCallRecord(
            callId = call.id,
            seq = nextSeq(),
            sessionId = sessionId,
            runId = runId,
            name = call.name,
            args = sanitized,
            status = "running",
            startedAt = started
        )
        toolsById[call.id] = rec
        dirtyToolIds += call.id
        onStateChanged?.invoke()

        var outText = ""
        var errText: String? = null
        var status = "ok"
        var uiPayload: GenerativeUIPayload? = null

        try {
            val res = dispatchToolBody(call.name, rawObj, call.id, sessionId, runId)
            outText = res.first
            status = res.second
            uiPayload = res.third
        } catch (e: Exception) {
            status = "error"
            errText = e.localizedMessage ?: "执行失败"
            outText = "错误：$errText"
        }

        val ended = nowMs()
        rec = rec.copy(
            status = status,
            result = outText.take(4000),
            error = errText,
            ui = uiPayload,
            endedAt = ended,
            durationMs = ended - started
        )
        toolsById[call.id] = rec
        scheduleSave()
        onStateChanged?.invoke()
        return outText
    }

    private suspend fun dispatchToolBody(
        name: String,
        args: JsonObject,
        callId: String,
        sessionId: String,
        runId: String
    ): Triple<String, String, GenerativeUIPayload?> {
        fun str(k: String) = args[k]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        fun strMap(k: String): Map<String, String>? {
            val obj = args[k] as? JsonObject ?: return null
            return obj.mapValues { it.value.jsonPrimitive.contentOrNull.orEmpty() }.filterValues { it.isNotEmpty() }.ifEmpty { null }
        }
        fun strList(k: String): List<String> = (args[k] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull } ?: emptyList()

        return when (name) {
            "memory_read" -> Triple(personaDisk.readTarget(str("target")), "ok", null)
            "memory_write" -> {
                val target = str("target")
                val mode = str("mode").ifEmpty { "replace" }
                val res = personaDisk.writeTarget(target, str("content"), mode) ?: return Triple("不支持的记忆路径", "error", null)
                dirtyPersonaTargets += res.first
                Triple("已保存至 ${res.first}（${res.second} 字节）", "ok", null)
            }
            "memory_search" -> {
                val hits = personaDisk.searchAll(str("query"))
                val txt = if (hits.isEmpty()) "未找到匹配的记忆片段" else hits.joinToString("\n") { "- ${it.first}: ${it.second}" }
                Triple(txt, "ok", null)
            }
            "resource_list" -> {
                val filterKind = str("kind")
                val items = resourcesById.values.filter { filterKind.isEmpty() || it.kind == filterKind }
                val txt = if (items.isEmpty()) "当前资源库为空。" else items.joinToString("\n") { "- ${it.id} [${it.kindLabel}] ${it.name}: ${it.description}" }
                Triple(txt, "ok", null)
            }
            "resource_read" -> {
                val r = resourcesById[str("id")] ?: return Triple("未找到该资源", "error", null)
                val info = buildString {
                    appendLine("名称：${r.name}（${r.kindLabel} / ${r.kind}）")
                    appendLine("说明：${r.description}")
                    r.fields?.forEach { (k, v) -> appendLine("- $k: $v") }
                    r.envName?.let { appendLine("环境变量：\$$it") }
                    if (r.hasSecret == true) appendLine("凭据：${r.secretMask ?: "已加密"}")
                    r.content?.let { appendLine("\n$it") }
                }
                Triple(info.trim(), "ok", null)
            }
            "resource_create" -> {
                val kind = str("kind").ifEmpty { "custom" }
                val catLabel = str("categoryLabel").ifEmpty { TelosResource.defaultCategoryLabel(kind) }
                val resName = str("name")
                val desc = str("description")
                val fields = strMap("fields")
                val env = str("envName").ifEmpty { null }
                val sec = str("secret").ifEmpty { null }
                val content = str("content").ifEmpty { null }
                val icon = str("icon").ifEmpty { null }
                val proposalSnap = GenerativeUIResourceSnapshot(
                    kind = kind,
                    categoryLabel = catLabel,
                    icon = icon,
                    name = resName,
                    description = desc,
                    fields = fields,
                    envName = env,
                    hasSecret = sec != null,
                    secretMask = sec?.let { vault.mask(it) },
                    contentPreview = content?.take(200),
                    online = true
                )
                val proposalUI = GenerativeUIPayload(kind = "resource_card", action = "proposal", resource = proposalSnap)
                val approved = askUserApproval(
                    sessionId = sessionId,
                    runId = runId,
                    callId = callId,
                    tool = "resource_create",
                    title = "创建资源：$resName",
                    detail = desc,
                    ui = proposalUI,
                    alwaysAsk = true
                )
                if (!approved) return Triple("用户选择暂不创建资源「$resName」", "denied", null)
                val created = createResource(
                    kind = kind,
                    categoryLabel = catLabel,
                    icon = icon,
                    fields = fields,
                    name = resName,
                    description = desc,
                    content = content,
                    envName = env,
                    secret = sec,
                    tags = strList("tags"),
                    needsApproval = false
                )
                val liveSnap = proposalSnap.copy(id = created.id, secretMask = created.secretMask)
                Triple("已创建资源「${created.name}」（ID: ${created.id}）", "ok", GenerativeUIPayload(kind = "resource_card", action = "created", resource = liveSnap))
            }
            "resource_update" -> {
                val id = str("id")
                val updated = updateResource(
                    id = id,
                    payload = PatchResourcePayload(
                        kind = str("kind").ifEmpty { null },
                        categoryLabel = str("categoryLabel").ifEmpty { null },
                        icon = str("icon").ifEmpty { null },
                        fields = strMap("fields"),
                        name = str("name").ifEmpty { null },
                        description = str("description").ifEmpty { null },
                        content = args["content"]?.jsonPrimitive?.contentOrNull,
                        envName = args["envName"]?.jsonPrimitive?.contentOrNull,
                        secret = args["secret"]?.jsonPrimitive?.contentOrNull,
                        online = args["online"]?.jsonPrimitive?.booleanOrNull
                    )
                ) ?: return Triple("未找到资源 $id", "error", null)
                val snap = GenerativeUIResourceSnapshot(
                    id = updated.id,
                    kind = updated.kind,
                    categoryLabel = updated.kindLabel,
                    icon = updated.icon,
                    name = updated.name,
                    description = updated.description,
                    fields = updated.fields,
                    envName = updated.envName,
                    hasSecret = updated.hasSecret,
                    secretMask = updated.secretMask,
                    online = updated.online
                )
                Triple("已更新资源「${updated.name}」", "ok", GenerativeUIPayload(kind = "resource_card", action = "updated", resource = snap))
            }
            "resource_delete" -> {
                val id = str("id")
                deleteResource(id)
                Triple("已删除资源 $id", "ok", null)
            }
            "task_create" -> {
                val t = createTask(sessionId, str("title"), str("objective"))
                val ui = GenerativeUIPayload(
                    kind = "task_card",
                    action = "created",
                    tasks = listOf(GenerativeUITaskSnapshot(t.id, t.title, t.objective, t.phase))
                )
                Triple("已登记事务「${t.title}」（ID: ${t.id}）", "ok", ui)
            }
            "task_update" -> {
                val t = patchTask(str("id"), phase = str("phase").ifEmpty { null }) ?: return Triple("未找到该事务", "error", null)
                val ui = GenerativeUIPayload(
                    kind = "task_card",
                    action = "updated",
                    tasks = listOf(GenerativeUITaskSnapshot(t.id, t.title, t.objective, t.phase))
                )
                Triple("已更新事务「${t.title}」状态为 ${t.phaseLabel}", "ok", ui)
            }
            "task_list" -> {
                val phase = str("phase")
                val list = tasksById.values.filter { phase.isEmpty() || it.phase == phase }
                val txt = if (list.isEmpty()) "暂无事务" else list.joinToString("\n") { "- ${it.id} [${it.phaseLabel}] ${it.title}: ${it.objective}" }
                Triple(txt, "ok", null)
            }
            "web_fetch" -> {
                val url = str("url")
                val text = withContext(Dispatchers.IO) {
                    val req = Request.Builder().url(url).header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT).get().build()
                    llmHttp.newCall(req).execute().use { resp ->
                        val html = resp.body?.string().orEmpty()
                        html.replace(Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), " ")
                            .replace(Regex("<style[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), " ")
                            .replace(Regex("<[^>]+>"), " ")
                            .replace(Regex("\\s+"), " ")
                            .trim()
                            .take(6000)
                    }
                }
                Triple(text.ifEmpty { "网页返回为空" }, "ok", null)
            }
            "mcp_list_tools" -> {
                val rid = str("resourceId")
                val srv = externalServers.firstOrNull { it.id == rid } ?: return Triple("未找到连接器 $rid", "error", null)
                val probed = probeExternalServer(srv.id, srv.url, null)
                if (!probed.ok) return Triple("探测失败：${probed.error}", "error", null)
                Triple(probed.tools.joinToString("\n") { "- ${it.name}: ${it.description}" }.ifEmpty { "该连接器暂无工具" }, "ok", null)
            }
            "mcp_call" -> {
                val rid = str("resourceId")
                val toolName = str("toolName")
                val srv = externalServers.firstOrNull { it.id == rid } ?: return Triple("未找到连接器 $rid", "error", null)
                if (srv.needsApproval) {
                    val ok = askUserApproval(sessionId, runId, callId, "mcp_call", "调用连接器 ${srv.name}", "工具：$toolName")
                    if (!ok) return Triple("用户拒绝调用 $toolName", "denied", null)
                }
                val tok = vault.loadSecret("ext", srv.id).orEmpty()
                val initParams = buildJsonObject {
                    put("protocolVersion", "2024-11-05")
                    putJsonObject("capabilities") {}
                    putJsonObject("clientInfo") { put("name", "TelosAndroid"); put("version", "0.1.0") }
                }
                val (_, sid) = sendMcpRpc(srv.url, tok, "initialize", initParams)
                val callParams = buildJsonObject {
                    put("name", toolName)
                    put("arguments", (args["arguments"] as? JsonObject) ?: JsonObject(emptyMap()))
                }
                val (respObj, _) = sendMcpRpc(srv.url, tok, "tools/call", callParams, sid)
                Triple(respObj.toString().take(5000), "ok", null)
            }
            "render_ui_card" -> {
                val metrics = (args["metrics"] as? JsonArray)?.mapNotNull { el ->
                    val o = el as? JsonObject ?: return@mapNotNull null
                    GenerativeUIMetric(
                        label = o["label"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        value = o["value"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        trend = o["trend"]?.jsonPrimitive?.contentOrNull
                    )
                }
                val items = (args["items"] as? JsonArray)?.mapNotNull { el ->
                    val o = el as? JsonObject ?: return@mapNotNull null
                    GenerativeUIItem(
                        label = o["label"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        value = o["value"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        hint = o["hint"]?.jsonPrimitive?.contentOrNull
                    )
                }
                val actions = (args["actions"] as? JsonArray)?.mapNotNull { el ->
                    val o = el as? JsonObject ?: return@mapNotNull null
                    GenerativeUIAction(
                        label = o["label"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        prompt = o["prompt"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        style = o["style"]?.jsonPrimitive?.contentOrNull
                    )
                }
                val payload = GenerativeUIPayload(
                    kind = "custom_card",
                    title = str("title"),
                    subtitle = str("subtitle").ifEmpty { null },
                    badge = str("badge").ifEmpty { null },
                    icon = str("icon").ifEmpty { null },
                    accent = str("accent").ifEmpty { null },
                    body = str("body").ifEmpty { null },
                    metrics = metrics?.ifEmpty { null },
                    items = items?.ifEmpty { null },
                    actions = actions?.ifEmpty { null }
                )
                Triple("已渲染交互卡片「${payload.title}」", "ok", payload)
            }
            else -> Triple("手机本机模式暂不支持工具：$name", "error", null)
        }
    }
}
