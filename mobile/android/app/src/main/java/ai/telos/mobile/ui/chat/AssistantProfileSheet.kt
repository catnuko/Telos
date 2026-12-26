package ai.telos.mobile.ui.chat

import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.components.CompanionAvatarView
import ai.telos.mobile.ui.connect.GeneratePairQrDialog
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.*

private enum class HubTab(val key: String, val title: String, val icon: ImageVector) {
    ACTIVITIES("activities", "处理的事情", Icons.Rounded.FormatListBulleted),
    APPROVALS("approvals", "审批的记录", Icons.Rounded.VerifiedUser),
    BROWSER("browser", "浏览器界面", Icons.Rounded.DesktopWindows),
    MEMORY("memory", "助手的记忆", Icons.Rounded.Fingerprint)
}

private data class EditablePersonaDoc(val target: String, val title: String, val initialContent: String)

private data class MemoryCardModel(
    val target: String,
    val title: String,
    val subtitle: String,
    val content: String,
    val updatedAt: Double,
    val icon: ImageVector,
    val colors: List<Color>
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AssistantProfileModal(
    store: TelosStore,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var selectedTab by remember {
        mutableStateOf(HubTab.entries.firstOrNull { it.key == store.assistantProfileInitialTab } ?: HubTab.ACTIVITIES)
    }
    var avatarEditMenu by remember { mutableStateOf(false) }
    var showRenameDialog by remember { mutableStateOf(false) }
    var nicknameDraft by remember { mutableStateOf(store.assistantName) }
    var showPairQr by remember { mutableStateOf(false) }
    var editingDoc by remember { mutableStateOf<EditablePersonaDoc?>(null) }
    var browserPreview by remember { mutableStateOf<Bitmap?>(null) }
    var quickUrl by remember { mutableStateOf("") }
    var detailRunId by remember { mutableStateOf<String?>(null) }

    val avatarPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            scope.launch(Dispatchers.IO) {
                val bmp = runCatching {
                    val bytes = context.contentResolver.openInputStream(uri)?.use {
                        readBytesLimited(it, CHAT_ATTACHMENT_MAX_BYTES)
                    } ?: return@runCatching null
                    decodeChatImage(bytes, maxSidePx = 1024)
                }.getOrNull()
                if (bmp != null) withContext(Dispatchers.Main) { store.updateAssistantAvatar(bmp) }
            }
        }
    }

    LaunchedEffect(Unit) {
        if (store.persona == null) store.refreshPersona()
        store.api?.let { api ->
            runCatching { api.request<LiveBrowserState>("/api/live/browser", timeoutSec = 5) }.getOrNull()?.let {
                store.liveBrowser = it
            }
        }
    }

    LaunchedEffect(selectedTab, store.liveBrowser?.taskId, store.liveBrowser?.macControl) {
        browserPreview = null
        if (selectedTab == HubTab.BROWSER && store.liveBrowser?.active == true) {
            val id = store.liveBrowser?.taskId ?: return@LaunchedEffect
            val bytes = runCatching { store.api?.fetchAuthorizedBytes("/api/live/browser/frame?taskId=$id", timeoutSec = 8) }.getOrNull()
            if (bytes != null) {
                browserPreview = withContext(Dispatchers.IO) { decodeChatImage(bytes, maxSidePx = 1600) }
            }
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            LiquidAmbientBackdrop()

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .navigationBarsPadding()
            ) {
                // Hero Top Actions (Close X | Share QR)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .telosGlassCapsule()
                            .clickable(onClick = onDismiss),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(Icons.Rounded.Close, contentDescription = "关闭", tint = tc.textPrimary, modifier = Modifier.size(18.dp))
                    }

                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .telosGlassCapsule()
                            .clickable { showPairQr = true },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(Icons.Rounded.QrCode2, contentDescription = "分享与配对二维码", tint = tc.textPrimary, modifier = Modifier.size(19.dp))
                    }
                }

                // Large Avatar + Overlapping Pencil Menu (修改昵称 / 修改形象)
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Box(contentAlignment = Alignment.BottomEnd) {
                        CompanionAvatarView(
                            mood = store.companionMood,
                            customBitmap = store.customAvatarBitmap,
                            size = 104.dp
                        )
                        Box {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .telosGlassCapsule()
                                    .clickable { avatarEditMenu = true },
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(Icons.Rounded.Edit, contentDescription = "编辑昵称或形象", tint = tc.textPrimary, modifier = Modifier.size(16.dp))
                            }
                            DropdownMenu(expanded = avatarEditMenu, onDismissRequest = { avatarEditMenu = false }) {
                                DropdownMenuItem(
                                    text = { Text("修改昵称") },
                                    leadingIcon = { Icon(Icons.Rounded.Edit, null) },
                                    onClick = {
                                        avatarEditMenu = false
                                        nicknameDraft = store.assistantName
                                        showRenameDialog = true
                                    }
                                )
                                DropdownMenuItem(
                                    text = { Text("修改形象") },
                                    leadingIcon = { Icon(Icons.Rounded.Photo, null) },
                                    onClick = {
                                        avatarEditMenu = false
                                        avatarPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                                    }
                                )
                            }
                        }
                    }

                    Text(store.assistantName, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)

                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        val dotColor = when {
                            !store.isPaired -> TelosColors.StatusGray
                            store.wsConnected -> TelosColors.StatusGreen
                            else -> TelosColors.StatusOrange
                        }
                        Box(Modifier.size(8.dp).clip(CircleShape).background(dotColor))
                        Text(
                            text = when {
                                !store.isPaired -> "仅手机本机"
                                store.wsConnected -> "已连接"
                                else -> "重连中…"
                            },
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            color = tc.textSecondary
                        )
                    }
                }

                // 4-Icon Glass Capsule Tab Bar: 处理的事情 · 审批的记录 · 浏览器界面 · 助手的记忆
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 14.dp)
                        .telosGlassCapsule()
                        .padding(4.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    HubTab.entries.forEach { tab ->
                        val active = selectedTab == tab
                        val hasDot = when (tab) {
                            HubTab.ACTIVITIES -> store.runsById.values.any { it.status == "running" }
                            HubTab.APPROVALS -> store.pendingApprovals.isNotEmpty()
                            HubTab.BROWSER -> store.liveBrowser?.active == true
                            else -> false
                        }
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(38.dp)
                                .clip(CircleShape)
                                .background(if (active) tc.textPrimary.copy(alpha = 0.14f) else Color.Transparent)
                                .clickable { selectedTab = tab },
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = tab.icon,
                                contentDescription = tab.title,
                                tint = if (active) tc.textPrimary else tc.textSecondary,
                                modifier = Modifier.size(19.dp)
                            )
                            if (hasDot) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .padding(top = 7.dp, end = 14.dp)
                                        .size(6.5.dp)
                                        .clip(CircleShape)
                                        .background(if (tab == HubTab.APPROVALS) TelosColors.StatusOrange else TelosColors.StatusGreen)
                                )
                            }
                        }
                    }
                }

                // Tab Body
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(horizontal = 18.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    when (selectedTab) {
                        HubTab.ACTIVITIES -> activitiesItems(store, onOpenRun = { detailRunId = it })
                        HubTab.APPROVALS -> approvalsItems(store)
                        HubTab.BROWSER -> browserItems(
                            store = store,
                            preview = browserPreview,
                            quickUrl = quickUrl,
                            onQuickUrlChange = { quickUrl = it },
                            onGo = { target ->
                                var url = target.trim()
                                if (url.isEmpty()) {
                                    onDismiss()
                                    store.showLiveBrowserSheet = true
                                } else {
                                    if (!url.contains("://")) url = "https://$url"
                                    quickUrl = ""
                                    onDismiss()
                                    scope.launch {
                                        store.performBrowserAction(LiveBrowserActionPayload(action = "open", url = url))
                                        store.showLiveBrowserSheet = true
                                    }
                                }
                            },
                            onOpenFull = {
                                onDismiss()
                                store.showLiveBrowserSheet = true
                            },
                            onToggleTakeover = { isUser ->
                                scope.launch {
                                    store.performBrowserAction(LiveBrowserActionPayload(action = if (isUser) "handback" else "takeover"))
                                    if (isUser) {
                                        store.showToast("info", "已交还给助手，正在自动继续处理…")
                                        onDismiss()
                                    }
                                }
                            }
                        )
                        HubTab.MEMORY -> memoryItems(store) { editingDoc = it }
                    }
                    item { Spacer(Modifier.height(24.dp)) }
                }
            }
        }
    }

    if (showRenameDialog) {
        AlertDialog(
            onDismissRequest = { showRenameDialog = false },
            title = { Text("修改昵称") },
            text = {
                OutlinedTextField(
                    value = nicknameDraft,
                    onValueChange = { nicknameDraft = it },
                    label = { Text("助手名字") },
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val clean = nicknameDraft
                    showRenameDialog = false
                    scope.launch { store.updateAssistantName(clean) }
                }) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { showRenameDialog = false }) { Text("取消") } }
        )
    }

    if (showPairQr) {
        GeneratePairQrDialog(store = store, onDismiss = { showPairQr = false })
    }

    editingDoc?.let { doc ->
        PersonaEditorDialog(doc = doc, store = store, onDismiss = { editingDoc = null })
    }

    detailRunId?.let { runId ->
        val run = store.runsById[runId]
        if (run == null) {
            LaunchedEffect(runId) { detailRunId = null }
        } else {
            ActivityRunDetailDialog(
                store = store,
                run = run,
                onOpenConversation = { sid ->
                    detailRunId = null
                    if (store.sessions.any { it.id == sid }) {
                        store.selectSession(sid)
                        store.selectedTab = MainTab.CHAT
                    }
                    onDismiss()
                },
                onDismiss = { detailRunId = null }
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ActivityRunDetailDialog(
    store: TelosStore,
    run: TelosRun,
    onOpenConversation: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf<Set<String>>(emptySet()) }
    val sessionMsgs = store.messagesById.values.filter { it.sessionId == run.sessionId }
    val runMsgs = sessionMsgs.filter { it.runId == run.id }
    val assistantMsg = runMsgs.filter { it.role == "assistant" }.sortedBy { it.seq }
        .lastOrNull { !it.text.trim().isEmpty() }
    val userMsg = sessionMsgs.filter { it.role == "user" && it.createdAt <= run.startedAt + 2000 }.maxByOrNull { it.createdAt }
    val schedule = run.scheduleId?.let { store.schedulesById[it] }
    val promptLine = schedule?.prompt?.trim().orEmpty().ifEmpty { userMsg?.text?.trim().orEmpty() }
    val title = run.title.trim().takeIf { it.isNotEmpty() && it !in setOf("主对话", "新会话", "新对话", "主助手执行", "对话处理") }
        ?: promptLine.lines().firstOrNull()?.take(28)?.takeIf { it.isNotBlank() }
        ?: schedule?.name
        ?: "对话处理"
    val tools = store.toolsForRunId(run.id)
    val output = assistantMsg?.text?.trim().orEmpty()
    val statusText = when (run.status) {
        "running" -> "进行中"
        "failed" -> "失败"
        "cancelled" -> "已取消"
        else -> "已完成"
    }
    val statusTint = when (run.status) {
        "running" -> TelosColors.AccentBlue
        "failed" -> TelosColors.StatusRed
        "cancelled" -> tc.textSecondary
        else -> TelosColors.StatusGreen
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(
            modifier = Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)).clickable(onClick = onDismiss),
            contentAlignment = Alignment.BottomCenter
        ) {
            Surface(
                modifier = Modifier.fillMaxWidth().fillMaxHeight(0.86f).clickable(enabled = false) {},
                shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
                color = Color(0xFF16181D)
            ) {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    item {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                statusText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = statusTint,
                                modifier = Modifier.telosGlassCapsule().padding(horizontal = 10.dp, vertical = 4.dp)
                            )
                            val model = run.model?.takeIf { it.isNotBlank() } ?: run.modelId.orEmpty()
                            if (model.isNotEmpty()) {
                                Text(model, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            } else {
                                Spacer(Modifier.weight(1f))
                            }
                            if (run.status == "running" && run.agent == "dispatcher") {
                                TextButton(onClick = {
                                    scope.launch {
                                        store.cancelRunById(run.id)
                                        onDismiss()
                                    }
                                }) {
                                    Icon(Icons.Rounded.StopCircle, null, tint = TelosColors.StatusRed, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("终止", color = TelosColors.StatusRed, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                }
                            }
                            TextButton(onClick = onDismiss) {
                                Icon(Icons.Rounded.Close, null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                    item {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
                            if (promptLine.isNotEmpty() && promptLine != title) {
                                Text(promptLine, fontSize = 13.sp, color = tc.textPrimary.copy(alpha = 0.88f), maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                            Text(shortClock(run.startedAt), fontSize = 11.sp, color = tc.textTertiary)
                        }
                    }
                    item { HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.15f)) }
                    if (!run.error.isNullOrEmpty()) {
                        item {
                            Text(run.error ?: "", fontSize = 13.sp, color = TelosColors.StatusRed)
                        }
                    } else if (output.isNotEmpty()) {
                        item {
                            Text(output, fontSize = 13.sp, color = tc.textPrimary.copy(alpha = 0.9f), lineHeight = 19.sp)
                        }
                    } else if (run.status == "running") {
                        item {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                                Text("正在生成输出内容…", fontSize = 13.sp, color = tc.textSecondary)
                            }
                        }
                    }
                    if (tools.isEmpty() && run.tokenIn + run.tokenOut > 0) {
                        item {
                            Text("${run.tokenIn + run.tokenOut} tokens", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textTertiary)
                        }
                    }
                    if (tools.isNotEmpty()) {
                        item {
                            Text(if (run.scheduleId != null) "SCHEDULE" else "MAIN", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                        }
                        items(tools, key = { it.callId }) { tool ->
                            val isExpanded = tool.callId in expanded
                            val subtitle = friendlyToolSubtitle(tool)
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().clickable {
                                        expanded = if (isExpanded) expanded - tool.callId else expanded + tool.callId
                                    },
                                    verticalAlignment = Alignment.Top,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Icon(
                                        when {
                                            tool.status == "running" -> Icons.Rounded.Sync
                                            tool.status == "error" || tool.status == "denied" -> Icons.Rounded.ErrorOutline
                                            else -> Icons.Rounded.CheckCircle
                                        },
                                        null,
                                        tint = when (tool.status) {
                                            "error", "denied" -> TelosColors.StatusOrange
                                            "running" -> TelosColors.AccentBlue
                                            else -> TelosColors.StatusGreen
                                        },
                                        modifier = Modifier.size(18.dp)
                                    )
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(friendlyToolTitle(tool), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary, maxLines = if (isExpanded) 4 else 2, overflow = TextOverflow.Ellipsis)
                                        if (subtitle.isNotEmpty()) {
                                            Text(subtitle, fontSize = 11.sp, color = tc.textSecondary, maxLines = if (isExpanded) 4 else 2, overflow = TextOverflow.Ellipsis)
                                        }
                                    }
                                    Icon(if (isExpanded) Icons.Rounded.KeyboardArrowDown else Icons.Rounded.KeyboardArrowRight, null, tint = tc.textTertiary, modifier = Modifier.size(16.dp))
                                }
                                if (isExpanded) {
                                    Column(
                                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(tc.textPrimary.copy(alpha = 0.06f)).padding(10.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text(tool.name, fontSize = 10.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, modifier = Modifier.weight(1f))
                                            val copyText = tool.error ?: tool.result?.takeIf { it.isNotBlank() } ?: tool.args.compactSummary()
                                            if (copyText.isNotEmpty()) {
                                                val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
                                                TextButton(onClick = {
                                                    clipboard?.setPrimaryClip(android.content.ClipData.newPlainText("Telos", copyText))
                                                    store.showToast("info", "已复制")
                                                }, contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp)) {
                                                    Text("复制", fontSize = 11.sp, color = tc.textSecondary)
                                                }
                                            }
                                        }
                                        val argsText = tool.args.compactSummary()
                                        if (argsText.isNotEmpty()) {
                                            Text("参数", fontSize = 10.sp, fontWeight = FontWeight.SemiBold, color = tc.textTertiary)
                                            Text(argsText, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary)
                                        }
                                        if (!tool.error.isNullOrEmpty()) {
                                            Text(tool.error ?: "", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = TelosColors.StatusRed)
                                        } else if (!tool.result.isNullOrBlank()) {
                                            Text("输出", fontSize = 10.sp, fontWeight = FontWeight.SemiBold, color = tc.textTertiary)
                                            Text((tool.result ?: "").trim().take(2000), fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textPrimary.copy(alpha = 0.85f))
                                        }
                                    }
                                }
                            }
                        }
                    }
                    item {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                            OutlinedButton(onClick = { onOpenConversation(run.sessionId) }, shape = CircleShape, modifier = Modifier.weight(1f)) {
                                Text("在对话中查看")
                            }
                        }
                    }
                    item { Spacer(Modifier.height(12.dp)) }
                }
            }
        }
    }
}

