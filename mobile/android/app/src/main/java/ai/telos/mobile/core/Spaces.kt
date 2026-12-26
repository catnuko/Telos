package ai.telos.mobile.core

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

// MARK: - AI-Generated Interactive Spaces (Mini-Apps) Models
// Mirrors iOS Core/TelosModels.swift + SpaceLocalStorage.swift payload shapes 1:1.

@Serializable
data class TelosSpaceSnapshotMeta(
    val version: Int,
    val createdAt: Double,
    val note: String? = null
) {
    val id: Int get() = version
}

@Serializable
data class GenerativeUISpaceSnapshot(
    val id: String,
    val name: String,
    val description: String? = null,
    val icon: String? = null,
    val accent: String? = null,
    val summary: String? = null,
    val badge: String? = null,
    val version: Int? = null,
    val autoRefreshCron: String? = null,
    val dataUpdatedAt: Double? = null
)

@Serializable
data class TelosSpaceSummary(
    val id: String,
    val name: String,
    val description: String = "",
    val icon: String = "sparkles",
    val accent: String? = null,
    val summary: String? = null,
    val badge: String? = null,
    val autoRefreshCron: String? = null,
    val autoRefreshPrompt: String? = null,
    val scheduleId: String? = null,
    val version: Int = 1,
    val snapshotCount: Int = 0,
    val createdAt: Double = 0.0,
    val updatedAt: Double = 0.0,
    val dataUpdatedAt: Double = 0.0
) {
    fun toGenerativeSnapshot(): GenerativeUISpaceSnapshot = GenerativeUISpaceSnapshot(
        id = id,
        name = name,
        description = description,
        icon = icon,
        accent = accent,
        summary = summary,
        badge = badge,
        version = version,
        autoRefreshCron = autoRefreshCron,
        dataUpdatedAt = dataUpdatedAt
    )
}

@Serializable
data class TelosSpaceBundle(
    val space: TelosSpaceSummary,
    val html: String = "",
    val data: JsonObject = JsonObject(emptyMap()),
    val snapshots: List<TelosSpaceSnapshotMeta> = emptyList()
)

@Serializable
data class UpdateSpaceDataPayload(
    val data: JsonObject,
    val mode: String? = null,
    val summary: String? = null,
    val badge: String? = null
)

@Serializable
data class SpaceActionPayload(
    val action: String,
    val payload: JsonObject? = null
)

@Serializable
data class SpaceActionResponse(
    val ok: Boolean = false,
    val runId: String? = null,
    val message: String? = null
)

@Serializable
data class SpaceRollbackPayload(
    val version: Int? = null
)

data class SpaceActionResult(
    val ok: Boolean,
    val message: String
)

class SpaceException(message: String) : Exception(message)

// MARK: - Virtual Host Policy (per-host cache / WebView origin isolation)

/**
 * Every Space is served from its own virtual HTTPS origin:
 *   https://<sanitized-space-id>.space.telos.invalid/
 *
 * - WebView localStorage / IndexedDB / JS context therefore isolate per space host.
 * - The HTML is loaded with loadDataWithBaseURL; all network requests are blocked by
 *   WebViewClient.shouldInterceptRequest and settings.blockNetworkLoads.
 * - The JS bridge is only accepted when the currently loaded WebView URL belongs to
 *   that exact virtual host.
 */
object SpaceHostPolicy {
    private const val HOST_SUFFIX = ".space.telos.invalid"

    fun hostFor(spaceId: String?): String {
        val clean = if (spaceId.isNullOrBlank()) "spc-unknown" else SpaceLocalStorage.sanitizeId(spaceId)
        return clean + HOST_SUFFIX
    }

    fun baseUrl(spaceId: String?): String = "https://${hostFor(spaceId)}/"

    fun entryUrl(spaceId: String?, version: Int): String = "${baseUrl(spaceId)}index.html?v=$version"

    fun isVirtualHost(host: String?): Boolean {
        return host?.lowercase()?.endsWith(HOST_SUFFIX) == true
    }

    fun hostMatches(host: String?, spaceId: String?): Boolean {
        if (host.isNullOrBlank()) return false
        return host.lowercase() == hostFor(spaceId)
    }

    fun isAllowedPageUrl(url: String?, spaceId: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { java.net.URI(url) }.getOrNull() ?: return false
        if (!"https".equals(uri.scheme, ignoreCase = true)) return false
        val host = uri.host?.lowercase() ?: return false
        if (host != hostFor(spaceId)) return false
        val path = uri.path ?: "/"
        return path.isEmpty() || path == "/" || path == "/index.html"
    }

    fun hostFromUrl(url: String?): String? {
        if (url.isNullOrBlank()) return null
        return runCatching { java.net.URI(url).host?.lowercase() }.getOrNull()
    }
}

// MARK: - Local Sandbox Storage (mirrors iOS Core/SpaceLocalStorage.swift)

/**
 * Local sandbox storage for AI-generated Spaces (Mini-Apps).
 * Mirrors `~/.telos/spaces/<id>/` on the host and iOS `TelosStandalone/spaces/<id>/`
 * so Spaces open instantaneously offline and merge seamlessly when reconnecting.
 */
class SpaceLocalStorage(val rootDir: File) {

    companion object {
        const val MAX_SNAPSHOTS = 10
        val VALID_ACCENTS: Set<String> = setOf("cyan", "blue", "indigo", "purple", "green", "amber", "rose")
        private val INVALID_ID_CHARS = Regex("[^a-z0-9_-]+")
        private val MULTI_DASH = Regex("-+")
        private val ROOT_LOCKS = ConcurrentHashMap<String, ReentrantLock>()

        fun forContext(context: Context): SpaceLocalStorage =
            SpaceLocalStorage(File(File(context.filesDir, "TelosStandalone"), "spaces"))

        fun sanitizeId(raw: String?): String {
            val trimmed = raw?.trim()?.lowercase().orEmpty()
            if (trimmed.isEmpty()) return "spc-" + randomSuffix()
            val cleaned = trimmed
                .replace(INVALID_ID_CHARS, "-")
                .replace(MULTI_DASH, "-")
                .trim('-')
            val clipped = cleaned.take(56)
            if (clipped.isEmpty()) return "spc-" + randomSuffix()
            return if (clipped.startsWith("spc-")) clipped else "spc-$clipped"
        }

        fun rootPathFor(rootDir: File): String =
            runCatching { rootDir.canonicalPath }.getOrDefault(rootDir.absolutePath)

        private fun randomSuffix(): String = UUID.randomUUID().toString().replace("-", "").take(8).lowercase()

        private fun lockFor(rootPath: String): ReentrantLock =
            ROOT_LOCKS.computeIfAbsent(rootPath) { ReentrantLock() }
    }

    val rootPath: String = rootPathFor(rootDir)
    private val lock: ReentrantLock = lockFor(rootPath)

    init {
        runCatching { rootDir.mkdirs() }
    }

    private fun dirForSpace(id: String): File = File(rootDir, sanitizeId(id))

    private fun manifestFile(dir: File) = File(dir, "manifest.json")
    private fun htmlFile(dir: File) = File(dir, "index.html")
    private fun dataFile(dir: File) = File(dir, "data.json")
    private fun snapshotsDir(dir: File) = File(dir, "snapshots")

    /**
     * Atomic write with temp file + rename so a crash mid-write cannot corrupt the previous
     * manifest/data/html. Falls back to a direct write only if rename fails.
     */
    private fun writeTextAtomic(file: File, text: String) {
        file.parentFile?.let { parent -> if (!parent.exists()) parent.mkdirs() }
        val tmp = File(file.parentFile, file.name + ".tmp-" + UUID.randomUUID().toString().take(8))
        try {
            tmp.writeText(text)
            if (!tmp.renameTo(file)) {
                file.writeText(text)
                tmp.delete()
            }
        } catch (e: Exception) {
            runCatching { tmp.delete() }
            throw e
        }
    }

