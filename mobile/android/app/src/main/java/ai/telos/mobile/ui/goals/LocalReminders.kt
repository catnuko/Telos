package ai.telos.mobile.ui.goals

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.ReminderRule
import ai.telos.mobile.core.TelosNotices
import ai.telos.mobile.core.TelosSchedule
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import java.text.SimpleDateFormat
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * 事务页使用的「本机提醒」区块（对应 iOS GoalsTabView.reminderSection + ReminderRows）。
 * 由 GoalsScreen 直接作为独立卡片放入列表即可。
 */
@Composable
fun LocalReminders(store: TelosStore) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    var deepLinkedSchedule by remember { mutableStateOf<TelosSchedule?>(null) }

    LaunchedEffect(store, store.isPaired, store.savedNodeId, store.activeOrigin) {
        TelosNotices.attach(context, store)
    }
    // 通知点击跳转：命中电脑端定时任务时直接打开详情
    val pendingScheduleId = TelosNotices.pendingSchedule
    val schedules = store.schedulesById
    LaunchedEffect(pendingScheduleId, schedules) {
        if (!pendingScheduleId.isNullOrEmpty()) {
            val target = schedules[pendingScheduleId]
            if (target != null) {
                deepLinkedSchedule = target
                TelosNotices.consumePendingSchedule(pendingScheduleId)
            }
        }
    }

    val pendingChanges = store.scheduleQueue.pendingChanges

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(18.dp)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "本机提醒",
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = tc.textSecondary,
                modifier = Modifier.weight(1f)
            )
            if (!TelosNotices.permitted) {
                Text("未开启", fontSize = 11.sp, color = TelosColors.StatusOrange)
            }
        }
        if (store.isPaired && pendingChanges.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = "等待主机确认",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = tc.textSecondary
                )
                pendingChanges.forEach { op ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Text(
                            text = op.name,
                            fontSize = 13.sp,
                            color = tc.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(
                            onClick = { store.scheduleQueue.retryNow() },
                            contentPadding = PaddingValues(horizontal = 8.dp)
                        ) {
                            Text("重试", fontSize = 13.sp)
                        }
                        if (op.action != "delete") {
                            TextButton(
                                onClick = { store.scheduleQueue.cancelChange(op) },
                                contentPadding = PaddingValues(horizontal = 8.dp)
                            ) {
                                Text("取消", fontSize = 13.sp, color = TelosColors.StatusRed)
                            }
                        }
                    }
                }
                store.scheduleQueue.lastError?.let {
                    Text(it, fontSize = 11.sp, color = TelosColors.StatusOrange)
                }
            }
            HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.14f))
        }
        ReminderRulesPanel(store = store)
    }

    deepLinkedSchedule?.let { original ->
        val live = store.schedulesById[original.id]
        if (live == null) {
            LaunchedEffect(original.id) { deepLinkedSchedule = null }
        } else {
            ScheduleDetailSheet(
                schedule = live,
                store = store,
                onDismiss = { deepLinkedSchedule = null },
                onEditInChat = { item ->
                    deepLinkedSchedule = null
                    store.editScheduleInChat(item)
                }
            )
        }
    }
}

/**
 * 「到点也提醒我」开关与覆盖状态（对应 iOS ScheduleDetailBottomSheet 通知段落）。
 * 供 ScheduleDetailSheet 直接插入使用，避免本文件改动 SchedulesSection。
 */
@Composable
fun ScheduleDueNoticeControl(store: TelosStore, schedule: TelosSchedule) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        TelosNotices.onPermissionResult(granted)
    }
    val enabled = TelosNotices.isScheduleDue(schedule.id)
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "到点也提醒我",
                fontSize = 15.sp,
                color = tc.textPrimary,
                modifier = Modifier.weight(1f)
            )
            Switch(
                checked = enabled,
                enabled = store.isPaired,
                onCheckedChange = { on ->
                    TelosNotices.setScheduleDue(schedule.id, on)
                    if (on && !TelosNotices.permitted) {
                        TelosNotices.refreshPermission()
                        if (TelosNotices.permissionGranted) {
                            TelosNotices.setEnabled(true)
                        } else if (Build.VERSION.SDK_INT >= 33) {
                            launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        } else {
                            TelosNotices.openSystemNotificationSettings(context)
                        }
                    }
                }
            )
        }
        if (enabled) {
            val end = TelosNotices.coverage[schedule.id]
            if (end != null) {
                Text(
                    "本机已登记到 ${formatRuleTime(end)}，打开应用自动续排。",
                    fontSize = 11.sp,
                    color = tc.textSecondary
                )
            } else {
                Text(
                    "尚未登记到点提醒",
                    fontSize = 11.sp,
                    color = TelosColors.StatusOrange
                )
            }
        }
    }
}

