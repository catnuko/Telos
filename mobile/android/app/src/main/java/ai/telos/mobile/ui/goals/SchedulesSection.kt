package ai.telos.mobile.ui.goals

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// MARK: - 定时任务展示辅助

fun humanReadableCron(cron: String): String {
    val parts = cron.trim().split(Regex("\\s+"))
    if (parts.size != 5) return cron
    val (minPart, hourPart, dom, mon, dow) = parts
    if (minPart.startsWith("*/") && hourPart == "*" && dom == "*" && mon == "*" && dow == "*") {
        return "每${minPart.drop(2)}分钟"
    }
    if (minPart == "0" && hourPart.startsWith("*/") && dom == "*" && mon == "*" && dow == "*") {
        return "每${hourPart.drop(2)}小时"
    }
    if (minPart == "0" && hourPart == "*" && dom == "*" && mon == "*" && dow == "*") {
        return "每小时整点"
    }
    val m = minPart.toIntOrNull()
    val h = hourPart.toIntOrNull()
    if (m != null && h != null && dom == "*" && mon == "*") {
        val hhmm = String.format(Locale.US, "%02d:%02d", h, m)
        val weekdayMap = mapOf(
            "0" to "星期日", "7" to "星期日", "1" to "星期一", "2" to "星期二",
            "3" to "星期三", "4" to "星期四", "5" to "星期五", "6" to "星期六"
        )
        if (dow == "*") return "每天 $hhmm"
        if (dow == "1-5") return "工作日 $hhmm"
        weekdayMap[dow]?.let { return "每周$it $hhmm" }
    }
    return cron
}

fun scheduleTriggerTimeLine(item: TelosSchedule): String {
    if (!item.enabled) return "已暂停"
    val targetMs = item.nextRunAt ?: return "等待首次调度"
    return if (isSameLocalDay(targetMs, System.currentTimeMillis().toDouble())) {
        scheduleTime24h(targetMs)
    } else {
        SimpleDateFormat("M月d日 E HH:mm", Locale.CHINA).format(Date(targetMs.toLong()))
    }
}

fun scheduleDayAndWeekday(ms: Double): String =
    SimpleDateFormat("M月d日 E", Locale.CHINA).format(Date(ms.toLong()))

fun scheduleTime24h(ms: Double): String =
    SimpleDateFormat("HH:mm", Locale.US).format(Date(ms.toLong()))

fun scheduleDateTime(ms: Double): String = "${scheduleDayAndWeekday(ms)} ${scheduleTime24h(ms)}"

private fun isSameLocalDay(a: Double, b: Double): Boolean {
    val fmt = SimpleDateFormat("yyyyMMdd", Locale.US)
    return fmt.format(Date(a.toLong())) == fmt.format(Date(b.toLong()))
}

private fun stripMarkdownPreview(text: String): String = text
    .replace(Regex("```[\\s\\S]*?```"), " ")
    .replace(Regex("[#*_`>]"), "")
    .replace(Regex("\\s+"), " ")
    .trim()

private fun scheduleChangeActionLabel(change: ScheduleChange): String = when (change.action) {
    "create" -> "新建任务"
    "update" -> "修改任务"
    "toggle" -> if (change.enabled) "启用任务" else "暂停任务"
    "delete" -> "删除任务"
    else -> "更改任务"
}

private fun schedulePendingSummary(change: ScheduleChange, syncing: Boolean): String {
    if (change.lastError != null) return "同步失败 · 稍后自动重试"
    if (syncing) return "正在同步到电脑…"
    return "待同步：${scheduleChangeActionLabel(change)}"
}

/** 兼容旧调用：任务进入离线待同步队列（配对后由 POST /api/schedules/mobile 创建）。 */
suspend fun TelosStore.createHostSchedule(name: String, prompt: String, cron: String): Boolean =
    createSchedule(name, prompt, cron)