    private fun captureFile(file: File): String? =
        if (file.exists()) runCatching { file.readText() }.getOrNull() else null

    private fun restoreCaptured(files: Map<File, String?>) {
        for ((file, content) in files) {
            runCatching {
                if (content == null) file.delete() else writeTextAtomic(file, content)
            }
        }
    }

    private fun emitMutation(kind: SpaceLocalMutationKind, spaceId: String, updatedAt: Double? = null) {
        SpaceLocalMutationHub.emit(
            SpaceLocalMutation(
                rootPath = rootPath,
                spaceId = sanitizeId(spaceId),
                kind = kind,
                source = this,
                updatedAt = updatedAt
            )
        )
    }

    fun listSpaceIds(): List<String> = lock.withLock {
        val entries = rootDir.listFiles() ?: return@withLock emptyList()
        entries.filter { it.isDirectory }.map { it.name }
    }

    fun listSpaces(): List<TelosSpaceSummary> = lock.withLock {
        val entries = rootDir.listFiles() ?: return@withLock emptyList()
        val out = mutableListOf<TelosSpaceSummary>()
        for (dir in entries) {
            if (!dir.isDirectory) continue
            val mf = manifestFile(dir)
            if (!mf.exists()) continue
            val summary = runCatching {
                TelosJson.decodeFromString<TelosSpaceSummary>(mf.readText())
            }.getOrNull() ?: continue
            val snaps = listSnapshots(dir)
            val patched = if (snaps.size > summary.snapshotCount) summary.copy(snapshotCount = snaps.size) else summary
            out += patched
        }
        out.sortedByDescending { it.updatedAt }
    }

    fun readBundle(id: String): TelosSpaceBundle? = lock.withLock {
        val dir = dirForSpace(id)
        val mf = manifestFile(dir)
        if (!mf.exists()) return@withLock null
        val summary = runCatching {
            TelosJson.decodeFromString<TelosSpaceSummary>(mf.readText())
        }.getOrNull() ?: return@withLock null
        val html = runCatching { htmlFile(dir).takeIf { it.exists() }?.readText() }.getOrNull() ?: ""
        val data: JsonObject = runCatching {
            val df = dataFile(dir)
            if (!df.exists()) return@runCatching JsonObject(emptyMap())
            TelosJson.parseToJsonElement(df.readText()) as? JsonObject ?: JsonObject(emptyMap())
        }.getOrDefault(JsonObject(emptyMap()))
        val snaps = listSnapshots(dir)
        val patched = if (snaps.isNotEmpty()) summary.copy(snapshotCount = snaps.size) else summary
        TelosSpaceBundle(space = patched, html = html, data = data, snapshots = snaps)
    }

    fun readHtml(id: String): String? = lock.withLock {
        val f = htmlFile(dirForSpace(id))
        if (!f.exists()) return@withLock null
        runCatching { f.readText() }.getOrNull()
    }

    fun saveMirroredBundle(bundle: TelosSpaceBundle) {
        lock.withLock {
            val dir = dirForSpace(bundle.space.id)
            runCatching { dir.mkdirs() }
            runCatching { writeTextAtomic(manifestFile(dir), TelosJson.encodeToString(bundle.space)) }
            runCatching { writeTextAtomic(htmlFile(dir), bundle.html) }
            runCatching { writeTextAtomic(dataFile(dir), bundle.data.toString()) }
            if (bundle.snapshots.isNotEmpty()) {
                val snapDir = snapshotsDir(dir)
                runCatching { snapDir.mkdirs() }
                for (snap in bundle.snapshots) {
                    runCatching {
                        writeTextAtomic(File(snapDir, "v${snap.version}.meta.json"), TelosJson.encodeToString(snap))
                    }
                }
            }
        }
    }

    fun upsertLocalSpace(
        id: String? = null,
        name: String,
        description: String? = null,
        icon: String? = null,
        accent: String? = null,
        summary: String? = null,
        badge: String? = null,
        html: String? = null,
        data: JsonObject? = null,
        autoRefreshCron: String? = null,
        autoRefreshPrompt: String? = null,
        note: String? = null
    ): TelosSpaceBundle {
        val cleanId = sanitizeId(id)
        val bundle = lock.withLock {
            val dir = dirForSpace(cleanId)
            val dirExisted = dir.exists()
            runCatching { dir.mkdirs() }

            val existing = readBundle(cleanId)
            val now = System.currentTimeMillis().toDouble()
            val cleanName = name.trim()
            if (cleanName.isEmpty()) throw SpaceException("空间名称不能为空")

            val nextHtml = html ?: existing?.html ?: ""
            if (nextHtml.trim().isEmpty()) throw SpaceException("首次创建空间必须提供完整的 index.html")

            val nextData = data ?: existing?.data ?: JsonObject(emptyMap())
            var nextVersion = existing?.space?.version ?: 1
            var snaps = existing?.snapshots ?: emptyList()

            if (existing != null && html != null && existing.html.trim().isNotEmpty() && existing.html != html) {
                snaps = saveLocalSnapshot(dir, existing.space.version, existing.html, note)
                nextVersion = existing.space.version + 1
            }

            val accentRaw = (accent ?: existing?.space?.accent ?: "blue").trim().lowercase()
            val finalAccent = if (accentRaw in VALID_ACCENTS) accentRaw else "blue"

            val cleanCron: String? = if (autoRefreshCron != null) {
                autoRefreshCron.trim().ifEmpty { null }
            } else {
                existing?.space?.autoRefreshCron
            }
            val cleanPrompt: String? = if (autoRefreshPrompt != null) {
                autoRefreshPrompt.trim().ifEmpty { null }
            } else {
                existing?.space?.autoRefreshPrompt
            }
            val cleanSummary: String? = if (summary != null) {
                summary.trim().take(120).ifEmpty { null }
            } else {
                existing?.space?.summary
            }
            val cleanBadge: String? = if (badge != null) {
                badge.trim().take(40).ifEmpty { null }
            } else {
                existing?.space?.badge
            }
            val rawIcon = icon ?: existing?.space?.icon ?: "sparkles"
            val finalIcon = rawIcon.trim().ifEmpty { "sparkles" }
            val finalDescription = (description ?: existing?.space?.description ?: "")
                .trim()
                .take(240)

            val sp = TelosSpaceSummary(
                id = cleanId,
                name = cleanName.take(60),
                description = finalDescription,
                icon = finalIcon,
                accent = finalAccent,
                summary = cleanSummary,
                badge = cleanBadge,
                autoRefreshCron = cleanCron,
                autoRefreshPrompt = cleanPrompt,
                scheduleId = existing?.space?.scheduleId,
                version = nextVersion,
                snapshotCount = snaps.size,
                createdAt = existing?.space?.createdAt ?: now,
                updatedAt = now,
                dataUpdatedAt = if (data != null) now else (existing?.space?.dataUpdatedAt ?: now)
            )

            val captured = mapOf(
                htmlFile(dir) to captureFile(htmlFile(dir)),
                dataFile(dir) to captureFile(dataFile(dir)),
                manifestFile(dir) to captureFile(manifestFile(dir))
            )
            try {
                writeTextAtomic(htmlFile(dir), nextHtml)
                writeTextAtomic(dataFile(dir), nextData.toString())
                writeTextAtomic(manifestFile(dir), TelosJson.encodeToString(sp))
            } catch (e: Exception) {
                restoreCaptured(captured)
                if (!dirExisted) runCatching { dir.deleteRecursively() }
                throw SpaceException("保存空间失败：${e.localizedMessage ?: "写入异常"}")
            }

            TelosSpaceBundle(space = sp, html = nextHtml, data = nextData, snapshots = snaps)
        }
        emitMutation(SpaceLocalMutationKind.UPSERT, cleanId, bundle.space.updatedAt)
        return bundle
    }

