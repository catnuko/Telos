package ai.telos.mobile.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.MainTab
import ai.telos.mobile.core.TelosSession
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import kotlinx.coroutines.launch

private enum class ThreadAlertState { NEEDS_APPROVAL, RUNNING, IDLE }

@Composable
fun ParallelWorkspaceMenuView(
    store: TelosStore,
    onReturnToMain: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var searchText by remember { mutableStateOf("") }
    var isCreating by remember { mutableStateOf(false) }

    fun alertState(sessionId: String): ThreadAlertState {
        if (store.pendingApprovals.any { it.sessionId == sessionId }) return ThreadAlertState.NEEDS_APPROVAL
        if (store.runsById.values.any { it.sessionId == sessionId && it.agent == "dispatcher" && it.status == "running" }) {
            return ThreadAlertState.RUNNING
        }
        return ThreadAlertState.IDLE
    }

    val filteredSideSessions = remember(store.sideSessions, store.pendingApprovals, store.runsById, store.messagesById, searchText) {
        val sorted = store.sideSessions.sortedWith(
            compareBy<TelosSession> {
                when (alertState(it.id)) {
                    ThreadAlertState.NEEDS_APPROVAL -> 0
                    ThreadAlertState.RUNNING -> 1
                    ThreadAlertState.IDLE -> 2
                }
            }.thenByDescending { it.updatedAt }
        )
        val q = searchText.trim().lowercase()
        if (q.isEmpty()) sorted
        else sorted.filter { s ->
            s.title.lowercase().contains(q) ||
                store.messagesById.values.any { it.sessionId == s.id && it.text.lowercase().contains(q) }
        }
    }

    val isMainSelected = store.selectedTab == MainTab.CHAT &&
        (store.mainSession == null || store.activeSession?.id == store.mainSession?.id)

    Column(
        modifier = modifier
            .fillMaxHeight()
            .background(tc.bg)
            .statusBarsPadding()
            .navigationBarsPadding()
    ) {
        Text(
            text = store.assistantName,
            fontSize = 23.sp,
            fontWeight = FontWeight.Bold,
            color = tc.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 14.dp)
        )

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            item(key = "section-tabs") {
                Text(
                    text = "选项卡",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = tc.textSecondary,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp)
                )
            }

            item(key = "tab-main-chat") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(CircleShape)
                        .background(if (isMainSelected) tc.textPrimary.copy(alpha = 0.11f) else androidx.compose.ui.graphics.Color.Transparent)
                        .clickable {
                            store.mainSession?.let { store.selectSession(it.id) }
                            store.selectedTab = MainTab.CHAT
                            onReturnToMain()
                        }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    Icon(
                        imageVector = Icons.Outlined.ChatBubbleOutline,
                        contentDescription = null,
                        tint = tc.textPrimary,
                        modifier = Modifier.size(20.dp)
                    )
                    Text(
                        text = "主聊",
                        fontSize = 16.sp,
                        fontWeight = if (isMainSelected) FontWeight.SemiBold else FontWeight.Normal,
                        color = tc.textPrimary
                    )
                }
            }

            item(key = "divider-1") {
                HorizontalDivider(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
                    color = tc.textSecondary.copy(alpha = 0.18f)
                )
            }

            item(key = "section-side") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = "旁聊列表",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = tc.textSecondary
                    )
                    if (filteredSideSessions.isNotEmpty()) {
                        Text(
                            text = "${filteredSideSessions.size}",
                            fontSize = 11.sp,
                            color = tc.textTertiary
                        )
                    }
                }
            }

            if (filteredSideSessions.isEmpty()) {
                item(key = "empty-side") {
                    Text(
                        text = if (searchText.isEmpty()) "暂无旁聊，点右下角图标开启独立话题" else "没有匹配的旁聊",
                        fontSize = 13.sp,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)
                    )
                }
            } else {
                items(filteredSideSessions, key = { it.id }) { session ->
                    SideThreadMenuRow(
                        session = session,
                        isSelected = store.selectedTab == MainTab.CHAT && store.activeSession?.id == session.id,
                        state = alertState(session.id),
                        onSelect = {
                            store.selectSession(session.id)
                            store.selectedTab = MainTab.CHAT
                            onReturnToMain()
                        },
                        onDelete = {
                            scope.launch { store.deleteSession(session.id) }
                        }
                    )
                }
            }
        }

        // Bottom Floating Glass Bar: [⚙️ 设置]  [🔍 搜索]  [📝 新旁聊]
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .telosGlassCapsule()
                    .clickable {
                        store.selectedTab = MainTab.SETTINGS
                        onReturnToMain()
                    },
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Outlined.Settings, contentDescription = "设置", tint = tc.textPrimary, modifier = Modifier.size(20.dp))
            }

            Row(
                modifier = Modifier
                    .weight(1f)
                    .height(44.dp)
                    .telosGlassCapsule()
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Icon(Icons.Rounded.Search, contentDescription = null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
                Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (searchText.isEmpty()) {
                        Text("搜索", fontSize = 14.sp, color = tc.textSecondary)
                    }
                    BasicTextField(
                        value = searchText,
                        onValueChange = { searchText = it },
                        singleLine = true,
                        textStyle = TextStyle(fontSize = 14.sp, color = tc.textPrimary),
                        cursorBrush = SolidColor(tc.accent),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                if (searchText.isNotEmpty()) {
                    Icon(
                        imageVector = Icons.Rounded.Cancel,
                        contentDescription = "清空",
                        tint = tc.textSecondary,
                        modifier = Modifier
                            .size(16.dp)
                            .clickable { searchText = "" }
                    )
                }
            }

            Box(
                modifier = Modifier
                    .size(44.dp)
                    .telosGlassCapsule()
                    .clickable(enabled = !isCreating) {
                        isCreating = true
                        scope.launch {
                            store.createNewSession("新旁聊")
                            store.selectedTab = MainTab.CHAT
                            isCreating = false
                            onReturnToMain()
                        }
                    },
                contentAlignment = Alignment.Center
            ) {
                Icon(Icons.Outlined.EditNote, contentDescription = "新建旁聊", tint = tc.textPrimary, modifier = Modifier.size(22.dp))
            }
        }
    }
}

@Composable
private fun SideThreadMenuRow(
    session: TelosSession,
    isSelected: Boolean,
    state: ThreadAlertState,
    onSelect: () -> Unit,
    onDelete: () -> Unit
) {
    val tc = LocalTelosColors.current
    var menuOpen by remember { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(if (isSelected) tc.textPrimary.copy(alpha = 0.11f) else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(onClick = onSelect)
            .padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = session.title,
                fontSize = 15.sp,
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                color = tc.textPrimary.copy(alpha = if (isSelected) 1f else 0.88f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (state == ThreadAlertState.NEEDS_APPROVAL) {
                Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(TelosColors.StatusOrange))
            } else if (state == ThreadAlertState.RUNNING) {
                CircularProgressIndicator(strokeWidth = 1.8.dp, modifier = Modifier.size(13.dp), color = tc.accent)
            }
        }

        Box {
            IconButton(onClick = { menuOpen = true }, modifier = Modifier.size(32.dp)) {
                Icon(Icons.Rounded.MoreHoriz, contentDescription = "更多", tint = tc.textTertiary, modifier = Modifier.size(18.dp))
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                DropdownMenuItem(
                    text = { Text("删除旁聊", color = TelosColors.StatusRed) },
                    leadingIcon = { Icon(Icons.Rounded.DeleteOutline, null, tint = TelosColors.StatusRed) },
                    onClick = {
                        menuOpen = false
                        onDelete()
                    }
                )
            }
        }
    }
}