private fun toolArg(tool: ToolCallRecord, vararg keys: String): String? {
    val obj = tool.args as? kotlinx.serialization.json.JsonObject ?: return null
    for (k in keys) {
        val v = (obj[k] as? kotlinx.serialization.json.JsonPrimitive)
            ?.takeIf { it !is kotlinx.serialization.json.JsonNull }
            ?.content?.trim()
        if (!v.isNullOrEmpty()) return v
    }
    return null
}

private fun friendlyToolTitle(tool: ToolCallRecord): String = when (tool.name) {
    "browser_open" -> toolArg(tool, "url")?.let { "已打开页面：$it" } ?: "已打开网页"
    "browser_act" -> {
        val act = toolArg(tool, "action") ?: "操作"
        val ref = toolArg(tool, "ref")
        if (ref != null) "网页交互：$act ($ref)" else "网页交互：$act"
    }
    "browser_close" -> "已结束 Ego Lite 任务"
    "browser_screenshot" -> "已截取网页画面"
    "web_fetch" -> toolArg(tool, "url")?.let { "抓取网页：$it" } ?: "抓取网页内容"
    "fs_read" -> toolArg(tool, "path", "file")?.let { "读取 $it" } ?: "读取文件"
    "fs_write" -> toolArg(tool, "path", "file")?.let { "已编辑 $it" } ?: "写入文件"
    "fs_list" -> toolArg(tool, "path", "dir")?.let { "查看目录 $it" } ?: "查看工作区目录"
    "bash" -> toolArg(tool, "command", "cmd")?.let { "执行终端命令：${it.take(48)}" } ?: "执行终端命令"
    "persona_read", "memory_read" -> toolArg(tool, "target", "file")?.let { "读取 ~/$it" } ?: "读取记忆档案"
    "persona_write", "memory_write" -> toolArg(tool, "target", "file")?.let { "已编辑 ~/$it" } ?: "更新记忆档案"
    "mcp_call" -> toolArg(tool, "tool", "name")?.let { "调用连接器：$it" } ?: "调用外部连接器"
    "schedule_create" -> toolArg(tool, "name")?.let { "创建定时任务：$it" } ?: "创建定时任务"
    "task_create", "task_update" -> toolArg(tool, "title")?.let { "更新事务：$it" } ?: "更新事务记录"
    "resource_create", "resource_update" -> toolArg(tool, "name")?.let { "更新资源：$it" } ?: "更新资源池"
    "side_chat_create" -> toolArg(tool, "title")?.let { "创建旁聊：$it" } ?: "创建旁聊"
    "side_chat_list" -> "查看旁聊列表"
    else -> "调用 ${tool.name}"
}

