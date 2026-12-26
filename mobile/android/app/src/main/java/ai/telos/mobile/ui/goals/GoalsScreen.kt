package ai.telos.mobile.ui.goals

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckBoxOutlineBlank
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.chat.InlineApprovalCard
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val FOLLOW_UP_MODES = listOf(
    Triple("off", "关闭", "暂停主动询问，保留已登记的事项。"),
    Triple("quiet", "安静", "只问重要事项，至少间隔三天。"),
    Triple("natural", "自然", "有必要时再问，每天最多一次。"),
    Triple("active", "积极", "每天最多两次，至少间隔六小时。")
)

@Composable
fun GoalsTabScreen(
    store: TelosStore,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var renamingTask by remember { mutableStateOf<TelosTask?>(null) }
    var selectedTask by remember { mutableStateOf<TelosTask?>(null) }
    var selectedSchedule by remember { mutableStateOf<TelosSchedule?>(null) }
    var creatingSchedule by remember { mutableStateOf(false) }
    var showCompleted by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<FollowUpStatus?>(null) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var requestSeq by remember { mutableStateOf(0) }
    var ending by remember { mutableStateOf<FollowUpItem?>(null) }
    var localMode by remember { mutableStateOf(store.localFollowUpMode()) }

    val mode = status?.mode ?: localMode

    val ordered = store.orderedTasks
    val rootActive = remember(ordered, store.tasksById) {
        ordered.filter { t ->
            val isRoot = t.parentId == null || store.tasksById[t.parentId] == null
            isRoot && t.phase != "completed" && t.phase != "cancelled"
        }
    }
    val completedOrArchived = remember(ordered, store.tasksById) {
        ordered.filter { t ->
            val isRoot = t.parentId == null || store.tasksById[t.parentId] == null
            isRoot && (t.phase == "completed" || t.phase == "cancelled")
        }
    }

    val lastFollowToolId = remember(store.toolsById) {
        store.toolsById.values
            .filter { it.name == "follow_up" && it.status == "ok" }
            .maxByOrNull { it.seq }?.callId ?: ""
    }
    val askedCount = remember(store.messagesById) {
        store.messagesById.keys.count { it.startsWith("follow-") }
    }
    val revisions = remember(store.tasksById) {
        store.tasksById.values.sumOf { it.revision }
    }
    val refreshKey = "${store.isPaired}-${store.activeOrigin}-${store.wsConnected}-" +
        "${store.mainSession?.id ?: ""}-$lastFollowToolId-$askedCount-$revisions"

    suspend fun update(change: FollowUpChange? = null) {
        if (saving) return
        val token = requestSeq + 1
        requestSeq = token
        saving = change != null
        try {
            if (store.isPaired) {
                val origin = store.activeOrigin
                val state = store.fetchFollowUpStatus(change)
                if (requestSeq != token || !store.isPaired || origin != store.activeOrigin) return
                localMode = state.mode
                status = state
            } else {
                val state = store.fetchFollowUpStatus(change)
                localMode = state.mode
                status = state
            }
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (requestSeq != token) return
            error = "无法同步跟进事项。" + (e.localizedMessage ?: e.message ?: "请稍后重试")
        } finally {
            if (requestSeq == token) saving = false
        }
    }

    LaunchedEffect(store.activeOrigin, store.isPaired) {
        status = null
        localMode = store.localFollowUpMode()
    }
    LaunchedEffect(refreshKey) {
        update()
    }

    val groups = AffairFollowUps.group(
        items = status?.items ?: emptyList(),
        tasks = ordered,
        tools = store.toolsById.values.toList(),
        mainId = store.mainSession?.id
    )
    val count = rootActive.size + groups.standalone.size + store.orderedSchedules.count { it.enabled }

    Box(modifier = modifier.fillMaxSize()) {
        LiquidAmbientBackdrop()

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item(key = "title") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "事务",
                        fontSize = 30.sp,
                        fontWeight = FontWeight.Bold,
                        color = tc.textPrimary,
                        modifier = Modifier.weight(1f)
                    )
                    FollowUpModeMenu(
                        mode = mode,
                        enabled = !saving && status != null,
                        onSelect = { value -> scope.launch { update(FollowUpChange(mode = value)) } }
                    )
                    IconButton(
                        onClick = { creatingSchedule = true },
                        modifier = Modifier.size(40.dp)
                    ) {
                        Icon(Icons.Rounded.Add, "新建主机定时任务", tint = tc.textPrimary, modifier = Modifier.size(22.dp))
                    }
                }
            }

            if (store.pendingApprovals.isNotEmpty()) {
                item(key = "pending-hdr") {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(TelosColors.StatusOrange))
                        Text("待你审批 (${store.pendingApprovals.size})", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = TelosColors.StatusOrange)
                    }
                }
                items(store.pendingApprovals, key = { "gapr-${it.id}" }) { app ->
                    InlineApprovalCard(approval = app, store = store)
                }
            }

            item(key = "active-hdr") {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(
                        modifier = Modifier
                            .size(18.dp)
                            .clip(CircleShape)
                            .background(TelosColors.StatusGreen.copy(alpha = 0.24f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(TelosColors.StatusGreen))
                    }
                    Text("追踪", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = TelosColors.StatusGreen)
                    if (count > 0) {
                        Text("$count", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                    }
                }
            }

            error?.let { msg ->
                item(key = "error") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            msg,
                            fontSize = 13.sp,
                            color = tc.textSecondary,
                            modifier = Modifier.weight(1f)
                        )
                        TextButton(onClick = { scope.launch { update() } }) { Text("重试") }
                    }
                }
            }

            if (count == 0 && store.orderedSchedules.isEmpty() && status == null && error == null) {
                item(key = "loading") {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 20.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                    }
                }
            } else if (count == 0 && store.orderedSchedules.isEmpty() && error == null) {
                item(key = "empty-affairs") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(20.dp)
                            .padding(vertical = 34.dp, horizontal = 24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Outlined.CheckBoxOutlineBlank, null, tint = tc.textSecondary, modifier = Modifier.size(34.dp))
                        Text("暂无追踪中的事务", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        Text(
                            "在对话里直接交办需要持续推进的事项，助手会自动提炼并生成事务",
                            fontSize = 12.sp,
                            color = tc.textSecondary,
                            textAlign = TextAlign.Center
                        )
                    }
                }
            } else {
                items(groups.standalone, key = { "fu-${it.id}" }) { item ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(18.dp)
                            .padding(horizontal = 14.dp, vertical = 13.dp)
                    ) {
                        FollowUpRow(
                            item = item,
                            task = null,
                            mode = mode,
                            onDiscuss = { discussFollowUp(store, item.topic) },
                            onEnd = { ending = item }
                        )
                    }
                }
                items(rootActive, key = { it.id }) { task ->
                    AffairCard(
                        task = task,
                        children = ordered.filter { it.parentId == task.id },
                        followUps = groups.linked[task.id] ?: emptyList(),
                        followUpMode = mode,
                        store = store,
                        onEndFollowUp = { ending = it },
                        onOpenDetail = { selectedTask = it },
                        onRename = { renamingTask = it }
                    )
                }
                items(store.orderedSchedules, key = { "sch-${it.id}" }) { item ->
                    ScheduleCard(item = item, store = store, onClick = { selectedSchedule = item })
                }
            }

            // 本机提醒模块（由本机提醒实现提供）
            item(key = "local-reminders") {
                LocalReminders(store)
            }

            if (completedOrArchived.isNotEmpty()) {
                item(key = "completed-toggle") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { showCompleted = !showCompleted }
                            .padding(horizontal = 4.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            Icons.Rounded.GridView,
                            contentDescription = null,
                            tint = tc.textSecondary,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = if (showCompleted) "收起已完成事务 (${completedOrArchived.size})" else "显示已完成事务 (${completedOrArchived.size})",
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            color = tc.textSecondary,
                            modifier = Modifier.weight(1f)
                        )
                        Icon(
                            if (showCompleted) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            tint = tc.textTertiary,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
                if (showCompleted) {
                    items(completedOrArchived, key = { "done-${it.id}" }) { task ->
                        AffairCard(
                            task = task,
                            children = ordered.filter { it.parentId == task.id },
                            followUps = emptyList(),
                            followUpMode = mode,
                            store = store,
                            onEndFollowUp = {},
                            onOpenDetail = { selectedTask = it },
                            onRename = { renamingTask = it }
                        )
                    }
                }
            }
        }
    }

    selectedTask?.let { task ->
        AffairDetailDialog(task = task, store = store, onDismiss = { selectedTask = null })
    }

    renamingTask?.let { task ->
        RenameAffairDialog(task = task, store = store, onDismiss = { renamingTask = null })
    }

    selectedSchedule?.let { schedule ->
        ScheduleDetailSheet(
            schedule = schedule,
            store = store,
            onDismiss = { selectedSchedule = null },
            onEditInChat = { item ->
                selectedSchedule = null
                store.editScheduleInChat(item)
            }
        )
    }

    if (creatingSchedule) {
        NewScheduleDialog(store = store, onDismiss = { creatingSchedule = false })
    }

    ending?.let { item ->
        AlertDialog(
            onDismissRequest = { ending = null },
            title = { Text("结束这项跟进？") },
            text = { Text("不再主动询问「${item.topic}」，原事务和聊天记录会保留。") },
            confirmButton = {
                TextButton(onClick = {
                    ending = null
                    scope.launch { update(FollowUpChange(dismiss = item.id)) }
                }) {
                    Text("结束跟进", color = TelosColors.StatusRed)
                }
            },
            dismissButton = {
                TextButton(onClick = { ending = null }) { Text("取消") }
            }
        )
    }
}

