package ai.telos.mobile.core

import ai.telos.mobile.MainActivity
import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.Calendar
import java.util.TimeZone
import java.util.UUID

@Serializable
data class NoticePreferences(
    val enabled: Boolean = false,
    val main: Boolean = true,
    val side: Boolean = true,
    val reports: Boolean = true,
    val failures: Boolean = true,
    val approvals: Boolean = true,
    val sound: Boolean = true,
    val badge: Boolean = true,
    val preview: Boolean = true,
    val quiet: Boolean = false,
    val start: Int = 22,
    val end: Int = 8,
    val muted: Set<String> = emptySet(),
    val due: Set<String> = emptySet()
) {
    /** 静音时段只关闭声音，仍然正常弹出通知（与 iOS 一致，start == end 视为全天静音）。 */
    fun silentAt(hour: Int): Boolean {
        if (!quiet) return false
        val h = ((hour % 24) + 24) % 24
        return if (start < end) h in start until end else h >= start || h < end
    }
}

@Serializable
data class ReminderRule(
    val id: String = "local-" + UUID.randomUUID().toString().lowercase(),
    val title: String,
    val timeMs: Long,
    val cadence: String = "once",
    val enabled: Boolean = true,
    val zone: String = TimeZone.getDefault().id,
    val weekday: Int? = null
) {
    fun zoneId(): ZoneId = resolveNoticeZone(zone)

    fun isoWeekday(): Int {
        weekday?.let { if (it in 1..7) return it }
        return Instant.ofEpochMilli(timeMs).atZone(zoneId()).dayOfWeek.value
    }

    fun next(afterMillis: Long = System.currentTimeMillis()): Long? {
        if (!enabled) return null
        val z = zoneId()
        val now = Instant.ofEpochMilli(afterMillis).atZone(z)
        val base = Instant.ofEpochMilli(timeMs).atZone(z)
        val h = base.hour
        val m = base.minute
        return when (cadence) {
            "once" -> {
                // 与 iOS DateComponents(second = 0) 一致，忽略秒/毫秒。
                val trigger = base.toLocalDate().atTime(h, m).atZone(z).toInstant().toEpochMilli()
                if (trigger > afterMillis) trigger else null
            }
            "daily" -> {
                var candidate = now.toLocalDate().atTime(h, m).atZone(z)
                if (!candidate.isAfter(now)) candidate = candidate.plusDays(1)
                candidate.toInstant().toEpochMilli()
            }
            "weekly" -> {
                val dow = DayOfWeek.of(isoWeekday().coerceIn(1, 7))
                var candidate = now.toLocalDate()
                    .with(TemporalAdjusters.nextOrSame(dow))
                    .atTime(h, m)
                    .atZone(z)
                if (!candidate.isAfter(now)) candidate = candidate.plusWeeks(1)
                candidate.toInstant().toEpochMilli()
            }
            else -> null
        }
    }

    /** 与 iOS 一致：仅一次且时间已过视为到期，暂停中的未来一次性提醒仍可重新开启。 */
    fun expired(nowMillis: Long = System.currentTimeMillis()): Boolean =
        cadence == "once" && timeMs <= nowMillis

    /** 与 iOS ReminderRule.cron 一致：本地时间转为 5 段 cron，星期日为 0。 */
    fun cron(): String {
        val z = zoneId()
        val base = Instant.ofEpochMilli(timeMs).atZone(z)
        val m = base.minute
        val h = base.hour
        return when (cadence) {
            "daily" -> "$m $h * * *"
            "weekly" -> "$m $h * * ${isoWeekday() % 7}"
            else -> "$m $h * * *"
        }
    }
}

@Serializable
internal data class HostReadPreferences(
    val enabled: Boolean = false,
    val main: Boolean = true,
    val side: Boolean = true,
    val reports: Boolean = true,
    val failures: Boolean = true,
    val approvals: Boolean = true,
    val sound: Boolean = true,
    val badge: Boolean = true,
    val preview: Boolean = true,
    val quiet: Boolean = false,
    val start: Int = 22,
    val end: Int = 8,
    val muted: List<String> = emptyList(),
    val due: List<String> = emptyList()
)

/** 仅同步已读游标与读取主机已读状态；无 token 且 enabled=false，主机端不会登记任何推送客户端。 */
@Serializable
internal data class HostReadSyncBody(
    val preferences: HostReadPreferences,
    val zone: String,
    val topic: String,
    val environment: String,
    val read: Map<String, Int>
)

@Serializable
internal data class HostReadSyncResponse(
    val read: Map<String, Int> = emptyMap(),
    val zone: String = "",
    val configured: Boolean = false,
    val registered: Boolean = false,
    val problem: String? = null
)

object TelosNotices {
    const val ACTION_NOTICE_TAP = "ai.telos.mobile.action.NOTICE_TAP"
    const val ACTION_FIRE_REMINDER = "ai.telos.mobile.action.FIRE_REMINDER"
    const val EXTRA_KIND = "telos.notice.kind"
    const val EXTRA_SESSION = "telos.notice.session"
    const val EXTRA_MESSAGE = "telos.notice.message"
    const val EXTRA_APPROVAL = "telos.notice.approval"
    const val EXTRA_SCHEDULE = "telos.notice.schedule"
    const val EXTRA_SCHEDULE_NAME = "telos.notice.scheduleName"
    const val EXTRA_NODE = "telos.notice.node"
    const val EXTRA_FIRE_KEY = "telos.notice.fireKey"
    const val EXTRA_TRIGGER_AT = "telos.notice.triggerAt"

    private const val PREFS = "telos_mobile_notices"
    private const val K_PREFS = "prefs_v1"
    private const val K_RULES = "reminders_v1"
    private const val K_ALARM_KEYS = "alarm_keys_v1"
    private const val K_DUE_PLANS = "notice_due_plans_v1"
    private const val K_CURSORS = "read_cursors_v1_"
    private const val CH_EVENTS = "telos_events"
    private const val CH_DUE = "telos_due"
    private const val CH_EVENTS_SILENT = "telos_events_silent"
    private const val CH_DUE_SILENT = "telos_due_silent"
    private const val NOTIF_TEST_ID = 1000
    private const val NOTIF_DUE_BASE = 2000
    private const val MISSED_DUE_WINDOW_MS = 24L * 60 * 60 * 1000

    private var app: Context? = null
    private var storeRef: TelosStore? = null
    private var initialized = false
    private var prefsStorage: android.content.SharedPreferences? = null

    var prefs by mutableStateOf(NoticePreferences())
        private set
    var rules by mutableStateOf<List<ReminderRule>>(emptyList())
        private set
    var permissionGranted by mutableStateOf(false)
        private set
    var status by mutableStateOf("未连接主机")
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var feedback by mutableStateOf<String?>(null)
        private set
    var registered by mutableStateOf<Set<String>>(emptySet())
        private set
    var coverage by mutableStateOf<Map<String, Long>>(emptyMap())
        private set
    var unread by mutableStateOf<Map<String, Int>>(emptyMap())
        private set
    var pendingSchedule by mutableStateOf<String?>(null)
    var targetMessage by mutableStateOf<String?>(null)
    var active by mutableStateOf(false)
        private set

    val permitted: Boolean get() = prefs.enabled && permissionGranted

