package ai.telos.mobile.ui.goals

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckBox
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
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.core.TelosTask
import ai.telos.mobile.ui.chat.InlineApprovalCard
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

@Composable
fun GoalsTabScreen(
    store: TelosStore,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    var renamingTask by remember { mutableStateOf<TelosTask?>(null) }
    var selectedTask by remember { mutableStateOf<TelosTask?>(null) }
    var showCompleted by remember { mutableStateOf(false) }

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
                Text("事务", fontSize = 30.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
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
                    Box(Modifier.size(18.dp).clip(CircleShape).background(TelosColors.StatusGreen.copy(alpha = 0.24f)), contentAlignment = Alignment.Center) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(TelosColors.StatusGreen))
                    }
                    Text("追踪", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = TelosColors.StatusGreen)
                    if (rootActive.isNotEmpty()) {
                        Text("${rootActive.size}", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                    }
                }
            }

            if (rootActive.isEmpty()) {
                item(key = "empty-affairs") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(20.dp)
                            .padding(vertical = 34.dp, horizontal = 24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Outlined.CheckBox, null, tint = tc.textSecondary, modifier = Modifier.size(34.dp))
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
                items(rootActive, key = { it.id }) { task ->
                    AffairCard(
                        task = task,
                        children = ordered.filter { it.parentId == task.id },
                        store = store,
                        onOpenDetail = { selectedTask = it },
                        onRename = { renamingTask = it }
                    )
                }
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
                            store = store,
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
}

@Composable
private fun AffairCard(
    task: TelosTask,
    children: List<TelosTask>,
    store: TelosStore,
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
                onClick = { expanded = false; store.discussTask(task) }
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
                latest.allocation?.let { alloc ->
                    Text("模型档位：${alloc.modelTier} · 步数上限：${alloc.maxSteps}", fontSize = 12.sp, color = LocalTelosColors.current.textSecondary)
                }
                latest.usage?.let { u ->
                    Text("累计执行：${u.steps} 步 · ${(u.tokenIn + u.tokenOut) / 1000}k tokens", fontSize = 12.sp, color = LocalTelosColors.current.textSecondary)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onDismiss(); store.discussTask(latest) }) { Text("进入对话讨论") }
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
