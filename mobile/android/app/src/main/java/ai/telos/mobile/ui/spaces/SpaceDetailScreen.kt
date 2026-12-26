package ai.telos.mobile.ui.spaces

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.telos.mobile.core.SpaceCron
import ai.telos.mobile.core.SpaceLocalStorage
import ai.telos.mobile.core.SpacesController
import ai.telos.mobile.core.TelosSpaceBundle
import ai.telos.mobile.core.TelosSpaceSnapshotMeta
import ai.telos.mobile.core.TelosSpaceSummary
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SpaceDetailScreen(
    spaceId: String,
    store: TelosStore,
    controller: SpacesController,
    onBack: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()

    val lookupId = remember(spaceId, controller.spacesById) {
        if (controller.spacesById.containsKey(spaceId)) {
            spaceId
        } else {
            val target = SpaceLocalStorage.sanitizeId(spaceId)
            controller.spacesById.keys.firstOrNull { SpaceLocalStorage.sanitizeId(it) == target } ?: spaceId
        }
    }

    var bundle by remember(spaceId) { mutableStateOf<TelosSpaceBundle?>(controller.readBundleCached(spaceId)) }
    var isLoading by remember(spaceId) { mutableStateOf(bundle == null) }
    var showSnapshots by remember { mutableStateOf(false) }
    var showMenu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }

    val liveSummary: TelosSpaceSummary? = controller.spacesById[lookupId] ?: bundle?.space
    val isRefreshing = controller.isRefreshing(lookupId) || controller.isRefreshing(spaceId)

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(controller, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) controller.onAppResumed()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        controller.onAppResumed()
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    BackHandler(onBack = onBack)

    LaunchedEffect(spaceId, store.isPaired) {
        // Instant offline load first, then quiet network sync if paired
        val local = controller.readBundleCached(spaceId)
        if (local != null) {
            bundle = local
            isLoading = false
        }
        val latest = controller.loadSpaceBundle(spaceId, preferNetwork = true)
        if (latest != null) bundle = latest
        isLoading = false
    }

    LaunchedEffect(controller.spaceDataRevision) {
        val local = controller.readBundleCached(spaceId)
        if (local != null) bundle = local
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(tc.bg)
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Top bar (back / title / refresh spinner / overflow menu)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 6.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                IconButton(onClick = onBack) {
                    Icon(
                        imageVector = Icons.Rounded.ArrowBack,
                        contentDescription = "返回",
                        tint = tc.textPrimary
                    )
                }
                Text(
                    text = liveSummary?.name ?: "空间",
                    fontSize = 17.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = tc.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                if (isRefreshing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = tc.accent
                    )
                    Spacer(Modifier.width(4.dp))
                }
                liveSummary?.let { spForMenu ->
                    Box {
                        IconButton(onClick = { showMenu = true }) {
                            Icon(
                                imageVector = Icons.Rounded.MoreVert,
                                contentDescription = "空间菜单",
                                tint = tc.textPrimary
                            )
                        }
                        DropdownMenu(
                            expanded = showMenu,
                            onDismissRequest = { showMenu = false }
                        ) {
                            val autoCron = spForMenu.autoRefreshCron?.trim()?.takeIf { it.isNotEmpty() }
                            if (autoCron != null) {
                                DropdownMenuItem(
                                    text = {
                                        val suffix = if (store.isPaired) "（电脑端执行）" else ""
                                        Text("自动刷新：${SpaceCron.describe(autoCron)}$suffix", fontSize = 12.sp, color = tc.textSecondary)
                                    },
                                    leadingIcon = {
                                        Icon(Icons.Rounded.Refresh, null, tint = tc.textSecondary, modifier = Modifier.size(16.dp))
                                    },
                                    onClick = {},
                                    enabled = false
                                )
                            }
                            DropdownMenuItem(
                                text = { Text("立即让助手刷新数据", fontSize = 14.sp) },
                                leadingIcon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) },
                                enabled = !isRefreshing,
                                onClick = {
                                    showMenu = false
                                    scope.launch {
                                        val res = controller.triggerSpaceAction(lookupId, "refresh")
                                        if (!res.ok && !store.isPaired) {
                                            store.showToast("warn", res.message)
                                        }
                                    }
                                }
                            )
                            if (isRefreshing) {
                                DropdownMenuItem(
                                    text = { Text("取消刷新", fontSize = 14.sp) },
                                    leadingIcon = { Icon(Icons.Rounded.Close, null, modifier = Modifier.size(18.dp)) },
                                    onClick = {
                                        showMenu = false
                                        val cancelled = controller.cancelSpaceRefresh(lookupId)
                                        store.showToast(
                                            "info",
                                            if (cancelled) "已取消刷新" else "当前没有正在进行的刷新"
                                        )
                                    }
                                )
                            }
                            DropdownMenuItem(
                                text = { Text("让助手修改这个空间", fontSize = 14.sp) },
                                leadingIcon = { Icon(Icons.Rounded.AutoFixHigh, null, modifier = Modifier.size(18.dp)) },
                                onClick = {
                                    showMenu = false
                                    onBack()
                                    controller.openChatFromSpace(
                                        space = spForMenu,
                                        prompt = "请帮我调整空间「${spForMenu.name}」（id: ${spForMenu.id}）：",
                                        autoSend = false
                                    )
                                }
                            )
                            DropdownMenuItem(
                                text = { Text("历史版本与回滚（v${spForMenu.version}）", fontSize = 14.sp) },
                                leadingIcon = { Icon(Icons.Rounded.History, null, modifier = Modifier.size(18.dp)) },
                                onClick = {
                                    showMenu = false
                                    showSnapshots = true
                                }
                            )
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text("删除空间", fontSize = 14.sp, color = TelosColors.StatusRed) },
                                leadingIcon = {
                                    Icon(
                                        Icons.Rounded.DeleteOutline,
                                        null,
                                        tint = TelosColors.StatusRed,
                                        modifier = Modifier.size(18.dp)
                                    )
                                },
                                onClick = {
                                    showMenu = false
                                    confirmDelete = true
                                }
                            )
                        }
                    }
                }
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                val sp = liveSummary
                val bd = bundle
                if (sp != null && bd != null) {
                    SandboxedSpaceWebView(
                        space = sp,
                        bundle = bd,
                        versionToken = sp.version,
                        dataRevision = controller.spaceDataRevision,
                        isPaired = store.isPaired,
                        store = store,
                        controller = controller,
                        onOpenChatFromSpace = { prompt, autoSend ->
                            onBack()
                            controller.openChatFromSpace(sp, prompt, autoSend)
                        },
                        modifier = Modifier.fillMaxSize()
                    )
                } else if (isLoading) {
                    Column(
                        modifier = Modifier.fillMaxSize(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(26.dp), strokeWidth = 2.5.dp)
                        Spacer(Modifier.height(12.dp))
                        Text("正在加载空间…", fontSize = 12.sp, color = tc.textSecondary)
                    }
                } else {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.GridView,
                            contentDescription = null,
                            tint = tc.textTertiary,
                            modifier = Modifier.size(38.dp)
                        )
                        Spacer(Modifier.height(12.dp))
                        Text("空间未找到", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = "该空间可能已被移除，或尚未同步到本地。",
                            fontSize = 12.sp,
                            color = tc.textSecondary,
                            textAlign = TextAlign.Center
                        )
                    }
                }
            }
        }
    }

    if (showSnapshots) {
        ModalBottomSheet(onDismissRequest = { showSnapshots = false }) {
            SpaceSnapshotsContent(
                spaceId = lookupId,
                currentVersion = liveSummary?.version ?: 1,
                snapshots = bundle?.snapshots ?: emptyList(),
                controller = controller,
                onRestored = { restored -> bundle = restored },
                onDismiss = { showSnapshots = false }
            )
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("确认删除该空间？", fontWeight = FontWeight.SemiBold) },
            text = { Text("删除后将移除该空间的页面与数据，以及它关联的自动刷新定时任务。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        if (controller.deleteSpace(lookupId)) {
                            onBack()
                        }
                    }
                }) {
                    Text("删除", color = TelosColors.StatusRed, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) {
                    Text("取消")
                }
            }
        )
    }
}