    fun updateLocalSpaceData(
        id: String,
        data: JsonObject,
        mode: String = "merge",
        summary: String? = null,
        badge: String? = null
    ): TelosSpaceBundle {
        val cleanId = sanitizeId(id)
        val bundle = lock.withLock {
            val existing = readBundle(cleanId) ?: throw SpaceException("空间不存在：$id")
            val dir = dirForSpace(cleanId)

            val nextData: JsonObject = if (mode == "replace") {
                data
            } else {
                JsonObject(existing.data.toMutableMap().apply { putAll(data) })
            }

            val now = System.currentTimeMillis().toDouble()
            var sp = existing.space
            if (summary != null) {
                sp = sp.copy(summary = summary.trim().take(120).ifEmpty { null })
            }
            if (badge != null) {
                sp = sp.copy(badge = badge.trim().take(40).ifEmpty { null })
            }
            sp = sp.copy(updatedAt = now, dataUpdatedAt = now)

            val captured = mapOf(
                dataFile(dir) to captureFile(dataFile(dir)),
                manifestFile(dir) to captureFile(manifestFile(dir))
            )
            try {
                writeTextAtomic(dataFile(dir), nextData.toString())
                writeTextAtomic(manifestFile(dir), TelosJson.encodeToString(sp))
            } catch (e: Exception) {
                restoreCaptured(captured)
                throw SpaceException("保存空间数据失败：${e.localizedMessage ?: "写入异常"}")
            }

            TelosSpaceBundle(space = sp, html = existing.html, data = nextData, snapshots = existing.snapshots)
        }
        emitMutation(SpaceLocalMutationKind.UPDATE_DATA, cleanId, bundle.space.updatedAt)
        return bundle
    }

    fun rollbackLocalSpace(id: String, targetVersion: Int? = null): TelosSpaceBundle {
        val cleanId = sanitizeId(id)
        val bundle = lock.withLock {
            val existing = readBundle(cleanId) ?: throw SpaceException("空间不存在：$id")
            val dir = dirForSpace(cleanId)
            val snapDir = snapshotsDir(dir)

            val localHtmlSnaps = listSnapshots(dir).filter { snap ->
                File(snapDir, "v${snap.version}.html").exists()
            }
            if (localHtmlSnaps.isEmpty()) throw SpaceException("暂无可回滚的本地历史快照")

            val chosen = targetVersion?.let { v -> localHtmlSnaps.firstOrNull { it.version == v } } ?: localHtmlSnaps.first()
            val restoredFile = File(snapDir, "v${chosen.version}.html")
            val restoredHtml = restoredFile.readText()

            val snaps = saveLocalSnapshot(dir, existing.space.version, existing.html, "回滚至 v${chosen.version} 前备份")
            var sp = existing.space
            sp = sp.copy(
                version = sp.version + 1,
                snapshotCount = snaps.size,
                updatedAt = System.currentTimeMillis().toDouble()
            )

            val captured = mapOf(
                htmlFile(dir) to captureFile(htmlFile(dir)),
                manifestFile(dir) to captureFile(manifestFile(dir))
            )
            try {
                writeTextAtomic(htmlFile(dir), restoredHtml)
                writeTextAtomic(manifestFile(dir), TelosJson.encodeToString(sp))
            } catch (e: Exception) {
                restoreCaptured(captured)
                throw SpaceException("回滚空间失败：${e.localizedMessage ?: "写入异常"}")
            }
            TelosSpaceBundle(space = sp, html = restoredHtml, data = existing.data, snapshots = snaps)
        }
        emitMutation(SpaceLocalMutationKind.ROLLBACK, cleanId, bundle.space.updatedAt)
        return bundle
    }

    /**
     * Restore a pre-refresh bundle snapshot after a failed background refresh.
     * Recreates the space directory if the failed run deleted it.
     */
    fun restoreLocalSpaceBundleSnapshot(bundle: TelosSpaceBundle): TelosSpaceBundle? {
        val cleanId = sanitizeId(bundle.space.id)
        val restored = lock.withLock {
            val dir = dirForSpace(cleanId)
            runCatching { dir.mkdirs() }
            if (!dir.exists()) return@withLock null
            val snapDir = snapshotsDir(dir)
            if (bundle.snapshots.isNotEmpty()) {
                runCatching { snapDir.mkdirs() }
                for (snap in bundle.snapshots) {
                    runCatching {
                        writeTextAtomic(File(snapDir, "v${snap.version}.meta.json"), TelosJson.encodeToString(snap))
                    }
                }
            }
            val snaps = listSnapshots(dir)
            val manifestSpace = bundle.space.copy(snapshotCount = snaps.size)
            try {
                writeTextAtomic(htmlFile(dir), bundle.html)
                writeTextAtomic(dataFile(dir), bundle.data.toString())
                writeTextAtomic(manifestFile(dir), TelosJson.encodeToString(manifestSpace))
            } catch (_: Exception) {
                return@withLock null
            }
            TelosSpaceBundle(space = manifestSpace, html = bundle.html, data = bundle.data, snapshots = snaps)
        }
        if (restored != null) emitMutation(SpaceLocalMutationKind.UPSERT, cleanId, restored.space.updatedAt)
        return restored
    }

    fun deleteLocalSpace(id: String): Boolean {
        val cleanId = sanitizeId(id)
        val deleted = lock.withLock {
            val dir = dirForSpace(cleanId)
            if (!dir.exists()) return@withLock false
            runCatching { dir.deleteRecursively() }.getOrDefault(false)
        }
        if (deleted) emitMutation(SpaceLocalMutationKind.DELETE, cleanId)
        return deleted
    }

    fun pruneToHostIds(hostIds: Set<String>, dirtyIds: Set<String>): Unit = lock.withLock {
        val entries = rootDir.listFiles() ?: return@withLock
        for (entry in entries) {
            if (!entry.isDirectory) continue
            val sid = entry.name
            if (sid !in hostIds && sid !in dirtyIds) {
                runCatching { entry.deleteRecursively() }
            }
        }
    }

    private fun listSnapshots(dir: File): List<TelosSpaceSnapshotMeta> {
        val snapDir = snapshotsDir(dir)
        val entries = snapDir.listFiles() ?: return emptyList()
        val byVersion = linkedMapOf<Int, TelosSpaceSnapshotMeta>()
        for (file in entries) {
            if (!file.name.endsWith(".meta.json")) continue
            val meta = runCatching {
                TelosJson.decodeFromString<TelosSpaceSnapshotMeta>(file.readText())
            }.getOrNull() ?: continue
            byVersion[meta.version] = meta
        }
        return byVersion.values.sortedByDescending { it.version }
    }

    private fun saveLocalSnapshot(
        dir: File,
        version: Int,
        html: String,
        note: String?
    ): List<TelosSpaceSnapshotMeta> {
        val snapDir = snapshotsDir(dir)
        runCatching { snapDir.mkdirs() }
        runCatching { writeTextAtomic(File(snapDir, "v$version.html"), html) }
        val cleanNote = note?.takeIf { it.trim().isNotEmpty() }
        val meta = TelosSpaceSnapshotMeta(
            version = version,
            createdAt = System.currentTimeMillis().toDouble(),
            note = cleanNote
        )
        runCatching { writeTextAtomic(File(snapDir, "v$version.meta.json"), TelosJson.encodeToString(meta)) }
        val all = listSnapshots(dir)
        for (stale in all.drop(MAX_SNAPSHOTS)) {
            runCatching { File(snapDir, "v${stale.version}.html").delete() }
            runCatching { File(snapDir, "v${stale.version}.meta.json").delete() }
        }
        return listSnapshots(dir)
    }
}

// MARK: - Spaces Controller (state, sync, mutations, WS hooks, standalone refresh)

/**
 * Full Spaces runtime bound to one [TelosStore] (exposed as `TelosStore.spacesController`).
 * Owns the local sandbox storage (TelosStandalone/spaces), Compose state, host sync,
 * WS hook methods and the standalone background refresh worker.
 */
