package ai.telos.mobile.ui.spaces

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Checklist
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.telos.mobile.core.MainTab
import ai.telos.mobile.core.TelosSpaceSummary
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

private data class SpaceInspiration(
    val icon: ImageVector,
    val tint: Color,
    val title: String,
    val subtitle: String,
    val prompt: String
)

private val SPACE_INSPIRATIONS = listOf(
    SpaceInspiration(
        icon = Icons.Rounded.Dns,
        tint = Color(0xFF3B82F6),
        title = "个人资源与截止日台账",
        subtitle = "统一追踪服务器、订阅、试用账号与临近截止告警，支持搜索筛选和每日自动刷新",
        prompt = "帮我在空间里创建一个「个人资源与截止日台账」小应用：顶部显示资源总数、更新时间和「立即刷新」按钮，支持关键词搜索和分类筛选标签（服务器与域名、订阅与节点、账号与试用、收藏网站、交付文件、草稿与清单），高亮展示「临近截止」提醒卡片，下面按分类列出状态，并配置每天早 8 点自动刷新。"
    ),
    SpaceInspiration(
        icon = Icons.Rounded.CreditCard,
        tint = Color(0xFFF59E0B),
        title = "订阅与账单到期雷达",
        subtitle = "按月统计固定开销，自动提前 3 天标橙提醒即将续费或需取消的试用",
        prompt = "帮我在空间里创建一个「订阅与账单到期雷达」应用：统计每月与每年总支出，顶部突出展示 7 天内即将续费/到期的服务，支持我点击卡片直接跳回主聊让你跟进取消或续费。"
    ),
    SpaceInspiration(
        icon = Icons.Rounded.Checklist,
        tint = Color(0xFF22C55E),
        title = "每日习惯与复盘打卡",
        subtitle = "轻量离线可用的每日打卡板，点击即保存进度并展示连续天数",
        prompt = "帮我在空间里创建一个「每日习惯与复盘打卡」应用：支持离线直接点击打卡并自动通过 window.telos.setData 持久化，展示今日完成进度条、连续打卡天数和一句简短复盘记录。"
    )
)