/**
 * 提醒规则列表 + 新建/编辑对话框（NoticeSettings 与本机提醒卡片共用）。
 */
@Composable
fun ReminderRulesPanel(store: TelosStore) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    var showNew by remember { mutableStateOf(false) }
    var editingId by remember { mutableStateOf<String?>(null) }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        TelosNotices.onPermissionResult(granted)
    }

    fun requestEnable() {
        TelosNotices.refreshPermission()
        if (TelosNotices.permissionGranted) {
            TelosNotices.setEnabled(true)
        } else if (Build.VERSION.SDK_INT >= 33) {
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            TelosNotices.openSystemNotificationSettings(context)
        }
    }

    // 通知点击跳转：如果 pendingSchedule 命中本机提醒，直接打开编辑
    val pending = TelosNotices.pendingSchedule
    val currentRules = TelosNotices.rules
    LaunchedEffect(pending, currentRules) {
        if (!pending.isNullOrEmpty()) {
            val rule = TelosNotices.rules.firstOrNull { it.id == pending }
            if (rule != null) {
                editingId = rule.id
                TelosNotices.consumePendingSchedule(rule.id)
            }
        }
    }

    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .clickable { showNew = true }
                .padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(Icons.Rounded.Add, null, tint = tc.accent, modifier = Modifier.size(20.dp))
            Text("添加提醒", fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.accent)
        }

        if (TelosNotices.rules.isEmpty()) {
            Text(
                "还没有本机提醒。到点由手机本机通知提醒，不会在后台运行 AI。",
                fontSize = 12.sp,
                color = tc.textSecondary
            )
        } else {
            TelosNotices.rules.forEach { rule ->
                ReminderRuleRow(
                    rule = rule,
                    onEdit = { editingId = rule.id },
                    onToggle = { on ->
                        TelosNotices.toggleRule(rule.id, on)
                        if (on && !TelosNotices.permitted) requestEnable()
                    }
                )
            }
        }
    }

    if (showNew) {
        ReminderEditorDialog(
            existing = null,
            store = store,
            onDismiss = { showNew = false },
            onRequestEnable = { requestEnable() }
        )
    }
    val editingRule = editingId?.let { id -> TelosNotices.rules.firstOrNull { it.id == id } }
    if (editingRule != null) {
        ReminderEditorDialog(
            existing = editingRule,
            store = store,
            onDismiss = { editingId = null },
            onRequestEnable = { requestEnable() }
        )
    } else if (editingId != null) {
        LaunchedEffect(editingId, TelosNotices.rules) {
            if (TelosNotices.rules.none { it.id == editingId }) editingId = null
        }
    }
}

@Composable
private fun ReminderRuleRow(
    rule: ReminderRule,
    onEdit: () -> Unit,
    onToggle: (Boolean) -> Unit
) {
    val tc = LocalTelosColors.current
    val next = remember(rule) { rule.next() }
    val expired = rule.expired()
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(10.dp))
                .clickable(onClick = onEdit)
                .padding(vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp)
        ) {
            Text(
                text = rule.title,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                color = if (rule.enabled) tc.textPrimary else tc.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (next != null) {
                Text(
                    text = formatRuleTime(next) + " · " + cadenceLabel(rule.cadence),
                    fontSize = 12.sp,
                    color = tc.textSecondary
                )
                Text(
                    text = if (TelosNotices.registered.contains(rule.id)) "本机 · 已登记" else "本机 · 尚未登记，请检查通知权限",
                    fontSize = 11.sp,
                    color = if (TelosNotices.registered.contains(rule.id)) tc.textTertiary else TelosColors.StatusOrange
                )
            } else {
                Text(
                    text = if (expired) "已到期" else "已暂停",
                    fontSize = 12.sp,
                    color = tc.textSecondary
                )
            }
        }
        Switch(
            checked = rule.enabled,
            enabled = !expired,
            onCheckedChange = onToggle
        )
    }
}

private fun cadenceLabel(cadence: String): String = when (cadence) {
    "daily" -> "每天"
    "weekly" -> "每周"
    else -> "仅一次"
}