class SpacesController(val store: TelosStore) {

    private val localStorage = SpaceLocalStorage(File(store.standalone.personaDisk.baseDir, "spaces"))
    private val dirtyStateFile = File(localStorage.rootDir, ".dirty_space_ids.json")
    private val hostCache = ConcurrentHashMap<String, TelosSpaceBundle>()
    private val refreshClearJobs = ConcurrentHashMap<String, Job>()
    private val spaceMutationEpochs = ConcurrentHashMap<String, Long>()

    var spacesById by mutableStateOf<Map<String, TelosSpaceSummary>>(emptyMap())
        private set

    /** Pending deep link opened from a chat space card; consumed by SpacesTabScreen. */
    var activeSpaceIdToOpen by mutableStateOf<String?>(null)

    var spaceDataRevision by mutableStateOf(0)
        private set

    var refreshingSpaceIds by mutableStateOf<Set<String>>(emptySet())
        private set

    var syncingSpaces by mutableStateOf(false)
        private set

    val dirtySpaceIds: MutableSet<String> = linkedSetOf()

    /**
     * Optional hook for the host Activity: when a chat card calls [openSpace], let the app switch
     * to the Spaces tab (e.g. `store.selectedTab = MainTab.SPACES`) before SpacesTabScreen composes.
     * Note [openSpace] already switches to MainTab.CAPABILITIES on Android, so this is optional.
     */
    var onOpenSpacesTabRequested: (() -> Unit)? = null

    private val autoRefreshScheduler = SpaceAutoRefreshScheduler(
        store = store,
        stateFile = File(localStorage.rootDir, ".auto_refresh_state.json"),
        spacesProvider = { orderedSpaces },
        isBusy = { id -> isRefreshing(id) },
        onTrigger = { sp -> triggerAutoRefresh(sp) }
    )

    private val refreshCoordinator = SpaceRefreshCoordinator(
        store = store,
        isDirtyProvider = { id -> synchronized(dirtySpaceIds) { id in dirtySpaceIds } },
        snapshotProvider = { id -> readBundleCached(id) },
        resolveEndpoint = { resolveStandaloneEndpoint() },
        onStart = { id -> refreshingSpaceIds = refreshingSpaceIds + id },
        onFinish = { id -> finishRefreshing(id) },
        onCompleted = { id, runId -> onRefreshCompleted(id, runId) },
        onFailedRollback = { id, snapshot, runId -> rollbackFailedRefresh(id, snapshot, runId) },
        onFailureToast = { msg -> store.showToast("error", msg) }
    )

    private val localMutationListener = object : SpaceLocalMutationListener {
        override fun onSpaceLocalMutation(mutation: SpaceLocalMutation) {
            if (mutation.source === localStorage) return
            if (mutation.rootPath != localStorage.rootPath) return
            store.scope.launch { applyExternalLocalMutation(mutation) }
        }
    }
    private var removeLocalMutationListener: (() -> Unit)? = null

    init {
        loadDirtyIds()
        spacesById = localStorage.listSpaces().associateBy { it.id }
        removeLocalMutationListener = SpaceLocalMutationHub.addListener(localMutationListener)
        store.scope.coroutineContext[Job]?.invokeOnCompletion {
            removeLocalMutationListener?.invoke()
            removeLocalMutationListener = null
        }
        autoRefreshScheduler.ensureStarted()
    }

    val orderedSpaces: List<TelosSpaceSummary>
        get() = spacesById.values.sortedByDescending { it.updatedAt }

    // ---- Dirty tracking (offline merge) ----

    private fun loadDirtyIds() {
        synchronized(dirtySpaceIds) {
            dirtySpaceIds.clear()
            if (!dirtyStateFile.exists()) return
            runCatching {
                val list = TelosJson.decodeFromString<List<String>>(dirtyStateFile.readText())
                dirtySpaceIds.addAll(list)
            }
        }
    }

    private fun persistDirtyIds() {
        synchronized(dirtySpaceIds) {
            runCatching {
                localStorage.rootDir.mkdirs()
                val payload = TelosJson.encodeToString(dirtySpaceIds.toList())
                val tmp = File(localStorage.rootDir, ".dirty_space_ids.json.tmp")
                tmp.writeText(payload)
                if (!tmp.renameTo(dirtyStateFile)) {
                    dirtyStateFile.writeText(payload)
                    tmp.delete()
                }
            }
        }
    }

    private fun snapshotDirtyIds(): Set<String> = synchronized(dirtySpaceIds) { dirtySpaceIds.toSet() }

    private fun bumpSpaceMutationEpoch(id: String) {
        val clean = SpaceLocalStorage.sanitizeId(id)
        spaceMutationEpochs.merge(clean, 1L) { a, b -> a + b }
    }

    private fun spaceMutationEpoch(id: String): Long =
        spaceMutationEpochs[SpaceLocalStorage.sanitizeId(id)] ?: 0L

    private fun markDirty(id: String) {
        val clean = SpaceLocalStorage.sanitizeId(id)
        val changed = synchronized(dirtySpaceIds) { dirtySpaceIds.add(clean) }
        if (changed) persistDirtyIds()
    }

    private fun clearDirty(id: String) {
        val clean = SpaceLocalStorage.sanitizeId(id)
        val removed = synchronized(dirtySpaceIds) { dirtySpaceIds.remove(clean) }
        if (removed) persistDirtyIds()
    }

    /** Bundles of locally-edited spaces waiting to be merged back to the host on reconnect. */
    fun pendingDirtySpaceBundles(): List<TelosSpaceBundle> {
        val ids = snapshotDirtyIds()
        if (ids.isEmpty()) return emptyList()
        return ids.mapNotNull { sid -> runCatching { localStorage.readBundle(sid) }.getOrNull() }
    }

    /** Called by host sync after a merge succeeds; clears dirty markers persisted locally. */
    fun clearDirtySpaceIds(ids: Collection<String>? = null) {
        if (ids == null) {
            val had = synchronized(dirtySpaceIds) {
                val nonEmpty = dirtySpaceIds.isNotEmpty()
                dirtySpaceIds.clear()
                nonEmpty
            }
            if (had) persistDirtyIds()
            return
        }
        val changed = synchronized(dirtySpaceIds) {
            var any = false
            for (id in ids) any = dirtySpaceIds.remove(SpaceLocalStorage.sanitizeId(id)) || any
            any
        }
        if (changed) persistDirtyIds()
    }

    /** True while a manual or automatic standalone refresh for this space is in flight. */
    fun isRefreshing(id: String): Boolean {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        return cleanId in refreshingSpaceIds || refreshCoordinator.isActive(cleanId)
    }

    /**
     * Lifecycle hook for MainActivity (also called by SpacesTabScreen/SpaceDetailScreen).
     * Idempotent: starts the standalone auto-refresh loop when foregrounded and, in host
     * mode, makes sure the local scheduler stays idle.
     */
    fun onAppResumed() {
        if (store.isPaired || store.api != null) {
            autoRefreshScheduler.suspendForHostMode()
            refreshCoordinator.cancelAll()
            return
        }
        autoRefreshScheduler.ensureStarted()
    }

    /** Explicit start hook for hosts that do not want to depend on screen composition. */
    fun startStandaloneAutoRefresh() {
        if (store.isPaired || store.api != null) return
        autoRefreshScheduler.ensureStarted()
    }

    fun stopStandaloneAutoRefresh() {
        autoRefreshScheduler.stop()
    }

    /** Cancel a running standalone background refresh for the given space (user cancel). */
    fun cancelSpaceRefresh(id: String): Boolean {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        val cancelled = refreshCoordinator.cancel(cleanId)
        if (cancelled) finishRefreshing(cleanId)
        return cancelled
    }