private fun friendlyToolSubtitle(tool: ToolCallRecord): String {
    tool.error?.trim()?.takeIf { it.isNotEmpty() }?.let { return it.replace("\n", " ").take(120) }
    tool.result?.trim()?.takeIf { it.isNotEmpty() }?.let { return it.replace("\n", " ").take(120) }
    val args = tool.args.compactSummary()
    return if (args.isEmpty()) "" else args.take(100)
}

private fun androidx.compose.foundation.lazy.LazyListScope.activitiesItems(
    store: TelosStore,
    onOpenRun: (String) -> Unit
) {
    val allMessages = store.messagesById.values.sortedBy { it.seq }
    val runs = store.runsById.values
        .filter { it.agent == "dispatcher" || it.scheduleId != null }
        .sortedByDescending { it.startedAt }
    if (runs.isEmpty()) {
        item { HubEmptyCard(Icons.Rounded.FormatListBulleted, "暂无处理记录", "你在对话中交办的事项与助手的处理摘要都会按时间记录在这里") }
        return
    }
    val dayFmt = SimpleDateFormat("M月d日", Locale.getDefault())
    val todayCal = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
    }
    val todayStart = todayCal.timeInMillis
    fun dayLabel(ms: Double): String = when {
        ms >= todayStart -> "今天"
        ms >= todayStart - 24L * 60 * 60 * 1000 -> "昨天"
        else -> dayFmt.format(Date(ms.toLong()))
    }
    val sections = runs.groupBy { dayLabel(it.startedAt) }
    for ((label, dayRuns) in sections) {
      item(key = "day-$label") {
        Text(
            label,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            color = LocalTelosColors.current.textSecondary,
            modifier = Modifier.padding(top = 4.dp)
        )
      }
      items(dayRuns, key = { it.id }) { run ->
        val tc = LocalTelosColors.current
        val sessionMsgs = allMessages.filter { it.sessionId == run.sessionId }
        val assistantMsg = sessionMsgs.lastOrNull { it.runId == run.id && it.role == "assistant" }
        val userMsg = sessionMsgs.lastOrNull { it.role == "user" && it.createdAt <= run.startedAt + 2000 }
        val scheduleId = run.scheduleId
        val schedule = scheduleId?.let { store.schedulesById[it] }
        val promptLine = if (schedule != null) {
            schedule.prompt.trim()
        } else {
            userMsg?.text?.trim().orEmpty()
        }
        val title = run.title.trim().takeIf { it.isNotEmpty() && it !in setOf("主对话", "新会话", "新对话", "主助手执行", "对话处理") }
            ?: promptLine.lines().firstOrNull()?.take(28)?.takeIf { it.isNotBlank() }
            ?: schedule?.name
            ?: "对话处理"
        val runToolCount = store.toolsForRunId(run.id).count { it.name != "space_update_data" }
        val summary = when {
            run.status == "running" -> "正在思考与调配工具执行（第 ${maxOf(1, run.stepCount, runToolCount)} 步）…"
            !run.error.isNullOrEmpty() -> run.error
            !assistantMsg?.text.isNullOrBlank() -> assistantMsg!!.text.replace("#", "").replace("**", "").trim().take(120)
            runToolCount > 0 -> "已执行 $runToolCount 步操作"
            else -> "已完成处理"
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { onOpenRun(run.id) }
                .padding(vertical = 4.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(TelosColors.AccentIndigo.copy(alpha = 0.20f)),
                contentAlignment = Alignment.Center
            ) {
                if (run.status == "running") {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                } else {
                    Icon(
                        imageVector = if (schedule != null) Icons.Rounded.Schedule else Icons.Rounded.GridView,
                        contentDescription = null,
                        tint = if (schedule != null) TelosColors.AccentBlue else tc.textPrimary,
                        modifier = Modifier.size(19.dp)
                    )
                }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(summary, fontSize = 13.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(shortClock(run.startedAt), fontSize = 11.sp, color = tc.textTertiary)
            }
        }
      }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.approvalsItems(store: TelosStore) {
    if (store.pendingApprovals.isNotEmpty()) {
        item {
            Text("待确认审批 (${store.pendingApprovals.size})", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TelosColors.StatusOrange)
        }
        items(store.pendingApprovals, key = { "p-${it.id}" }) { app ->
            InlineApprovalCard(approval = app, store = store)
        }
    }
    item {
        val tc = LocalTelosColors.current
        Text("批准记录", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
    }
    val resolved = store.approvalsById.values.filter { it.status != "pending" }.sortedByDescending { it.createdAt }
    val covered = resolved.map { it.callId }.toSet()
    val auditedTools = store.toolsById.values.filter { it.callId !in covered }.sortedByDescending { it.startedAt }.take(40)
    if (resolved.isEmpty() && auditedTools.isEmpty()) {
        item { HubEmptyCard(Icons.Rounded.VerifiedUser, "暂无审批与审计记录", "涉及终端命令、文件改写或外部连接的放行与拦截记录会全部留档于此") }
        return
    }
    items(resolved, key = { "r-${it.id}" }) { app ->
        AuditRow(app.title, app.detail.ifEmpty { app.tool }, if (app.status == "approved") "已允许" else "已拒绝", app.createdAt, TelosColors.AccentIndigo)
    }
    items(auditedTools, key = { "t-${it.callId}" }) { tool ->
        val st = when (tool.status) { "denied" -> "已拦截"; "error" -> "执行异常"; "running" -> "执行中"; else -> "已放行" }
        AuditRow("调用工具：${tool.name}", tool.args.compactSummary().ifEmpty { tool.name }, st, tool.startedAt, TelosColors.AccentCyan)
    }
}

@Composable
private fun AuditRow(title: String, detail: String, status: String, ts: Double, tint: Color) {
    val tc = LocalTelosColors.current
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        Box(
            modifier = Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(tint),
            contentAlignment = Alignment.Center
        ) {
            Icon(Icons.Rounded.Shield, null, tint = Color.White, modifier = Modifier.size(19.dp))
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary, maxLines = 1)
            Text(detail, fontSize = 13.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text("$status · ${shortClock(ts)}", fontSize = 11.sp, color = tc.textTertiary)
        }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.browserItems(
    store: TelosStore,
    preview: Bitmap?,
    quickUrl: String,
    onQuickUrlChange: (String) -> Unit,
    onGo: (String) -> Unit,
    onOpenFull: () -> Unit,
    onToggleTakeover: (Boolean) -> Unit
) {
    if (!store.isPaired) {
        item {
            val tc = LocalTelosColors.current
            Row(
                modifier = Modifier.fillMaxWidth().telosGlassCard(14.dp).padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Rounded.Smartphone, null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
                Text(
                    "当前为仅手机本机模式：电脑桌面浏览器需在连上电脑后使用；纯手机模式下助手仍可直接抓取并阅读公开网页。",
                    fontSize = 12.sp,
                    color = tc.textSecondary
                )
            }
        }
    }
    if (!store.isPaired) return
    if (store.liveBrowser?.macControl == true || (store.liveBrowser?.available ?: store.settings?.browser?.available) == false) {
        item {
            Text(if (store.liveBrowser?.macControl == true) "请在主机浏览器中交还控制权。" else "主机实时浏览器不可用，请检查主机支持情况和安装状态。",
                fontSize = 14.sp, color = LocalTelosColors.current.textSecondary)
        }
        return
    }
    item {
        val tc = LocalTelosColors.current
        val active = store.liveBrowser?.active == true
        val isUser = store.liveBrowser?.controlMode == "user"
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("实时浏览器", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
                Spacer(Modifier.weight(1f))
                Text(
                    text = if (active) (if (isUser) "你已接管画面" else "助手正在浏览") else "待命就绪",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (active) (if (isUser) TelosColors.StatusOrange else TelosColors.StatusGreen) else tc.textSecondary,
                    modifier = Modifier.telosGlassCapsule().padding(horizontal = 10.dp, vertical = 4.dp)
                )
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .telosGlassCard(18.dp)
                    .clickable(onClick = onOpenFull)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().background(tc.textPrimary.copy(alpha = 0.05f)).padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFFF5F56)))
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFFFBD2E)))
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFF27C93F)))
                    Text(
                        store.liveBrowser?.url?.takeIf { it.isNotEmpty() } ?: "实时浏览器",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = tc.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 4.dp)
                    )
                }
                Box(
                    modifier = Modifier.fillMaxWidth().height(200.dp).background(Color.Black.copy(alpha = 0.35f)),
                    contentAlignment = Alignment.Center
                ) {
                    if (active && preview != null) {
                        Image(preview.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                    } else {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Rounded.Public, null, tint = tc.textSecondary, modifier = Modifier.size(34.dp))
                            Text(if (active) "正在同步实时网页画面…" else "实时画面流就绪 · 点击打开交互视窗", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                            Text("支持远程触控点按、滚动与登录接管", fontSize = 12.sp, color = tc.textSecondary)
                        }
                    }
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = quickUrl,
                    onValueChange = onQuickUrlChange,
                    placeholder = { Text("输入网址直接打开…", fontSize = 13.sp) },
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.weight(1f)
                )
                Button(onClick = { onGo(quickUrl) }, shape = CircleShape) { Text("前往") }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = onOpenFull, shape = CircleShape, modifier = Modifier.weight(1f)) {
                    Text("打开全屏交互浏览器")
                }
                if (active) {
                    OutlinedButton(onClick = { onToggleTakeover(isUser) }, shape = CircleShape) {
                        Text(if (isUser) "交还给助手" else "接管操作")
                    }
                }
            }
        }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.memoryItems(
    store: TelosStore,
    onEditDoc: (EditablePersonaDoc) -> Unit
) {
    val persona = store.persona
    item {
        val tc = LocalTelosColors.current
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(store.assistantName, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .telosGlassCapsule()
                    .clickable {
                        val custom = persona?.files?.firstOrNull { it.key == "CUSTOM_PROMPT.md" } ?: persona?.files?.firstOrNull()
                        if (custom != null) onEditDoc(EditablePersonaDoc(custom.key, "编辑专属助手指令", custom.content))
                    }
                    .padding(vertical = 12.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Rounded.Edit, null, tint = tc.textPrimary, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text("编辑", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
            }
        }
    }
    if (persona == null) {
        item {
            Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        }
        return
    }
    val cards = buildMemoryCards(persona)
    items(cards.chunked(2)) { pair ->
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            pair.forEach { card ->
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .height(166.dp)
                        .clip(RoundedCornerShape(24.dp))
                        .background(Brush.linearGradient(card.colors))
                        .border(0.8.dp, Color.White.copy(alpha = 0.20f), RoundedCornerShape(24.dp))
                        .clickable { onEditDoc(EditablePersonaDoc(card.target, card.title, card.content)) }
                        .padding(16.dp),
                    verticalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(card.title, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Color.White, maxLines = 1)
                        Text(card.subtitle, fontSize = 12.sp, color = Color.White.copy(alpha = 0.75f), maxLines = 1)
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Bottom
                    ) {
                        Text(dotDate(card.updatedAt), fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = Color.White.copy(alpha = 0.75f))
                        Icon(card.icon, null, tint = Color.White.copy(alpha = 0.72f), modifier = Modifier.size(22.dp))
                    }
                }
            }
            if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
    }
}

