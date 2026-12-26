package ai.telos.mobile.core

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.net.URLEncoder
import kotlin.math.min
import kotlin.math.pow

class TelosStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("telos_mobile_prefs", Context.MODE_PRIVATE)
    val vault = TelosVault(context)
    val diskCache = TelosDiskCache(context)
    val personaDisk = StandalonePersonaDisk(context)
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val standalone = LocalStandaloneEngine(vault, personaDisk, diskCache, scope)
    private val watchdog = NetworkWatchdog(context)

    companion object {
        private const val K_ORIGIN = "telos_active_origin"
        private const val K_ROUTES = "telos_saved_routes"
        private const val K_NODE_ID = "telos_node_id"
        private const val K_ASSISTANT_NAME = "telos_assistant_name"
        private const val K_AVATAR_TS = "telos_avatar_updated_at"
        private const val K_AUTO_CONNECT = "telos_auto_connect_host"
    }

    val spacesController by lazy { SpacesController(this) }
    val scheduleQueue by lazy { ScheduleQueueController(this) }
    var selectedTab by mutableStateOf(MainTab.CHAT)
    var isPaired by mutableStateOf(false)
    var isConnecting by mutableStateOf(false)
    var wsConnected by mutableStateOf(false)
    var authLocked by mutableStateOf(false)
    var authLockMessage by mutableStateOf<String?>(null)

    var activeOrigin by mutableStateOf("")
    var activeRoute by mutableStateOf<TelosRoute?>(null)
    var savedRoutes by mutableStateOf<List<TelosRoute>>(emptyList())
    var savedNodeId by mutableStateOf("")

    var meta by mutableStateOf<DaemonMeta?>(null)
    var assistantName by mutableStateOf("小海豚")
    var sessions by mutableStateOf<List<TelosSession>>(emptyList())
    var activeSessionId by mutableStateOf<String?>(null)
    var messagesById by mutableStateOf<Map<String, TelosMessage>>(emptyMap())
    var toolsById by mutableStateOf<Map<String, ToolCallRecord>>(emptyMap())
    var tasksById by mutableStateOf<Map<String, TelosTask>>(emptyMap())
    var resourcesById by mutableStateOf<Map<String, TelosResource>>(emptyMap())
    var runsById by mutableStateOf<Map<String, TelosRun>>(emptyMap())
    var approvalsById by mutableStateOf<Map<String, TelosApproval>>(emptyMap())
    var schedulesById by mutableStateOf<Map<String, TelosSchedule>>(emptyMap())

    var settings by mutableStateOf<SettingsState?>(null)
    var persona by mutableStateOf<PersonaSnapshot?>(null)
    var connectedDevices by mutableStateOf<List<ConnectedClientView>>(emptyList())
    var liveBrowser by mutableStateOf<LiveBrowserState?>(null)
    var showLiveBrowserSheet by mutableStateOf(false)
    var showSessionDrawer by mutableStateOf(false)
    var showAssistantProfileSheet by mutableStateOf(false)
    var assistantProfileInitialTab by mutableStateOf("activities")
    var customAvatarBitmap by mutableStateOf<Bitmap?>(null)
    var companionCelebrating by mutableStateOf(false)
    var inspectingResourceFromChat by mutableStateOf<TelosResource?>(null)
    var draftInjectionText by mutableStateOf<String?>(null)
    var toast by mutableStateOf<ToastBanner?>(null)

    private var webSocket: WebSocket? = null
    private var wsGeneration = 0
    private var latestEventSeq = 0
    private var isShuttingDownWS = false
    private var retryAttempt = 0
    private var reconnectJob: Job? = null
    private var toastJob: Job? = null
    private var celebrateJob: Job? = null
    private var cacheSaveJob: Job? = null

    private val customAvatarFile: File
        get() = File(File(context.filesDir, "TelosNativeCache").apply { mkdirs() }, "assistant_avatar.jpg")

    init {
        loadPersistedConnectionPrefs()
        loadCachedCustomAvatar()

        standalone.onStateChanged = {
            if (!isPaired) syncFromStandalone()
        }
        standalone.onToast = { level, text -> showToast(level, text) }
        standalone.onCelebrate = { celebrateCompanion() }

        watchdog.onNetworkChanged = {
            scope.launch {
                if (isPaired) {
                    reprobeAndSwitchIfBetter(forceReconnect = !wsConnected)
                    scheduleQueue.flush(force = true)
                }
            }
        }
        watchdog.start()

        if (isPaired) {
            hydrateFromDiskCache()
            scope.launch { bootstrapConnection() }
        } else {
            syncFromStandalone()
        }
    }

    fun destroy() {
        watchdog.stop()
        stopWebSocket()
        scope.cancel()
    }

    fun syncFromStandalone() {
        val localName = personaDisk.getAssistantName()
        assistantName = localName
        meta = standalone.buildMeta(localName)
        settings = standalone.buildSettingsState()
        persona = personaDisk.snapshot(prefs.getLong(K_AVATAR_TS, 0L).takeIf { it > 0 }?.toDouble())
        sessions = standalone.sessions.toList()
        activeSessionId = standalone.activeSessionId ?: standalone.ensureMainSession().id
        messagesById = standalone.messagesById.toMap()
        toolsById = standalone.toolsById.toMap()
        tasksById = standalone.tasksById.toMap()
        resourcesById = standalone.resourcesById.toMap()
        runsById = standalone.runsById.toMap()
        approvalsById = standalone.approvalsById.toMap()
        scheduleQueue.onStandaloneBase(standalone.schedulesById.values.toList())
        TelosNotices.onStoreUpdated(this)
    }

    val api: TelosApiClient?
        get() = if (isPaired && activeOrigin.isNotEmpty()) TelosApiClient(activeOrigin, vault) else null

    val mainSession: TelosSession?
        get() = sessions.minByOrNull { it.createdAt }

    val sideSessions: List<TelosSession>
        get() {
            val mainId = mainSession?.id
            return sessions.filter { it.id != mainId }.sortedByDescending { it.updatedAt }
        }

    val activeSession: TelosSession?
        get() = activeSessionId?.let { id -> sessions.firstOrNull { it.id == id } } ?: mainSession ?: sessions.firstOrNull()

    val activeMessages: List<TelosMessage>
        get() {
            val sid = activeSession?.id ?: return emptyList()
            return messagesById.values.filter { it.sessionId == sid && it.intermediate != true }.sortedBy { it.seq }
        }

    val activeTools: List<ToolCallRecord>
        get() {
            val sid = activeSession?.id ?: return emptyList()
            return toolsById.values.filter { it.sessionId == sid }.sortedBy { it.seq }
        }

    fun toolsForRunId(runId: String?): List<ToolCallRecord> {
        if (runId.isNullOrEmpty()) return emptyList()
        return toolsById.values.filter { it.runId == runId }.sortedBy { it.seq }
    }

    fun toolsForAssistantMessage(msg: TelosMessage, sessionMessages: List<TelosMessage>): List<ToolCallRecord> {
        if (msg.role != "assistant" || msg.runId.isNullOrEmpty()) return emptyList()
        val lastForRun = sessionMessages.lastOrNull { it.role == "assistant" && it.runId == msg.runId }
        if (lastForRun?.id != msg.id) return emptyList()
        return foregroundTools(msg.runId)
    }

    private fun foregroundTools(runId: String): List<ToolCallRecord> {
        val run = runsById[runId]
        if (run != null && (run.agent != "dispatcher" || run.scheduleId != null)) return emptyList()
        val seen = mutableSetOf<String>()
        return toolsForRunId(runId).asReversed().filter { tool ->
            tool.name != "space_update_data" && (tool.ui?.space?.id?.let { seen.add(it) } ?: true)
        }.asReversed()
    }

    val activeSessionUnattachedTools: List<ToolCallRecord>
        get() {
            val run = activeRunningRun ?: return emptyList()
            if (activeMessages.any { it.role == "assistant" && it.runId == run.id }) return emptyList()
            return foregroundTools(run.id).filter { it.ui != null }
        }

    val activeRunningRun: TelosRun?
        get() {
            val sid = activeSession?.id ?: return null
            return runsById.values
                .filter { it.sessionId == sid && it.agent == "dispatcher" && it.scheduleId == null && it.status == "running" }
                .maxByOrNull { it.startedAt }
        }

    val pendingApprovals: List<TelosApproval>
        get() = approvalsById.values.filter { it.status == "pending" }.sortedBy { it.seq }

    val activeSessionPendingApprovals: List<TelosApproval>
        get() {
            val sid = activeSession?.id ?: return emptyList()
            return pendingApprovals.filter { it.sessionId == sid }
        }

    val orderedTasks: List<TelosTask>
        get() = tasksById.values.sortedWith(compareBy<TelosTask> { it.phaseRank }.thenByDescending { it.updatedAt })

    val orderedSchedules: List<TelosSchedule>
        get() = schedulesById.values.sortedWith(compareByDescending<TelosSchedule> { it.enabled }.thenByDescending { it.updatedAt })

    val orderedResources: List<TelosResource>
        get() = resourcesById.values.sortedWith(compareByDescending<TelosResource> { it.online }.thenBy { it.name })

    val goalsBadgeCount: Int
        get() = pendingApprovals.size + tasksById.values.count { it.phase == "running" || it.phase == "blocked" }

    val companionMood: CompanionMood
        get() {
            if (companionCelebrating) return CompanionMood.HAPPY
            val run = activeRunningRun
            if (run != null) {
                val hasAssistant = activeMessages.any { it.runId == run.id && it.role == "assistant" && it.text.isNotEmpty() }
                return if (hasAssistant) CompanionMood.TALKING else CompanionMood.THINKING
            }
            if (isPaired && !wsConnected) return CompanionMood.SLEEPING
            return CompanionMood.IDLE
        }

    fun celebrateCompanion() {
        companionCelebrating = true
        celebrateJob?.cancel()
        celebrateJob = scope.launch {
            delay(3200)
            companionCelebrating = false
        }
    }

    private fun loadPersistedConnectionPrefs() {
        prefs.getString(K_ASSISTANT_NAME, null)?.takeIf { it.isNotBlank() }?.let { assistantName = it }
        savedNodeId = prefs.getString(K_NODE_ID, "").orEmpty()
        prefs.getString(K_ROUTES, null)?.let { raw ->
            runCatching { TelosJson.decodeFromString<List<TelosRoute>>(raw) }.getOrNull()?.let { savedRoutes = it }
        }
        val savedOrigin = prefs.getString(K_ORIGIN, "").orEmpty()
        val autoConnect = prefs.getBoolean(K_AUTO_CONNECT, savedOrigin.isNotEmpty())
        if (savedOrigin.isNotEmpty() && autoConnect) {
            activeOrigin = savedOrigin
            activeRoute = savedRoutes.firstOrNull { it.url == savedOrigin }
                ?: TelosUrlPolicy.parse(savedOrigin)?.let { u ->
                    val (k, p, l) = TelosUrlPolicy.classifyOrigin(u)
                    TelosRoute(k, l, savedOrigin, p)
                }
            isPaired = true
        }
    }

    private fun saveConnectionPrefs() {
        prefs.edit()
            .putString(K_ORIGIN, activeOrigin)
            .putString(K_NODE_ID, savedNodeId)
            .putBoolean(K_AUTO_CONNECT, isPaired)
            .putString(K_ROUTES, TelosJson.encodeToString(savedRoutes))
            .apply()
    }

    private fun hydrateFromDiskCache() {
        val snap = diskCache.load() ?: return
        activeSessionId = snap.activeSessionId
        applyWireState(snap.state, snap.meta, persistToDisk = false)
    }

    internal fun scheduleDiskCacheSave() {
        cacheSaveJob?.cancel()
        cacheSaveJob = scope.launch {
            delay(650)
            val wire = WireState(
                seq = 0,
                sessions = sessions,
                messages = messagesById.values.toList(),
                tools = toolsById.values.toList(),
                tasks = tasksById.values.toList(),
                resources = resourcesById.values.toList(),
                runs = runsById.values.toList(),
                approvals = approvalsById.values.toList(),
                schedules = schedulesById.values.toList()
            )
            diskCache.save(CachedSnapshot(wire, meta, activeSessionId, System.currentTimeMillis().toDouble()))
        }
    }

    suspend fun connectWithScanOrInput(rawInput: String): String? {
        var trimmed = rawInput.trim()
        if (trimmed.lowercase().startsWith("telos://")) {
            val inner = runCatching { Uri.parse(trimmed).getQueryParameter("url") }.getOrNull()
            if (!inner.isNullOrBlank()) trimmed = inner
        }
        val parsed = TelosUrlPolicy.parse(trimmed)
            ?: return "请输入有效的局域网地址（如 http://192.168.1.12:8787）或自托管 HTTPS 地址。"

        isConnecting = true
        try {
            val androidUri = Uri.parse(parsed.toString())
            val pairCode = androidUri.getQueryParameter("code")?.trim().orEmpty()
            val hintNodeId = androidUri.getQueryParameter("n").orEmpty()
            val encodedRoutes = androidUri.getQueryParameter("r").orEmpty()

            if (pairCode.isNotEmpty()) {
                val origins = TelosUrlPolicy.decodeBase64UrlOrigins(encodedRoutes).toMutableList()
                val primaryClean = TelosUrlPolicy.cleanOriginString(parsed)
                if (primaryClean !in origins) origins.add(0, primaryClean)

                val exchanged = TelosRouteResolver.exchangePairCode(pairCode, origins)
                    ?: return "配对二维码已过期或当前网络无法连上电脑端，请在电脑上刷新二维码重试。"

                exchanged.second.sessionCookieValue?.takeIf { it.isNotEmpty() }?.let { vault.saveSessionGrant(it) }
                val nid = exchanged.second.nodeId?.takeIf { it.isNotEmpty() } ?: hintNodeId
                if (nid.isNotEmpty()) savedNodeId = nid
                exchanged.second.routes?.takeIf { it.isNotEmpty() }?.let { savedRoutes = it }

                val best = TelosRouteResolver.selectBestRoute(savedRoutes, savedNodeId.ifEmpty { null })
                activateOrigin(best?.url ?: exchanged.first, best)
                authLocked = false
                authLockMessage = null
                syncSettingsAndAuxiliaryQuietly()
                showToast("info", "已成功配对并连接主电脑")
                return null
            }

            val clean = TelosUrlPolicy.cleanOriginString(parsed)
            val reachable = TelosRouteResolver.probeHealth(clean, null, 3500L)
            if (!reachable) return "无法连接到 $clean，请确认电脑端 Telos 正在运行且网络可达。"
            val (kind, prio, label) = TelosUrlPolicy.classifyOrigin(parsed)
            val route = TelosRoute(kind, label, clean, prio)
            savedRoutes = listOf(route) + savedRoutes.filter { it.url != clean }
            activateOrigin(clean, route)
            verifyAuthAndSync()
            return null
        } finally {
            isConnecting = false
        }
    }

    suspend fun bootstrapConnection() {
        reprobeAndSwitchIfBetter(forceReconnect = true)
        verifyAuthAndSync()
    }

    suspend fun onAppBecameActive() {
        if (!isPaired) return
        reprobeAndSwitchIfBetter(forceReconnect = !wsConnected)
        TelosNotices.onHostReady(this)
        val client = api
        if (client != null && !authLocked) {
            val before = wsGeneration
            val wire = runCatching { client.request<WireState>("/api/bootstrap", timeoutSec = 8) }.getOrNull()
            if (wire != null && before == wsGeneration && isPaired && wire.seq >= latestEventSeq) {
                applyWireState(wire, null, persistToDisk = true)
            }
        }
        scheduleQueue.onHostContextChanged()
        scheduleQueue.flush(force = true)
        TelosNotices.recompute(this)
        TelosNotices.route()
    }

    suspend fun reprobeAndSwitchIfBetter(forceReconnect: Boolean = false) {
        if (savedRoutes.isEmpty()) {
            if (forceReconnect && activeOrigin.isNotEmpty()) connectWebSocket()
            return
        }
        val winner = TelosRouteResolver.selectBestRoute(savedRoutes, savedNodeId.ifEmpty { null })
        if (winner == null) {
            if (forceReconnect && activeOrigin.isNotEmpty()) connectWebSocket()
            return
        }
        val changed = winner.url != activeOrigin
        activeRoute = winner
        if (changed) {
            activeOrigin = winner.url
            saveConnectionPrefs()
            connectWebSocket()
            showToast("info", "已切换至 ${winner.shortBadge}")
        } else if (forceReconnect) {
            connectWebSocket()
        }
        syncLatestRoutesQuietly()
        scheduleQueue.onHostContextChanged()
        if (isPaired) scheduleQueue.flush()
    }

    suspend fun switchManually(route: TelosRoute) {
        activateOrigin(route.url, route)
        verifyAuthAndSync()
        showToast("info", "已切换至 ${route.label}")
    }

    private fun activateOrigin(origin: String, route: TelosRoute?) {
        activeOrigin = origin
        activeRoute = route ?: TelosUrlPolicy.parse(origin)?.let { u ->
            val (k, p, l) = TelosUrlPolicy.classifyOrigin(u)
            TelosRoute(k, l, origin, p)
        }
        isPaired = true
        saveConnectionPrefs()
        scheduleQueue.onHostContextChanged()
        connectWebSocket()
    }

    fun disconnectHost() {
        val currentWire = WireState(
            seq = if (meta != null) 1 else 0,
            sessions = sessions,
            messages = messagesById.values.toList(),
            tools = toolsById.values.toList(),
            tasks = tasksById.values.toList(),
            resources = resourcesById.values.toList(),
            runs = runsById.values.toList(),
            approvals = approvalsById.values.toList(),
            schedules = schedulesById.values.toList()
        )
        standalone.absorbHostWireState(currentWire, activeSessionId, transitionToStandalone = true)
        persona?.let { personaDisk.absorbHostPersona(it, standalone.dirtyPersonaTargets) }
        standalone.saveNow()

        stopWebSocket()
        scheduleQueue.onDisconnected()
        isPaired = false
        wsConnected = false
        authLocked = false
        liveBrowser = null
        connectedDevices = emptyList()
        prefs.edit().putBoolean(K_AUTO_CONNECT, false).apply()
        syncFromStandalone()
        TelosNotices.unlink()
        showToast("info", "已切回手机本机模式（聊天记录、记忆与模型网关已完整保留）")
    }

    suspend fun verifyAuthAndSync() {
        val client = api ?: return
        runCatching {
            val status: AuthStatusBody = client.request("/api/auth/status", timeoutSec = 8)
            if (status.required && !status.authenticated) {
                authLocked = true
                authLockMessage = "当前电脑已启用访问口令，请输入口令或重新扫描电脑端二维码。"
                stopWebSocket()
                return
            }
            authLocked = false
            authLockMessage = null
            if (!wsConnected) connectWebSocket()
            syncSettingsAndAuxiliaryQuietly()
        }
    }

    suspend fun unlockWithPasscode(token: String): String? {
        val client = api ?: return "未配置服务器地址"
        return runCatching {
            client.requestVoid("/api/auth/login", "POST", TelosJson.encodeToString(mapOf("token" to token)))
            authLocked = false
            authLockMessage = null
            connectWebSocket()
            syncSettingsAndAuxiliaryQuietly()
            null
        }.getOrElse { it.localizedMessage ?: "口令验证失败" }
    }

    suspend fun syncLatestRoutesQuietly() {
        val client = api ?: return
        val beforeNode = savedNodeId
        val beforeOrigin = activeOrigin
        val synced = runCatching { client.request<RoutesSyncResponse>("/api/network/routes", timeoutSec = 5) }.getOrNull() ?: return
        synced.nodeId?.takeIf { it.isNotEmpty() }?.let { nid ->
            if (savedNodeId != nid) {
                savedNodeId = nid
                saveConnectionPrefs()
            }
        }
        synced.routes?.takeIf { it.isNotEmpty() }?.let { list ->
            val routes = list.toMutableList()
            savedRoutes.filter { it.isLoopback }.forEach { lb ->
                if (routes.none { it.url == lb.url }) {
                    routes.add(0, TelosRoute("lan", "本机回环 (localhost)", lb.url, 5))
                }
            }
            savedRoutes = routes
            routes.firstOrNull { it.url == activeOrigin }?.let { activeRoute = it }
            saveConnectionPrefs()
        }
        if (beforeNode != savedNodeId || beforeOrigin != activeOrigin) {
            scheduleQueue.onHostContextChanged()
        }
    }

    private val preferredHostLanIP: String?
        get() {
            val h = runCatching { URI(activeOrigin).host?.lowercase() }.getOrNull()
            if (!h.isNullOrEmpty() && h != "localhost" && h != "::1" && !h.startsWith("127.") &&
                (activeRoute?.kind == "lan" || activeRoute?.kind == "tailscale")
            ) return h
            for (r in savedRoutes) {
                if ((r.kind == "lan" || r.kind == "tailscale") && !r.isLoopback) {
                    val rh = runCatching { URI(r.url).host }.getOrNull()
                    if (!rh.isNullOrEmpty()) return rh
                }
            }
            return null
        }

    suspend fun syncPortableCredentialsFromHost() {
        val client = api ?: return
        runCatching { client.request<PortableCredentialsBundle>("/api/mobile/portable-credentials", timeoutSec = 8) }
            .getOrNull()
            ?.let { standalone.absorbPortableCredentials(it, preferredHostLanIP) }
    }

    suspend fun pushStandaloneDeltaIfNeeded() {
        val client = api ?: return
        val payload = standalone.buildPendingMergePayload() ?: return
        val resp = runCatching {
            client.request<StandaloneDeltaMergeResponse>(
                "/api/mobile/merge-standalone",
                method = "POST",
                jsonBody = TelosJson.encodeToString(payload),
                timeoutSec = 15
            )
        }.getOrNull() ?: return
        if (resp.ok) {
            standalone.clearDirtyStandaloneDelta()
            resp.state?.let { applyWireState(it, meta, persistToDisk = true) }
        }
    }

    suspend fun syncSettingsAndAuxiliaryQuietly() {
        syncLatestRoutesQuietly()
        pushStandaloneDeltaIfNeeded()
        scheduleQueue.onHostContextChanged()
        scheduleQueue.flush()
        refreshSettings()
        syncPortableCredentialsFromHost()
        val client = api ?: return
        runCatching { client.request<PersonaSnapshot>("/api/persona", timeoutSec = 6) }.getOrNull()?.let { snap ->
            persona = snap
            personaDisk.absorbHostPersona(snap, standalone.dirtyPersonaTargets)
            snap.assistantName.trim().takeIf { it.isNotEmpty() }?.let { clean ->
                assistantName = clean
                prefs.edit().putString(K_ASSISTANT_NAME, clean).apply()
            }
            syncCustomAvatarIfNeeded(snap.avatarUpdatedAt)
        }
    }

    fun connectWebSocket() {
        stopWebSocket()
        if (!isPaired || authLocked || activeOrigin.isEmpty()) return
        val req = TelosApiClient.makeWebSocketRequest(activeOrigin, vault) ?: return

        isShuttingDownWS = false
        wsGeneration += 1
        val gen = wsGeneration

        webSocket = TelosApiClient.wsHttpClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                scope.launch {
                    if (wsGeneration != gen || isShuttingDownWS) return@launch
                    wsConnected = true
                    retryAttempt = 0
                    scheduleQueue.flush(force = true)
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                scope.launch {
                    if (wsGeneration != gen || isShuttingDownWS) return@launch
                    wsConnected = true
                    retryAttempt = 0
                    handleWSMessage(text)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                scope.launch {
                    if (wsGeneration != gen || isShuttingDownWS) return@launch
                    wsConnected = false
                    scheduleWSReconnect(gen)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                scope.launch {
                    if (wsGeneration != gen || isShuttingDownWS) return@launch
                    wsConnected = false
                    scheduleWSReconnect(gen)
                }
            }
        })
    }

    fun stopWebSocket() {
        isShuttingDownWS = true
        wsGeneration += 1
        reconnectJob?.cancel()
        reconnectJob = null
        webSocket?.close(1000, "closed")
        webSocket = null
        wsConnected = false
    }

    private fun scheduleWSReconnect(generation: Int) {
        if (isShuttingDownWS || !isPaired || authLocked) return
        reconnectJob?.cancel()
        val attempt = retryAttempt
        retryAttempt += 1
        val delayMs = min(12_000L, (900.0 * 1.65.pow(min(attempt, 6).toDouble())).toLong())
        reconnectJob = scope.launch {
            delay(delayMs)
            if (wsGeneration != generation || !isPaired || authLocked) return@launch
            api?.let { client ->
                val st = runCatching { client.request<AuthStatusBody>("/api/auth/status", timeoutSec = 4) }.getOrNull()
                if (st != null && st.required && !st.authenticated) {
                    authLocked = true
                    authLockMessage = "当前通道需要验证访问口令，请输入口令或重新扫描电脑端二维码。"
                    stopWebSocket()
                    return@launch
                }
            }
            if (attempt >= 1) reprobeAndSwitchIfBetter(forceReconnect = true) else connectWebSocket()
        }
    }

    private fun handleWSMessage(text: String) {
        if (text.contains("\"t\":\"browser\"") || text.contains("\"t\": \"browser\"")) {
            runCatching { TelosJson.decodeFromString<BrowserPushEnvelope>(text) }.getOrNull()?.state?.let {
                liveBrowser = it
            }
            return
        }
        val env = runCatching { TelosJson.decodeFromString<RawServerMessage>(text) }.getOrNull() ?: return
        when (env.t) {
            "ready" -> env.state?.let {
                latestEventSeq = it.seq
                TelosNotices.onHostReady(this)
                applyWireState(it, env.meta, persistToDisk = true)
                scheduleQueue.onHostContextChanged()
                scheduleQueue.flush(force = true)
            }
            "event" -> env.event?.let { applyHarnessEvent(it) }
            "kicked" -> {
                stopWebSocket()
                authLocked = true
                authLockMessage = env.reason ?: "该设备已被电脑端移除，请重新扫码配对。"
            }
        }
    }

    private fun applyWireState(wire: WireState, nextMeta: DaemonMeta?, persistToDisk: Boolean) {
        if (nextMeta != null) {
            meta = nextMeta
            nextMeta.assistantName?.trim()?.takeIf { it.isNotEmpty() }?.let {
                assistantName = it
                prefs.edit().putString(K_ASSISTANT_NAME, it).apply()
            }
        }
        wire.spaces?.let { spacesController.applyHostWireSpaces(it) }
        sessions = wire.sessions.sortedByDescending { it.updatedAt }
        messagesById = wire.messages.associateBy { it.id }
        toolsById = wire.tools.associateBy { it.callId }
        tasksById = wire.tasks.associateBy { it.id }
        resourcesById = wire.resources.associateBy { it.id }
        runsById = wire.runs.associateBy { it.id }
        approvalsById = wire.approvals.associateBy { it.id }
        scheduleQueue.onHostWire(wire.schedules ?: emptyList(), authoritative = persistToDisk)

        if (activeSessionId == null || sessions.none { it.id == activeSessionId }) {
            activeSessionId = mainSession?.id ?: sessions.firstOrNull()?.id
        }

        standalone.absorbHostWireState(wire, activeSessionId)
        if (standalone.hasDirtyStandaloneDelta) {
            sessions = standalone.sessions.toList()
            messagesById = standalone.messagesById.toMap()
            toolsById = standalone.toolsById.toMap()
            tasksById = standalone.tasksById.toMap()
            resourcesById = standalone.resourcesById.toMap()
            scope.launch { pushStandaloneDeltaIfNeeded() }
        }
        if (persistToDisk) scheduleDiskCacheSave()
        TelosNotices.onStoreUpdated(this)
    }

    private fun applyHarnessEvent(ev: RawHarnessEvent) {
        latestEventSeq = maxOf(latestEventSeq, ev.seq)
        val payload = ev.payload
        when (ev.type) {
            "space.upsert", "space.removed" -> spacesController.handleHarnessEvent(ev.type, payload)
            "session.upsert" -> runCatching { TelosJson.decodeFromJsonElement<TelosSession>(payload) }.getOrNull()?.let { s ->
                sessions = (sessions.filter { it.id != s.id } + s).sortedByDescending { it.updatedAt }
                if (activeSessionId == null) activeSessionId = s.id
                scheduleDiskCacheSave()
            }
            "session.removed" -> (payload as? JsonObject)?.get("id")?.jsonPrimitive?.contentOrNull?.let { id ->
                sessions = sessions.filter { it.id != id }
                messagesById = messagesById.filterValues { it.sessionId != id }
                toolsById = toolsById.filterValues { it.sessionId != id }
                tasksById = tasksById.filterValues { it.sessionId != id }
                runsById = runsById.filterValues { it.sessionId != id }
                approvalsById = approvalsById.filterValues { it.sessionId != id }
                if (activeSessionId == id) activeSessionId = mainSession?.id ?: sessions.firstOrNull()?.id
                scheduleDiskCacheSave()
            }
            "message.upsert" -> runCatching { TelosJson.decodeFromJsonElement<TelosMessage>(payload) }.getOrNull()?.let { m ->
                messagesById = messagesById + (m.id to m)
                scheduleDiskCacheSave()
            }
            "message.delta" -> (payload as? JsonObject)?.let { obj ->
                val mid = obj["messageId"]?.jsonPrimitive?.contentOrNull ?: return
                val delta = obj["delta"]?.jsonPrimitive?.contentOrNull ?: return
                val existing = messagesById[mid] ?: return
                messagesById = messagesById + (mid to existing.copy(text = existing.text + delta))
            }
            "tool.started", "tool.finished" -> runCatching { TelosJson.decodeFromJsonElement<ToolCallRecord>(payload) }.getOrNull()?.let { t ->
                toolsById = toolsById + (t.callId to t)
                if (ev.type == "tool.finished") scheduleDiskCacheSave()
            }
            "task.upsert" -> runCatching { TelosJson.decodeFromJsonElement<TelosTask>(payload) }.getOrNull()?.let { t ->
                tasksById = tasksById + (t.id to t)
                scheduleDiskCacheSave()
            }
            "task.removed" -> (payload as? JsonObject)?.get("id")?.jsonPrimitive?.contentOrNull?.let { id ->
                tasksById = tasksById - id
                scheduleDiskCacheSave()
            }
            "resource.upsert" -> runCatching { TelosJson.decodeFromJsonElement<TelosResource>(payload) }.getOrNull()?.let { r ->
                resourcesById = resourcesById + (r.id to r)
                scheduleDiskCacheSave()
            }
            "resource.removed" -> (payload as? JsonObject)?.get("id")?.jsonPrimitive?.contentOrNull?.let { id ->
                resourcesById = resourcesById - id
                scheduleDiskCacheSave()
            }
            "run.started", "run.finished" -> runCatching { TelosJson.decodeFromJsonElement<TelosRun>(payload) }.getOrNull()?.let { r ->
                val wasRunning = runsById[r.id]?.status == "running"
                runsById = runsById + (r.id to r)
                if (ev.type == "run.finished") {
                    if (wasRunning && r.agent == "dispatcher" && r.status == "completed") celebrateCompanion()
                    scheduleDiskCacheSave()
                }
            }
            "approval.requested", "approval.resolved" -> runCatching { TelosJson.decodeFromJsonElement<TelosApproval>(payload) }.getOrNull()?.let { a ->
                approvalsById = approvalsById + (a.id to a)
            }
            "schedule.upsert" -> runCatching { TelosJson.decodeFromJsonElement<TelosSchedule>(payload) }.getOrNull()?.let { sc ->
                scheduleQueue.onHostUpsert(sc)
                scheduleDiskCacheSave()
            }
            "schedule.removed" -> (payload as? JsonObject)?.get("id")?.jsonPrimitive?.contentOrNull?.let { id ->
                scheduleQueue.onHostRemoved(id)
                scheduleDiskCacheSave()
            }
            "persona.updated" -> (payload as? JsonObject)?.let { obj ->
                obj["assistantName"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }?.let { n ->
                    assistantName = n
                    prefs.edit().putString(K_ASSISTANT_NAME, n).apply()
                }
                obj["avatarUpdatedAt"]?.let { field ->
                    val ts = (field as? JsonPrimitive)?.doubleOrNull
                    if (ts != null) scope.launch { syncCustomAvatarIfNeeded(ts) } else clearLocalCustomAvatar()
                }
            }
            "notifications.read" -> (payload as? JsonObject)?.forEach { (sid, value) ->
                val seq = (value as? JsonPrimitive)?.intOrNull ?: return@forEach
                TelosNotices.acceptRead(sid, seq)
            }
            "notice" -> (payload as? JsonObject)?.let { obj ->
                val txt = obj["text"]?.jsonPrimitive?.contentOrNull ?: return
                val lv = obj["level"]?.jsonPrimitive?.contentOrNull ?: "info"
                showToast(lv, txt)
            }
        }
        if (ev.type != "message.delta" && !ev.type.startsWith("tool.")) TelosNotices.onStoreUpdated(this)
    }

    fun showToast(level: String = "info", text: String) {
        val banner = ToastBanner(level = level, text = text)
        toast = banner
        toastJob?.cancel()
        toastJob = scope.launch {
            delay(3600)
            if (toast?.id == banner.id) toast = null
        }
    }

    private fun handleApiError(e: Throwable) {
        if (e is TelosApiError.Unauthorized) {
            authLocked = true
            authLockMessage = e.message
            stopWebSocket()
        } else {
            showToast("error", e.localizedMessage ?: "操作失败")
        }
    }

    fun selectSession(id: String) {
        activeSessionId = id
        if (!isPaired) {
            standalone.activeSessionId = id
            standalone.scheduleSave()
        }
        showSessionDrawer = false
    }

    suspend fun createNewSession(title: String = "新旁聊") {
        val client = api
        if (client == null) {
            val s = standalone.createSession(title)
            activeSessionId = s.id
            syncFromStandalone()
            return
        }
        runCatching {
            val created: TelosSession = client.request("/api/sessions", "POST", TelosJson.encodeToString(mapOf("title" to title)))
            sessions = listOf(created) + sessions.filter { it.id != created.id }
            activeSessionId = created.id
        }.onFailure { handleApiError(it) }
    }

    suspend fun deleteSession(id: String) {
        val client = api
        if (client == null) {
            standalone.deleteSession(id)
            syncFromStandalone()
            return
        }
        runCatching { client.requestVoid("/api/sessions/$id", "DELETE") }.onFailure { handleApiError(it) }
    }

    @Serializable
    private data class UploadBody(val name: String, val mimeType: String, val dataBase64: String)
    @Serializable
    private data class SendBody(val text: String, val attachmentIds: List<String> = emptyList())

    suspend fun sendMessage(text: String, drafts: List<PendingAttachmentDraft>): Boolean {
        val clean = text.trim()
        if (clean.isEmpty() && drafts.isEmpty()) return false
        val client = api
        if (client == null) {
            val localSid = activeSession?.id ?: standalone.ensureMainSession().id
            return standalone.sendUserMessage(localSid, clean, drafts)
        }
        if (activeSession == null) createNewSession()
        val sid = activeSession?.id
        if (sid == null) {
            showToast("error", "无法创建会话，请稍后重试")
            return false
        }
        return runCatching {
            val uploadedIds = mutableListOf<String>()
            for (d in drafts) {
                val b64 = Base64.encodeToString(d.bytes, Base64.NO_WRAP)
                val att: TelosAttachment = client.request(
                    "/api/attachments",
                    "POST",
                    TelosJson.encodeToString(UploadBody(d.name, d.mimeType, b64)),
                    timeoutSec = 45
                )
                uploadedIds += att.id
            }
            client.requestVoid("/api/sessions/$sid/messages", "POST", TelosJson.encodeToString(SendBody(clean, uploadedIds)))
            true
        }.getOrElse {
            handleApiError(it)
            false
        }
    }

    suspend fun cancelActiveRun() {
        val run = activeRunningRun ?: return
        cancelRunById(run.id)
    }

    suspend fun cancelRunById(runId: String) {
        val client = api
        if (client == null) {
            standalone.cancelRun(runId)
            syncFromStandalone()
            return
        }
        runCatching { client.requestVoid("/api/runs/$runId/cancel", "POST") }.onFailure { handleApiError(it) }
    }

    suspend fun resolveApproval(approval: TelosApproval, approved: Boolean) {
        val client = api
        if (client == null) {
            standalone.resolveApproval(approval.id, approved)
            syncFromStandalone()
            return
        }
        runCatching {
            client.requestVoid(
                "/api/approvals/${approval.id}",
                "POST",
                TelosJson.encodeToString(mapOf("decision" to if (approved) "approved" else "denied"))
            )
            approvalsById = approvalsById + (approval.id to approval.copy(status = if (approved) "approved" else "denied"))
        }.onFailure { handleApiError(it) }
    }

    suspend fun patchTask(task: TelosTask, title: String? = null, objective: String? = null, phase: String? = null): Boolean {
        val client = api
        if (client == null) {
            val ok = standalone.patchTask(task.id, title, objective, phase) != null
            syncFromStandalone()
            return ok
        }
        val body = buildJsonObject {
            title?.let { put("title", it) }
            objective?.let { put("objective", it) }
            phase?.let { put("phase", it) }
        }
        return runCatching {
            val updated: TelosTask = client.request("/api/tasks/${task.id}", "PATCH", body.toString())
            tasksById = tasksById + (updated.id to updated)
            scheduleDiskCacheSave()
            true
        }.getOrElse { handleApiError(it); false }
    }

    suspend fun updateTaskPhase(task: TelosTask, phase: String) {
        patchTask(task, phase = phase)
    }

    suspend fun deleteTask(task: TelosTask) {
        val client = api
        if (client == null) {
            standalone.deleteTask(task.id)
            syncFromStandalone()
            return
        }
        runCatching {
            client.requestRaw("/api/tasks/${task.id}", "DELETE")
            tasksById = tasksById.filterKeys { it != task.id && tasksById[it]?.parentId != task.id }
            scheduleDiskCacheSave()
        }.onFailure { e ->
            if (e is TelosApiError.ServerError && e.status == 404) {
                patchTask(task, phase = "cancelled")
                tasksById = tasksById - task.id
                scheduleDiskCacheSave()
            } else {
                handleApiError(e)
            }
        }
    }

    fun discussTask(task: TelosTask) {
        draftInjectionText = "关于事务「${task.title}」："
        selectedTab = MainTab.CHAT
    }

    suspend fun createSchedule(name: String, prompt: String, cron: String): Boolean {
        val ok = scheduleQueue.createSchedule(name, prompt, cron)
        if (ok) {
            showToast(
                "info",
                if (isPaired) "已创建定时任务：${name.trim()}"
                else "已保存定时任务：${name.trim()}，连接电脑后将自动同步"
            )
        }
        return ok
    }

    suspend fun updateSchedule(
        schedule: TelosSchedule,
        name: String,
        prompt: String,
        cron: String,
        enabled: Boolean = schedule.enabled
    ): Boolean = scheduleQueue.updateSchedule(schedule, name, prompt, cron, enabled)

    suspend fun toggleSchedule(schedule: TelosSchedule, enabled: Boolean) {
        scheduleQueue.toggleSchedule(schedule, enabled)
    }

    suspend fun runScheduleNow(schedule: TelosSchedule) {
        if (api == null) {
            runScheduleLocally(schedule)
            return
        }
        val pending = scheduleQueue.changeFor(schedule.id)
        if (pending != null && pending.action == "create") {
            // 离线新建的任务尚未被主机确认：先尝试立即同步，确认后再交给主机执行。
            scheduleQueue.flushAndWait(force = true)
            if (scheduleQueue.changeFor(schedule.id)?.action == "create") {
                showToast("warn", "任务尚未同步到电脑，请稍后重试")
                return
            }
        }
        val client = api
        if (client == null) {
            runScheduleLocally(schedule)
            return
        }
        runCatching {
            client.requestVoid("/api/schedules/${schedule.id}/run", "POST")
            showToast("info", "已在后台运行「${schedule.name}」，完成后将汇报至主聊")
        }.onFailure { handleApiError(it) }
    }

    private fun runScheduleLocally(schedule: TelosSchedule) {
        val sid = activeSession?.id ?: standalone.ensureMainSession().id
        if (standalone.sendUserMessage(sid, schedule.prompt, emptyList())) {
            showToast("info", "已在手机本机触发任务：${schedule.name}")
        } else {
            showToast("error", "任务指令为空，无法在手机本机触发")
        }
    }

    suspend fun deleteSchedule(schedule: TelosSchedule) {
        scheduleQueue.deleteSchedule(schedule)
    }

    suspend fun patchResource(resource: TelosResource, online: Boolean? = null, needsApproval: Boolean? = null) {
        updateResource(resource, PatchResourcePayload(online = online, needsApproval = needsApproval))
    }

    suspend fun updateResource(resource: TelosResource, payload: PatchResourcePayload): Boolean {
        val client = api
        if (client == null) {
            val ok = standalone.updateResource(resource.id, payload) != null
            syncFromStandalone()
            return ok
        }
        return runCatching {
            val updated: TelosResource = client.request("/api/resources/${resource.id}", "PATCH", TelosJson.encodeToString(payload))
            resourcesById = resourcesById + (updated.id to updated)
            scheduleDiskCacheSave()
            true
        }.getOrElse { handleApiError(it); false }
    }

    suspend fun deleteResource(resource: TelosResource) {
        val client = api
        if (client == null) {
            standalone.deleteResource(resource.id)
            syncFromStandalone()
            showToast("info", "已删除资源：${resource.name}")
            return
        }
        runCatching {
            client.requestVoid("/api/resources/${resource.id}", "DELETE")
            resourcesById = resourcesById - resource.id
            scheduleDiskCacheSave()
            showToast("info", "已删除资源：${resource.name}")
        }.onFailure { handleApiError(it) }
    }

    private fun loadCachedCustomAvatar() {
        if (customAvatarFile.exists()) {
            customAvatarBitmap = runCatching { BitmapFactory.decodeFile(customAvatarFile.absolutePath) }.getOrNull()
        }
    }

    private fun clearLocalCustomAvatar() {
        customAvatarBitmap = null
        runCatching { customAvatarFile.delete() }
        prefs.edit().remove(K_AVATAR_TS).apply()
    }

    private suspend fun syncCustomAvatarIfNeeded(serverTimestamp: Double?) {
        val client = api ?: return
        if (serverTimestamp == null) {
            clearLocalCustomAvatar()
            return
        }
        val localTs = prefs.getLong(K_AVATAR_TS, 0L)
        if (localTs == serverTimestamp.toLong() && customAvatarBitmap != null) return
        runCatching {
            val bytes = client.fetchAuthorizedBytes("/api/persona/avatar", timeoutSec = 10)
            val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return
            withContext(Dispatchers.IO) { customAvatarFile.writeBytes(bytes) }
            customAvatarBitmap = bmp
            prefs.edit().putLong(K_AVATAR_TS, serverTimestamp.toLong()).apply()
        }
    }

    suspend fun updateAssistantAvatar(bitmap: Bitmap) {
        val scaled = scaleAvatarBitmap(bitmap, 512)
        val baos = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 86, baos)
        val bytes = baos.toByteArray()
        withContext(Dispatchers.IO) { customAvatarFile.writeBytes(bytes) }
        customAvatarBitmap = scaled
        val client = api
        if (client == null) {
            prefs.edit().putLong(K_AVATAR_TS, System.currentTimeMillis()).apply()
            showToast("info", "已更新助手形象")
            return
        }
        runCatching {
            val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
            client.requestRaw("/api/persona/avatar", "POST", TelosJson.encodeToString(mapOf("dataBase64" to b64)))
            showToast("info", "已更新并同步助手形象")
        }.onFailure { handleApiError(it) }
    }

    private fun scaleAvatarBitmap(src: Bitmap, maxDim: Int): Bitmap {
        val w = src.width
        val h = src.height
        val ratio = maxDim.toFloat() / maxOf(w, h).coerceAtLeast(1)
        if (ratio >= 1f) return src
        return Bitmap.createScaledBitmap(src, (w * ratio).toInt().coerceAtLeast(1), (h * ratio).toInt().coerceAtLeast(1), true)
    }

    suspend fun refreshPersona() {
        val client = api
        if (client == null) {
            persona = personaDisk.snapshot(prefs.getLong(K_AVATAR_TS, 0L).takeIf { it > 0 }?.toDouble())
            return
        }
        runCatching {
            val snap: PersonaSnapshot = client.request("/api/persona")
            persona = snap
            personaDisk.absorbHostPersona(snap, standalone.dirtyPersonaTargets)
            snap.assistantName.trim().takeIf { it.isNotEmpty() }?.let { assistantName = it }
            syncCustomAvatarIfNeeded(snap.avatarUpdatedAt)
        }.onFailure { handleApiError(it) }
    }

    suspend fun savePersonaTarget(target: String, content: String): Boolean {
        val client = api
        if (client == null) {
            val res = personaDisk.writeTarget(target, content, "replace") ?: return false
            standalone.markPersonaDirty(res.first)
            syncFromStandalone()
            showToast("info", "已保存记忆档案")
            return true
        }
        return runCatching {
            client.requestVoid(
                "/api/persona",
                "PUT",
                TelosJson.encodeToString(mapOf("target" to target, "content" to content, "mode" to "replace"))
            )
            refreshPersona()
            showToast("info", "已保存记忆档案")
            true
        }.getOrElse { handleApiError(it); false }
    }

    suspend fun updateAssistantName(name: String): Boolean {
        val clean = name.trim()
        if (clean.isEmpty()) return false
        val client = api
        if (client == null) {
            val saved = personaDisk.setAssistantName(clean)
            standalone.markPersonaDirty("IDENTITY.md")
            assistantName = saved
            prefs.edit().putString(K_ASSISTANT_NAME, saved).apply()
            syncFromStandalone()
            return true
        }
        return runCatching {
            client.requestRaw("/api/persona/name", "POST", TelosJson.encodeToString(mapOf("name" to clean)))
            assistantName = clean
            prefs.edit().putString(K_ASSISTANT_NAME, clean).apply()
            refreshPersona()
            true
        }.getOrElse { handleApiError(it); false }
    }

    suspend fun refreshSettings() {
        val client = api
        if (client == null) {
            settings = standalone.buildSettingsState()
            return
        }
        runCatching {
            settings = client.request<SettingsState>("/api/settings")
        }
    }

    suspend fun applySettingsPatch(patch: SettingsPatch): Boolean {
        val client = api
        if (client == null) {
            standalone.applySettingsPatch(patch)
            syncFromStandalone()
            showToast("info", "设置已保存")
            return true
        }
        return runCatching {
            settings = client.request("/api/settings", "POST", TelosJson.encodeToString(patch))
            syncPortableCredentialsFromHost()
            showToast("info", "设置已更新")
            true
        }.getOrElse { handleApiError(it); false }
    }

    suspend fun refreshDevices() {
        val client = api ?: return
        runCatching {
            connectedDevices = client.request<DevicesResponse>("/api/devices").devices
        }
    }

    suspend fun kickDevice(id: String) {
        val client = api ?: return
        runCatching {
            client.requestVoid("/api/devices/$id", "DELETE")
            refreshDevices()
        }.onFailure { handleApiError(it) }
    }

    suspend fun discoverModelOptions(
        protocolType: String,
        baseUrl: String,
        apiKey: String?,
        endpointId: String?
    ): ModelDiscoverResult {
        val client = api ?: return standalone.discoverModels(protocolType, baseUrl, apiKey, endpointId)
        val body = buildJsonObject {
            put("protocol", protocolType)
            put("baseUrl", baseUrl)
            apiKey?.let { put("apiKey", it) }
            endpointId?.let { put("endpointId", it) }
        }
        return runCatching {
            client.request<ModelDiscoverResult>("/api/settings/models/discover", "POST", body.toString(), timeoutSec = 20)
        }.getOrElse { ModelDiscoverResult(false, error = it.localizedMessage ?: "拉取失败") }
    }

    suspend fun testModelEndpoint(
        protocolType: String,
        baseUrl: String,
        apiKey: String?,
        endpointId: String?,
        model: String
    ): ModelTestResult {
        val client = api ?: return standalone.testModel(protocolType, baseUrl, apiKey, endpointId, model)
        val body = buildJsonObject {
            put("protocol", protocolType)
            put("baseUrl", baseUrl)
            put("model", model)
            apiKey?.let { put("apiKey", it) }
            endpointId?.let { put("endpointId", it) }
        }
        return runCatching {
            client.request<ModelTestResult>("/api/settings/models/test", "POST", body.toString(), timeoutSec = 25)
        }.getOrElse { ModelTestResult(false, error = it.localizedMessage ?: "测试失败") }
    }

    suspend fun probeExternalConnector(serverId: String?, url: String, bearerToken: String?): ExternalServerProbeResult {
        val client = api ?: return standalone.probeExternalServer(serverId, url, bearerToken)
        val body = buildJsonObject {
            serverId?.let { put("serverId", it) }
            put("url", url)
            bearerToken?.let { put("bearerToken", it) }
        }
        return runCatching {
            client.request<ExternalServerProbeResult>("/api/settings/external/probe", "POST", body.toString(), timeoutSec = 20)
        }.getOrElse { ExternalServerProbeResult(false, error = it.localizedMessage ?: "探测失败") }
    }

    suspend fun syncStandaloneDataToHost() {
        val client = api ?: return
        if (standalone.hasDirtyStandaloneDelta) {
            pushStandaloneDeltaIfNeeded()
            showToast("info", "已将手机本机增量数据合并到主电脑")
        } else {
            showToast("info", "手机本机与主电脑数据已保持同步")
        }
        scheduleQueue.onHostContextChanged()
        scheduleQueue.flush(force = true)
    }

    suspend fun performBrowserAction(payload: LiveBrowserActionPayload) {
        val client = api ?: return
        runCatching {
            val updated: LiveBrowserState = client.request("/api/live/browser/action", "POST", TelosJson.encodeToString(payload.copy(taskId = payload.taskId ?: liveBrowser?.taskId)))
            liveBrowser = updated
        }.onFailure { handleApiError(it) }
    }
}