    private fun triggerAutoRefresh(sp: TelosSpaceSummary) {
        if (store.isPaired || store.api != null) return
        val cleanId = SpaceLocalStorage.sanitizeId(sp.id)
        if (isRefreshing(cleanId)) return
        val started = refreshCoordinator.start(
            spaceId = cleanId,
            action = "auto_refresh",
            payload = null,
            autoRefreshPrompt = sp.autoRefreshPrompt,
            notifyUser = false
        )
        if (!started) {
            // Model not configured / space gone: stay silent and wait for the next cron slot.
        }
    }

    private suspend fun onRefreshCompleted(spaceId: String, runId: String) {
        // Tool dispatch writes through SpaceLocalStorage and notifies via the mutation hub;
        // re-read as a safety net so state/cache is never stale when a worker completes.
        val disk = runCatching {
            withContext(Dispatchers.IO) { localStorage.readBundle(spaceId) }
        }.getOrNull() ?: return
        val cached = spacesById[spaceId]
        if (cached != disk.space) {
            cacheBundle(disk)
            spacesById = spacesById + (disk.space.id to disk.space)
            autoRefreshScheduler.onSpacesChanged()
            bumpSpaceDataRevision()
        }
    }

    private suspend fun rollbackFailedRefresh(
        spaceId: String,
        snapshot: SpaceRefreshSnapshot,
        runId: String?
    ) {
        bumpSpaceMutationEpoch(spaceId)
        val restored = runCatching {
            withContext(Dispatchers.IO) { localStorage.restoreLocalSpaceBundleSnapshot(snapshot.bundle) }
        }.getOrNull() ?: return
        bumpSpaceMutationEpoch(spaceId)
        cacheBundle(restored)
        spacesById = spacesById + (restored.space.id to restored.space)
        if (snapshot.wasDirty) markDirty(restored.space.id) else clearDirty(restored.space.id)
        autoRefreshScheduler.onSpacesChanged()
        bumpSpaceDataRevision()
    }

    private suspend fun applyExternalLocalMutation(mutation: SpaceLocalMutation) {
        // Standalone engine tool dispatch writes through its own SpaceLocalStorage instance;
        // when host-paired we ignore standalone mutations to keep host/standalone spaces isolated.
        if (store.isPaired || store.api != null) return
        val cleanId = SpaceLocalStorage.sanitizeId(mutation.spaceId)
        if (mutation.kind == SpaceLocalMutationKind.DELETE) {
            bumpSpaceMutationEpoch(cleanId)
            refreshCoordinator.cancel(cleanId)
            finishRefreshing(cleanId)
            refreshClearJobs.remove(cleanId)?.cancel()
            evictHost(cleanId)
            autoRefreshScheduler.onSpaceRemoved(cleanId)
            clearDirty(cleanId)
            if (spacesById.containsKey(cleanId)) {
                spacesById = spacesById - cleanId
                bumpSpaceDataRevision()
            }
            return
        }
        val epochAtStart = spaceMutationEpoch(cleanId)
        val bundle = runCatching {
            withContext(Dispatchers.IO) { localStorage.readBundle(cleanId) }
        }.getOrNull()
        if (epochAtStart != spaceMutationEpoch(cleanId)) return
        if (bundle == null) {
            // Manifest disappeared mid-write: treat as delete on next refresh.
            return
        }
        val expectedAt = mutation.updatedAt
        if (expectedAt != null && kotlin.math.abs(bundle.space.updatedAt - expectedAt) > 0.001) {
            // A newer write or a rollback superseded this queued notification.
            return
        }
        cacheBundle(bundle)
        val prev = spacesById[cleanId]
        spacesById = spacesById + (bundle.space.id to bundle.space)
        markDirty(bundle.space.id)
        autoRefreshScheduler.onSpacesChanged()
        if (prev != bundle.space) bumpSpaceDataRevision()
    }

    // ---- Host-scoped bundle cache ----

    private fun cacheBundle(bundle: TelosSpaceBundle) {
        val host = SpaceHostPolicy.hostFor(bundle.space.id)
        if (SpaceHostPolicy.hostMatches(host, bundle.space.id)) {
            hostCache[host] = bundle
        }
    }

    private fun evictHost(spaceId: String) {
        hostCache.remove(SpaceHostPolicy.hostFor(spaceId))
    }

    /** Read latest cached bundle for a space (thread-safe, host-keyed cache). */
    fun readBundleCached(id: String): TelosSpaceBundle? {
        val sanitized = SpaceLocalStorage.sanitizeId(id)
        val host = SpaceHostPolicy.hostFor(sanitized)
        val cached = hostCache[host]
        if (cached != null && SpaceHostPolicy.hostFor(cached.space.id) == host) return cached
        val loaded = localStorage.readBundle(sanitized) ?: return null
        if (SpaceHostPolicy.hostFor(loaded.space.id) == host) cacheBundle(loaded)
        return loaded
    }

    /** WebView entry point: refuses to read another host's cache. */
    fun readBundleForHost(host: String?, spaceId: String): TelosSpaceBundle? {
        if (!SpaceHostPolicy.hostMatches(host, spaceId)) return null
        return readBundleCached(spaceId)
    }

    /** Reload list from disk (used when switching back to standalone mode). */
    fun reloadLocalSpaces() {
        hostCache.clear()
        spacesById = localStorage.listSpaces().associateBy { it.id }
        autoRefreshScheduler.onSpacesChanged()
    }

    fun bumpSpaceDataRevision() {
        spaceDataRevision += 1
    }

    // ---- Local mutations (also used by standalone tools) ----

    fun upsertLocalSpace(
        id: String? = null,
        name: String,
        description: String? = null,
        icon: String? = null,
        accent: String? = null,
        summary: String? = null,
        badge: String? = null,
        html: String? = null,
        data: JsonObject? = null,
        autoRefreshCron: String? = null,
        autoRefreshPrompt: String? = null,
        note: String? = null
    ): TelosSpaceBundle {
        val bundle = localStorage.upsertLocalSpace(
            id = id,
            name = name,
            description = description,
            icon = icon,
            accent = accent,
            summary = summary,
            badge = badge,
            html = html,
            data = data,
            autoRefreshCron = autoRefreshCron,
            autoRefreshPrompt = autoRefreshPrompt,
            note = note
        )
        bumpSpaceMutationEpoch(bundle.space.id)
        cacheBundle(bundle)
        spacesById = spacesById + (bundle.space.id to bundle.space)
        markDirty(bundle.space.id)
        autoRefreshScheduler.onSpacesChanged()
        bumpSpaceDataRevision()
        return bundle
    }

    // ---- Host sync / CRUD ----

    suspend fun syncAllSpaceBundlesFromHost() {
        val api = store.api ?: return
        // Host mode owns background refresh; stop any local standalone workers first.
        refreshCoordinator.cancelAll()
        autoRefreshScheduler.suspendForHostMode()
        syncingSpaces = true
        try {
            val rawBundles: List<TelosSpaceBundle> = runCatching {
                api.request<List<TelosSpaceBundle>>("/api/spaces/bundles", timeoutSec = 15)
            }.getOrNull() ?: return
            val bundles = rawBundles.map { b ->
                val sid = SpaceLocalStorage.sanitizeId(b.space.id)
                if (b.space.id == sid) b else b.copy(space = b.space.copy(id = sid))
            }
            val dirtySnapshot = snapshotDirtyIds()
            val next = spacesById.toMutableMap()
            withContext(Dispatchers.IO) {
                for (bundle in bundles) {
                    val sid = bundle.space.id
                    val keepLocalDirty = sid in dirtySnapshot &&
                        (localStorage.readBundle(sid)?.space?.updatedAt ?: 0.0) > bundle.space.updatedAt
                    if (keepLocalDirty) continue
                    runCatching { localStorage.saveMirroredBundle(bundle) }
                }
                val hostIds = bundles.map { it.space.id }.toSet()
                runCatching { localStorage.pruneToHostIds(hostIds, dirtySnapshot) }
            }
            for (bundle in bundles) {
                val sid = bundle.space.id
                val localDirtySp = if (sid in dirtySnapshot) next[sid] else null
                if (localDirtySp != null && localDirtySp.updatedAt > bundle.space.updatedAt) {
                    next[sid] = localDirtySp
                    continue
                }
                cacheBundle(bundle)
                next[sid] = bundle.space
            }
            spacesById = next
            bumpSpaceDataRevision()
        } finally {
            syncingSpaces = false
        }
    }