private fun discussFollowUp(store: TelosStore, topic: String) {
    store.mainSession?.let { store.activeSessionId = it.id }
    store.draftInjectionText = "关于「$topic」："
    store.selectedTab = MainTab.CHAT
}

private fun openTaskDiscussion(store: TelosStore, task: TelosTask) {
    if (store.sessions.any { it.id == task.sessionId }) store.activeSessionId = task.sessionId
    store.discussTask(task)
}

// MARK: - 跟进行与模式菜单

@Composable
private fun FollowUpRow(
    item: FollowUpItem,
    task: TelosTask?,
    mode: String,
    onDiscuss: () -> Unit,
    onEnd: () -> Unit
) {
    val tc = LocalTelosColors.current
    var menuOpen by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .clickable(onClick = onDiscuss),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.Top
        ) {
            Icon(
                Icons.Rounded.Forum,
                contentDescription = null,
                tint = TelosColors.AccentCyan,
                modifier = Modifier
                    .padding(top = 1.dp)
                    .size(if (task == null) 20.dp else 16.dp)
            )
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (item.topic != task?.title && !item.id.startsWith("t-")) {
                    Text(
                        item.topic,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textPrimary
                    )
                }
                if (task == null && item.known.isNotEmpty()) {
                    Text(
                        item.known,
                        fontSize = 13.sp,
                        color = tc.textSecondary,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (!item.id.startsWith("t-") && item.missing != task?.blockerNote && item.missing.isNotEmpty()) {
                    Text(item.missing, fontSize = 13.sp, color = tc.textPrimary)
                }
                Text(followUpTiming(item, mode), fontSize = 12.sp, color = tc.textSecondary)
            }
        }

        Box {
            IconButton(onClick = { menuOpen = true }, modifier = Modifier.size(28.dp)) {
                Icon(Icons.Rounded.MoreVert, "跟进操作", tint = tc.textSecondary, modifier = Modifier.size(18.dp))
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                DropdownMenuItem(
                    text = { Text("讨论") },
                    leadingIcon = { Icon(Icons.Rounded.ChatBubbleOutline, null) },
                    onClick = {
                        menuOpen = false
                        onDiscuss()
                    }
                )
                DropdownMenuItem(
                    text = { Text("结束跟进", color = TelosColors.StatusRed) },
                    leadingIcon = { Icon(Icons.Rounded.NotificationsOff, null, tint = TelosColors.StatusRed) },
                    onClick = {
                        menuOpen = false
                        onEnd()
                    }
                )
            }
        }
    }
}