    private val scheduledKeys = linkedSetOf<String>()
    private val cursors = mutableMapOf<String, Int>()
    private val postedBySession = mutableMapOf<String, MutableSet<Int>>()
    private val duePlans = linkedMapOf<String, NoticeDuePlan>()
    private var seenMessages = mutableSetOf<String>()
    private var seenRuns = mutableSetOf<String>()
    private var seenApprovals = mutableSetOf<String>()
    private var seededScope: String? = null
    private var queuedTap: Map<String, String>? = null
    private var loadedScope = ""
    private var lastSchedulesSignature: String? = null
    private var lastScope = ""
    private var lastPaired: Boolean? = null
    private var lastWsConnected = false
    private var readSyncJob: Job? = null
    private var readSyncGeneration = 0
    private var hostReadReadyScope: String? = null

    private fun nodeOf(store: TelosStore?): String {
        val s = store ?: return ""
        return s.savedNodeId.ifEmpty { s.activeOrigin }.orEmpty()
    }

    private fun scopeOf(store: TelosStore): String =
        if (store.isPaired) nodeOf(store) else "local"

    fun ensureContext(context: Context): Context {
        val appCtx = context.applicationContext
        if (!initialized || app == null) {
            app = appCtx
            prefsStorage = appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            loadPersisted()
            ensureChannels(appCtx)
            refreshPermission()
            updateStatus()
            initialized = true
        }
        return appCtx
    }

    private fun ensureContextIfAvailable(): Context? {
        val current = app ?: return null
        return ensureContext(current)
    }

    private fun storage(): android.content.SharedPreferences? =
        prefsStorage ?: app?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.also { prefsStorage = it }

    private fun loadPersisted() {
        val sp = storage() ?: return
        runCatching {
            sp.getString(K_PREFS, null)?.let { prefs = TelosJson.decodeFromString(it) }
        }
        runCatching {
            sp.getString(K_RULES, null)?.let { rules = TelosJson.decodeFromString(it) }
        }
        scheduledKeys.clear()
        runCatching {
            sp.getString(K_ALARM_KEYS, null)?.let {
                scheduledKeys.addAll(TelosJson.decodeFromString<List<String>>(it))
            }
        }
        duePlans.clear()
        runCatching {
            sp.getString(K_DUE_PLANS, null)?.let {
                TelosJson.decodeFromString<List<NoticeDuePlan>>(it).forEach { plan -> duePlans[plan.id] = plan }
            }
        }
    }

    private fun persistPrefs(): Boolean {
        val sp = storage() ?: return false
        return runCatching {
            sp.edit().putString(K_PREFS, TelosJson.encodeToString(prefs)).apply()
            true
        }.getOrElse {
            error = "未能保存通知设置，请检查手机存储空间。"
            false
        }
    }

    private fun persistRules(list: List<ReminderRule>): Boolean {
        val sp = storage() ?: return false
        return runCatching {
            sp.edit().putString(K_RULES, TelosJson.encodeToString(list)).apply()
            true
        }.getOrElse {
            error = "未能保存提醒，请检查手机存储空间。"
            false
        }
    }

    private fun persistScheduledKeys() {
        val sp = storage() ?: return
        runCatching {
            sp.edit().putString(K_ALARM_KEYS, TelosJson.encodeToString(scheduledKeys.toList())).apply()
        }
    }

    private fun persistDuePlans() {
        val sp = storage() ?: return
        runCatching {
            sp.edit().putString(K_DUE_PLANS, TelosJson.encodeToString(duePlans.values.toList())).apply()
        }
    }

    private fun persistCursors(scope: String) {
        val sp = storage() ?: return
        runCatching {
            sp.edit().putString(K_CURSORS + scope, TelosJson.encodeToString(cursors)).apply()
        }
    }

    private fun loadCursors(scope: String) {
        cancelHostReadSync()
        hostReadReadyScope = null
        val sp = storage() ?: return
        cursors.clear()
        runCatching {
            sp.getString(K_CURSORS + scope, null)?.let {
                cursors.putAll(TelosJson.decodeFromString<Map<String, Int>>(it))
            }
        }
        loadedScope = scope
    }

    private fun cancelHostReadSync() {
        readSyncGeneration += 1
        readSyncJob?.cancel()
        readSyncJob = null
    }

    /** 主机 ready / 回到前台时重置就绪门闩并立即拉取主机已读游标。 */
    fun onHostReady(store: TelosStore) {
        if (!store.isPaired || store.authLocked) return
        val host = scopeOf(store)
        if (host.isEmpty() || host == "local") return
        hostReadReadyScope = null
        syncHostRead(store, immediate = true)
    }

    /** 配对态已读同步（对齐 iOS TelosNotices.sync）：本机已读变化或重连后合并到主机，不注册推送。 */
    fun syncHostRead(store: TelosStore? = storeRef, immediate: Boolean = false) {
        val target = store ?: return
        if (!target.isPaired || target.authLocked || target.api == null) return
        val host = scopeOf(target)
        if (host.isEmpty() || host == "local") return
        if (loadedScope != host) loadCursors(host)
        readSyncJob?.cancel()
        readSyncGeneration += 1
        val gen = readSyncGeneration
        readSyncJob = target.scope.launch {
            if (!immediate) delay(350)
            if (gen != readSyncGeneration) return@launch
            sendHostRead(target, host, gen)
        }
    }

    private suspend fun sendHostRead(store: TelosStore, host: String, gen: Int) {
        if (gen != readSyncGeneration || loadedScope != host) return
        if (!store.isPaired || store.authLocked || scopeOf(store) != host) return
        val client = store.api ?: return
        val body = HostReadSyncBody(
            preferences = HostReadPreferences(
                enabled = false,
                sound = prefs.sound,
                badge = prefs.badge,
                preview = prefs.preview,
                quiet = prefs.quiet,
                start = prefs.start.coerceIn(0, 23),
                end = prefs.end.coerceIn(0, 23),
                muted = prefs.muted.toList(),
                due = prefs.due.toList()
            ),
            zone = runCatching { ZoneId.systemDefault().id }.getOrDefault("UTC"),
            topic = app?.packageName?.takeIf { it.isNotBlank() } ?: "ai.telos.mobile",
            environment = "production",
            read = cursors.toMap()
        )
        val response = runCatching {
            client.request<HostReadSyncResponse>(
                path = "/api/notifications",
                method = "POST",
                jsonBody = TelosJson.encodeToString(body),
                timeoutSec = 8
            )
        }.getOrNull()
        // 主机切换 / 退出登录 / 重新连接后，旧主机的在途响应一律丢弃。
        if (gen != readSyncGeneration || loadedScope != host) return
        if (!store.isPaired || store.authLocked || scopeOf(store) != host) return
        if (response == null) {
            // 同步失败（例如旧版主机）不阻塞本机通知，但下次重连会再次尝试合并。
            readSyncJob = null
            hostReadReadyScope = host
            notifyDiff(store)
            return
        }
        for ((sid, seq) in response.read) acceptRead(sid, seq)
        readSyncJob = null
        hostReadReadyScope = host
        recompute(store)
        notifyDiff(store)
    }