    suspend fun mirrorSingleSpaceBundleFromHost(id: String) {
        val api = store.api ?: return
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        val raw: TelosSpaceBundle = runCatching {
            api.request<TelosSpaceBundle>("/api/spaces/$cleanId", timeoutSec = 10)
        }.getOrNull() ?: return
        val bundle = if (raw.space.id == cleanId) raw else raw.copy(space = raw.space.copy(id = cleanId))
        val dirty = synchronized(dirtySpaceIds) { cleanId in dirtySpaceIds }
        if (dirty) {
            val local = withContext(Dispatchers.IO) { runCatching { localStorage.readBundle(cleanId) }.getOrNull() }
            if (local != null && local.space.updatedAt > bundle.space.updatedAt) {
                // Keep the newer local draft until it is merged back to the host.
                cacheBundle(local)
                if (spacesById[cleanId] != local.space) {
                    spacesById = spacesById + (cleanId to local.space)
                    bumpSpaceDataRevision()
                }
                return
            }
        }
        withContext(Dispatchers.IO) {
            runCatching { localStorage.saveMirroredBundle(bundle) }
        }
        cacheBundle(bundle)
        if (spacesById[cleanId] != bundle.space) {
            spacesById = spacesById + (cleanId to bundle.space)
            bumpSpaceDataRevision()
        }
    }

    suspend fun loadSpaceBundle(id: String, preferNetwork: Boolean = true): TelosSpaceBundle? {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        val api = store.api
        if (preferNetwork && api != null) {
            val raw: TelosSpaceBundle? = runCatching {
                api.request<TelosSpaceBundle>("/api/spaces/$cleanId", timeoutSec = 10)
            }.getOrNull()
            if (raw != null) {
                val remote = if (raw.space.id == cleanId) raw else raw.copy(space = raw.space.copy(id = cleanId))
                val dirty = synchronized(dirtySpaceIds) { cleanId in dirtySpaceIds }
                if (dirty) {
                    val local = withContext(Dispatchers.IO) {
                        runCatching { localStorage.readBundle(cleanId) }.getOrNull()
                    }
                    if (local != null && local.space.updatedAt > remote.space.updatedAt) {
                        cacheBundle(local)
                        spacesById = spacesById + (cleanId to local.space)
                        return local
                    }
                }
                withContext(Dispatchers.IO) {
                    runCatching { localStorage.saveMirroredBundle(remote) }
                }
                cacheBundle(remote)
                spacesById = spacesById + (cleanId to remote.space)
                return remote
            }
        }
        return readBundleCached(cleanId)
    }

    suspend fun updateSpaceData(
        id: String,
        data: JsonObject,
        mode: String = "merge",
        summary: String? = null,
        badge: String? = null
    ): TelosSpaceBundle? {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        val api = store.api
        if (api != null) {
            val body = TelosJson.encodeToString(UpdateSpaceDataPayload(data, mode, summary, badge))
            val raw: TelosSpaceBundle? = runCatching {
                api.request<TelosSpaceBundle>("/api/spaces/$cleanId/data", "PATCH", body)
            }.getOrNull()
            if (raw != null) {
                val updated = if (raw.space.id == cleanId) raw else raw.copy(space = raw.space.copy(id = cleanId))
                withContext(Dispatchers.IO) {
                    runCatching { localStorage.saveMirroredBundle(updated) }
                }
                bumpSpaceMutationEpoch(updated.space.id)
                cacheBundle(updated)
                clearDirty(cleanId)
                spacesById = spacesById + (updated.space.id to updated.space)
                bumpSpaceDataRevision()
                return updated
            }
            // Fall back to local offline update & mark dirty for reconnect merge
        }
        return try {
            val updated = withContext(Dispatchers.IO) {
                localStorage.updateLocalSpaceData(cleanId, data, mode, summary, badge)
            }
            bumpSpaceMutationEpoch(updated.space.id)
            cacheBundle(updated)
            markDirty(updated.space.id)
            spacesById = spacesById + (updated.space.id to updated.space)
            bumpSpaceDataRevision()
            updated
        } catch (_: Exception) {
            null
        }
    }

    suspend fun triggerSpaceAction(
        id: String,
        action: String = "refresh",
        payload: JsonObject? = null
    ): SpaceActionResult {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        val api = store.api
        if (api != null) {
            refreshingSpaceIds = refreshingSpaceIds + cleanId
            return try {
                val body = TelosJson.encodeToString(SpaceActionPayload(action, payload))
                val resp: SpaceActionResponse = api.request<SpaceActionResponse>(
                    "/api/spaces/$cleanId/action",
                    "POST",
                    body,
                    timeoutSec = 15
                )
                val msg = resp.message?.takeIf { it.isNotBlank() } ?: "正在后台刷新数据…"
                if (!resp.ok) {
                    refreshingSpaceIds = refreshingSpaceIds - cleanId
                    store.showToast("error", msg)
                    return SpaceActionResult(false, msg)
                }
                store.showToast("info", msg)
                // Auto-clear spinner fallback after 30s if WS event missed
                scheduleRefreshClear(cleanId, 30_000L)
                SpaceActionResult(true, msg)
            } catch (e: Exception) {
                refreshingSpaceIds = refreshingSpaceIds - cleanId
                handleSpaceApiError(e)
                SpaceActionResult(false, e.localizedMessage ?: "操作失败")
            }
        }
        val spName = spacesById[cleanId]?.name ?: cleanId
        if (refreshCoordinator.isActive(cleanId)) {
            return SpaceActionResult(true, "「$spName」正在后台刷新中…")
        }
        refreshingSpaceIds = refreshingSpaceIds + cleanId
        val prompt = spacesById[cleanId]?.autoRefreshPrompt
        val started = refreshCoordinator.start(
            spaceId = cleanId,
            action = action,
            payload = payload,
            autoRefreshPrompt = prompt,
            notifyUser = true
        )
        if (started) {
            store.showToast("info", "正在后台刷新「$spName」…")
            return SpaceActionResult(true, "正在后台刷新「$spName」")
        }
        refreshingSpaceIds = refreshingSpaceIds - cleanId
        return SpaceActionResult(false, "请先在「设置 → 模型接口」配置可用模型密钥")
    }

    suspend fun rollbackSpace(id: String, version: Int? = null): TelosSpaceBundle? {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        // Rolling back changes the active version; stop any in-flight refresh for this space.
        refreshCoordinator.cancel(cleanId)
        finishRefreshing(cleanId)
        val api = store.api
        if (api != null) {
            return try {
                val body = TelosJson.encodeToString(SpaceRollbackPayload(version))
                val raw: TelosSpaceBundle = api.request<TelosSpaceBundle>(
                    "/api/spaces/$cleanId/rollback",
                    "POST",
                    body
                )
                val restored = if (raw.space.id == cleanId) raw else raw.copy(space = raw.space.copy(id = cleanId))
                withContext(Dispatchers.IO) {
                    runCatching { localStorage.saveMirroredBundle(restored) }
                }
                cacheBundle(restored)
                clearDirty(cleanId)
                spacesById = spacesById + (restored.space.id to restored.space)
                bumpSpaceDataRevision()
                store.showToast("info", "已回滚「${restored.space.name}」至 v${restored.space.version}")
                restored
            } catch (e: Exception) {
                handleSpaceApiError(e)
                null
            }
        } else {
            return try {
                val restored = withContext(Dispatchers.IO) {
                    localStorage.rollbackLocalSpace(cleanId, version)
                }
                bumpSpaceMutationEpoch(restored.space.id)
                cacheBundle(restored)
                markDirty(restored.space.id)
                spacesById = spacesById + (restored.space.id to restored.space)
                autoRefreshScheduler.onSpacesChanged()
                bumpSpaceDataRevision()
                store.showToast("info", "已回滚「${restored.space.name}」至 v${restored.space.version}")
                restored
            } catch (e: Exception) {
                store.showToast("error", e.localizedMessage ?: "回滚失败")
                null
            }
        }
    }

