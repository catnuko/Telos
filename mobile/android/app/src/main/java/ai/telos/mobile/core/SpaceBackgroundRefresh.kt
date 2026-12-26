package ai.telos.mobile.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import java.util.concurrent.ConcurrentHashMap

/** Pre-refresh space snapshot used to roll back a failed background model run. */
internal data class SpaceRefreshSnapshot(
    val bundle: TelosSpaceBundle,
    val wasDirty: Boolean
) {
    val spaceId: String get() = bundle.space.id
}

internal object SpaceRefreshDirective {
    fun build(
        bundle: TelosSpaceBundle,
        action: String,
        payload: JsonObject?,
        autoRefreshPrompt: String?
    ): String {
        val spName = bundle.space.name
        val spaceId = bundle.space.id
        val dataSnapshot = bundle.data.toString().take(5000)
        val payloadHint = payload?.toString().orEmpty()
        return buildString {
            append("[空间后台静默动作执行 · $spName ($spaceId)]\n\n")
            append("请响应空间「$spName」（id=$spaceId）触发的动作：$action")
            if (payloadHint.isNotEmpty()) append("\n附带参数：$payloadHint")
            if (!autoRefreshPrompt.isNullOrBlank()) {
                append("\n自动刷新说明：${autoRefreshPrompt.trim().take(1000)}")
            }
            append("\n\n当前 data.json 快照：\n$dataSnapshot\n\n")
            append("请采集或计算最新结构化数据，并务必调用 space_update_data(id=\"$spaceId\", ...) 写回最新数据。")
            append("只处理当前这一个空间，不要修改其他空间或空间 HTML 版本；本次为后台静默执行，无需输出聊天正文。")
        }
    }
}

/**
 * Drives standalone Space refreshes through the engine's full streaming tool loop
 * ([LocalStandaloneEngine.runSilentWorker]) instead of a bespoke HTTP mini-loop.
 *
 * Responsibilities:
 * - Never starts when host-paired (host owns background actions there).
 * - Deduplicates concurrent runs per space and observes the engine run until completion.
 * - Cancels the worker on user cancel / delete / rollback / pairing switch.
 * - Rolls back the pre-refresh bundle when a run fails after mutating the space.
 * - Always clears the refreshing indicator and releases tracking maps.
 */