    /** 点击通知时显式向主机标记该消息已读（服务端 /api/notifications/read，仅主机支持时调用）。 */
    private fun markHostMessageRead(store: TelosStore, messageId: String) {
        if (!store.isPaired || store.authLocked) return
        val host = scopeOf(store)
        if (host.isEmpty() || host == "local") return
        val client = store.api ?: return
        store.scope.launch {
            if (!store.isPaired || store.authLocked || scopeOf(store) != host) return@launch
            runCatching {
                client.requestRaw(
                    path = "/api/notifications/read",
                    method = "POST",
                    jsonBody = TelosJson.encodeToString(mapOf("messageId" to messageId)),
                    timeoutSec = 6
                )
            }
        }
    }

    fun attach(context: Context, store: TelosStore? = null) {
        ensureContext(context)
        ensureChannels(context)
        val newStore = store != null && store !== storeRef
        if (store != null) storeRef = store
        if (newStore && store != null) {
            lastPaired = store.isPaired
            lastWsConnected = store.wsConnected
        }
        refreshPermission()
        updateStatus()
        reconcile(postMissed = false)
        storeRef?.let { recompute(it) }
        route()
    }

    fun setStore(store: TelosStore?) {
        val newStore = store != null && store !== storeRef
        storeRef = store
        if (newStore && store != null) {
            lastPaired = store.isPaired
            lastWsConnected = store.wsConnected
        }
        route()
    }

    fun setForeground(foreground: Boolean) {
        if (active == foreground) return
        active = foreground
        if (!foreground) return
        ensureContextIfAvailable() ?: return
        refreshPermission()
        updateStatus()
        reconcile()
        storeRef?.let { store ->
            recompute(store)
            notifyDiff(store)
            route()
        }
    }

    fun refreshPermission() {
        val ctx = app ?: return
        val runtimeOk = if (Build.VERSION.SDK_INT >= 33) {
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else true
        permissionGranted = runtimeOk && NotificationManagerCompat.from(ctx).areNotificationsEnabled()
    }

    fun onPermissionResult(granted: Boolean) {
        ensureContextIfAvailable()
        refreshPermission()
        updateStatus()
        if (granted && permissionGranted) {
            updatePrefs { it.copy(enabled = true) }
            error = null
        } else {
            if (prefs.enabled) updatePrefs { it.copy(enabled = false) }
            error = "请在系统设置中允许 Telos 发送通知。"
            updateStatus()
        }
    }

    fun setEnabled(enabled: Boolean) {
        ensureContextIfAvailable()
        refreshPermission()
        updateStatus()
        if (enabled) {
            if (!permissionGranted) {
                error = "系统尚未授予通知权限，请先允许通知。"
                return
            }
            error = null
            feedback = null
            updatePrefs { it.copy(enabled = true) }
        } else {
            error = null
            feedback = null
            updatePrefs { it.copy(enabled = false) }
        }
    }

    fun updatePrefs(transform: (NoticePreferences) -> NoticePreferences) {
        val old = prefs
        val next = transform(old)
        if (next == old) return
        prefs = next
        if (!persistPrefs()) {
            prefs = old
            return
        }
        updateStatus()
        reconcile()
        storeRef?.let { recompute(it) }
    }

    fun exactAlarmAllowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        return am.canScheduleExactAlarms()
    }

    fun openExactAlarmSettings(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        runCatching {
            val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }.onFailure {
            error = "无法打开系统闹钟权限设置，请在系统设置中手动允许。"
        }
    }

    fun openSystemNotificationSettings(context: Context) {
        runCatching {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        }.onFailure {
            error = "无法打开系统通知设置，请在系统设置中手动允许通知。"
        }
    }

    fun hostPushStatus(store: TelosStore? = storeRef): String = when {
        store?.isPaired != true -> "未连接主机"
        !permitted -> "通知未开启"
        else -> "此版本仅支持本机通知"
    }

    private fun updateStatus() {
        status = hostPushStatus()
    }

    private fun ensureChannels(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        fun ensure(id: String, name: String, description: String, importance: Int, silent: Boolean) {
            if (nm.getNotificationChannel(id) != null) return
            val ch = NotificationChannel(id, name, importance).apply {
                this.description = description
                setShowBadge(true)
                if (silent) {
                    setSound(null, null)
                    enableVibration(false)
                }
            }
            nm.createNotificationChannel(ch)
        }
        ensure(CH_EVENTS, "消息提醒", "回复、审批与定时任务汇报", NotificationManager.IMPORTANCE_HIGH, silent = false)
        ensure(CH_DUE, "本机提醒", "到点提醒与定时任务到点通知", NotificationManager.IMPORTANCE_HIGH, silent = false)
        // 静音时段只关闭声音，仍保持正常提醒（与 iOS 只置空 sound 一致）。
        ensure(CH_EVENTS_SILENT, "消息提醒（静音）", "静音时段不发出提示音", NotificationManager.IMPORTANCE_HIGH, silent = true)
        ensure(CH_DUE_SILENT, "本机提醒（静音）", "静音时段不发出提示音", NotificationManager.IMPORTANCE_HIGH, silent = true)
    }

    fun saveRule(rule: ReminderRule): Boolean {
        ensureContextIfAvailable() ?: return false
        error = null
        val cleaned = rule.copy(
            title = rule.title.trim(),
            zone = rule.zone.ifBlank { TimeZone.getDefault().id }
        )
        if (cleaned.title.isEmpty()) {
            error = "请输入提醒名称。"
            return false
        }
        if (cleaned.next() == null) {
            error = "请选择未来的时间。"
            return false
        }
        val nextRules = rules.filter { it.id != cleaned.id } + cleaned
        if (!persistRules(nextRules)) return false
        rules = nextRules
        reconcile()
        return true
    }

    fun toggleRule(id: String, enabled: Boolean) {
        ensureContextIfAvailable()
        val current = rules.firstOrNull { it.id == id } ?: return
        val updated = current.copy(enabled = enabled)
        val nextRules = rules.map { if (it.id == id) updated else it }
        if (!persistRules(nextRules)) return
        rules = nextRules
        error = null
        reconcile()
    }

    fun removeRule(id: String) {
        val ctx = ensureContextIfAvailable()
        val nextRules = rules.filter { it.id != id }
        if (!persistRules(nextRules)) return
        rules = nextRules
        val key = "rule:$id"
        if (ctx != null) {
            cancelAlarm(ctx, key)
            cancelDeliveredForSchedule(id)
        }
        scheduledKeys.remove(key)
        persistScheduledKeys()
        registered = registered - id
        coverage = coverage - id
        reconcile()
    }

    fun test() {
        val ctx = ensureContextIfAvailable() ?: return
        refreshPermission()
        updateStatus()
        feedback = null
        if (!permissionGranted) {
            error = "请先允许通知权限。"
            return
        }
        if (!prefs.enabled) updatePrefs { it.copy(enabled = true) }
        if (!permitted) {
            error = "请在系统设置中允许 Telos 发送通知。"
            return
        }
        error = null
        val key = "test"
        val at = System.currentTimeMillis() + 8_000L
        val ok = setAlarm(ctx, key, at, mapOf(EXTRA_KIND to "test"))
        if (ok) {
            scheduledKeys.add(key)
            persistScheduledKeys()
            feedback = "请在 8 秒内锁屏或切到其他应用，前台不弹通知。"
        } else {
            error = "未能登记测试通知，请检查系统闹钟权限。"
        }
    }