@Composable
private fun SpaceSnapshotsContent(
    spaceId: String,
    currentVersion: Int,
    snapshots: List<TelosSpaceSnapshotMeta>,
    controller: SpacesController,
    onRestored: (TelosSpaceBundle) -> Unit,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var busyVersion by remember { mutableStateOf<Int?>(null) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp)
            .padding(bottom = 26.dp)
            .navigationBarsPadding(),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "历史版本",
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                color = tc.textPrimary,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = "完成",
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = tc.accent,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(onClick = onDismiss)
                    .padding(horizontal = 10.dp, vertical = 5.dp)
            )
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .telosGlassCard(14.dp)
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.CheckCircle,
                contentDescription = null,
                tint = tc.accent,
                modifier = Modifier.size(18.dp)
            )
            Text(
                text = "当前线上版本",
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = tc.textPrimary,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = "v$currentVersion",
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                fontFamily = FontFamily.Monospace,
                color = tc.textPrimary
            )
        }

        Text(
            text = "可回滚的历史快照",
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            color = tc.textSecondary,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        if (snapshots.isEmpty()) {
            Text(
                text = "每次助手修改此空间页面时会自动保留上一版快照，目前尚无历史备份。",
                fontSize = 12.sp,
                color = tc.textSecondary,
                modifier = Modifier
                    .fillMaxWidth()
                    .telosGlassCard(14.dp)
                    .padding(14.dp)
            )
        } else {
            for (snap in snapshots) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .telosGlassCard(14.dp)
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(3.dp)
                    ) {
                        Text(
                            text = "版本 v${snap.version}",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = tc.textPrimary
                        )
                        Text(
                            text = snap.note ?: "更新前自动备份",
                            fontSize = 11.sp,
                            color = tc.textSecondary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = formatSpaceTime(snap.createdAt),
                            fontSize = 10.sp,
                            color = tc.textTertiary
                        )
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(tc.accent.copy(alpha = 0.12f))
                            .clickable(enabled = busyVersion == null) {
                                busyVersion = snap.version
                                scope.launch {
                                    val restored = controller.rollbackSpace(spaceId, snap.version)
                                    if (restored != null) {
                                        onRestored(restored)
                                        onDismiss()
                                    }
                                    busyVersion = null
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        if (busyVersion == snap.version) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(13.dp),
                                strokeWidth = 1.8.dp,
                                color = tc.accent
                            )
                        } else {
                            Text(
                                text = "恢复此版",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = if (busyVersion != null) tc.textTertiary else tc.accent
                            )
                        }
                    }
                }
            }
        }
    }
}