    suspend fun deleteSpace(id: String): Boolean {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        val name = spacesById[cleanId]?.name ?: "该空间"
        // Cancel any running standalone worker before deleting so it cannot keep running
        // against a vanished space or recreate files.
        refreshCoordinator.cancel(cleanId)
        finishRefreshing(cleanId)
        refreshClearJobs.remove(cleanId)?.cancel()
        bumpSpaceMutationEpoch(cleanId)
        val api = store.api
        if (api != null) {
            return try {
                api.requestVoid("/api/spaces/$cleanId", "DELETE")
                spacesById = spacesById - cleanId
                clearDirty(cleanId)
                evictHost(cleanId)
                autoRefreshScheduler.onSpaceRemoved(cleanId)
                withContext(Dispatchers.IO) { runCatching { localStorage.deleteLocalSpace(cleanId) } }
                bumpSpaceDataRevision()
                store.showToast("info", "已删除空间：$name")
                true
            } catch (e: Exception) {
                handleSpaceApiError(e)
                false
            }
        } else {
            withContext(Dispatchers.IO) { runCatching { localStorage.deleteLocalSpace(cleanId) } }
            spacesById = spacesById - cleanId
            clearDirty(cleanId)
            evictHost(cleanId)
            autoRefreshScheduler.onSpaceRemoved(cleanId)
            bumpSpaceDataRevision()
            store.showToast("info", "已删除空间：$name")
            return true
        }
    }

    private fun handleSpaceApiError(e: Throwable) {
        if (e is TelosApiError.Unauthorized) {
            store.authLocked = true
            store.authLockMessage = e.message
            store.stopWebSocket()
        } else {
            store.showToast("error", e.localizedMessage ?: "操作失败")
        }
    }

    private fun scheduleRefreshClear(spaceId: String, delayMs: Long) {
        refreshClearJobs.remove(spaceId)?.cancel()
        val job = store.scope.launch {
            delay(delayMs)
            refreshingSpaceIds = refreshingSpaceIds - spaceId
            refreshClearJobs.remove(spaceId)
        }
        refreshClearJobs[spaceId] = job
    }

    private fun finishRefreshing(spaceId: String) {
        refreshClearJobs.remove(spaceId)?.cancel()
        refreshingSpaceIds = refreshingSpaceIds - spaceId
    }

    // ---- Open from chat card / bridge ----

    fun openSpace(id: String) {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        activeSpaceIdToOpen = cleanId
        // On Android the Spaces tab is CAPABILITIES; switch directly so card taps never dead-end.
        store.selectedTab = MainTab.CAPABILITIES
        onOpenSpacesTabRequested?.invoke()
    }

    fun openChatFromSpace(space: TelosSpaceSummary, prompt: String, autoSend: Boolean) {
        val trimmed = prompt.trim()
        if (trimmed.isEmpty()) return
        store.mainSession?.let { store.activeSessionId = it.id }
        store.selectedTab = MainTab.CHAT
        if (autoSend) {
            store.scope.launch {
                runCatching { store.sendMessage(trimmed, emptyList()) }
            }
        } else {
            store.draftInjectionText = trimmed
        }
    }

    // ---- WS / host state hooks (called from TelosStore integration) ----

    /** Merge host WireState.spaces (if integrator adds `spaces` to WireState) mirroring iOS rules. */
    fun applyHostWireSpaces(hostSpaces: List<TelosSpaceSummary>) {
        // Host took over: never let in-flight standalone workers or the local cron scheduler run.
        refreshCoordinator.cancelAll()
        autoRefreshScheduler.suspendForHostMode()
        val merged = hostSpaces.associateBy { SpaceLocalStorage.sanitizeId(it.id) }.toMutableMap()
        for (sid in snapshotDirtyIds()) {
            val dirtySp = spacesById[sid] ?: continue
            val hostSp = merged[sid]
            if (hostSp == null || dirtySp.updatedAt >= hostSp.updatedAt) {
                merged[sid] = dirtySp
            }
        }
        if (merged != spacesById) {
            spacesById = merged
            bumpSpaceDataRevision()
        }
    }

    fun onWsSpaceUpsert(space: TelosSpaceSummary) {
        val cleanId = SpaceLocalStorage.sanitizeId(space.id)
        val normalized = if (space.id == cleanId) space else space.copy(id = cleanId)
        refreshCoordinator.cancel(cleanId)
        finishRefreshing(cleanId)
        val dirty = synchronized(dirtySpaceIds) { cleanId in dirtySpaceIds }
        val local = if (dirty) spacesById[cleanId] else null
        if (local != null && local.updatedAt > normalized.updatedAt) {
            // Preserve the newer local dirty draft; host update will be merged after push.
            return
        }
        val prev = spacesById[cleanId]
        spacesById = spacesById + (cleanId to normalized)
        if (prev == null || prev.version != normalized.version ||
            prev.dataUpdatedAt != normalized.dataUpdatedAt || prev.updatedAt != normalized.updatedAt ||
            prev.summary != normalized.summary || prev.badge != normalized.badge
        ) {
            bumpSpaceDataRevision()
        }
        store.scope.launch {
            runCatching { mirrorSingleSpaceBundleFromHost(cleanId) }
        }
    }

    fun onWsSpaceRemoved(id: String) {
        val cleanId = SpaceLocalStorage.sanitizeId(id)
        refreshCoordinator.cancel(cleanId)
        finishRefreshing(cleanId)
        spacesById = spacesById - id - cleanId
        evictHost(cleanId)
        clearDirty(cleanId)
        autoRefreshScheduler.onSpaceRemoved(cleanId)
        store.scope.launch {
            withContext(Dispatchers.IO) { runCatching { localStorage.deleteLocalSpace(cleanId) } }
        }
        bumpSpaceDataRevision()
    }