    // 主机定时任务的离线变更队列统一由 core.ScheduleQueueController（store.scheduleQueue）负责，这里不再保留第二套队列。
    // MARK: - Schedule due reminders & persisted plans

    fun isScheduleDue(scheduleId: String): Boolean = scheduleId in prefs.due

    fun setScheduleDue(scheduleId: String, enabled: Boolean) {
        updatePrefs { p ->
            p.copy(due = if (enabled) p.due + scheduleId else p.due - scheduleId)
        }
    }

    private fun missedOccurrenceFor(plan: NoticeDuePlan, now: Long): Long? {
        val first = plan.nextRunAt ?: return null
        if (first > now) return null
        val lastDelivered = plan.lastDeliveredAt
        val windowStart = now - MISSED_DUE_WINDOW_MS
        var candidate: Long? = null
        if (first >= windowStart && (lastDelivered == null || first > lastDelivered)) {
            candidate = first
        }
        val cron = plan.cron?.takeIf { it.isNotBlank() }
        if (cron != null) {
            val zone = resolveNoticeZone(plan.timeZone)
            var t = NoticeCron.next(cron, windowStart - 60_000L, zone)
            var guard = 0
            while (t != null && t <= now && guard < 300) {
                if (t >= first && (lastDelivered == null || t > lastDelivered)) {
                    candidate = t
                }
                val next = NoticeCron.next(cron, t, zone) ?: break
                if (next <= t) break
                t = next
                guard++
            }
        }
        return candidate
    }

    private fun refreshDuePlan(
        ctx: Context,
        plan: NoticeDuePlan,
        hostNext: Long?,
        now: Long,
        old: NoticeDuePlan?,
        allowPost: Boolean
    ): NoticeDuePlan {
        var result = plan
        val missed = if (old != null) missedOccurrenceFor(old, now) else null
        if (missed != null) {
            if (permitted && allowPost) {
                val displayName = old?.name?.ifBlank { plan.name } ?: plan.name
                postDueNotification(ctx, plan.copy(name = displayName), missed)
            }
            val prevDelivered = result.lastDeliveredAt ?: Long.MIN_VALUE
            if (missed > prevDelivered) result = result.copy(lastDeliveredAt = missed)
        }
        val targetNext = hostNext ?: result.nextRunAt
        val nextFuture = if (targetNext != null && targetNext > now) {
            targetNext
        } else {
            val cron = result.cron?.takeIf { it.isNotBlank() }
            if (cron != null) {
                NoticeCron.next(cron, now, resolveNoticeZone(result.timeZone))
            } else null
        }
        return result.copy(nextRunAt = nextFuture)
    }

    private fun resolveDuePlans(ctx: Context, now: Long, allowPost: Boolean): List<NoticeDuePlan> {
        val store = storeRef
        val existing = duePlans.values.toList()
        val result: List<NoticeDuePlan> = when {
            store == null -> {
                existing.filter { it.id in prefs.due }.map { plan ->
                    refreshDuePlan(ctx, plan, null, now, plan, allowPost)
                }
            }
            !store.isPaired -> emptyList()
            else -> {
                val node = nodeOf(store)
                val authoritative = store.wsConnected || store.schedulesById.isNotEmpty()
                val nodeExisting = existing.filter { it.node == node }
                if (!authoritative) {
                    nodeExisting.filter { it.id in prefs.due }.map { plan ->
                        refreshDuePlan(ctx, plan, null, now, plan, allowPost)
                    }
                } else {
                    val oldById = nodeExisting.associateBy { it.id }
                    val out = mutableListOf<NoticeDuePlan>()
                    for (sc in store.orderedSchedules) {
                        if (!sc.enabled || sc.id !in prefs.due) continue
                        val at = sc.nextRunAt?.toLong() ?: continue
                        val old = oldById[sc.id]
                        val base = NoticeDuePlan(
                            id = sc.id,
                            node = node,
                            name = sc.name,
                            cron = sc.cron,
                            timeZone = sc.timeZone,
                            nextRunAt = at,
                            lastDeliveredAt = old?.lastDeliveredAt
                        )
                        out += refreshDuePlan(ctx, base, at, now, old, allowPost)
                    }
                    out
                }
            }
        }
        val map = result.associateBy { it.id }
        val changed = map.keys != duePlans.keys || map.any { (k, v) -> duePlans[k] != v }
        if (changed) {
            duePlans.clear()
            duePlans.putAll(map)
            persistDuePlans()
        }
        return result
    }

    private fun postDueNotification(context: Context, plan: NoticeDuePlan, occurrence: Long) {
        postNotification(
            context = context,
            tag = dueNotificationTag(plan.id, occurrence),
            notifId = dueNotificationId(plan.id, occurrence),
            kind = "due",
            body = if (prefs.preview && plan.name.isNotBlank()) plan.name.take(100) else "定时任务已到计划时间",
            extras = buildMap {
                put(EXTRA_SCHEDULE, plan.id)
                if (plan.name.isNotBlank()) put(EXTRA_SCHEDULE_NAME, plan.name)
                if (plan.node.isNotBlank()) put(EXTRA_NODE, plan.node)
                put(EXTRA_TRIGGER_AT, occurrence.toString())
            }
        )
    }

    private fun dueNotificationTag(id: String, occurrence: Long): String = "telos.due.$id.$occurrence"

    private fun dueNotificationId(id: String, occurrence: Long): Int =
        NOTIF_DUE_BASE + stableId("due:$id:$occurrence")

    // MARK: - Alarms

    fun reconcile(postMissed: Boolean = true) {
        val ctx = app ?: return
        ensureChannels(ctx)
        refreshPermission()
        updateStatus()
        val now = System.currentTimeMillis()
        val keepTest = permitted && "test" in scheduledKeys
        for (key in scheduledKeys.toList()) {
            if (key == "test" && keepTest) continue
            cancelAlarm(ctx, key)
        }
        if (!permitted) {
            scheduledKeys.remove("test")
            cancelAlarm(ctx, "test")
        }
        val newKeys = linkedSetOf<String>()
        if (keepTest) newKeys.add("test")
        val reg = mutableSetOf<String>()
        val cov = mutableMapOf<String, Long>()

        val plans = resolveDuePlans(ctx, now, postMissed)

        if (permitted) {
            for (rule in rules) {
                if (!rule.enabled) continue
                val next = rule.next(now) ?: continue
                val key = "rule:${rule.id}"
                val extras = mapOf(EXTRA_KIND to "reminder", EXTRA_SCHEDULE to rule.id)
                if (setAlarm(ctx, key, next, extras)) {
                    newKeys += key
                    reg += rule.id
                    cov[rule.id] = next
                } else {
                    error = "未能登记全部提醒，请检查系统闹钟权限。"
                }
            }
            for (plan in plans) {
                if (plan.id !in prefs.due) continue
                val at = plan.nextRunAt ?: continue
                if (at <= now) continue
                val key = "due:${plan.id}"
                val extras = buildMap {
                    put(EXTRA_KIND, "due")
                    put(EXTRA_SCHEDULE, plan.id)
                    if (plan.name.isNotBlank()) put(EXTRA_SCHEDULE_NAME, plan.name)
                    if (plan.node.isNotBlank()) put(EXTRA_NODE, plan.node)
                    put(EXTRA_TRIGGER_AT, at.toString())
                }
                if (setAlarm(ctx, key, at, extras)) {
                    newKeys += key
                    reg += plan.id
                    cov[plan.id] = at
                } else {
                    error = "未能登记全部提醒，请检查系统闹钟权限。"
                }
            }
        }
        scheduledKeys.clear()
        scheduledKeys.addAll(newKeys)
        persistScheduledKeys()
        registered = reg
        coverage = cov
    }