private fun buildMemoryCards(persona: PersonaSnapshot): List<MemoryCardModel> {
    val out = mutableListOf<MemoryCardModel>()
    val order = listOf("SOUL.md", "MEMORY.md", "USER.md", "IDENTITY.md", "AGENTS.md", "PROACTIVE_PREFERENCES.md")
    for (k in order) {
        val f = persona.files.firstOrNull { it.key.equals(k, ignoreCase = true) } ?: continue
        val (title, sub, icon, cols) = when (k.uppercase()) {
            "SOUL.MD" -> Quad("人设", "请谨慎访问", Icons.Rounded.Favorite, listOf(Color(0xFF5C7D82), Color(0xFF384F54)))
            "MEMORY.MD" -> Quad("记忆", "请谨慎访问", Icons.Rounded.ChatBubble, listOf(Color(0xFF296394), Color(0xFF142E59)))
            "USER.MD" -> Quad("画像", "主人习惯与偏好", Icons.Rounded.Person, listOf(Color(0xFF52478C), Color(0xFF292652)))
            "IDENTITY.MD" -> Quad("身份", "名字与角色设定", Icons.Rounded.AutoAwesome, listOf(Color(0xFF33737A), Color(0xFF1C3D4A)))
            "AGENTS.MD" -> Quad("公约", "工作区实操备忘", Icons.Rounded.Terminal, listOf(Color(0xFF6B573D), Color(0xFF382E26)))
            else -> Quad("提醒偏好", "主动服务边界", Icons.Rounded.Notifications, listOf(Color(0xFF387057), Color(0xFF1F3B30)))
        }
        out += MemoryCardModel(f.key, title, sub, f.content, f.updatedAt, icon, cols)
    }
    persona.relationships.forEach { rel ->
        out += MemoryCardModel(
            target = rel.target,
            title = rel.title,
            subtitle = if (rel.kind == "group") "协作群组档案" else "联系人档案",
            content = rel.content,
            updatedAt = rel.updatedAt,
            icon = if (rel.kind == "group") Icons.Rounded.Groups else Icons.Rounded.AccountCircle,
            colors = listOf(Color(0xFF42597A), Color(0xFF24304A))
        )
    }
    return out
}

