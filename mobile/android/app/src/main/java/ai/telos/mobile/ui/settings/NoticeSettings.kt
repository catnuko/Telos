package ai.telos.mobile.ui.settings

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowBackIosNew
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.TelosNotices
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.goals.ReminderRulesPanel
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard

/**
 * 通知设置页（对应 iOS NoticeSettingsView）。
 * 仅提供本机通知、通知渠道与偏好设置；不提供任何远程推送注册。
 */
@Composable
fun NoticeSettings(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    var expandSide by remember { mutableStateOf(false) }

    var pendingTest by remember { mutableStateOf(false) }
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        TelosNotices.onPermissionResult(granted)
        if (pendingTest) {
            pendingTest = false
            if (TelosNotices.permitted) TelosNotices.test()
        }
    }

    LaunchedEffect(store) {
        TelosNotices.attach(context, store)
        TelosNotices.onStoreUpdated(store)
        TelosNotices.route()
    }

    val prefs = TelosNotices.prefs
    val permitted = TelosNotices.permitted
    val permissionGranted = TelosNotices.permissionGranted
    val feedback = TelosNotices.feedback
    val error = TelosNotices.error

    Box(modifier = Modifier.fillMaxSize()) {
        LiquidAmbientBackdrop()

        Column(modifier = Modifier.fillMaxSize()) {
            // 顶部标题栏
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = onBack) {
                    Icon(Icons.Rounded.ArrowBackIosNew, "返回", tint = tc.textPrimary, modifier = Modifier.size(19.dp))
                }
                Text(
                    "通知",
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    color = tc.textPrimary,
                    modifier = Modifier.weight(1f)
                )
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 36.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                // ---- 权限与状态 ----
                Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                    NoticeToggleRow(
                        title = "允许通知",
                        subtitle = if (permitted) "本机通知已就绪" else "开启后可在锁屏或后台收到本机提醒",
                        checked = permitted,
                        onChange = { on ->
                            if (!on) {
                                TelosNotices.setEnabled(false)
                            } else {
                                TelosNotices.refreshPermission()
                                if (TelosNotices.permissionGranted) {
                                    TelosNotices.setEnabled(true)
                                } else if (Build.VERSION.SDK_INT >= 33) {
                                    permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    TelosNotices.openSystemNotificationSettings(context)
                                }
                            }
                        }
                    )
                    if (!permissionGranted) {
                        HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "系统尚未授予通知权限",
                                fontSize = 12.sp,
                                color = TelosColors.StatusOrange,
                                modifier = Modifier.weight(1f)
                            )
                            TextButton(onClick = { TelosNotices.openSystemNotificationSettings(context) }) {
                                Text("前往系统设置")
                            }
                        }
                    }
                    HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                    NoticeInfoRow("本机提醒", if (permitted) "已就绪" else "未开启")
                    NoticeInfoRow("主机推送", TelosNotices.status)
                    HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                    Button(
                        onClick = {
                            TelosNotices.refreshPermission()
                            if (TelosNotices.permissionGranted) {
                                if (!TelosNotices.prefs.enabled) TelosNotices.setEnabled(true)
                                TelosNotices.test()
                            } else if (Build.VERSION.SDK_INT >= 33) {
                                pendingTest = true
                                permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                            } else {
                                TelosNotices.openSystemNotificationSettings(context)
                            }
                        },
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 12.dp)
                    ) {
                        Text("发送本机测试通知")
                    }
                    feedback?.let {
                        Text(
                            text = it,
                            fontSize = 12.sp,
                            color = tc.textSecondary,
                            modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 10.dp)
                        )
                    }
                    error?.let {
                        Text(
                            text = it,
                            fontSize = 12.sp,
                            color = TelosColors.StatusOrange,
                            modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 10.dp)
                        )
                    }
                    Text(
                        text = "正在使用 Telos 时不弹通知。锁屏提醒还受系统省电与通知设置影响。Android 版仅支持本机通知与闹钟提醒，不接收电脑端推送。",
                        fontSize = 11.sp,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 12.dp)
                    )
                }

                // ---- 本机提醒 ----
                Column(
                    modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        "本机提醒",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(horizontal = 2.dp)
                    )
                    ReminderRulesPanel(store = store)
                    if (!TelosNotices.exactAlarmAllowed(context)) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "系统未允许精确闹钟，提醒可能延迟几分钟。",
                                fontSize = 11.sp,
                                color = TelosColors.StatusOrange,
                                modifier = Modifier.weight(1f)
                            )
                            TextButton(onClick = { TelosNotices.openExactAlarmSettings(context) }) {
                                Text("去允许")
                            }
                        }
                    }
                }

                // ---- 通知内容 ----
                Text(
                    "通知内容",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = tc.textSecondary,
                    modifier = Modifier.padding(start = 4.dp)
                )
                Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                    NoticeToggleRow("主聊新回复", checked = prefs.main) { on ->
                        TelosNotices.updatePrefs { it.copy(main = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("旁聊新回复", checked = prefs.side) { on ->
                        TelosNotices.updatePrefs { it.copy(side = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("定时任务完成", checked = prefs.reports) { on ->
                        TelosNotices.updatePrefs { it.copy(reports = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("定时任务失败", checked = prefs.failures) { on ->
                        TelosNotices.updatePrefs { it.copy(failures = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("待审批操作", checked = prefs.approvals) { on ->
                        TelosNotices.updatePrefs { it.copy(approvals = on) }
                    }
                    val sideSessions = store.sideSessions
                    if (sideSessions.isNotEmpty()) {
                        NoticeDivider()
                        val mutedCount = sideSessions.count { it.id in prefs.muted }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { expandSide = !expandSide }
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "单独设置旁聊",
                                fontSize = 15.sp,
                                color = tc.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                if (mutedCount > 0) "已静音 $mutedCount" else "${sideSessions.size} 个旁聊",
                                fontSize = 12.sp,
                                color = tc.textSecondary
                            )
                            Icon(
                                if (expandSide) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                null,
                                tint = tc.textTertiary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                        if (expandSide) {
                            sideSessions.forEach { session ->
                                val on = session.id !in prefs.muted
                                NoticeToggleRow(
                                    title = session.title.ifBlank { "旁聊" },
                                    checked = on,
                                    onChange = { checked ->
                                        TelosNotices.updatePrefs { p ->
                                            p.copy(muted = if (checked) p.muted - session.id else p.muted + session.id)
                                        }
                                    }
                                )
                            }
                        }
                    }
                }

                // ---- 提示方式 ----
                Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                    NoticeToggleRow("声音", checked = prefs.sound) { on ->
                        TelosNotices.updatePrefs { it.copy(sound = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("应用角标", checked = prefs.badge) { on ->
                        TelosNotices.updatePrefs { it.copy(badge = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("显示内容预览", checked = prefs.preview) { on ->
                        TelosNotices.updatePrefs { it.copy(preview = on) }
                    }
                    NoticeDivider()
                    NoticeToggleRow("定时静音", checked = prefs.quiet) { on ->
                        TelosNotices.updatePrefs { it.copy(quiet = on) }
                    }
                    if (prefs.quiet) {
                        NoticeDivider()
                        HourStepperRow(
                            label = "开始",
                            hour = prefs.start,
                            onMinus = { TelosNotices.updatePrefs { it.copy(start = (it.start + 23) % 24) } },
                            onPlus = { TelosNotices.updatePrefs { it.copy(start = (it.start + 1) % 24) } }
                        )
                        NoticeDivider()
                        HourStepperRow(
                            label = "结束",
                            hour = prefs.end,
                            onMinus = { TelosNotices.updatePrefs { it.copy(end = (it.end + 23) % 24) } },
                            onPlus = { TelosNotices.updatePrefs { it.copy(end = (it.end + 1) % 24) } }
                        )
                    }
                    Text(
                        text = "静音时段只关闭声音。开启预览后，消息摘要可能显示在锁屏与通知中心；审批内容始终隐藏。应用角标与通知数字受桌面启动器支持情况影响。",
                        fontSize = 11.sp,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(horizontal = 16.dp).padding(top = 10.dp, bottom = 12.dp)
                    )
                }
            }
        }
    }
}

@Composable
private fun NoticeDivider() {
    val tc = LocalTelosColors.current
    HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = tc.textSecondary.copy(alpha = 0.14f))
}

@Composable
private fun NoticeInfoRow(label: String, value: String) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
        Text(value, fontSize = 13.sp, color = tc.textSecondary, textAlign = TextAlign.End)
    }
}

@Composable
private fun NoticeToggleRow(
    title: String,
    subtitle: String? = null,
    checked: Boolean,
    enabled: Boolean = true,
    onChange: (Boolean) -> Unit
) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled) { onChange(!checked) }
            .padding(horizontal = 16.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                title,
                fontSize = 15.sp,
                color = if (enabled) tc.textPrimary else tc.textSecondary
            )
            if (!subtitle.isNullOrEmpty()) {
                Text(subtitle, fontSize = 11.sp, color = tc.textSecondary)
            }
        }
        Switch(checked = checked, enabled = enabled, onCheckedChange = onChange)
    }
}

@Composable
private fun HourStepperRow(
    label: String,
    hour: Int,
    onMinus: () -> Unit,
    onPlus: () -> Unit
) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(label, fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
        IconButton(onClick = onMinus, modifier = Modifier.size(34.dp)) {
            Icon(Icons.Rounded.Remove, "减少$label", tint = tc.textPrimary, modifier = Modifier.size(18.dp))
        }
        Text(
            text = "${hour.toString().padStart(2, '0')} 时",
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
            color = tc.textPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(min = 64.dp)
        )
        IconButton(onClick = onPlus, modifier = Modifier.size(34.dp)) {
            Icon(Icons.Rounded.Add, "增加$label", tint = tc.textPrimary, modifier = Modifier.size(18.dp))
        }
    }
}