/** 兼容旧调用：启停走队列（PATCH /api/schedules/{id}，仅提交 enabled）。 */
suspend fun TelosStore.setScheduleEnabled(schedule: TelosSchedule, enabled: Boolean) {
    toggleSchedule(schedule, enabled)
}

/** 兼容旧调用：删除走队列（DELETE /api/schedules/{id}，404 视为已删除）。 */
suspend fun TelosStore.deleteHostSchedule(schedule: TelosSchedule): Boolean {
    deleteSchedule(schedule)
    return true
}

/** 立即运行：对齐 iOS TelosStore.runScheduleNow（未配对本机触发，已配对交主机后台执行）。 */
suspend fun TelosStore.runHostScheduleNow(schedule: TelosSchedule) {
    runScheduleNow(schedule)
}

fun TelosStore.editScheduleInChat(schedule: TelosSchedule) {
    mainSession?.let { activeSessionId = it.id }
    draftInjectionText = "请帮我调整定时任务「${schedule.name}」（当前周期：${humanReadableCron(schedule.cron)}）："
    selectedTab = MainTab.CHAT
}

// MARK: - 定时任务卡片

@Composable
fun ScheduleCard(
    item: TelosSchedule,
    store: TelosStore,
    onClick: () -> Unit
) {
    val tc = LocalTelosColors.current
    val queued = store.scheduleQueue.changeFor(item.id)
    val syncing = store.scheduleQueue.syncing
    val lastRunLine: Pair<String, Color>? = when {
        item.missedAt != null -> "有漏跑记录" to TelosColors.StatusOrange
        item.lastStatus == "error" -> "最近执行失败" to TelosColors.StatusOrange
        item.lastStatus == "running" -> "运行中" to TelosColors.StatusGreen
        item.lastRunAt != null -> "最近执行 ${scheduleDateTime(item.lastRunAt)} · 成功" to tc.textSecondary
        else -> null
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(18.dp)
            .clickable(onClick = onClick)
            .padding(14.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScheduleLeadingBadge(cron = item.cron)
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = item.name,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (item.enabled) tc.textPrimary else tc.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = "周期事务 · ${humanReadableCron(item.cron)}",
                fontSize = 13.sp,
                color = tc.textSecondary
            )
            Text(
                text = if (item.enabled) {
                    when {
                        item.nextRunAt == null && queued != null -> "等待主机确认"
                        item.nextRunAt == null -> "等待首次调度"
                        else -> "下次执行 " + scheduleTriggerTimeLine(item)
                    }
                } else "已暂停",
                fontSize = 12.sp,
                color = tc.textSecondary
            )
            queued?.let { change ->
                Text(
                    text = schedulePendingSummary(change, syncing),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                    color = if (change.lastError != null) TelosColors.StatusOrange else TelosColors.AccentBlue
                )
            }
            lastRunLine?.let { (label, color) ->
                Text(label, fontSize = 12.sp, color = color)
            }
            if (!store.isPaired || !store.wsConnected) {
                Text("上次同步状态", fontSize = 11.sp, color = tc.textTertiary)
            }
        }
        Icon(
            Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = tc.textTertiary,
            modifier = Modifier.size(18.dp)
        )
    }
}

@Composable
private fun ScheduleLeadingBadge(cron: String) {
    val frequent = cron.startsWith("*/") || cron.contains(" */") || cron.startsWith("0 * ")
    if (frequent) {
        Box(
            modifier = Modifier
                .size(42.dp)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.92f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(Icons.Rounded.Schedule, null, tint = Color.Black.copy(alpha = 0.82f), modifier = Modifier.size(22.dp))
        }
    } else {
        Box(modifier = Modifier.size(42.dp)) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color.White.copy(alpha = 0.92f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Rounded.DateRange, null, tint = Color.Black.copy(alpha = 0.75f), modifier = Modifier.size(20.dp))
            }
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .size(16.dp)
                    .clip(CircleShape)
                    .background(TelosColors.StatusOrange),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Rounded.Schedule, null, tint = Color.White, modifier = Modifier.size(10.dp))
            }
        }
    }
}