    /**
     * Convenience dispatcher for harness WS events. Wire into TelosStore.applyHarnessEvent:
     *   "space.upsert", "space.removed", and optionally "tool.finished" (space_* tools).
     * Returns true when the event was a space event.
     */
    fun handleHarnessEvent(type: String, payload: JsonElement): Boolean {
        when (type) {
            "space.upsert" -> {
                val sp = runCatching {
                    TelosJson.decodeFromJsonElement(TelosSpaceSummary.serializer(), payload)
                }.getOrNull() ?: return false
                onWsSpaceUpsert(sp)
                return true
            }
            "space.removed" -> {
                val id = (payload as? JsonObject)?.get("id")?.let { prim ->
                    (prim as? JsonPrimitive)?.takeIf { it.isString }?.content
                } ?: return false
                onWsSpaceRemoved(id)
                return true
            }
            "tool.finished" -> {
                val obj = payload as? JsonObject ?: return false
                val name = (obj["name"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return false
                if (name !in SPACE_TOOL_NAMES) return false
                val args = obj["args"] as? JsonObject
                val uiSpaceId = ((obj["ui"] as? JsonObject)?.get("space") as? JsonObject)
                    ?.get("id")?.let { (it as? JsonPrimitive)?.contentOrNull }
                val spaceId = (args?.get("id") as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: uiSpaceId
                if (!spaceId.isNullOrBlank()) {
                    val cleanId = SpaceLocalStorage.sanitizeId(spaceId)
                    refreshClearJobs.remove(cleanId)?.cancel()
                    refreshingSpaceIds = refreshingSpaceIds - cleanId
                    if (name == "space_delete") {
                        onWsSpaceRemoved(cleanId)
                    } else {
                        store.scope.launch {
                            runCatching { mirrorSingleSpaceBundleFromHost(cleanId) }
                        }
                    }
                }
                return true
            }
        }
        return false
    }

    // ---- Sanitized context for window.telos.queryContext (secret-free) ----

    suspend fun querySanitizedSpaceContext(scope: String): JsonObject {
        val clean = scope.trim().lowercase()
        val includeAll = clean.isEmpty() || clean == "all"
        val secretKeyRegex = Regex(
            "(secret|token|password|passwd|apikey|api_key|private_key|credential)",
            RegexOption.IGNORE_CASE
        )

        val out = linkedMapOf<String, JsonElement>()

        if (includeAll || clean == "resources") {
            out["resources"] = buildJsonArray {
                for (r in store.orderedResources) {
                    add(buildJsonObject {
                        put("id", r.id)
                        put("kind", r.kind)
                        put("categoryLabel", r.kindLabel)
                        put("name", r.name)
                        put("description", r.description)
                        put("tags", buildJsonArray { r.tags.forEach { add(it) } })
                        put("online", r.online)
                        put("updatedAt", r.updatedAt)
                        r.icon?.let { put("icon", it) }
                        val resourceFields = r.fields
                        if (resourceFields != null && r.kind != "api_key") {
                            val safeFields = linkedMapOf<String, JsonElement>()
                            for ((k, v) in resourceFields) {
                                if (secretKeyRegex.containsMatchIn(k)) continue
                                safeFields[k] = JsonPrimitive(v)
                            }
                            if (safeFields.isNotEmpty()) put("fields", JsonObject(safeFields))
                        }
                    })
                }
            }
        }

        if (includeAll || clean == "tasks") {
            out["tasks"] = buildJsonArray {
                for (t in store.orderedTasks) {
                    add(buildJsonObject {
                        put("id", t.id)
                        put("title", t.title)
                        put("objective", t.objective)
                        put("phase", t.phase)
                        put("updatedAt", t.updatedAt)
                    })
                }
            }
        }

        if (includeAll || clean == "schedules") {
            out["schedules"] = buildJsonArray {
                for (sc in store.orderedSchedules) {
                    add(buildJsonObject {
                        put("id", sc.id)
                        put("name", sc.name)
                        put("cron", sc.cron)
                        put("enabled", sc.enabled)
                        put("lastStatus", sc.lastStatus)
                        sc.lastRunAt?.let { put("lastRunAt", it) }
                        sc.nextRunAt?.let { put("nextRunAt", it) }
                    })
                }
            }
        }

        if (includeAll || clean == "spaces") {
            out["spaces"] = buildJsonArray {
                for (sp in orderedSpaces) {
                    add(buildJsonObject {
                        put("id", sp.id)
                        put("name", sp.name)
                        put("description", sp.description)
                        put("icon", sp.icon)
                        put("version", sp.version)
                        put("updatedAt", sp.updatedAt)
                        put("dataUpdatedAt", sp.dataUpdatedAt)
                        sp.summary?.let { put("summary", it) }
                        sp.badge?.let { put("badge", it) }
                        sp.autoRefreshCron?.let { put("autoRefreshCron", it) }
                    })
                }
            }
        }

        return JsonObject(out)
    }

    // ---- Standalone background space action (full streaming engine tool loop) ----

    /**
     * Starts a standalone background refresh for [spaceId] on the device's local engine.
     * Delegates to [LocalStandaloneEngine.runSilentWorker] so the background model runs the
     * full engine tool loop (streaming SSE, retries, approvals policy, space/web/resource
     * tools wired by engine dispatch) instead of a bespoke non-streaming mini-loop.
     *
     * Returns false when host-paired, model key missing, space missing, or a run is already active.
     */
    fun runSpaceActionInBackground(
        spaceId: String,
        action: String,
        payload: JsonObject? = null
    ): Boolean {
        if (store.isPaired || store.api != null) return false
        val cleanId = SpaceLocalStorage.sanitizeId(spaceId)
        val prompt = spacesById[cleanId]?.autoRefreshPrompt
        return refreshCoordinator.start(
            spaceId = cleanId,
            action = action,
            payload = payload,
            autoRefreshPrompt = prompt,
            notifyUser = true
        )
    }

    private fun resolveStandaloneEndpoint(): ModelEndpointView? {
        val enabled = store.standalone.models.filter { it.enabled }
        if (enabled.isEmpty()) return null
        val defId = store.standalone.defaultModelId
        return enabled.firstOrNull { it.id == defId } ?: enabled.firstOrNull()
    }
}

private val SPACE_TOOL_NAMES = setOf(
    "space_upsert", "space_update_data", "space_read", "space_list", "space_rollback", "space_delete"
)

// MARK: - Bridge dispatch (restricted window.telos methods, secret-free)

data class SpaceBridgeResult(
    val ok: Boolean,
    val value: JsonElement
)

/**
 * Handles the narrow native bridge surface for a single Space. Never exposes filesystem,
 * URL loading, arbitrary intent or device APIs; only the exact iOS-compatible method set.
 */
class SpaceBridgeDispatcher(
    private val store: TelosStore,
    private val controller: SpacesController,
    private val spaceId: String
) {
    suspend fun dispatch(
        method: String,
        params: JsonObject,
        onOpenChat: (String, Boolean) -> Unit,
        onHaptic: (String) -> Unit
    ): SpaceBridgeResult {
        return when (method) {
            "getData" -> {
                val bundle = withContext(Dispatchers.IO) { controller.readBundleCached(spaceId) }
                SpaceBridgeResult(true, bundle?.data ?: JsonObject(emptyMap()))
            }
            "setData" -> {
                val data = params["data"] as? JsonObject
                    ?: return SpaceBridgeResult(false, JsonPrimitive("data 必须是 JSON 对象"))
                val modeRaw = (params["mode"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val mode = if (modeRaw == "replace") "replace" else "merge"
                val summary = (params["summary"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val badge = (params["badge"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val updated = controller.updateSpaceData(
                    id = spaceId,
                    data = data,
                    mode = mode,
                    summary = summary,
                    badge = badge
                )
                if (updated != null) {
                    SpaceBridgeResult(true, updated.data)
                } else {
                    SpaceBridgeResult(false, JsonPrimitive("保存空间数据失败"))
                }
            }
            "queryContext" -> {
                val scope = (params["scope"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "all"
                val ctx = controller.querySanitizedSpaceContext(scope)
                SpaceBridgeResult(true, ctx)
            }
            "runAction" -> {
                val actionRaw = (params["action"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                val action = if (actionRaw.isNullOrEmpty()) "refresh" else actionRaw
                val payload = params["payload"] as? JsonObject
                val res = controller.triggerSpaceAction(spaceId, action, payload)
                SpaceBridgeResult(
                    res.ok,
                    buildJsonObject {
                        put("ok", res.ok)
                        put("message", res.message)
                    }
                )
            }
            "openChat" -> {
                val prompt = (params["prompt"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?.trim().orEmpty()
                val autoSend = (params["autoSend"] as? JsonPrimitive)?.booleanOrNull ?: true
                if (prompt.isNotEmpty()) {
                    onOpenChat(prompt, autoSend)
                }
                SpaceBridgeResult(true, buildJsonObject { put("ok", true) })
            }
            "toast" -> {
                val text = (params["text"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?.trim().orEmpty()
                val level = (params["level"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "info"
                if (text.isNotEmpty()) {
                    store.showToast(level, text)
                }
                SpaceBridgeResult(true, buildJsonObject { put("ok", true) })
            }
            "haptic" -> {
                val style = ((params["style"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: "light").lowercase()
                onHaptic(style)
                SpaceBridgeResult(true, buildJsonObject { put("ok", true) })
            }
            else -> SpaceBridgeResult(false, JsonPrimitive("不支持的 Bridge 方法：$method"))
        }
    }
}