internal class SpaceRefreshCoordinator(
    private val store: TelosStore,
    private val isDirtyProvider: (String) -> Boolean,
    private val snapshotProvider: (String) -> TelosSpaceBundle?,
    private val resolveEndpoint: () -> ModelEndpointView?,
    private val onStart: (String) -> Unit,
    private val onFinish: (String) -> Unit,
    private val onCompleted: suspend (String, String) -> Unit,
    private val onFailedRollback: suspend (String, SpaceRefreshSnapshot, String?) -> Unit,
    private val onFailureToast: (String) -> Unit
) {
    private data class ActiveRefresh(val spaceId: String, val runId: String, val job: Job)

    private val activeBySpace = ConcurrentHashMap<String, ActiveRefresh>()
    private val activeByRun = ConcurrentHashMap<String, String>()

    fun isActive(spaceId: String): Boolean =
        activeBySpace.containsKey(SpaceLocalStorage.sanitizeId(spaceId))

    val activeRunIds: Map<String, String>
        get() = activeBySpace.mapValues { it.value.runId }

    fun start(
        spaceId: String,
        action: String,
        payload: JsonObject?,
        autoRefreshPrompt: String?,
        notifyUser: Boolean
    ): Boolean {
        if (store.isPaired || store.api != null) return false
        val cleanId = SpaceLocalStorage.sanitizeId(spaceId)
        synchronized(this) {
            if (activeBySpace.containsKey(cleanId)) return true
        }
        val bundle = snapshotProvider(cleanId) ?: return false
        val endpoint = resolveEndpoint() ?: return false
        val apiKey = store.vault.loadSecret("model", endpoint.id).orEmpty()
        if (apiKey.isEmpty()) return false

        val snapshot = SpaceRefreshSnapshot(
            bundle = bundle,
            wasDirty = runCatching { isDirtyProvider(cleanId) }.getOrDefault(false)
        )
        val directive = SpaceRefreshDirective.build(bundle, action, payload, autoRefreshPrompt)
        val beforeRunIds = store.standalone.runsById.keys.toSet()
        val started = runCatching {
            store.standalone.runSilentWorker(directive, "空间刷新 · ${bundle.space.name}")
        }.getOrDefault(false)
        if (!started) return false
        val runId = store.standalone.runsById.keys.firstOrNull { it !in beforeRunIds }
        if (runId == null) {
            // Worker accepted but no run was registered; clear any optimistic spinner state.
            return false
        }

        onStart(cleanId)
        lateinit var entry: ActiveRefresh
        val job = store.scope.launch(start = CoroutineStart.LAZY) {
            try {
                when (awaitRunOutcome(runId, MAX_WAIT_MS)) {
                    "completed" -> {
                        onCompleted(cleanId, runId)
                    }
                    "failed" -> {
                        val err = store.standalone.runsById[runId]?.error
                        if (workerMutatedSpace(runId, cleanId)) {
                            onFailedRollback(cleanId, snapshot, runId)
                        }
                        if (notifyUser) {
                            onFailureToast("空间刷新失败：${err?.takeIf { it.isNotBlank() } ?: "模型请求异常"}")
                        }
                    }
                    "cancelled" -> {
                        // User-initiated cancel: keep already committed tool updates, just finish cleanly.
                    }
                    else -> {
                        runCatching { store.standalone.cancelRun(runId) }
                        if (workerMutatedSpace(runId, cleanId)) {
                            onFailedRollback(cleanId, snapshot, runId)
                        }
                        if (notifyUser) onFailureToast("空间刷新超时，已取消")
                    }
                }
            } catch (c: CancellationException) {
                runCatching { store.standalone.cancelRun(runId) }
                throw c
            } catch (e: Exception) {
                runCatching { store.standalone.cancelRun(runId) }
                if (workerMutatedSpace(runId, cleanId)) {
                    onFailedRollback(cleanId, snapshot, runId)
                }
                if (notifyUser) {
                    onFailureToast("空间刷新失败：${e.localizedMessage ?: "模型请求异常"}")
                }
            } finally {
                onFinish(cleanId)
                val current = activeBySpace[cleanId]
                if (current != null && current.runId == runId) activeBySpace.remove(cleanId)
                activeByRun.remove(runId)
            }
        }
        entry = ActiveRefresh(cleanId, runId, job)
        synchronized(this) {
            if (store.isPaired || store.api != null) {
                // Mode switched while we were starting: kill the worker and back out.
                runCatching { store.standalone.cancelRun(runId) }
                job.cancel()
                onFinish(cleanId)
                return false
            }
            activeBySpace[cleanId] = entry
            activeByRun[runId] = cleanId
        }
        job.start()
        return true
    }

    fun cancel(spaceId: String): Boolean {
        val cleanId = SpaceLocalStorage.sanitizeId(spaceId)
        val active = synchronized(this) {
            val current = activeBySpace.remove(cleanId) ?: return false
            activeByRun.remove(current.runId)
            current
        }
        runCatching { store.standalone.cancelRun(active.runId) }
        active.job.cancel()
        return true
    }

    /** Cancel every in-flight local refresh (paired-mode switch, host space event, teardown). */
    fun cancelAll(): Int {
        val list = synchronized(this) {
            val copy = activeBySpace.values.toList()
            activeBySpace.clear()
            activeByRun.clear()
            copy
        }
        for (active in list) {
            runCatching { store.standalone.cancelRun(active.runId) }
            active.job.cancel()
        }
        return list.size
    }

    private suspend fun awaitRunOutcome(runId: String, maxWaitMs: Long): String {
        val deadline = System.currentTimeMillis() + maxWaitMs
        while (System.currentTimeMillis() < deadline) {
            currentCoroutineContext().ensureActive()
            val run = store.standalone.runsById[runId] ?: return "failed"
            if (run.status != "running") return run.status
            delay(POLL_INTERVAL_MS)
        }
        return "timeout"
    }

    private fun workerMutatedSpace(runId: String, spaceId: String): Boolean {
        val writeTools = setOf("space_update_data", "space_upsert", "space_rollback", "space_delete")
        return store.standalone.toolsById.values.any { tool ->
            tool.runId == runId && tool.status == "ok" && tool.name in writeTools &&
                toolTargetsSpace(tool, spaceId)
        }
    }

    private fun toolTargetsSpace(tool: ToolCallRecord, spaceId: String): Boolean {
        val argsId = runCatching {
            val obj = tool.args?.jsonObject
            (obj?.get("id") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
        }.getOrNull()
        if (!argsId.isNullOrBlank()) return SpaceLocalStorage.sanitizeId(argsId) == spaceId
        val uiId = runCatching { tool.ui?.space?.id }.getOrNull()
        if (!uiId.isNullOrBlank()) return SpaceLocalStorage.sanitizeId(uiId) == spaceId
        // Without an explicit id, write tools in this run target the refreshed space.
        return true
    }

    private companion object {
        const val POLL_INTERVAL_MS = 120L
        const val MAX_WAIT_MS = 60L * 60L * 1000L
    }
}