// MARK: - 等待主机确认列表（事务页可选挂载；单条任务的待同步状态已直接显示在卡片与详情中）

@Composable
fun SchedulePendingChangesSection(store: TelosStore) {
    val tc = LocalTelosColors.current
    val changes = store.scheduleQueue.pendingChanges
    if (changes.isEmpty()) return
    val syncing = store.scheduleQueue.syncing
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(18.dp)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = if (store.isPaired) "等待主机确认" else "待同步更改（未连接电脑）",
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = tc.textSecondary,
                modifier = Modifier.weight(1f)
            )
            if (syncing) {
                Text("同步中…", fontSize = 11.sp, color = tc.textSecondary)
            }
        }
        changes.forEach { op ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = op.name.ifBlank { op.id },
                        fontSize = 14.sp,
                        color = tc.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = scheduleChangeActionLabel(op) + if (store.isPaired) " · 待同步" else " · 连接电脑后自动同步",
                        fontSize = 11.sp,
                        color = tc.textSecondary
                    )
                    op.lastError?.takeIf { it.isNotEmpty() }?.let { err ->
                        Text(
                            text = err,
                            fontSize = 11.sp,
                            color = TelosColors.StatusOrange,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                if (store.isPaired) {
                    TextButton(onClick = { store.scheduleQueue.retryNow() }) { Text("重试") }
                }
                if (op.action != "delete") {
                    TextButton(onClick = { store.scheduleQueue.cancelChange(op) }) {
                        Text("取消", color = TelosColors.StatusRed)
                    }
                }
            }
        }
        store.scheduleQueue.lastError?.takeIf { it.isNotEmpty() }?.let { err ->
            Text(err, fontSize = 12.sp, color = TelosColors.StatusOrange)
        }
    }
}