/**
 * Third-tab entry point for AI-generated Spaces (Mini-Apps), ported 1:1 from
 * iOS Features/Spaces/SpacesTabView.swift.
 *
 * Usage from MainActivity:
 *   when (store.selectedTab) { ... SpacesTab -> SpacesTabScreen(store) }
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SpacesTabScreen(store: TelosStore, modifier: Modifier = Modifier) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val controller = remember(store) { store.spacesController }

    var searchText by rememberSaveable { mutableStateOf("") }
    var openedSpaceId by rememberSaveable { mutableStateOf<String?>(null) }
    var deletingSpace by remember { mutableStateOf<TelosSpaceSummary?>(null) }

    // Keep the standalone auto-refresh scheduler alive and refresh local state on resume.
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(controller, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) controller.onAppResumed()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        controller.onAppResumed()
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Consume deep links opened from chat space cards
    val pendingOpen = controller.activeSpaceIdToOpen
    LaunchedEffect(pendingOpen) {
        if (!pendingOpen.isNullOrBlank()) {
            openedSpaceId = pendingOpen
            controller.activeSpaceIdToOpen = null
        }
    }

    // Sync with host whenever pairing/socket state changes; reload disk + start auto refresh in standalone mode
    LaunchedEffect(store.isPaired, store.wsConnected) {
        if (store.isPaired) {
            controller.syncAllSpaceBundlesFromHost()
        } else {
            controller.onAppResumed()
            controller.reloadLocalSpaces()
        }
    }

    val openedId = openedSpaceId
    if (openedId != null) {
        SpaceDetailScreen(
            spaceId = openedId,
            store = store,
            controller = controller,
            onBack = { openedSpaceId = null }
        )
        return
    }

    val spaces = controller.orderedSpaces
    val filtered = if (searchText.trim().isEmpty()) {
        spaces
    } else {
        val q = searchText.trim()
        spaces.filter { sp ->
            sp.name.contains(q, ignoreCase = true) ||
                sp.description.contains(q, ignoreCase = true) ||
                (sp.summary?.contains(q, ignoreCase = true) == true) ||
                (sp.badge?.contains(q, ignoreCase = true) == true)
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(tc.bg)
            .statusBarsPadding()
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 18.dp, end = 10.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Text(
                    text = "空间",
                    fontSize = 28.sp,
                    fontWeight = FontWeight.Bold,
                    color = tc.textPrimary
                )
                Text(
                    text = if (store.isPaired) "电脑端同步的空间小工具与实时数据" else "本地生成的可交互小工具与实时数据",
                    fontSize = 11.sp,
                    color = tc.textSecondary
                )
            }
            if (controller.syncingSpaces) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = tc.accent
                )
                Spacer(Modifier.width(6.dp))
            }
            IconButton(
                onClick = {
                    scope.launch {
                        if (store.isPaired) {
                            controller.syncAllSpaceBundlesFromHost()
                        } else {
                            controller.reloadLocalSpaces()
                        }
                    }
                }
            ) {
                Icon(
                    imageVector = Icons.Rounded.Refresh,
                    contentDescription = "刷新空间列表",
                    tint = tc.textSecondary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        // Search bar only when the list is big enough (matches iOS threshold)
        if (spaces.size >= 4) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 18.dp)
                    .padding(bottom = 8.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(tc.surfaceSecondary)
                    .padding(horizontal = 11.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    tint = tc.textSecondary,
                    modifier = Modifier.size(15.dp)
                )
                BasicTextField(
                    value = searchText,
                    onValueChange = { searchText = it },
                    singleLine = true,
                    textStyle = TextStyle(color = tc.textPrimary, fontSize = 14.sp),
                    cursorBrush = SolidColor(tc.accent),
                    modifier = Modifier.weight(1f),
                    decorationBox = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (searchText.isEmpty()) {
                                Text("搜索空间名称或摘要…", fontSize = 14.sp, color = tc.textSecondary)
                            }
                            inner()
                        }
                    }
                )
                if (searchText.isNotEmpty()) {
                    Box(
                        modifier = Modifier
                            .size(18.dp)
                            .clip(CircleShape)
                            .clickable { searchText = "" },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = "清空搜索",
                            tint = tc.textSecondary,
                            modifier = Modifier.size(13.dp)
                        )
                    }
                }
            }
        }

        PullToRefreshBox(
            isRefreshing = controller.syncingSpaces,
            onRefresh = {
                scope.launch {
                    if (store.isPaired) {
                        controller.syncAllSpaceBundlesFromHost()
                    } else {
                        controller.onAppResumed()
                        controller.reloadLocalSpaces()
                    }
                }
            },
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            when {
                spaces.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 26.dp)
                            .padding(top = 44.dp, bottom = 32.dp)
                            .navigationBarsPadding(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(66.dp)
                                .clip(RoundedCornerShape(20.dp))
                                .background(TelosColors.AccentPurple.copy(alpha = 0.12f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.GridView,
                                contentDescription = null,
                                tint = TelosColors.AccentPurple.copy(alpha = 0.82f),
                                modifier = Modifier.size(30.dp)
                            )
                        }
                        Text(
                            text = "还没有空间",
                            fontSize = 18.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = tc.textPrimary
                        )
                        Text(
                            text = "对 ${store.assistantName} 说「做一个…小工具」，或直接说「把它做成一个空间」，它就会生成一个可交互页面并保存在这里。之后刷新数据、修改功能或回滚版本都可以在空间里完成。",
                            fontSize = 13.sp,
                            lineHeight = 20.sp,
                            color = tc.textSecondary,
                            textAlign = TextAlign.Center
                        )
                        Text(
                            text = "试试对 ${store.assistantName} 说",
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = tc.textSecondary,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp)
                        )
                        for (item in SPACE_INSPIRATIONS) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(tc.surfaceSecondary)
                                    .border(0.8.dp, tc.glassRimTop, RoundedCornerShape(18.dp))
                                    .clickable {
                                        store.mainSession?.let { store.activeSessionId = it.id }
                                        store.selectedTab = MainTab.CHAT
                                        store.draftInjectionText = item.prompt
                                    }
                                    .padding(14.dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(item.tint.copy(alpha = 0.15f)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = item.icon,
                                        contentDescription = null,
                                        tint = item.tint,
                                        modifier = Modifier.size(17.dp)
                                    )
                                }
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Text(
                                        text = item.title,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = tc.textPrimary,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = item.subtitle,
                                        fontSize = 12.sp,
                                        lineHeight = 17.sp,
                                        color = tc.textSecondary,
                                        maxLines = 3,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                Icon(
                                    imageVector = Icons.Rounded.OpenInNew,
                                    contentDescription = null,
                                    tint = tc.textTertiary,
                                    modifier = Modifier
                                        .padding(top = 2.dp)
                                        .size(13.dp)
                                )
                            }
                        }
                    }
                }
                filtered.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Search,
                            contentDescription = null,
                            tint = tc.textTertiary,
                            modifier = Modifier.size(32.dp)
                        )
                        Spacer(Modifier.height(10.dp))
                        Text("没有找到匹配的空间", fontSize = 15.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                        Spacer(Modifier.height(4.dp))
                        Text("换个关键词试试", fontSize = 12.sp, color = tc.textSecondary)
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 4.dp, bottom = 28.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        items(filtered, key = { it.id }) { sp ->
                            val isRefreshing = controller.isRefreshing(sp.id)
                            SpaceSummaryCard(
                                space = sp,
                                isRefreshing = isRefreshing,
                                onOpen = { openedSpaceId = sp.id },
                                onRefresh = {
                                    scope.launch {
                                        val res = controller.triggerSpaceAction(sp.id, "refresh")
                                        if (!res.ok && !store.isPaired) {
                                            store.showToast("warn", res.message)
                                        }
                                    }
                                },
                                onModify = {
                                    controller.openChatFromSpace(
                                        space = sp,
                                        prompt = "请帮我调整空间「${sp.name}」（id: ${sp.id}）：",
                                        autoSend = false
                                    )
                                },
                                onDelete = { deletingSpace = sp }
                            )
                        }
                    }
                }
            }
        }
    }

    deletingSpace?.let { sp ->
        AlertDialog(
            onDismissRequest = { deletingSpace = null },
            title = { Text("确认删除该空间？", fontWeight = FontWeight.SemiBold) },
            text = { Text("删除后将移除「${sp.name}」的页面与数据，以及它关联的自动刷新定时任务。") },
            confirmButton = {
                TextButton(onClick = {
                    deletingSpace = null
                    scope.launch { controller.deleteSpace(sp.id) }
                }) {
                    Text("删除", color = TelosColors.StatusRed, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingSpace = null }) {
                    Text("取消")
                }
            }
        )
    }
}