private data class Quad<A, B, C, D>(val a: A, val b: B, val c: C, val d: D)

@Composable
private fun HubEmptyCard(icon: ImageVector, title: String, subtitle: String) {
    val tc = LocalTelosColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(20.dp)
            .padding(vertical = 32.dp, horizontal = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Icon(icon, null, tint = tc.textSecondary, modifier = Modifier.size(32.dp))
        Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
        Text(subtitle, fontSize = 12.sp, color = tc.textSecondary, textAlign = TextAlign.Center)
    }
}

@Composable
private fun PersonaEditorDialog(doc: EditablePersonaDoc, store: TelosStore, onDismiss: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var text by remember(doc.target) { mutableStateOf(doc.initialContent) }
    var saving by remember { mutableStateOf(false) }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                @OptIn(ExperimentalMaterial3Api::class)
                TopAppBar(
                    title = { Text(doc.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text("取消") } },
                    actions = {
                        TextButton(
                            enabled = !saving,
                            onClick = {
                                saving = true
                                scope.launch {
                                    val ok = store.savePersonaTarget(doc.target, text)
                                    saving = false
                                    if (ok) onDismiss()
                                }
                            }
                        ) { Text(if (saving) "保存中…" else "保存") }
                    }
                )
            }
        ) { pad ->
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                textStyle = TextStyle(fontSize = 13.sp, fontFamily = FontFamily.Monospace, color = tc.textPrimary),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(pad)
                    .padding(12.dp)
            )
        }
    }
}

private fun shortClock(ms: Double): String = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ms.toLong()))
private fun dotDate(ms: Double): String = SimpleDateFormat("MM.dd.yy", Locale.US).format(Date(ms.toLong()))