    fun rescheduleAll(context: Context) {
        ensureContext(context)
        refreshPermission()
        updateStatus()
        reconcile()
    }

    private fun alarmIntent(context: Context, key: String, extras: Map<String, String>): Intent =
        Intent(context, TelosReminderReceiver::class.java).apply {
            action = ACTION_FIRE_REMINDER
            putExtra(EXTRA_FIRE_KEY, key)
            extras.forEach { (k, v) -> putExtra(k, v) }
        }

    private fun alarmPendingIntent(context: Context, key: String, extras: Map<String, String>): PendingIntent {
        val intent = alarmIntent(context, key, extras)
        return PendingIntent.getBroadcast(
            context,
            key.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun cancelAlarm(context: Context, key: String) {
        runCatching {
            val intent = Intent(context, TelosReminderReceiver::class.java).apply {
                action = ACTION_FIRE_REMINDER
                putExtra(EXTRA_FIRE_KEY, key)
            }
            val pending = PendingIntent.getBroadcast(
                context,
                key.hashCode(),
                intent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            )
            if (pending != null) {
                val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                am?.cancel(pending)
                pending.cancel()
            }
        }
    }

    private fun setAlarm(context: Context, key: String, at: Long, extras: Map<String, String>): Boolean {
        if (at <= System.currentTimeMillis()) return false
        return runCatching {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
            val pending = alarmPendingIntent(context, key, extras)
            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
            if (canExact) {
                try {
                    am.setAlarmClock(AlarmManager.AlarmClockInfo(at, null), pending)
                    return true
                } catch (_: SecurityException) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
                        return true
                    }
                    am.set(AlarmManager.RTC_WAKEUP, at, pending)
                    return true
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
            } else {
                am.set(AlarmManager.RTC_WAKEUP, at, pending)
            }
            true
        }.getOrElse {
            error = "未能登记提醒，请检查系统闹钟权限。"
            false
        }
    }

    fun handleAlarmFired(context: Context, intent: Intent) {
        val ctx = ensureContext(context)
        ensureChannels(ctx)
        refreshPermission()
        updateStatus()
        val key = intent.getStringExtra(EXTRA_FIRE_KEY).orEmpty()
        val kind = intent.getStringExtra(EXTRA_KIND).orEmpty()
        val id = intent.getStringExtra(EXTRA_SCHEDULE).orEmpty()
        val now = System.currentTimeMillis()
        when (kind) {
            "test" -> {
                if (prefs.enabled) {
                    postNotification(
                        context = ctx,
                        tag = "telos.test",
                        notifId = NOTIF_TEST_ID,
                        kind = "test",
                        body = "本机提醒已就绪",
                        extras = emptyMap()
                    )
                }
                if (key.isNotEmpty()) scheduledKeys.remove(key)
                persistScheduledKeys()
            }
            "reminder" -> {
                val rule = rules.firstOrNull { it.id == id } ?: return
                if (!rule.enabled) return
                if (prefs.enabled) {
                    postNotification(
                        context = ctx,
                        tag = "telos.due.$id",
                        notifId = NOTIF_DUE_BASE + stableId("rule:$id"),
                        kind = "reminder",
                        body = if (prefs.preview) rule.title.take(100) else "你有一条到点提醒",
                        extras = mapOf(EXTRA_SCHEDULE to rule.id)
                    )
                }
                val alarmKey = if (key.isNotEmpty()) key else "rule:$id"
                if (rule.cadence == "once") {
                    scheduledKeys.remove(alarmKey)
                    persistScheduledKeys()
                    registered = registered - id
                    coverage = coverage - id
                } else {
                    val next = if (prefs.enabled && rule.enabled) rule.next(now + 1000) else null
                    if (next != null) {
                        val extras = mapOf(EXTRA_KIND to "reminder", EXTRA_SCHEDULE to rule.id)
                        if (setAlarm(ctx, alarmKey, next, extras)) {
                            scheduledKeys.add(alarmKey)
                            persistScheduledKeys()
                            registered = registered + id
                            coverage = coverage + (id to next)
                        } else {
                            scheduledKeys.remove(alarmKey)
                            persistScheduledKeys()
                            registered = registered - id
                            coverage = coverage - id
                        }
                    } else {
                        scheduledKeys.remove(alarmKey)
                        persistScheduledKeys()
                        registered = registered - id
                        coverage = coverage - id
                    }
                }
            }
            "due" -> {
                val occurrence = intent.getStringExtra(EXTRA_TRIGGER_AT)?.toLongOrNull() ?: now
                val existingPlan = duePlans[id]
                val liveSchedule = storeRef?.takeIf { it.isPaired }?.schedulesById?.get(id)
                val name = intent.getStringExtra(EXTRA_SCHEDULE_NAME).orEmpty()
                    .ifBlank { existingPlan?.name.orEmpty() }
                    .ifBlank { liveSchedule?.name.orEmpty() }
                val node = intent.getStringExtra(EXTRA_NODE).orEmpty()
                    .ifBlank { existingPlan?.node.orEmpty() }
                if (prefs.enabled) {
                    postNotification(
                        context = ctx,
                        tag = dueNotificationTag(id, occurrence),
                        notifId = dueNotificationId(id, occurrence),
                        kind = "due",
                        body = if (prefs.preview && name.isNotBlank()) name.take(100) else "定时任务已到计划时间",
                        extras = buildMap {
                            put(EXTRA_SCHEDULE, id)
                            if (name.isNotBlank()) put(EXTRA_SCHEDULE_NAME, name)
                            if (node.isNotBlank()) put(EXTRA_NODE, node)
                            put(EXTRA_TRIGGER_AT, occurrence.toString())
                        }
                    )
                }
                val alarmKey = if (key.isNotEmpty()) key else "due:$id"
                val base = when {
                    existingPlan != null -> existingPlan.copy(
                        lastDeliveredAt = maxOf(existingPlan.lastDeliveredAt ?: 0L, occurrence)
                    )
                    liveSchedule != null -> NoticeDuePlan(
                        id = id,
                        node = node,
                        name = name,
                        cron = liveSchedule.cron,
                        timeZone = liveSchedule.timeZone,
                        nextRunAt = liveSchedule.nextRunAt?.toLong(),
                        lastDeliveredAt = occurrence
                    )
                    else -> null
                }
                if (base != null) {
                    val anchor = maxOf(now, occurrence)
                    val hostNext = liveSchedule?.takeIf { it.enabled }
                        ?.nextRunAt?.toLong()?.takeIf { it > anchor }
                    val cronNext = if (hostNext == null && id in prefs.due && prefs.enabled) {
                        base.cron?.takeIf { it.isNotBlank() }?.let {
                            NoticeCron.next(it, anchor, resolveNoticeZone(base.timeZone))
                        }
                    } else null
                    val next = hostNext ?: cronNext
                    duePlans[id] = base.copy(nextRunAt = next)
                    persistDuePlans()
                    if (next != null && next > now && id in prefs.due && prefs.enabled) {
                        val extras = buildMap {
                            put(EXTRA_KIND, "due")
                            put(EXTRA_SCHEDULE, id)
                            if (name.isNotBlank()) put(EXTRA_SCHEDULE_NAME, name)
                            if (node.isNotBlank()) put(EXTRA_NODE, node)
                            put(EXTRA_TRIGGER_AT, next.toString())
                        }
                        if (setAlarm(ctx, alarmKey, next, extras)) {
                            scheduledKeys.add(alarmKey)
                            persistScheduledKeys()
                            registered = registered + id
                            coverage = coverage + (id to next)
                        } else {
                            scheduledKeys.remove(alarmKey)
                            persistScheduledKeys()
                            registered = registered - id
                            coverage = coverage - id
                        }
                    } else {
                        scheduledKeys.remove(alarmKey)
                        persistScheduledKeys()
                        registered = registered - id
                        coverage = coverage - id
                    }
                } else {
                    scheduledKeys.remove(alarmKey)
                    persistScheduledKeys()
                    registered = registered - id
                    coverage = coverage - id
                }
            }
        }
    }

    // MARK: - Store diff notifications

    private fun scheduleSignature(store: TelosStore): String {
        val sb = StringBuilder()
        sb.append(scopeOf(store)).append('|').append(store.isPaired).append('|')
        sb.append(prefs.due.sorted().joinToString(",")).append('|')
        val schedules = store.orderedSchedules
        for (sc in schedules) {
            sb.append(sc.id).append(':')
                .append(sc.enabled).append(':')
                .append(sc.nextRunAt ?: 0.0).append(':')
                .append(sc.cron).append(':')
                .append(sc.timeZone.orEmpty()).append(':')
                .append(sc.name).append(':')
                .append(sc.missedAt ?: 0.0).append(';')
        }
        return sb.toString()
    }

    fun onStoreUpdated(store: TelosStore) {
        if (app == null) return
        storeRef = store
        refreshPermission()
        updateStatus()
        val scope = scopeOf(store)
        val prevPaired = lastPaired
        val pairedBecameFalse = prevPaired == true && !store.isPaired
        val prevScope = lastScope
        lastPaired = store.isPaired
        val reconnected = store.isPaired && store.wsConnected && !lastWsConnected
        lastWsConnected = store.wsConnected

        if (pairedBecameFalse) {
            clearHostState()
        } else if (prevScope.isNotEmpty() && prevScope != scope) {
            cancelDeliveredForOtherNodes(scope)
        }
        lastScope = scope

        val signature = scheduleSignature(store)
        val scheduleChanged = signature != lastSchedulesSignature
        lastSchedulesSignature = signature
        val scopeChanged = loadedScope != scope

        recompute(store)
        if (scope != "local" && hostReadReadyScope != scope && readSyncJob == null &&
            store.isPaired && !store.authLocked && store.api != null
        ) {
            syncHostRead(store)
        }
        notifyDiff(store)

        if (scheduleChanged || scopeChanged || pairedBecameFalse || reconnected) {
            reconcile()
        }
        updateStatus()
        route()
    }

    private fun clearHostState() {
        cancelHostReadSync()
        hostReadReadyScope = null
        val ctx = app
        if (ctx != null) {
            runCatching { NotificationManagerCompat.from(ctx).cancelAll() }
            for (key in scheduledKeys.toList()) {
                if (key.startsWith("due:")) {
                    cancelAlarm(ctx, key)
                    scheduledKeys.remove(key)
                }
            }
        }
        val oldDueIds = duePlans.keys.toSet()
        duePlans.clear()
        persistDuePlans()
        persistScheduledKeys()
        postedBySession.clear()
        registered = registered - oldDueIds
        coverage = coverage - oldDueIds
        queuedTap = null
        seededScope = null
        lastSchedulesSignature = null
    }

    private fun notifyDiff(store: TelosStore) {
        val scope = scopeOf(store)
        val mainSessionId = store.mainSession?.id
        if (seededScope != scope) {
            seededScope = scope
            seenMessages.clear()
            seenRuns.clear()
            seenApprovals.clear()
            seenMessages.addAll(store.messagesById.values.map { it.id })
            seenRuns.addAll(store.runsById.values.filter { it.status != "running" }.map { it.id })
            seenApprovals.addAll(store.approvalsById.keys)
            return
        }
        // 配对主机重连时，先等待主机已读游标合并完成，避免对主机端已经读过/已通知过的消息重复提醒。
        if (scope != "local" && hostReadReadyScope != scope) return
        val ctx = app
        val sessionById = store.sessions.associateBy { it.id }
        val freshMessages = store.messagesById.values.filter { it.id !in seenMessages }
        for (m in freshMessages) {
            if (m.role != "assistant" || m.intermediate == true) {
                seenMessages.add(m.id)
                continue
            }
            if (m.text.isEmpty()) continue
            val run = m.runId?.let { store.runsById[it] }
            if (run != null && run.status == "running") continue
            seenMessages.add(m.id)
            if (run?.scheduleId != null) continue
            if (m.seq <= (cursors[m.sessionId] ?: 0)) continue
            val isMain = m.sessionId == mainSessionId
            val allowed = (if (isMain) prefs.main else prefs.side) && m.sessionId !in prefs.muted
            if (!allowed) continue
            val session = sessionById[m.sessionId]
            val title = if (isMain) "Telos" else session?.title?.takeIf { it.isNotBlank() } ?: "Telos"
            val body = if (prefs.preview) m.text.take(100) else "你有一条新回复"
            postIfAllowed(
                ctx = ctx,
                tag = m.sessionId,
                notifId = stableId("msg:${m.id}"),
                kind = "reply",
                title = title,
                body = body,
                extras = mapOf(
                    EXTRA_SESSION to m.sessionId,
                    EXTRA_MESSAGE to m.id,
                    EXTRA_NODE to scope
                )
            )
        }
        val freshApprovals = store.approvalsById.values.filter { it.id !in seenApprovals }
        for (a in freshApprovals) {
            seenApprovals.add(a.id)
            if (a.status != "pending") continue
            if (!prefs.approvals) continue
            val session = sessionById[a.sessionId]
            val isMain = a.sessionId == mainSessionId
            val title = if (isMain) "Telos" else session?.title?.takeIf { it.isNotBlank() } ?: "Telos"
            postIfAllowed(
                ctx = ctx,
                tag = a.sessionId,
                notifId = stableId("approval:${a.id}"),
                kind = "approval",
                title = title,
                body = "有一项操作需要你审批",
                extras = mapOf(
                    EXTRA_SESSION to a.sessionId,
                    EXTRA_APPROVAL to a.id,
                    EXTRA_NODE to scope
                )
            )
        }
        val freshRuns = store.runsById.values.filter { it.id !in seenRuns }
        for (r in freshRuns) {
            if (r.status == "running") continue
            seenRuns.add(r.id)
            if (r.agent != "dispatcher") continue
            if (r.status != "completed" && r.status != "failed") continue
            val scheduleId = r.scheduleId
            val scheduleName = r.scheduleName?.trim().orEmpty().ifBlank { "定时任务" }
            if (scheduleId == null) continue
            val isFailure = r.status == "failed"
            if (isFailure && !prefs.failures) continue
            if (!isFailure && !prefs.reports) continue
            val latestMessage = store.messagesById.values
                .filter { it.runId == r.id && it.role == "assistant" && it.intermediate != true && it.text.isNotEmpty() }
                .maxByOrNull { it.seq }
            val text = latestMessage?.text
            if (latestMessage != null && latestMessage.seq <= (cursors[latestMessage.sessionId] ?: 0)) continue
            val reportSessionId = latestMessage?.sessionId ?: r.sessionId
            val body = when {
                !prefs.preview -> if (isFailure) "定时任务执行失败" else "定时任务已完成"
                isFailure -> "定时任务「$scheduleName」执行失败"
                !text.isNullOrEmpty() -> text.take(100)
                else -> "定时任务「$scheduleName」已完成"
            }
            postIfAllowed(
                ctx = ctx,
                tag = "telos.event.${r.id}",
                notifId = stableId("${if (isFailure) "failure" else "report"}:${r.id}"),
                kind = if (isFailure) "failure" else "report",
                title = "Telos",
                body = body,
                extras = mapOf(
                    EXTRA_SESSION to reportSessionId,
                    EXTRA_SCHEDULE to scheduleId,
                    EXTRA_SCHEDULE_NAME to scheduleName,
                    EXTRA_NODE to scope
                )
            )
        }
        if (seenMessages.size > store.messagesById.size + 200) {
            seenMessages.retainAll(store.messagesById.keys)
        }
        if (seenRuns.size > store.runsById.size + 200) {
            seenRuns.retainAll(store.runsById.keys)
        }
        if (seenApprovals.size > store.approvalsById.size + 200) {
            seenApprovals.retainAll(store.approvalsById.keys)
        }
    }

    private fun postIfAllowed(
        ctx: Context?,
        tag: String,
        notifId: Int,
        kind: String,
        title: String,
        body: String,
        extras: Map<String, String>
    ) {
        if (ctx == null) return
        if (!permitted || active) return
        postNotification(ctx, tag, notifId, kind, body, extras, title)
    }

    fun recompute(store: TelosStore) {
        val scope = scopeOf(store)
        if (loadedScope != scope) loadCursors(scope)
        val visible = if (
            active && store.selectedTab == MainTab.CHAT && !store.authLocked &&
            !store.showSessionDrawer && !store.showAssistantProfileSheet && !store.showLiveBrowserSheet
        ) store.activeSession?.id else null
        val counts = mutableMapOf<String, Int>()
        for (sid in store.sessions.map { it.id }) {
            if (sid == visible) continue
            val cursor = cursors[sid] ?: 0
            var n = 0
            for (m in store.messagesById.values) {
                if (m.sessionId != sid) continue
                if (m.role != "assistant") continue
                if (m.intermediate == true) continue
                if (m.text.isEmpty()) continue
                if (m.seq <= cursor) continue
                if (m.runId != null) {
                    val r = store.runsById[m.runId]
                    if (r != null && r.status == "running") continue
                }
                n++
            }
            if (n > 0) counts[sid] = n
        }
        if (!visible.isNullOrEmpty()) {
            val visibleLatest = store.messagesById.values
                .filter {
                    it.sessionId == visible && it.role == "assistant" &&
                        it.intermediate != true && it.text.isNotEmpty() &&
                        (it.runId == null || store.runsById[it.runId]?.status != "running")
                }
                .maxOfOrNull { it.seq }
            if (visibleLatest != null && visibleLatest > (cursors[visible] ?: 0)) {
                acceptRead(visible, visibleLatest)
                syncHostRead(store)
            }
        }
        if (unread != counts) {
            unread = counts
            updateBadge()
        }
    }

    fun acceptRead(sessionId: String, seq: Int) {
        if (seq <= (cursors[sessionId] ?: 0)) return
        ensureContextIfAvailable()
        val store = storeRef
        val scope = if (store != null) scopeOf(store) else loadedScope.ifEmpty { "local" }
        if (loadedScope != scope) loadCursors(scope)
        clearDelivered(sessionId)
        cursors[sessionId] = seq
        persistCursors(scope)
        val nextUnread = unread.toMutableMap()
        nextUnread.remove(sessionId)
        if (nextUnread != unread) {
            unread = nextUnread
            updateBadge()
        }
    }

    fun consumePendingSchedule(expected: String? = null) {
        if (expected == null || pendingSchedule == expected) pendingSchedule = null
    }

    fun consumeTargetMessage(expected: String? = null) {
        if (expected == null || targetMessage == expected) targetMessage = null
    }

    fun badgeCount(): Int {
        if (!permitted || !prefs.badge) return 0
        val unreadCount = unread.values.sum()
        val approvals = storeRef?.approvalsById?.values?.count { it.status == "pending" } ?: 0
        return unreadCount + approvals
    }

    private fun updateBadge() {
        // Android 没有桌面角标设置 API；未读与待审批数在通知发布时通过 setNumber 呈现。
    }

    // MARK: - Routing

    fun handleIntent(intent: Intent?) {
        if (intent == null) return
        val hasNoticeData = intent.hasExtra(EXTRA_KIND) || intent.hasExtra("kind")
        if (intent.action != ACTION_NOTICE_TAP && !hasNoticeData) return
        val info = linkedMapOf<String, String>()
        fun take(dst: String, vararg keys: String) {
            for (key in keys) {
                val value = intent.getStringExtra(key)
                if (!value.isNullOrEmpty()) {
                    info[dst] = value
                    return
                }
            }
        }
        take(EXTRA_KIND, EXTRA_KIND, "kind")
        take(EXTRA_SESSION, EXTRA_SESSION, "session")
        take(EXTRA_MESSAGE, EXTRA_MESSAGE, "message")
        take(EXTRA_APPROVAL, EXTRA_APPROVAL, "approval")
        take(EXTRA_SCHEDULE, EXTRA_SCHEDULE, "schedule")
        take(EXTRA_SCHEDULE_NAME, EXTRA_SCHEDULE_NAME, "scheduleName")
        take(EXTRA_NODE, EXTRA_NODE, "node")
        take(EXTRA_TRIGGER_AT, EXTRA_TRIGGER_AT, "triggerAt")
        if (info.isEmpty()) return
        queuedTap = info
        route()
    }

    fun route() {
        val store = storeRef ?: return
        if (store.authLocked) return
        val info = queuedTap ?: return
        val scope = scopeOf(store)
        val source = info[EXTRA_NODE].orEmpty()
        if (source.isNotEmpty() && source != scope) {
            if (store.isPaired && store.savedNodeId.isEmpty()) return
            queuedTap = null
            return
        }
        val kind = info[EXTRA_KIND].orEmpty()
        val scheduleId = info[EXTRA_SCHEDULE].orEmpty()
        if (scheduleId.isNotEmpty() && kind in setOf("reminder", "due", "report", "failure")) {
            val exists = rules.any { it.id == scheduleId } || store.schedulesById.containsKey(scheduleId)
            if (!exists) return
            pendingSchedule = scheduleId
            store.showAssistantProfileSheet = false
            store.showLiveBrowserSheet = false
            store.selectedTab = MainTab.GOALS
            queuedTap = null
            return
        }
        val sid = info[EXTRA_SESSION].orEmpty()
        if (sid.isNotEmpty()) {
            if (store.sessions.none { it.id == sid }) return
            val mid = info[EXTRA_MESSAGE].orEmpty()
            if (mid.isNotEmpty() && !store.messagesById.containsKey(mid)) return
            store.showAssistantProfileSheet = false
            store.showLiveBrowserSheet = false
            store.selectedTab = MainTab.CHAT
            store.selectSession(sid)
            mid.takeIf { it.isNotEmpty() }?.let { messageId ->
                val msg = store.messagesById[messageId]
                if (msg != null) {
                    acceptRead(msg.sessionId, msg.seq)
                    markHostMessageRead(store, messageId)
                }
            }
            val approvalId = info[EXTRA_APPROVAL].orEmpty()
            targetMessage = if (approvalId.isNotEmpty() && store.approvalsById[approvalId]?.status == "pending") {
                "approval-$approvalId"
            } else mid.takeIf { it.isNotEmpty() }
            queuedTap = null
            return
        }
        queuedTap = null
    }

    fun unlink() {
        cancelHostReadSync()
        hostReadReadyScope = null
        val ctx = app
        val oldDueIds = duePlans.keys.toSet()
        duePlans.clear()
        persistDuePlans()
        if (ctx != null) {
            runCatching { NotificationManagerCompat.from(ctx).cancelAll() }
            for (key in scheduledKeys.toList()) {
                if (key.startsWith("due:")) {
                    cancelAlarm(ctx, key)
                    scheduledKeys.remove(key)
                }
            }
        }
        persistScheduledKeys()
        registered = registered - oldDueIds
        coverage = coverage - oldDueIds
        postedBySession.clear()
        queuedTap = null
        seededScope = null
        lastSchedulesSignature = null
        lastPaired = false
        updateStatus()
        if (storeRef?.isPaired != true) reconcile()
    }

    // MARK: - Notification rendering

    private fun stableId(value: String): Int {
        var h = 17
        for (ch in value) h = (h * 31 + ch.code) and 0x7fff_ffff
        return 1 + (h % 1_000_000)
    }

    private fun tapPendingIntent(context: Context, kind: String, fullExtras: Map<String, String>): PendingIntent {
        val identity = fullExtras[EXTRA_MESSAGE].orEmpty()
            .ifEmpty { fullExtras[EXTRA_APPROVAL].orEmpty() }
            .ifEmpty { fullExtras[EXTRA_SCHEDULE].orEmpty() }
        val intent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_NOTICE_TAP
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            fullExtras.forEach { (k, v) -> putExtra(k, v) }
        }
        return PendingIntent.getActivity(
            context,
            stableId("$kind:$identity"),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun postNotification(
        context: Context,
        tag: String,
        notifId: Int,
        kind: String,
        body: String,
        extras: Map<String, String>,
        title: String = "Telos"
    ) {
        if (!permitted || active) return
        val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
        val silent = !prefs.sound || prefs.silentAt(hour)
        val isDue = kind == "reminder" || kind == "due"
        val channelId = when {
            isDue && silent -> CH_DUE_SILENT
            isDue -> CH_DUE
            silent -> CH_EVENTS_SILENT
            else -> CH_EVENTS
        }
        val fullExtras = extras + (EXTRA_KIND to kind)
        val pIntent = tapPendingIntent(context, kind, fullExtras)
        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(pIntent)
            .setCategory(
                when (kind) {
                    "report", "failure", "due", "reminder" -> NotificationCompat.CATEGORY_REMINDER
                    else -> NotificationCompat.CATEGORY_MESSAGE
                }
            )
        if (prefs.badge) {
            val count = badgeCount()
            if (count > 0) builder.setNumber(count)
        }
        val extrasBundle = Bundle().apply {
            fullExtras.forEach { (k, v) -> putString(k, v) }
        }
        builder.addExtras(extrasBundle)
        val notification = builder.build()
        try {
            NotificationManagerCompat.from(context).notify(tag, notifId, notification)
            val session = extras[EXTRA_SESSION]
            if (!session.isNullOrEmpty()) {
                postedBySession.getOrPut(session) { mutableSetOf() }.add(notifId)
            }
        } catch (_: SecurityException) {
            error = "缺少通知权限，请在系统设置中允许通知。"
        }
    }

    private fun clearDelivered(sessionId: String) {
        val ctx = app ?: return
        val nm = NotificationManagerCompat.from(ctx)
        val posted = postedBySession.remove(sessionId)
        if (posted != null) {
            for (id in posted) runCatching { nm.cancel(sessionId, id) }
        }
        runCatching {
            for (sbn in nm.activeNotifications) {
                val extras = sbn.notification.extras ?: continue
                if (extras.getString(EXTRA_SESSION) == sessionId) {
                    nm.cancel(sbn.tag, sbn.id)
                }
            }
        }
    }

    private fun cancelDeliveredForSchedule(scheduleId: String) {
        val ctx = app ?: return
        val nm = NotificationManagerCompat.from(ctx)
        runCatching { nm.cancel("telos.due.$scheduleId", NOTIF_DUE_BASE + stableId("rule:$scheduleId")) }
        runCatching {
            for (sbn in nm.activeNotifications) {
                val extras = sbn.notification.extras ?: continue
                if (extras.getString(EXTRA_SCHEDULE) == scheduleId) {
                    nm.cancel(sbn.tag, sbn.id)
                }
            }
        }
    }

    private fun cancelDeliveredForOtherNodes(scope: String) {
        val ctx = app ?: return
        val nm = NotificationManagerCompat.from(ctx)
        runCatching {
            for (sbn in nm.activeNotifications) {
                val extras = sbn.notification.extras ?: continue
                val node = extras.getString(EXTRA_NODE).orEmpty()
                if (node.isNotEmpty() && node != scope) {
                    nm.cancel(sbn.tag, sbn.id)
                }
            }
        }
    }
}

class TelosReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != TelosNotices.ACTION_FIRE_REMINDER) return
        TelosNotices.handleAlarmFired(context, intent)
    }
}

class TelosNoticeBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" -> {
                TelosNotices.rescheduleAll(context)
            }
        }
    }
}

@Composable
fun TelosNoticeBridge(store: TelosStore) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(context, store, lifecycleOwner) {
        TelosNotices.attach(context, store)
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START, Lifecycle.Event.ON_RESUME -> TelosNotices.setForeground(true)
                Lifecycle.Event.ON_STOP, Lifecycle.Event.ON_PAUSE -> TelosNotices.setForeground(false)
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(
        store.messagesById.size,
        store.approvalsById.size,
        store.runsById.size,
        store.activeSessionId,
        store.selectedTab,
        store.isPaired,
        store.savedNodeId,
        store.activeOrigin,
        store.schedulesById.size,
        store.wsConnected,
        store.authLocked,
        store.showSessionDrawer,
        store.showAssistantProfileSheet,
        store.showLiveBrowserSheet
    ) {
        TelosNotices.onStoreUpdated(store)
    }
}