// MARK: - 定时任务详情

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScheduleDetailSheet(
    schedule: TelosSchedule,
    store: TelosStore,
    onDismiss: () -> Unit,
    onEditInChat: (TelosSchedule) -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val current = store.schedulesById[schedule.id] ?: schedule
    val queued = store.scheduleQueue.changeFor(schedule.id)
    val syncing = store.scheduleQueue.syncing
    var showRunDetail by remember(schedule.id) { mutableStateOf(false) }
    var editing by remember(schedule.id) { mutableStateOf(false) }
    val pendingDelete = queued?.action == "delete"

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = tc.bg) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 4.dp)
                .navigationBarsPadding(),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = when {
                        pendingDelete -> "等待主机确认删除"
                        current.enabled -> if (current.nextRunAt == null) "未安排执行" else "已预定"
                        else -> "已暂停"
                    },
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = tc.textSecondary,
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(tc.textPrimary.copy(alpha = 0.08f))
                        .padding(horizontal = 10.dp, vertical = 5.dp)
                )
                Spacer(Modifier.weight(1f))
                IconButton(onClick = onDismiss, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Rounded.Close, "关闭", tint = tc.textSecondary, modifier = Modifier.size(18.dp))
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(current.name, fontSize = 20.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
                Text(humanReadableCron(current.cron), fontSize = 14.sp, color = tc.textSecondary)
            }

            Text(
                text = "执行端：电脑 · ${current.timeZone ?: "主机时区"}" +
                    if (queued?.action == "create") "（手机时区，同步后以主机时区为准）" else "",
                fontSize = 12.sp,
                color = tc.textSecondary
            )
            current.missedAt?.let { missed ->
                Text(
                    text = "错过 ${scheduleDateTime(missed.toDouble())} 的执行。请确认后选择「立即运行」补一次。",
                    fontSize = 12.sp,
                    color = TelosColors.StatusOrange
                )
            }

            if (queued != null) {
                val syncError = queued.lastError
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .telosGlassCard(18.dp)
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(
                                text = when {
                                    syncError != null -> "同步失败，等待重试"
                                    syncing -> "正在同步到电脑…"
                                    else -> "等待主机确认"
                                },
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = if (syncError != null) TelosColors.StatusOrange else tc.textPrimary
                            )
                            Text(
                                text = scheduleChangeActionLabel(queued) +
                                    if (store.isPaired) " · 连接恢复后自动同步" else " · 连接配对主机后自动同步",
                                fontSize = 12.sp,
                                color = tc.textSecondary
                            )
                        }
                        if (store.isPaired) {
                            TextButton(onClick = { store.scheduleQueue.retryNow() }) { Text("重试") }
                        }
                        if (queued.action != "delete") {
                            TextButton(onClick = { store.scheduleQueue.cancelChange(queued) }) {
                                Text("取消", color = TelosColors.StatusRed)
                            }
                        }
                    }
                    syncError?.takeIf { it.isNotEmpty() }?.let { err ->
                        Text("最近报错：$err", fontSize = 12.sp, color = TelosColors.StatusRed)
                    }
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .telosGlassCard(18.dp)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("已启用", fontSize = 15.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary, modifier = Modifier.weight(1f))
                Switch(
                    checked = if (pendingDelete) false else current.enabled,
                    enabled = !pendingDelete,
                    onCheckedChange = { next ->
                        scope.launch { store.toggleSchedule(current, next) }
                    }
                )
            }

            val dueSelected = TelosNotices.isScheduleDue(current.id)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .telosGlassCard(18.dp)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("到点也提醒我", fontSize = 15.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                    if (dueSelected) {
                        val end = TelosNotices.coverage[current.id]
                        Text(
                            text = if (end != null) {
                                "本机已登记到 ${scheduleDateTime(end.toDouble())}，打开应用自动续排。"
                            } else {
                                "尚未登记到点提醒，请检查通知权限。"
                            },
                            fontSize = 11.sp,
                            color = if (end != null) tc.textSecondary else TelosColors.StatusOrange
                        )
                    }
                }
                Switch(
                    checked = dueSelected,
                    enabled = store.isPaired && !pendingDelete,
                    onCheckedChange = { on ->
                        TelosNotices.setScheduleDue(current.id, on)
                        if (on && !TelosNotices.permitted) {
                            store.showToast("info", "请先在「本机提醒」中开启通知权限")
                        }
                    }
                )
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .telosGlassCard(18.dp),
                verticalArrangement = Arrangement.spacedBy(0.dp)
            ) {
                current.nextRunAt?.let { nextMs ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(scheduleDayAndWeekday(nextMs), fontSize = 14.sp, color = tc.textPrimary)
                            Text(scheduleTime24h(nextMs), fontSize = 12.sp, color = tc.textSecondary)
                        }
                        Text(
                            text = if (current.enabled) "已预定" else "已暂停",
                            fontSize = 13.sp,
                            color = tc.textSecondary
                        )
                    }
                    HorizontalDivider(
                        modifier = Modifier.padding(start = 16.dp),
                        color = tc.textSecondary.copy(alpha = 0.15f)
                    )
                }

                current.lastRunAt?.let { lastMs ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(scheduleDayAndWeekday(lastMs), fontSize = 14.sp, color = tc.textPrimary)
                            Text(scheduleTime24h(lastMs), fontSize = 12.sp, color = tc.textSecondary)
                        }
                        val failed = current.lastStatus == "error"
                        Text(
                            text = when (current.lastStatus) {
                                "error" -> "失败"
                                "running" -> "运行中"
                                else -> "成功"
                            },
                            fontSize = 13.sp,
                            color = if (failed) TelosColors.StatusRed else tc.textSecondary
                        )
                    }
                    HorizontalDivider(
                        modifier = Modifier.padding(start = 16.dp),
                        color = tc.textSecondary.copy(alpha = 0.15f)
                    )
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { showRunDetail = !showRunDetail }
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("查看运行记录", fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                    Icon(
                        imageVector = if (showRunDetail) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                        contentDescription = null,
                        tint = tc.textSecondary,
                        modifier = Modifier.size(18.dp)
                    )
                }

                if (showRunDetail) {
                    val historyRuns = store.runsById.values
                        .filter { it.scheduleId == current.id }
                        .sortedByDescending { it.startedAt }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text(
                            text = "累计执行 ${current.runCount} 次 · 后台静默运行并汇报至主聊 · Cron: ${current.cron}",
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            color = tc.textSecondary
                        )
                        Text(current.prompt, fontSize = 13.sp, color = tc.textPrimary.copy(alpha = 0.9f))
                        current.lastError?.takeIf { it.isNotEmpty() }?.let { err ->
                            Text("最近报错：$err", fontSize = 12.sp, color = TelosColors.StatusRed)
                        }
                        if (historyRuns.isNotEmpty()) {
                            HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.15f))
                            historyRuns.take(8).forEach { run ->
                                ScheduleRunRow(run = run, store = store)
                            }
                        }
                    }
                }
            }

            Button(
                onClick = { onEditInChat(current) },
                shape = CircleShape,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("在聊天中编辑", fontWeight = FontWeight.SemiBold)
            }
            OutlinedButton(
                enabled = !pendingDelete,
                onClick = { editing = true },
                shape = CircleShape,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("修改任务", fontWeight = FontWeight.SemiBold)
            }
            OutlinedButton(
                enabled = !pendingDelete,
                onClick = {
                    scope.launch {
                        store.runScheduleNow(current)
                        onDismiss()
                    }
                },
                shape = CircleShape,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("立即运行", fontWeight = FontWeight.SemiBold)
            }
            if (!store.isPaired) {
                Text(
                    "当前未连接电脑：新增、修改、启停和删除会先保存在手机，连接配对主机后自动同步；「立即运行」会在手机本机触发一次。",
                    fontSize = 12.sp,
                    color = tc.textSecondary,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth()
                )
            } else if (queued != null) {
                Text(
                    "更改已保存在待同步队列，连接主机后自动确认生效。",
                    fontSize = 12.sp,
                    color = tc.textSecondary,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth()
                )
            }
            TextButton(
                onClick = {
                    scope.launch {
                        store.deleteSchedule(current)
                        onDismiss()
                    }
                },
                enabled = !pendingDelete,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text("删除", color = TelosColors.StatusRed, fontWeight = FontWeight.SemiBold)
            }
            Spacer(Modifier.height(8.dp))
        }
    }

    if (editing) {
        NewScheduleDialog(
            store = store,
            onDismiss = { editing = false },
            existing = current
        )
    }
}

