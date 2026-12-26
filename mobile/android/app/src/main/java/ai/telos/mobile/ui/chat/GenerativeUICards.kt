package ai.telos.mobile.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.*

@Composable
fun GenerativeUICardsStack(
    tools: List<ToolCallRecord>,
    store: TelosStore,
    modifier: Modifier = Modifier
) {
    val renderable = remember(tools) {
        tools.filter { it.ui != null || (it.name == "resource_create" && it.status == "denied") }
    }
    if (renderable.isEmpty()) return

    Column(
        modifier = modifier.widthIn(max = 344.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        for (tool in renderable) {
            val ui = tool.ui
            if (ui != null) {
                when (ui.kind) {
                    "resource_card" -> ui.resource?.let { InlineResourceGenUICard(it, ui.action, store) }
                    "task_card" -> ui.tasks?.forEach { InlineTaskGenUICard(it, store) }
                    "schedule_card" -> ui.schedule?.let { InlineScheduleGenUICard(it, store) }
                    "side_chat_card" -> ui.sideChat?.let { side ->
                        ConversationLinkCard(side.title, side.preview, "进入旁聊", false) {
                            if (store.sessions.any { it.id == side.id }) {
                                store.selectSession(side.id)
                                store.selectedTab = MainTab.CHAT
                            } else store.showToast("warn", "旁聊已删除或尚未同步")
                        }
                    }
                    "space_card" -> ui.space?.let { space ->
                        ConversationLinkCard(space.name, space.summary ?: space.description, "打开空间", true) {
                            store.spacesController.openSpace(space.id)
                            store.selectedTab = MainTab.CAPABILITIES
                        }
                    }
                    "custom_card" -> InlineCustomGenUICard(ui, store)
                }
            } else if (tool.name == "resource_create" && tool.status == "denied") {
                val tc = LocalTelosColors.current
                Row(
                    modifier = Modifier
                        .telosGlassCapsule()
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(Icons.Rounded.Inventory2, null, tint = tc.textSecondary, modifier = Modifier.size(14.dp))
                    Text("已跳过创建该资源", fontSize = 12.sp, color = tc.textSecondary)
                }
            }
        }
    }
}

@Composable
fun InlineApprovalCard(
    approval: TelosApproval,
    store: TelosStore
) {
    val isResource = approval.tool == "resource_create" || approval.ui?.kind == "resource_card"
    if (isResource) {
        ResourceProposalApprovalCard(approval, approval.ui?.resource, store)
        return
    }
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 20.dp, tint = TelosColors.StatusOrange.copy(alpha = 0.13f))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(Icons.Rounded.PanTool, null, tint = TelosColors.StatusOrange, modifier = Modifier.size(22.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(approval.title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                Text("工具：${approval.tool}", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary)
            }
        }

        if (approval.detail.isNotEmpty()) {
            Text(
                text = approval.detail,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                color = tc.textSecondary,
                maxLines = 8,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(tc.surfaceSecondary.copy(alpha = 0.85f))
                    .padding(9.dp)
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = {
                    busy = true
                    scope.launch { store.resolveApproval(approval, false); busy = false }
                },
                enabled = !busy,
                shape = CircleShape,
                modifier = Modifier.weight(1f)
            ) {
                Text("拒绝", fontWeight = FontWeight.SemiBold, color = TelosColors.StatusRed)
            }
            Button(
                onClick = {
                    busy = true
                    scope.launch { store.resolveApproval(approval, true); busy = false }
                },
                enabled = !busy,
                shape = CircleShape,
                modifier = Modifier.weight(1f)
            ) {
                Text("批准执行", fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
fun ResourceProposalApprovalCard(
    approval: TelosApproval,
    snapshot: GenerativeUIResourceSnapshot?,
    store: TelosStore
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 20.dp, tint = TelosColors.AccentCyan.copy(alpha = 0.13f))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(TelosColors.AccentCyan.copy(alpha = 0.16f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = TelosIconResolver.resolve(snapshot?.icon, snapshot?.kind.orEmpty()),
                    contentDescription = null,
                    tint = TelosColors.AccentCyan,
                    modifier = Modifier.size(18.dp)
                )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = snapshot?.categoryLabel ?: "动态资源",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TelosColors.AccentCyan,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(TelosColors.AccentCyan.copy(alpha = 0.14f))
                            .padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                    Text("询问是否沉淀为资源", fontSize = 11.sp, color = tc.textSecondary)
                }
                Text(
                    text = snapshot?.name ?: approval.title,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = tc.textPrimary
                )
            }
        }

        val desc = snapshot?.description?.takeIf { it.isNotEmpty() } ?: approval.detail
        if (desc.isNotEmpty()) {
            Text(desc, fontSize = 13.sp, color = tc.textSecondary, maxLines = 5, overflow = TextOverflow.Ellipsis)
        }

        val fields = snapshot?.fields?.entries?.sortedBy { it.key }.orEmpty()
        if (fields.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(tc.surfaceSecondary.copy(alpha = 0.85f))
                    .padding(9.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                fields.forEach { (k, v) ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(k, fontSize = 11.sp, color = tc.textSecondary)
                        Text(v, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }

        if (!snapshot?.envName.isNullOrEmpty() || snapshot?.hasSecret == true) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                snapshot?.envName?.takeIf { it.isNotEmpty() }?.let { env ->
                    Text(
                        text = "\$$env",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = TelosColors.AccentCyan,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(TelosColors.AccentCyan.copy(alpha = 0.12f))
                            .padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
                if (snapshot?.hasSecret == true) {
                    Text(
                        text = "${snapshot.secretMask ?: "密钥"} · 保险箱加密",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = tc.textSecondary,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(tc.surfaceSecondary)
                            .padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = {
                    busy = true
                    scope.launch { store.resolveApproval(approval, false); busy = false }
                },
                enabled = !busy,
                shape = CircleShape,
                modifier = Modifier.weight(1f)
            ) {
                Text("暂不创建", fontWeight = FontWeight.SemiBold)
            }
            Button(
                onClick = {
                    busy = true
                    scope.launch { store.resolveApproval(approval, true); busy = false }
                },
                enabled = !busy,
                shape = CircleShape,
                modifier = Modifier.weight(1f)
            ) {
                Text("确认创建", fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
fun InlineResourceGenUICard(
    snapshot: GenerativeUIResourceSnapshot,
    action: String?,
    store: TelosStore
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val live = snapshot.id?.let { store.resourcesById[it] }
    val isRemoved = snapshot.id != null && live == null
    val title = live?.name ?: snapshot.name
    val category = live?.kindLabel ?: snapshot.categoryLabel
    val desc = live?.description ?: snapshot.description
    val fields = (live?.fields ?: snapshot.fields).orEmpty().entries.sortedBy { it.key }
    val env = live?.envName ?: snapshot.envName
    val secretMask = if (live?.hasSecret == true || snapshot.hasSecret == true) live?.secretMask ?: snapshot.secretMask ?: "已加密" else null

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 18.dp, tint = TelosColors.AccentCyan.copy(alpha = 0.09f))
            .padding(13.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background((if (isRemoved) tc.textSecondary else TelosColors.AccentCyan).copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = TelosIconResolver.resolve(live?.icon ?: snapshot.icon, live?.kind ?: snapshot.kind),
                    contentDescription = null,
                    tint = if (isRemoved) tc.textSecondary else TelosColors.AccentCyan,
                    modifier = Modifier.size(17.dp)
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "$category · ${if (isRemoved) "已移除" else if (action == "updated") "已更新资源" else "已沉淀资源"}",
                    fontSize = 11.sp,
                    color = TelosColors.AccentCyan,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = title,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (isRemoved) tc.textSecondary else tc.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (live != null && store.isPaired) {
                Switch(
                    checked = live.online,
                    onCheckedChange = { next -> scope.launch { store.patchResource(live, online = next) } },
                    modifier = Modifier.scale(0.8f)
                )
            }
        }

        if (desc.isNotEmpty()) {
            Text(desc, fontSize = 12.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }

        if (fields.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(9.dp))
                    .background(tc.surfaceSecondary.copy(alpha = 0.85f))
                    .padding(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                fields.take(4).forEach { (k, v) ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(k, fontSize = 11.sp, color = tc.textSecondary)
                        Text(v, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textPrimary, maxLines = 1)
                    }
                }
            }
        }

        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (!env.isNullOrEmpty()) {
                Text(
                    "\$$env",
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = TelosColors.AccentCyan,
                    modifier = Modifier.clip(CircleShape).background(TelosColors.AccentCyan.copy(alpha = 0.12f)).padding(horizontal = 7.dp, vertical = 2.dp)
                )
            }
            if (secretMask != null) {
                Text(
                    secretMask,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = tc.textSecondary,
                    modifier = Modifier.clip(CircleShape).background(tc.surfaceSecondary).padding(horizontal = 7.dp, vertical = 2.dp)
                )
            }
            Spacer(Modifier.weight(1f))
            if (live != null) {
                Row(
                    modifier = Modifier.clickable { store.inspectingResourceFromChat = live },
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("详情与修改", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.accent)
                    Icon(Icons.Rounded.ChevronRight, null, tint = tc.accent, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

@Composable
fun InlineTaskGenUICard(
    snapshot: GenerativeUITaskSnapshot,
    store: TelosStore
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val live = store.tasksById[snapshot.id]
    val phase = live?.phase ?: snapshot.phase
    val phaseColor = when (phase) {
        "running" -> TelosColors.AccentCyan
        "blocked" -> TelosColors.StatusOrange
        "completed" -> TelosColors.StatusGreen
        "cancelled" -> tc.textSecondary
        else -> TelosColors.AccentIndigo
    }
    val phaseLabel = live?.phaseLabel ?: when (phase) {
        "running" -> "执行中"; "blocked" -> "待介入"; "completed" -> "已完成"; "cancelled" -> "已取消"; else -> "排队中"
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 18.dp, tint = phaseColor.copy(alpha = 0.09f))
            .padding(13.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(26.dp)
                    .clickable(enabled = live != null) {
                        live?.let {
                            val next = if (it.phase == "completed") "pending" else "completed"
                            scope.launch { store.updateTaskPhase(it, next) }
                        }
                    },
                contentAlignment = Alignment.Center
            ) {
                if (phase == "running") {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(20.dp), color = phaseColor)
                } else {
                    Icon(
                        imageVector = when (phase) {
                            "completed" -> Icons.Rounded.CheckCircle
                            "blocked" -> Icons.Rounded.Error
                            else -> Icons.Rounded.RadioButtonUnchecked
                        },
                        contentDescription = null,
                        tint = phaseColor,
                        modifier = Modifier.size(22.dp)
                    )
                }
            }

            Column(modifier = Modifier.weight(1f)) {
                Text("事务 · $phaseLabel", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = phaseColor)
                Text(
                    text = live?.title ?: snapshot.title,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (phase == "completed") tc.textSecondary else tc.textPrimary,
                    textDecoration = if (phase == "completed") TextDecoration.LineThrough else TextDecoration.None,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            IconButton(onClick = { store.selectedTab = MainTab.GOALS }, modifier = Modifier.size(28.dp)) {
                Icon(Icons.Rounded.OpenInNew, null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
            }
        }

        val obj = live?.objective ?: snapshot.objective
        if (obj.isNotEmpty()) {
            Text(obj, fontSize = 12.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun InlineScheduleGenUICard(
    snapshot: GenerativeUIScheduleSnapshot,
    store: TelosStore
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val live = store.schedulesById[snapshot.id]
    val enabled = live?.enabled ?: snapshot.enabled
    val nextTs = live?.nextRunAt ?: snapshot.nextRunAt
    val nextStr = remember(nextTs) {
        nextTs?.let { SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(it.toLong())) }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 18.dp, tint = TelosColors.AccentPurple.copy(alpha = 0.09f))
            .padding(13.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background((if (enabled) TelosColors.AccentPurple else tc.textSecondary).copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Rounded.Schedule, null, tint = if (enabled) TelosColors.AccentPurple else tc.textSecondary, modifier = Modifier.size(17.dp))
            }
            Column(modifier = Modifier.weight(1f)) {
                Text("定时任务", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = TelosColors.AccentPurple)
                Text(live?.name ?: snapshot.name, fontSize = 14.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary, maxLines = 1)
            }
            if (live != null && store.isPaired) {
                Switch(
                    checked = live.enabled,
                    onCheckedChange = { next -> scope.launch { store.toggleSchedule(live, next) } },
                    modifier = Modifier.scale(0.8f)
                )
            }
        }

        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = live?.cron ?: snapshot.cron,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                color = TelosColors.AccentPurple,
                modifier = Modifier
                    .clip(CircleShape)
                    .background(TelosColors.AccentPurple.copy(alpha = 0.12f))
                    .padding(horizontal = 8.dp, vertical = 2.dp)
            )
            if (nextStr != null && enabled) {
                Text("下次：$nextStr", fontSize = 11.sp, color = tc.textSecondary, maxLines = 1)
            }
            Spacer(Modifier.weight(1f))
            if (live != null && store.isPaired) {
                Row(
                    modifier = Modifier.clickable { scope.launch { store.runScheduleNow(live) } },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Icon(Icons.Rounded.PlayArrow, null, tint = tc.accent, modifier = Modifier.size(15.dp))
                    Text("跑一次", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.accent)
                }
            }
        }
    }
}

@Composable
fun InlineCustomGenUICard(
    payload: GenerativeUIPayload,
    store: TelosStore
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var triggered by remember { mutableStateOf<String?>(null) }

    val accent = when (payload.accent?.lowercase()) {
        "cyan" -> TelosColors.AccentCyan
        "indigo" -> TelosColors.AccentIndigo
        "purple" -> TelosColors.AccentPurple
        "green" -> TelosColors.StatusGreen
        "amber" -> TelosColors.StatusOrange
        "rose" -> Color(0xFFE91E63)
        else -> TelosColors.AccentBlue
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 19.dp, tint = accent.copy(alpha = 0.10f))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(accent.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(TelosIconResolver.resolve(payload.icon ?: "sparkles", "skill"), null, tint = accent, modifier = Modifier.size(17.dp))
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(payload.title ?: "动态面板", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
                payload.subtitle?.takeIf { it.isNotEmpty() }?.let {
                    Text(it, fontSize = 11.sp, color = tc.textSecondary)
                }
            }
            payload.badge?.takeIf { it.isNotEmpty() }?.let {
                Text(
                    it,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = accent,
                    modifier = Modifier.clip(CircleShape).background(accent.copy(alpha = 0.14f)).padding(horizontal = 8.dp, vertical = 3.dp)
                )
            }
        }

        val metrics = payload.metrics.orEmpty()
        if (metrics.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                metrics.chunked(2).forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        pair.forEach { m ->
                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(tc.surfaceSecondary.copy(alpha = 0.85f))
                                    .padding(9.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp)
                            ) {
                                Text(m.label, fontSize = 11.sp, color = tc.textSecondary)
                                Text(m.value, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
                                m.trend?.takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 11.sp, color = accent) }
                            }
                        }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            }
        }

        val items = payload.items.orEmpty()
        if (items.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(tc.surfaceSecondary.copy(alpha = 0.85f))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                items.forEachIndexed { idx, item ->
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(item.label, fontSize = 12.sp, color = tc.textSecondary)
                            Text(item.value, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        }
                        item.hint?.takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 11.sp, color = tc.textTertiary) }
                    }
                    if (idx < items.lastIndex) HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.12f))
                }
            }
        }

        payload.body?.takeIf { it.isNotEmpty() }?.let {
            Text(it, fontSize = 12.sp, color = tc.textSecondary)
        }

        val actions = payload.actions.orEmpty()
        if (actions.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                actions.forEach { act ->
                    val enabled = store.activeRunningRun == null
                    if (act.style == "primary") {
                        Button(
                            onClick = {
                                triggered = act.label
                                scope.launch { store.sendMessage(act.prompt, emptyList()) }
                            },
                            enabled = enabled,
                            shape = CircleShape,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            if (triggered == act.label) {
                                Icon(Icons.Rounded.CheckCircle, null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                            }
                            Text(act.label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                    } else {
                        OutlinedButton(
                            onClick = {
                                triggered = act.label
                                scope.launch { store.sendMessage(act.prompt, emptyList()) }
                            },
                            enabled = enabled,
                            shape = CircleShape,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                act.label,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = if (act.style == "destructive") TelosColors.StatusRed else tc.textPrimary
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ConversationLinkCard(title: String, detail: String?, label: String, isSpace: Boolean, onOpen: () -> Unit) {
    val tc = LocalTelosColors.current
    Row(Modifier.fillMaxWidth().telosGlassCard(cornerRadius = 18.dp)
        .clip(RoundedCornerShape(18.dp)).clickable(onClick = onOpen).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(if (isSpace) Icons.Rounded.GridView else Icons.Rounded.ChatBubbleOutline, null, tint = tc.accent)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
            if (!detail.isNullOrBlank()) Text(detail, fontSize = 13.sp, color = tc.textSecondary, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(label, fontSize = 13.sp, color = tc.accent)
        }
        Icon(Icons.Rounded.ChevronRight, null, tint = tc.textSecondary)
    }
}