private fun followUpTiming(item: FollowUpItem, mode: String): String {
    if (item.asked) return "已询问，等待回复"
    if (mode == "off" || (mode == "quiet" && !item.important)) return "已暂停主动询问"
    val now = System.currentTimeMillis().toDouble()
    return if (item.due > now) {
        "最早复查 " + SimpleDateFormat("M月d日 HH:mm", Locale.CHINA).format(Date(item.due.toLong()))
    } else {
        "等待合适的时机"
    }
}

@Composable
private fun FollowUpModeMenu(
    mode: String,
    enabled: Boolean,
    onSelect: (String) -> Unit
) {
    val tc = LocalTelosColors.current
    var expanded by remember { mutableStateOf(false) }
    val currentLabel = FOLLOW_UP_MODES.firstOrNull { it.first == mode }?.second ?: "自然"

    Box {
        TextButton(
            onClick = { expanded = true },
            enabled = enabled,
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp)
        ) {
            Icon(Icons.Rounded.Tune, "主动跟进程度", modifier = Modifier.size(17.dp), tint = tc.textPrimary)
            Spacer(Modifier.width(4.dp))
            Text(currentLabel, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            Text(
                "主动跟进 · 09:00–20:00",
                fontSize = 12.sp,
                color = tc.textSecondary,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
            )
            FOLLOW_UP_MODES.forEach { (key, label, desc) ->
                val selected = key == mode
                DropdownMenuItem(
                    text = {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                label,
                                fontSize = 14.sp,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                color = tc.textPrimary
                            )
                            Text(desc, fontSize = 11.sp, color = tc.textSecondary)
                        }
                    },
                    leadingIcon = {
                        if (selected) {
                            Icon(Icons.Rounded.Check, null, tint = TelosColors.AccentBlue, modifier = Modifier.size(18.dp))
                        }
                    },
                    onClick = {
                        expanded = false
                        onSelect(key)
                    }
                )
            }
        }
    }
}