@Composable
private fun ScheduleRunRow(run: TelosRun, store: TelosStore) {
    val tc = LocalTelosColors.current
    val timeLabel = scheduleDateTime(run.startedAt)
    val statusLabel = when (run.status) {
        "running" -> "后台运行中"
        "failed" -> "失败"
        "cancelled" -> "已取消"
        else -> "已完成"
    }
    val statusColor = when (run.status) {
        "running" -> TelosColors.AccentBlue
        "failed" -> TelosColors.StatusRed
        else -> tc.textSecondary
    }
    val reportText = store.messagesById.values
        .firstOrNull { it.runId == run.id && it.role == "assistant" }
        ?.text
        ?.takeIf { it.isNotBlank() }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(tc.textPrimary.copy(alpha = 0.05f))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                timeLabel,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                color = tc.textSecondary,
                modifier = Modifier.weight(1f)
            )
            Text(statusLabel, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = statusColor)
        }
        run.error?.takeIf { it.isNotEmpty() }?.let { err ->
            Text(err, fontSize = 12.sp, color = TelosColors.StatusRed, maxLines = 2, overflow = TextOverflow.Ellipsis)
        } ?: reportText?.let { text ->
            Text(
                stripMarkdownPreview(text),
                fontSize = 12.sp,
                color = tc.textPrimary.copy(alpha = 0.85f),
                maxLines = 3,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

// MARK: - 新建 / 编辑定时任务（本机保存 + 待同步队列）

@Composable
fun NewScheduleDialog(
    store: TelosStore,
    onDismiss: () -> Unit,
    existing: TelosSchedule? = null
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val editing = existing != null
    var name by remember(existing?.id) { mutableStateOf(existing?.name ?: "") }
    var prompt by remember(existing?.id) { mutableStateOf(existing?.prompt ?: "") }
    var cron by remember(existing?.id) { mutableStateOf(existing?.cron ?: "0 9 * * *") }
    var enabled by remember(existing?.id) { mutableStateOf(existing?.enabled ?: true) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val cronValid = remember(cron) { cron.trim().split(Regex("\\s+")).size == 5 }
    val canSubmit = !saving && name.trim().isNotEmpty() && prompt.trim().isNotEmpty() && cronValid

    AlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        title = { Text(if (editing) "编辑定时任务" else "新建定时任务", fontWeight = FontWeight.Bold) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (!store.isPaired) {
                    Text(
                        "当前未连接电脑：任务会先保存在手机待同步队列，连接配对主机后自动同步并由电脑按时执行。",
                        fontSize = 12.sp,
                        color = TelosColors.StatusOrange
                    )
                } else {
                    Text(
                        "任务会同步到配对主机并按主机时区执行；若主机暂时不可达，修改会自动重试同步。",
                        fontSize = 12.sp,
                        color = tc.textSecondary
                    )
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it; error = null },
                    label = { Text("任务名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = prompt,
                    onValueChange = { prompt = it; error = null },
                    label = { Text("执行指令") },
                    minLines = 3,
                    maxLines = 5,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = cron,
                    onValueChange = { cron = it; error = null },
                    label = { Text("周期（5 段 Cron）") },
                    singleLine = true,
                    isError = !cronValid,
                    supportingText = { Text(if (cronValid) "例如 0 9 * * * 表示每天 09:00" else "周期格式应为 5 段 Cron") },
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    listOf(
                        "每天 09:00" to "0 9 * * *",
                        "工作日 09:00" to "0 9 * * 1-5",
                        "每周一 09:00" to "0 9 * * 1",
                        "每小时整点" to "0 * * * *"
                    ).forEach { (label, preset) ->
                        TextButton(onClick = { cron = preset; error = null }) {
                            Text(label, fontSize = 12.sp, color = tc.accent)
                        }
                    }
                }
                if (editing) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("启用任务", fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                        Switch(checked = enabled, onCheckedChange = { enabled = it })
                    }
                }
                error?.let { Text(it, fontSize = 12.sp, color = TelosColors.StatusRed) }
            }
        },
        confirmButton = {
            TextButton(
                enabled = canSubmit,
                onClick = {
                    saving = true
                    error = null
                    scope.launch {
                        val ok = if (existing == null) {
                            store.createSchedule(
                                name = name.trim(),
                                prompt = prompt.trim(),
                                cron = cron.trim()
                            )
                        } else {
                            store.updateSchedule(
                                schedule = existing,
                                name = name.trim(),
                                prompt = prompt.trim(),
                                cron = cron.trim(),
                                enabled = enabled
                            )
                        }
                        saving = false
                        if (ok) {
                            onDismiss()
                        } else {
                            error = store.scheduleQueue.lastValidationError ?: "未能保存定时任务，请检查周期格式。"
                        }
                    }
                }
            ) {
                Text(
                    when {
                        saving -> "保存中…"
                        editing -> "保存"
                        else -> "创建"
                    }
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !saving) { Text("取消") }
        }
    )
}