private fun formatRuleTime(ms: Long, zone: String? = null): String {
    val fmt = SimpleDateFormat("M月d日 HH:mm", Locale.getDefault())
    if (!zone.isNullOrEmpty()) {
        runCatching { fmt.timeZone = TimeZone.getTimeZone(zone) }
    }
    return fmt.format(Date(ms))
}

private val WEEKDAY_LABELS = listOf("一", "二", "三", "四", "五", "六", "日")

@Composable
private fun ReminderEditorDialog(
    existing: ReminderRule?,
    store: TelosStore,
    onDismiss: () -> Unit,
    onRequestEnable: () -> Unit
) {
    val tc = LocalTelosColors.current
    val zone = remember { ZoneId.systemDefault() }
    val initialZoned = remember(existing?.id) {
        val baseMs = existing?.timeMs ?: (System.currentTimeMillis() + 10 * 60 * 1000L)
        Instant.ofEpochMilli(baseMs).atZone(zone)
    }
    val canHost = existing == null && store.isPaired
    var hostMode by remember(existing?.id) { mutableStateOf(false) }
    val isHost = hostMode && canHost
    var title by remember(existing?.id) { mutableStateOf(existing?.title ?: "") }
    var prompt by remember(existing?.id) { mutableStateOf("") }
    var cadence by remember(existing?.id) { mutableStateOf(existing?.cadence ?: "once") }
    var date by remember(existing?.id) { mutableStateOf(initialZoned.toLocalDate()) }
    var hour by remember(existing?.id) { mutableStateOf(initialZoned.hour) }
    var minute by remember(existing?.id) { mutableStateOf(initialZoned.minute) }
    var weekday by remember(existing?.id) { mutableStateOf(initialZoned.dayOfWeek.value) }
    var failure by remember(existing?.id) { mutableStateOf<String?>(null) }

    fun updateDate(newDate: LocalDate) {
        date = newDate
        weekday = newDate.dayOfWeek.value
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = tc.surface,
        title = {
            Text(
                text = when {
                    existing != null -> "编辑本机提醒"
                    isHost -> "新建电脑任务"
                    else -> "新建提醒"
                },
                fontWeight = FontWeight.Bold,
                color = tc.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (canHost) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(false to "本机提醒", true to "电脑执行").forEach { (host, label) ->
                            val selected = isHost == host
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(CircleShape)
                                    .background(if (selected) tc.accent.copy(alpha = 0.18f) else tc.surfaceSecondary)
                                    .clickable {
                                        hostMode = host
                                        if (host && cadence == "once") cadence = "daily"
                                        failure = null
                                    }
                                    .padding(vertical = 8.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = label,
                                    fontSize = 13.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (selected) tc.accent else tc.textPrimary
                                )
                            }
                        }
                    }
                }

                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it; failure = null },
                    label = { Text("名称") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text),
                    modifier = Modifier.fillMaxWidth()
                )

                if (isHost) {
                    OutlinedTextField(
                        value = prompt,
                        onValueChange = { prompt = it; failure = null },
                        label = { Text("让助手执行什么？") },
                        minLines = 2,
                        maxLines = 4,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text),
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                // 重复方式（电脑执行不支持仅一次，与 iOS 一致）
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("重复", fontSize = 12.sp, color = tc.textSecondary)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val options = if (isHost) {
                            listOf("daily" to "每天", "weekly" to "每周")
                        } else {
                            listOf("once" to "仅一次", "daily" to "每天", "weekly" to "每周")
                        }
                        options.forEach { (key, label) ->
                            val selected = cadence == key
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(CircleShape)
                                    .background(if (selected) tc.accent.copy(alpha = 0.18f) else tc.surfaceSecondary)
                                    .clickable {
                                        cadence = key
                                        if (key == "weekly") weekday = date.dayOfWeek.value
                                        failure = null
                                    }
                                    .padding(vertical = 8.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = label,
                                    fontSize = 13.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (selected) tc.accent else tc.textPrimary
                                )
                            }
                        }
                    }
                }

                // 每周：选择星期
                if (cadence == "weekly") {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("星期", fontSize = 12.sp, color = tc.textSecondary)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            WEEKDAY_LABELS.forEachIndexed { index, label ->
                                val iso = index + 1
                                val selected = weekday == iso
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(CircleShape)
                                        .background(if (selected) tc.accent else tc.surfaceSecondary)
                                        .clickable { weekday = iso }
                                        .padding(vertical = 8.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        text = label,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                        color = if (selected) Color.White else tc.textPrimary
                                    )
                                }
                            }
                        }
                    }
                }

                // 仅一次：选择日期
                if (!isHost && cadence == "once") {
                    StepperRow(
                        label = "日期",
                        value = "${date.year}年${date.monthValue}月${date.dayOfMonth}日",
                        onMinus = { updateDate(date.minusDays(1)) },
                        onPlus = { updateDate(date.plusDays(1)) }
                    )
                }

                // 时间
                StepperRow(
                    label = "小时",
                    value = String.format(Locale.US, "%02d", hour),
                    onMinus = { hour = (hour + 23) % 24 },
                    onPlus = { hour = (hour + 1) % 24 }
                )
                StepperRow(
                    label = "分钟",
                    value = String.format(Locale.US, "%02d", minute),
                    onMinus = { minute = (minute + 59) % 60 },
                    onPlus = { minute = (minute + 1) % 60 }
                )

                Text(
                    text = if (isHost) {
                        "按电脑时区执行，主机确认后生效。电脑须保持在线。"
                    } else {
                        "按 ${TimeZone.getDefault().id} 提醒，不会在后台运行 AI。关闭预览时通知会隐藏名称。"
                    },
                    fontSize = 11.sp,
                    color = tc.textSecondary
                )

                failure?.let {
                    Text(it, fontSize = 12.sp, color = TelosColors.StatusOrange)
                }

                if (existing != null) {
                    TextButton(
                        onClick = {
                            TelosNotices.removeRule(existing.id)
                            onDismiss()
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Icon(Icons.Rounded.DeleteOutline, null, tint = TelosColors.StatusRed, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("删除提醒", color = TelosColors.StatusRed, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = title.trim().isNotEmpty() && (!isHost || prompt.trim().isNotEmpty()),
                onClick = {
                    val cleanTitle = title.trim()
                    if (cleanTitle.isEmpty()) {
                        failure = "请输入提醒名称"
                        return@TextButton
                    }
                    val saveZone = ZoneId.systemDefault()
                    val targetDate: LocalDate = when (cadence) {
                        "once" -> date
                        "weekly" -> LocalDate.now(saveZone)
                            .with(TemporalAdjusters.nextOrSame(DayOfWeek.of(weekday.coerceIn(1, 7))))
                        else -> LocalDate.now(saveZone)
                    }
                    val timeMs = targetDate.atTime(hour, minute).atZone(saveZone).toInstant().toEpochMilli()
                    val rule = (existing ?: ReminderRule(title = cleanTitle, timeMs = timeMs)).copy(
                        title = cleanTitle,
                        timeMs = timeMs,
                        cadence = cadence,
                        enabled = true,
                        zone = TimeZone.getDefault().id,
                        weekday = if (cadence == "weekly") weekday.coerceIn(1, 7) else null
                    )
                    if (isHost) {
                        val cleanPrompt = prompt.trim()
                        if (cleanPrompt.isEmpty()) {
                            failure = "请填写让助手执行的内容"
                            return@TextButton
                        }
                        if (store.scheduleQueue.createSchedule(rule.title, cleanPrompt, rule.cron())) {
                            onDismiss()
                        } else {
                            failure = store.scheduleQueue.lastValidationError ?: "无法保存，请检查主机连接。"
                        }
                    } else {
                        if (rule.next() == null) {
                            failure = "请选择未来的时间"
                            return@TextButton
                        }
                        if (TelosNotices.saveRule(rule)) {
                            if (!TelosNotices.permitted) onRequestEnable()
                            onDismiss()
                        } else {
                            failure = TelosNotices.error ?: "保存失败"
                        }
                    }
                }
            ) {
                Text("保存", fontWeight = FontWeight.SemiBold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        }
    )
}

@Composable
private fun StepperRow(
    label: String,
    value: String,
    onMinus: () -> Unit,
    onPlus: () -> Unit
) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(label, fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
        IconButton(onClick = onMinus, modifier = Modifier.size(34.dp)) {
            Icon(Icons.Rounded.Remove, "减少$label", tint = tc.textPrimary, modifier = Modifier.size(18.dp))
        }
        Text(
            text = value,
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
            color = tc.textPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(min = 96.dp)
        )
        IconButton(onClick = onPlus, modifier = Modifier.size(34.dp)) {
            Icon(Icons.Rounded.Add, "增加$label", tint = tc.textPrimary, modifier = Modifier.size(18.dp))
        }
    }
}