// MARK: - 事务卡片

@Composable
private fun AffairCard(
    task: TelosTask,
    children: List<TelosTask>,
    followUps: List<FollowUpItem>,
    followUpMode: String,
    store: TelosStore,
    onEndFollowUp: (FollowUpItem) -> Unit,
    onOpenDetail: (TelosTask) -> Unit,
    onRename: (TelosTask) -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val isDone = task.phase == "completed" || task.phase == "cancelled"

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(18.dp)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(
                imageVector = if (isDone) Icons.Rounded.CheckBox else Icons.Outlined.CheckBoxOutlineBlank,
                contentDescription = null,
                tint = if (isDone) TelosColors.StatusGreen else tc.textSecondary,
                modifier = Modifier
                    .padding(top = 2.dp)
                    .size(22.dp)
                    .clickable {
                        scope.launch { store.patchTask(task, phase = if (isDone) "pending" else "completed") }
                    }
            )

            Column(
                modifier = Modifier
                    .weight(1f)
                    .clickable { onOpenDetail(task) },
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = task.title,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isDone) tc.textSecondary else tc.textPrimary,
                        textDecoration = if (isDone) TextDecoration.LineThrough else TextDecoration.None,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (task.phase == "running" || task.phase == "blocked") {
                        val pausedOffline = !store.isPaired && task.phase == "running" && store.activeRunningRun == null
                        val badgeColor = if (pausedOffline || task.phase == "blocked") TelosColors.StatusOrange else TelosColors.AccentBlue
                        Text(
                            text = if (pausedOffline) "待连电脑继续" else task.phaseLabel,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = badgeColor,
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(badgeColor.copy(alpha = 0.14f))
                                .padding(horizontal = 7.dp, vertical = 2.dp)
                        )
                    }
                }
                if (task.objective.isNotEmpty()) {
                    Text(task.objective, fontSize = 13.sp, color = tc.textSecondary, maxLines = 4, overflow = TextOverflow.Ellipsis)
                }
                task.blockerNote?.takeIf { it.isNotEmpty() }?.let { note ->
                    Text(note, fontSize = 12.sp, color = TelosColors.StatusOrange, maxLines = 2)
                }
            }

            AffairEllipsisMenu(task = task, isDone = isDone, store = store, onRename = { onRename(task) })
        }

        followUps.forEach { item ->
            HorizontalDivider(
                modifier = Modifier.padding(start = 32.dp),
                color = tc.textSecondary.copy(alpha = 0.15f)
            )
            FollowUpRow(
                item = item,
                task = task,
                mode = followUpMode,
                onDiscuss = { openTaskDiscussion(store, task) },
                onEnd = { onEndFollowUp(item) }
            )
        }

        if (children.isNotEmpty()) {
            HorizontalDivider(modifier = Modifier.padding(start = 32.dp), color = tc.textSecondary.copy(alpha = 0.15f))
            Column(modifier = Modifier.padding(start = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                children.forEach { sub ->
                    val subDone = sub.phase == "completed" || sub.phase == "cancelled"
                    Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(
                            imageVector = if (subDone) Icons.Rounded.CheckBox else Icons.Outlined.CheckBoxOutlineBlank,
                            contentDescription = null,
                            tint = if (subDone) TelosColors.StatusGreen else tc.textSecondary,
                            modifier = Modifier
                                .size(19.dp)
                                .clickable { scope.launch { store.patchTask(sub, phase = if (subDone) "pending" else "completed") } }
                        )
                        Column(
                            modifier = Modifier.weight(1f).clickable { onOpenDetail(sub) },
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(
                                sub.title,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                color = if (subDone) tc.textSecondary else tc.textPrimary,
                                textDecoration = if (subDone) TextDecoration.LineThrough else TextDecoration.None,
                                maxLines = 1
                            )
                            if (sub.objective.isNotEmpty()) {
                                Text(sub.objective, fontSize = 12.sp, color = tc.textSecondary, maxLines = 2)
                            }
                        }
                        AffairEllipsisMenu(task = sub, isDone = subDone, store = store, onRename = { onRename(sub) })
                    }
                }
            }
        }
    }
}

@Composable
private fun AffairEllipsisMenu(task: TelosTask, isDone: Boolean, store: TelosStore, onRename: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }

    Box {
        IconButton(onClick = { expanded = true }, modifier = Modifier.size(28.dp)) {
            Icon(Icons.Rounded.MoreVert, "事务操作菜单", tint = tc.textSecondary, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(
                text = { Text("讨论") },
                leadingIcon = { Icon(Icons.Rounded.ChatBubbleOutline, null) },
                onClick = { expanded = false; openTaskDiscussion(store, task) }
            )
            DropdownMenuItem(
                text = { Text(if (isDone) "重新跟进" else "已完成") },
                leadingIcon = { Icon(Icons.Rounded.CheckBox, null) },
                onClick = { expanded = false; scope.launch { store.patchTask(task, phase = if (isDone) "pending" else "completed") } }
            )
            DropdownMenuItem(
                text = { Text("重命名") },
                leadingIcon = { Icon(Icons.Rounded.Edit, null) },
                onClick = { expanded = false; onRename() }
            )
            HorizontalDivider()
            DropdownMenuItem(
                text = { Text("删除", color = TelosColors.StatusRed) },
                leadingIcon = { Icon(Icons.Rounded.DeleteOutline, null, tint = TelosColors.StatusRed) },
                onClick = { expanded = false; scope.launch { store.deleteTask(task) } }
            )
        }
    }
}

@Composable
private fun AffairDetailDialog(task: TelosTask, store: TelosStore, onDismiss: () -> Unit) {
    val latest = store.tasksById[task.id] ?: task
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(latest.title, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("当前状态：${latest.phaseLabel}", fontSize = 13.sp, color = TelosColors.AccentBlue, fontWeight = FontWeight.SemiBold)
                if (latest.objective.isNotEmpty()) {
                    Text(latest.objective, fontSize = 14.sp)
                }
                latest.usage?.let { u ->
                    Text("累计执行：${u.steps} 步 · ${(u.tokenIn + u.tokenOut) / 1000}k tokens", fontSize = 12.sp, color = LocalTelosColors.current.textSecondary)
                }
                latest.allocation?.rationale?.takeIf { it.isNotBlank() }?.let { rationale ->
                    Text(rationale, fontSize = 12.sp, color = LocalTelosColors.current.textSecondary)
                }
                TextButton(onClick = {
                    onDismiss()
                    scope.launch { store.deleteTask(latest) }
                }) {
                    Icon(Icons.Rounded.DeleteOutline, null, tint = TelosColors.StatusRed, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("删除该事务", color = TelosColors.StatusRed, fontSize = 13.sp)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onDismiss(); openTaskDiscussion(store, latest) }) { Text("进入对话讨论") }
        },
        dismissButton = {
            Row {
                TextButton(onClick = {
                    val next = if (latest.phase != "completed") "completed" else "pending"
                    scope.launch { store.patchTask(latest, phase = next); onDismiss() }
                }) { Text(if (latest.phase != "completed") "标为完成" else "重新跟进") }
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
        }
    )
}

@Composable
private fun RenameAffairDialog(task: TelosTask, store: TelosStore, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var title by remember(task.id) { mutableStateOf(task.title) }
    var objective by remember(task.id) { mutableStateOf(task.objective) }
    var saving by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("重命名事务") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("事务名称") }, singleLine = true)
                OutlinedTextField(value = objective, onValueChange = { objective = it }, label = { Text("进展与说明") }, minLines = 3, maxLines = 6)
            }
        },
        confirmButton = {
            TextButton(
                enabled = !saving && title.trim().isNotEmpty(),
                onClick = {
                    saving = true
                    scope.launch {
                        val ok = store.patchTask(task, title = title.trim(), objective = objective.trim())
                        saving = false
                        if (ok) onDismiss()
                    }
                }
            ) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } }
    )
}