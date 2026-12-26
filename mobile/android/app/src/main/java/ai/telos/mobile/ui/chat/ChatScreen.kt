package ai.telos.mobile.ui.chat

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.components.CompanionCenterHeaderBadge
import ai.telos.mobile.ui.resources.ResourceEditorDialog
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.abs
import kotlin.math.sin

private data class ChatScrollMetrics(
    val total: Int,
    val lastIndex: Int,
    val lastOffset: Int,
    val lastSize: Int,
    val viewportEnd: Int,
    val afterContentPadding: Int,
    val viewportHeight: Int
)

private data class ChatStreamUpdate(
    val sessionId: String?,
    val lastMessageId: String?,
    val lastMessageRole: String?,
    val lastMessageText: String?,
    val runId: String?,
    val approvalsCount: Int,
    val toolsCount: Int
)

@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun ChatTabScreen(
    store: TelosStore,
    onOpenMenu: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val listState = rememberLazyListState()
    val chatContentLayer = rememberGraphicsLayer()
    val focusRequester = remember { FocusRequester() }

    val appearance = rememberChatAppearance()
    // iOS 在 ChatTabView 内统一做消息可见性过滤（隐藏 intermediate 过程消息，但保留携带交互 UI 的卡片；
    // 折叠同一 runId 内未夹杂用户插话的过渡气泡）。Android 的 store.activeMessages 已预先剔除 intermediate，
    // 因此这里直接取当前会话的原始消息流再按 iOS 规则过滤，避免丢失 intermediate 消息附带的交互卡片。
    val messages = remember(store.messagesById, store.activeSession?.id) {
        val sid = store.activeSession?.id
        if (sid == null) emptyList<TelosMessage>()
        else store.messagesById.values.filter { it.sessionId == sid }.sortedBy { it.seq }
    }
    val isSideSession = store.activeSession != null && store.mainSession != null &&
        store.activeSession?.id != store.mainSession?.id
    val chatType = remember(isSideSession, appearance.chatSize) {
        chatTypeFor(isSideSession, appearance.chatSize)
    }

    var draftText by remember { mutableStateOf("") }
    var stagedAttachments by remember { mutableStateOf<List<PendingAttachmentDraft>>(emptyList()) }
    var isSending by remember { mutableStateOf(false) }
    var headerHeightPx by remember { mutableIntStateOf(0) }

    val isNearBottom = remember { mutableStateOf(true) }
    val showScrollToBottom = remember { mutableStateOf(false) }
    val pendingScrollBottom = remember { mutableStateOf(false) }

    val saver = rememberChatImageSaver()

    fun focusComposer() {
        scope.launch {
            withFrameNanos { }
            runCatching { focusRequester.requestFocus() }
        }
    }

    // Draft injection from Goals ("讨论") or Schedule ("在聊天中编辑")
    LaunchedEffect(store.draftInjectionText) {
        val injected = store.draftInjectionText
        if (!injected.isNullOrEmpty()) {
            draftText = injected
            store.draftInjectionText = null
            focusComposer()
        }
    }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(6)) { uris ->
        if (uris.isNotEmpty()) {
            scope.launch {
                val results = withContext(Dispatchers.IO) {
                    uris.mapIndexed { index, uri -> readUriAsDraft(context, uri, forceImage = true, index = index) }
                }
                val added = results.filterNotNull()
                if (added.isNotEmpty()) stagedAttachments = stagedAttachments + added
                if (added.size < uris.size) {
                    store.showToast("warn", "文件无法读取或超过 15MB 限制")
                }
            }
        }
    }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) {
            scope.launch {
                val results = withContext(Dispatchers.IO) {
                    uris.mapIndexed { index, uri -> readUriAsDraft(context, uri, forceImage = false, index = index) }
                }
                val added = results.filterNotNull()
                if (added.isNotEmpty()) stagedAttachments = stagedAttachments + added
                if (added.size < uris.size) {
                    store.showToast("warn", "文件无法读取或超过 15MB 限制")
                }
            }
        }
    }

    // 全分辨率拍照：TakePicture 写入 FileProvider 临时文件，避免 TakePicturePreview 的低清缩略图
    var pendingCameraPath by rememberSaveable { mutableStateOf<String?>(null) }

    val cameraCaptureLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { success ->
        val path = pendingCameraPath
        pendingCameraPath = null
        if (!success || path.isNullOrBlank()) {
            if (!path.isNullOrBlank()) runCatching { File(path).delete() }
        } else {
            scope.launch {
                val draft = withContext(Dispatchers.IO) {
                    runCatching {
                        val file = File(path)
                        val fileName = file.name
                        val bytes = file.inputStream().use {
                            readBytesLimited(it, CHAT_ATTACHMENT_MAX_BYTES * 2)
                        }
                        runCatching { file.delete() }
                        if (bytes == null || bytes.isEmpty()) return@runCatching null
                        val meta = parseChatImageMeta(bytes) ?: return@runCatching null
                        PendingAttachmentDraft(
                            name = buildGalleryFileName(fileName, meta.mimeType),
                            mimeType = meta.mimeType,
                            bytes = bytes
                        )
                    }.getOrNull()
                }
                if (draft != null) {
                    stagedAttachments = stagedAttachments + draft
                } else {
                    store.showToast("warn", "无法读取拍摄的照片")
                }
            }
        }
    }

    fun openPhotoPickerFallback() {
        runCatching {
            photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        }.onFailure { store.showToast("warn", "无法打开相机或相册") }
    }

    fun launchFullResolutionCamera() {
        val canResolve = runCatching {
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(context.packageManager) != null
        }.getOrDefault(false)
        if (!canResolve) {
            // 与 iOS 一致：无相机能力时回退相册选择
            store.showToast("info", "当前设备没有可用相机，改为从相册选择")
            openPhotoPickerFallback()
            return
        }
        val timeSec = System.currentTimeMillis() / 1000
        val dir = File(context.cacheDir, "chat_camera")
        val prepared = runCatching {
            if (!dir.exists()) dir.mkdirs()
            runCatching {
                val cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000
                dir.listFiles()?.forEach { stale ->
                    if (stale.isFile && stale.lastModified() < cutoff) runCatching { stale.delete() }
                }
            }
            val file = File(dir, buildGalleryFileName("photo-$timeSec", "image/jpeg"))
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            file to uri
        }.getOrNull()
        if (prepared == null) {
            store.showToast("warn", "无法创建拍照文件")
            openPhotoPickerFallback()
            return
        }
        pendingCameraPath = prepared.first.absolutePath
        val launched = runCatching { cameraCaptureLauncher.launch(prepared.second) }.isSuccess
        if (!launched) {
            pendingCameraPath = null
            runCatching { prepared.first.delete() }
            store.showToast("warn", "无法打开相机")
            openPhotoPickerFallback()
        }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            launchFullResolutionCamera()
        } else {
            store.showToast("warn", "需要相机权限才能拍照上传")
        }
    }

    val otherPending = store.pendingApprovals.filter { it.sessionId != store.activeSession?.id }
    val hasOtherActivity = otherPending.isNotEmpty() || store.runsById.values.any {
        it.sessionId != store.activeSession?.id && it.agent == "dispatcher" && it.status == "running"
    }

    val visibleMessages = visibleChatMessages(messages, store)
    val lastVisible = visibleMessages.lastOrNull()
    val runningRun = store.activeRunningRun
    // 与 iOS 一致：当前运行轮次一旦已有助手消息（含 intermediate），交互卡片跟随该消息渲染，不再重复展示未挂载卡片。
    // Android 的 store.activeSessionUnattachedTools 基于已剔除 intermediate 的 activeMessages 判断，这里基于完整消息流兜底。
    val runHasAssistantMessage = runningRun != null &&
        messages.any { it.role == "assistant" && it.runId == runningRun.id }
    val unattachedTools = if (runHasAssistantMessage) emptyList() else store.activeSessionUnattachedTools
    val approvals = store.activeSessionPendingApprovals

    val headerAvatarDiameter: Dp =
        if (isSideSession) MainChatAppearance.DEFAULT_AVATAR_DIAMETER.dp else appearance.avatarDiameter.dp
    val statusTopDp = with(density) { WindowInsets.statusBars.getTop(density).toDp() }
    val blurHeight = statusTopDp + maxOf(54.dp, headerAvatarDiameter * 0.85f)

    suspend fun scrollToBottom(animated: Boolean) {
        withFrameNanos { }
        val count = listState.layoutInfo.totalItemsCount
        if (count <= 0) return
        if (animated) {
            runCatching { listState.animateScrollToItem(count - 1) }
        } else {
            runCatching { listState.scrollToItem(count - 1) }
        }
    }

    // 通知点击跳转：滚动到目标消息 / 待审批卡片（对应 iOS ChatTabView .task(id: targetMessage)）
    val noticeKeys = buildList {
        if (isSideSession) add("side-pill")
        if (visibleMessages.isEmpty()) add("empty-hero") else visibleMessages.forEach { add(it.id) }
        if (unattachedTools.isNotEmpty()) add("unattached-genui")
        approvals.forEach { add("apr-${it.id}") }
        if (runningRun != null) {
            val streaming = lastVisible != null && lastVisible.role == "assistant" &&
                lastVisible.runId == runningRun.id && lastVisible.intermediate != true && lastVisible.text.isNotBlank()
            if (!streaming) add("running-pill")
        }
        add("bottom-spacer")
    }
    NoticeTargetMessageEffect { raw ->
        val key = noticeTargetLazyKey(raw)
        if (key != null) {
            val idx = noticeKeys.indexOf(key)
            if (idx >= 0) {
                scope.launch { runCatching { listState.animateScrollToItem(idx) } }
            }
        }
    }

    // Near-bottom tracking & scroll-to-bottom arrow (matches iOS thresholds 80 / 220 pt)
    LaunchedEffect(listState, density) {
        var previousHeight = listState.layoutInfo.viewportSize.height
        val nearThreshold = with(density) { 80.dp.toPx() }
        val farThreshold = with(density) { 220.dp.toPx() }
        snapshotFlow {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()
            ChatScrollMetrics(
                total = info.totalItemsCount,
                lastIndex = last?.index ?: -1,
                lastOffset = last?.offset ?: 0,
                lastSize = last?.size ?: 0,
                viewportEnd = info.viewportEndOffset,
                afterContentPadding = info.afterContentPadding,
                viewportHeight = info.viewportSize.height
            )
        }.distinctUntilChanged().collect { m ->
            val containerH = m.viewportHeight
            val resized = previousHeight > 0 && abs(containerH - previousHeight) > 2
            previousHeight = containerH

            val hasContent = m.total > 1
            val containerEnd = m.viewportEnd - m.afterContentPadding
            val dist = when {
                m.lastIndex < 0 -> 0f
                m.lastIndex >= m.total - 1 ->
                    maxOf(0f, (m.lastOffset + m.lastSize - containerEnd).toFloat())
                else ->
                    maxOf(0f, (m.total - 1 - m.lastIndex).toFloat() * 800f + (m.lastOffset + m.lastSize - containerEnd))
            }

            // 等布局包含最新一条消息后再滚动，避免滚到旧的倒数第一条
            if (pendingScrollBottom.value && hasContent) {
                pendingScrollBottom.value = false
                scrollToBottom(false)
                return@collect
            }

            if (resized) {
                // 键盘/尺寸变化导致视口高度变化时不改变用户位置判断；贴底时保持贴底
                if (isNearBottom.value && hasContent) {
                    pendingScrollBottom.value = true
                    scrollToBottom(false)
                }
                return@collect
            }

            if (!hasContent || dist <= nearThreshold) {
                isNearBottom.value = true
                if (showScrollToBottom.value) showScrollToBottom.value = false
            } else if (dist > farThreshold) {
                isNearBottom.value = false
                if (!showScrollToBottom.value) showScrollToBottom.value = true
            } else {
                isNearBottom.value = false
            }
        }
    }

    val streamUpdate = ChatStreamUpdate(
        sessionId = store.activeSession?.id,
        lastMessageId = lastVisible?.id,
        lastMessageRole = lastVisible?.role,
        lastMessageText = lastVisible?.text,
        runId = runningRun?.id,
        approvalsCount = approvals.size,
        toolsCount = unattachedTools.size
    )
    var previousStreamUpdate by remember { mutableStateOf<ChatStreamUpdate?>(null) }
    LaunchedEffect(streamUpdate) {
        val old = previousStreamUpdate
        previousStreamUpdate = streamUpdate
        val sentByUser = old != null && old.lastMessageId != streamUpdate.lastMessageId && lastVisible?.role == "user"
        if (old == null || old.sessionId != streamUpdate.sessionId || sentByUser) {
            isNearBottom.value = true
            showScrollToBottom.value = false
        }
        if (isNearBottom.value) {
            pendingScrollBottom.value = true
            scrollToBottom(false)
        }
    }

    // 主聊字号变化时，如果原本贴底则保持贴底
    LaunchedEffect(appearance.chatSize) {
        if (!isSideSession && isNearBottom.value) {
            pendingScrollBottom.value = true
            scrollToBottom(false)
        }
    }

    CompositionLocalProvider(LocalChatType provides chatType) {
        Box(
            modifier = modifier
                .fillMaxSize()
                .imePadding()
        ) {
            LiquidAmbientBackdrop()

            Column(modifier = Modifier.fillMaxSize()) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                ) {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .fillMaxSize()
                            .drawWithContent {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                    chatContentLayer.record {
                                        this@drawWithContent.drawContent()
                                    }
                                    drawLayer(chatContentLayer)
                                } else {
                                    drawContent()
                                }
                            },
                        contentPadding = PaddingValues(
                            start = 14.dp,
                            end = 14.dp,
                            top = with(density) { headerHeightPx.toDp() } + 8.dp,
                            bottom = 8.dp
                        ),
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        if (isSideSession) {
                            item(key = "side-pill") {
                                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                    Text(
                                        text = "旁聊 · ${store.activeSession?.title.orEmpty()}",
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Medium,
                                        color = tc.textSecondary,
                                        modifier = Modifier
                                            .telosGlassCapsule()
                                            .padding(horizontal = 12.dp, vertical = 5.dp)
                                    )
                                }
                            }
                        }

                        if (visibleMessages.isEmpty()) {
                            item(key = "empty-hero") {
                                EmptyChatHero(onSelect = { prompt ->
                                    draftText = prompt
                                    focusComposer()
                                })
                            }
                        } else {
                            items(visibleMessages, key = { it.id }) { msg ->
                                MessageRow(
                                    message = msg,
                                    tools = store.toolsForAssistantMessage(msg, messages),
                                    store = store,
                                    saver = saver
                                )
                            }
                        }

                        if (unattachedTools.isNotEmpty()) {
                            item(key = "unattached-genui") {
                                GenerativeUICardsStack(tools = unattachedTools, store = store)
                            }
                        }

                        items(approvals, key = { "apr-${it.id}" }) { app ->
                            InlineApprovalCard(approval = app, store = store)
                        }

                        if (runningRun != null) {
                            val isStreamingIntoLast = lastVisible != null &&
                                lastVisible.role == "assistant" &&
                                lastVisible.runId == runningRun.id &&
                                lastVisible.intermediate != true &&
                                lastVisible.text.isNotBlank()
                            if (!isStreamingIntoLast) {
                                item(key = "running-pill") {
                                    RunningStatusPill(store = store)
                                }
                            }
                        }

                        item(key = "bottom-spacer") {
                            Spacer(Modifier.height(6.dp))
                        }
                    }

                    // Floating top bar overlay: scrolling messages pass underneath the top blur
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .fillMaxWidth()
                    ) {
                        ChatHeaderBlur(
                            height = blurHeight,
                            backdrop = chatContentLayer,
                            modifier = Modifier.align(Alignment.TopStart)
                        )

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .onSizeChanged { headerHeightPx = it.height }
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .statusBarsPadding()
                                    .padding(horizontal = 14.dp)
                                    .padding(top = 2.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.Top
                            ) {
                                Box(modifier = Modifier.padding(top = 6.dp)) {
                                    Box(
                                        modifier = Modifier
                                            .size(42.dp)
                                            .telosGlassCapsule()
                                            .clickable {
                                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                                onOpenMenu()
                                            },
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Menu,
                                            contentDescription = "打开旁聊列表",
                                            tint = tc.textPrimary,
                                            modifier = Modifier.size(20.dp)
                                        )
                                    }
                                    if (hasOtherActivity) {
                                        Box(
                                            modifier = Modifier
                                                .align(Alignment.TopEnd)
                                                .offset(x = (-2).dp, y = 2.dp)
                                                .size(8.dp)
                                                .clip(CircleShape)
                                                .background(TelosColors.StatusOrange)
                                        )
                                    }
                                }

                                Spacer(Modifier.weight(1f))

                                CompanionCenterHeaderBadge(
                                    store = store,
                                    onClick = {
                                        store.assistantProfileInitialTab = "activities"
                                        store.showAssistantProfileSheet = true
                                    },
                                    avatarDiameter = headerAvatarDiameter
                                )

                                Spacer(Modifier.weight(1f))

                                // Symmetric invisible spacer (no top-right button)
                                Spacer(Modifier.size(42.dp).padding(top = 6.dp))
                            }

                            if (otherPending.isNotEmpty()) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 12.dp, vertical = 4.dp)
                                        .telosGlassCard(cornerRadius = 16.dp, tint = TelosColors.StatusOrange.copy(alpha = 0.20f))
                                        .clickable { otherPending.firstOrNull()?.let { store.selectSession(it.sessionId) } }
                                        .padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Icon(Icons.Rounded.PanTool, null, tint = TelosColors.StatusOrange, modifier = Modifier.size(18.dp))
                                    Text(
                                        text = "其他会话有 ${otherPending.size} 项操作等待你批准，点此前往",
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                        color = tc.textPrimary,
                                        modifier = Modifier.weight(1f)
                                    )
                                    Icon(Icons.Rounded.ChevronRight, null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }

                    // Scroll-to-bottom floating arrow
                    androidx.compose.animation.AnimatedVisibility(
                        visible = showScrollToBottom.value && visibleMessages.isNotEmpty(),
                        enter = scaleIn(initialScale = 0.82f) + fadeIn(),
                        exit = scaleOut(targetScale = 0.82f) + fadeOut(),
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 12.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .shadow(
                                    elevation = 8.dp,
                                    shape = CircleShape,
                                    ambientColor = Color.Black.copy(alpha = 0.14f),
                                    spotColor = Color.Black.copy(alpha = 0.14f)
                                )
                                .telosGlassCapsule(elevation = 3.dp)
                                .clickable {
                                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                    showScrollToBottom.value = false
                                    isNearBottom.value = true
                                    scope.launch {
                                        withFrameNanos { }
                                        val count = listState.layoutInfo.totalItemsCount
                                        if (count > 0) runCatching { listState.animateScrollToItem(count - 1) }
                                    }
                                },
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.ArrowDownward,
                                contentDescription = "返回最新聊天记录",
                                tint = tc.textPrimary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }

                // Native Floating Glass Composer Bar
                ComposerBar(
                    store = store,
                    draftText = draftText,
                    onDraftChange = { draftText = it },
                    stagedAttachments = stagedAttachments,
                    onRemoveAttachment = { id -> stagedAttachments = stagedAttachments.filterNot { it.id == id } },
                    isSending = isSending,
                    focusRequester = focusRequester,
                    onPickPhotos = {
                        photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                    onTakePhoto = {
                        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                            PackageManager.PERMISSION_GRANTED
                        if (granted) {
                            launchFullResolutionCamera()
                        } else {
                            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                        }
                    },
                    onPickFiles = {
                        filePicker.launch(arrayOf("*/*"))
                    },
                    onSend = {
                        if (isSending) return@ComposerBar
                        val t = draftText
                        val atts = stagedAttachments
                        isSending = true
                        scope.launch {
                            val ok = store.sendMessage(t, atts)
                            isSending = false
                            if (ok) {
                                draftText = ""
                                stagedAttachments = emptyList()
                            }
                        }
                    }
                )
            }

            // Saved-to-album toast overlay above composer
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 84.dp)
            ) {
                ChatImageSavedToast(saver)
            }
        }

        ChatImageSaveFailureDialog(saver)
    }

    // Modal Sheets
    if (store.showAssistantProfileSheet) {
        AssistantProfileModal(store = store, onDismiss = { store.showAssistantProfileSheet = false })
    }
    if (store.showLiveBrowserSheet) {
        LiveBrowserModal(store = store, onDismiss = { store.showLiveBrowserSheet = false })
    }
    store.inspectingResourceFromChat?.let { res ->
        ResourceEditorDialog(
            store = store,
            resource = res,
            onDismiss = { store.inspectingResourceFromChat = null }
        )
    }
}

/**
 * 对齐 iOS `ChatTabView.visibleMessages`：
 * - 用户消息始终显示；
 * - intermediate 中间过程消息默认隐藏，仅保留附带 Generative UI 交互卡片的（用于展示卡片）；
 * - 同一 runId 内后续还有非 intermediate 的助手消息时，若中间没有用户插话且自身无交互卡片，
 *   则折叠历史过渡气泡，只呈现该轮最终回复；
 * - 其余助手消息在「文本非空 / 有附件 / 有交互 UI」任一满足时显示。
 */
private fun visibleChatMessages(
    currentMessages: List<TelosMessage>,
    store: TelosStore
): List<TelosMessage> = currentMessages.filter { msg ->
    if (msg.role == "user") return@filter true
    val attachedTools = store.toolsForAssistantMessage(msg, currentMessages)
    val hasInteractiveUI = attachedTools.any { it.ui != null }
    if (msg.intermediate == true) return@filter hasInteractiveUI
    val runId = msg.runId
    if (!runId.isNullOrEmpty()) {
        val nextAssistant = currentMessages.firstOrNull {
            it.role == "assistant" && it.runId == runId && it.seq > msg.seq && it.intermediate != true
        }
        if (nextAssistant != null) {
            val hasUserInterjection = currentMessages.any {
                it.role == "user" && it.seq > msg.seq && it.seq < nextAssistant.seq
            }
            if (!hasUserInterjection && !hasInteractiveUI) return@filter false
        }
    }
    if (msg.text.trim().isNotEmpty()) return@filter true
    if (!msg.attachments.isNullOrEmpty()) return@filter true
    hasInteractiveUI
}

/**
 * 顶部动态磨砂层（对应 iOS ChatHeaderBlur）：
 * - API 31+：实时抓取聊天列表绘制层，用 RenderEffect 真正模糊列表内容，再按 iOS 的
 *   ultraThinMaterial 渐变遮罩渐隐到透明，消息从下方滚过时实时磨砂；
 * - API 26-30：无硬件 RenderEffect，降级为同色系渐变遮罩，保证可读性。
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun ChatHeaderBlur(height: Dp, backdrop: GraphicsLayer?, modifier: Modifier = Modifier) {
    val tc = LocalTelosColors.current
    val base = if (tc.isDark) Color(0xFF0C121D) else Color(0xFFF3F6FB)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && backdrop != null) {
        val blurPx = with(LocalDensity.current) { 18.dp.toPx() }
        val maskBrush = Brush.verticalGradient(
            0f to Color.Black,
            0.48f to Color.Black.copy(alpha = 0.96f),
            0.64f to Color.Black.copy(alpha = 0.72f),
            0.83f to Color.Black.copy(alpha = 0.24f),
            1f to Color.Transparent
        )
        Box(
            modifier = modifier
                .fillMaxWidth()
                .height(height)
                .graphicsLayer {
                    renderEffect = BlurEffect(blurPx, blurPx)
                    clip = true
                }
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val bounds = Rect(0f, 0f, size.width, size.height)
                drawIntoCanvas { canvas ->
                    canvas.saveLayer(bounds, Paint())
                    drawLayer(backdrop)
                    drawRect(brush = maskBrush, blendMode = BlendMode.DstIn)
                    canvas.restore()
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0f to base.copy(alpha = 0.56f),
                            0.48f to base.copy(alpha = 0.48f),
                            0.64f to base.copy(alpha = 0.32f),
                            0.83f to base.copy(alpha = 0.10f),
                            1f to base.copy(alpha = 0f)
                        )
                    )
            )
        }
    } else {
        Box(
            modifier = modifier
                .fillMaxWidth()
                .height(height)
                .background(
                    Brush.verticalGradient(
                        0f to base.copy(alpha = 0.94f),
                        0.48f to base.copy(alpha = 0.90f),
                        0.64f to base.copy(alpha = 0.66f),
                        0.83f to base.copy(alpha = 0.22f),
                        1f to base.copy(alpha = 0f)
                    )
                )
        )
    }
}

@Composable
private fun EmptyChatHero(onSelect: (String) -> Unit) {
    val tc = LocalTelosColors.current
    val suggestions = listOf(
        "帮我看看当前项目最近改了哪些文件",
        "帮我梳理接下来要推进的事项并持续跟进",
        "总结一下今天的工作进展并整理待办"
    )
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 28.dp, start = 10.dp, end = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text(
            text = "直接发消息调度家里电脑的文件、终端、浏览器与模型资源",
            fontSize = 13.sp,
            color = tc.textSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 18.dp)
        )
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            suggestions.forEach { prompt ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .telosGlassCard(cornerRadius = 14.dp)
                        .clickable { onSelect(prompt) }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(prompt, fontSize = 13.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                    Icon(Icons.Rounded.NorthWest, null, tint = tc.textSecondary, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}

@Composable
private fun MessageRow(
    message: TelosMessage,
    tools: List<ToolCallRecord>,
    store: TelosStore,
    saver: ChatImageSaverState
) {
    val isUser = message.role == "user"
    val tc = LocalTelosColors.current
    val chatType = LocalChatType.current
    val nonPureUiTools = remember(tools) { tools.filter { it.name != "render_ui_card" } }
    val interactiveUiTools = remember(tools) { tools.filter { it.ui != null } }
    val atts = message.attachments.orEmpty()
    val isIntermediate = message.intermediate == true
    // iOS：intermediate 过程消息不展示正文，只保留（可见时的）附件与交互 UI 卡片
    val hasText = !isIntermediate && message.text.trim().isNotEmpty()
    val scheduleName = message.scheduleName?.takeIf { !isIntermediate && it.isNotEmpty() }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (!isUser && scheduleName != null) {
            Row(
                modifier = Modifier
                    .telosGlassCapsule()
                    .padding(horizontal = 10.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Schedule,
                    contentDescription = null,
                    tint = tc.accent,
                    modifier = Modifier.size(12.dp)
                )
                Text(
                    text = "定时汇报 · $scheduleName",
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = tc.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }

        if (!isUser && nonPureUiTools.isNotEmpty()) {
            ToolCallsGroup(tools = nonPureUiTools)
        }

        if (atts.isNotEmpty()) {
            if (atts.size == 1) {
                ChatAttachmentView(att = atts.first(), store = store, saver = saver)
            } else {
                val scrollState = rememberScrollState()
                LaunchedEffect(atts.size, isUser, scrollState.maxValue) {
                    if (isUser && scrollState.maxValue > 0) {
                        scrollState.scrollTo(scrollState.maxValue)
                    }
                }
                Row(
                    modifier = Modifier.horizontalScroll(scrollState),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    atts.forEach { att -> ChatAttachmentView(att = att, store = store, saver = saver) }
                }
            }
        }

        if (hasText) {
            if (isUser) {
                SelectionContainer {
                    Text(
                        text = message.text,
                        fontSize = chatType.body,
                        lineHeight = (chatType.body.value * 1.32f).sp,
                        color = Color.White,
                        modifier = Modifier
                            .widthIn(max = 310.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(TelosColors.AccentBlue)
                            .padding(horizontal = 14.dp, vertical = 10.dp)
                    )
                }
            } else {
                RichAssistantBubble(text = message.text, store = store)
            }
        }

        if (!isUser && interactiveUiTools.isNotEmpty()) {
            GenerativeUICardsStack(tools = interactiveUiTools, store = store)
        }
    }
}

private data class MdSegment(val isCode: Boolean, val language: String, val content: String)

private fun splitMarkdownSegments(text: String): List<MdSegment> {
    val out = mutableListOf<MdSegment>()
    var inCode = false
    var lang = ""
    val buf = mutableListOf<String>()
    for (line in text.lines()) {
        if (line.startsWith("```")) {
            if (inCode) {
                out += MdSegment(true, lang, buf.joinToString("\n"))
                buf.clear()
                inCode = false
                lang = ""
            } else {
                if (buf.isNotEmpty()) {
                    out += MdSegment(false, "", buf.joinToString("\n"))
                    buf.clear()
                }
                inCode = true
                lang = line.removePrefix("```").trim()
            }
        } else {
            buf += line
        }
    }
    if (buf.isNotEmpty()) out += MdSegment(inCode, lang, buf.joinToString("\n"))
    return out
}

@Composable
private fun RichAssistantBubble(text: String, store: TelosStore) {
    val tc = LocalTelosColors.current
    val clipboard = LocalClipboardManager.current
    val chatType = LocalChatType.current
    val segments = remember(text) { splitMarkdownSegments(text) }

    Column(
        modifier = Modifier
            .clip(RoundedCornerShape(18.dp))
            .background(tc.surface.copy(alpha = if (tc.isDark) 0.90f else 0.95f))
            .border(0.6.dp, tc.textSecondary.copy(alpha = 0.14f), RoundedCornerShape(18.dp))
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        segments.forEach { seg ->
            if (seg.isCode && seg.language.equals("telos-ui", ignoreCase = true)) {
                val parsed = remember(seg.content) {
                    runCatching { TelosJson.decodeFromString<GenerativeUIPayload>(seg.content) }.getOrNull()
                }
                if (parsed != null) {
                    InlineCustomGenUICard(payload = parsed, store = store)
                }
            } else if (seg.isCode) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(tc.bg)
                        .border(0.7.dp, tc.textSecondary.copy(alpha = 0.15f), RoundedCornerShape(12.dp))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(tc.surfaceSecondary)
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = seg.language.ifEmpty { "code" },
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            color = tc.textSecondary
                        )
                        Spacer(Modifier.weight(1f))
                        Row(
                            modifier = Modifier.clickable {
                                clipboard.setText(AnnotatedString(seg.content))
                                store.showToast("info", "已复制代码")
                            },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(Icons.Rounded.ContentCopy, null, tint = tc.textSecondary, modifier = Modifier.size(13.dp))
                            Text("复制", fontSize = 11.sp, color = tc.textSecondary)
                        }
                    }
                    SelectionContainer {
                        Text(
                            text = seg.content,
                            fontSize = chatType.code,
                            lineHeight = (chatType.code.value * 1.42f).sp,
                            fontFamily = FontFamily.Monospace,
                            color = tc.textPrimary,
                            modifier = Modifier
                                .horizontalScroll(rememberScrollState())
                                .padding(12.dp)
                        )
                    }
                }
            } else {
                val clean = seg.content.trim('\n')
                if (clean.isNotEmpty()) {
                    SelectionContainer {
                        MarkdownProse(clean)
                    }
                }
            }
        }
    }
}

private sealed interface MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock
    data object Divider : MdBlock
    data class Quote(val text: String) : MdBlock
    data class Paragraph(val text: String) : MdBlock
}

private fun parseMarkdownBlocks(raw: String): List<MdBlock> {
    val out = mutableListOf<MdBlock>()
    val paragraph = mutableListOf<String>()
    fun flush() {
        if (paragraph.isNotEmpty()) {
            out += MdBlock.Paragraph(paragraph.joinToString("\n"))
            paragraph.clear()
        }
    }
    for (rawLine in raw.lines()) {
        val trimmed = rawLine.trim()
        when {
            trimmed.isEmpty() -> flush()
            trimmed == "---" || trimmed == "***" || trimmed == "___" -> {
                flush()
                out += MdBlock.Divider
            }
            trimmed.startsWith("### ") -> {
                flush()
                out += MdBlock.Heading(3, trimmed.drop(4))
            }
            trimmed.startsWith("## ") -> {
                flush()
                out += MdBlock.Heading(2, trimmed.drop(3))
            }
            trimmed.startsWith("# ") -> {
                flush()
                out += MdBlock.Heading(1, trimmed.drop(2))
            }
            trimmed.startsWith("> ") -> {
                flush()
                out += MdBlock.Quote(trimmed.drop(2))
            }
            else -> paragraph += rawLine
        }
    }
    flush()
    return out
}

@Composable
private fun MarkdownProse(raw: String) {
    val tc = LocalTelosColors.current
    val chatType = LocalChatType.current
    val blocks = remember(raw) { parseMarkdownBlocks(raw) }
    val codeBg = tc.surfaceSecondary
    val inlineCodeSize = (chatType.body.value * 0.88f).sp

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MdBlock.Heading -> {
                    val isH1 = block.level == 1
                    val size = if (isH1) chatType.heading1 else chatType.heading2
                    Text(
                        text = parseInlineMarkdown(block.text, tc.textPrimary, codeBg, inlineCodeSize),
                        fontSize = size,
                        lineHeight = (size.value * 1.3f).sp,
                        fontWeight = if (block.level <= 2) FontWeight.Bold else FontWeight.SemiBold,
                        color = tc.textPrimary,
                        modifier = Modifier.padding(top = 2.dp)
                    )
                }
                MdBlock.Divider -> HorizontalDivider(
                    color = tc.textSecondary.copy(alpha = 0.2f),
                    modifier = Modifier.padding(vertical = 2.dp)
                )
                is MdBlock.Quote -> Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.Top
                ) {
                    Box(
                        modifier = Modifier
                            .padding(top = 2.dp)
                            .width(3.dp)
                            .height((chatType.quote.value * 1.2f).dp)
                            .background(tc.accent.copy(alpha = 0.6f), RoundedCornerShape(1.5.dp))
                    )
                    Text(
                        text = parseInlineMarkdown(block.text, tc.textSecondary, codeBg, inlineCodeSize),
                        fontSize = chatType.quote,
                        lineHeight = (chatType.quote.value * 1.3f).sp,
                        color = tc.textSecondary,
                        modifier = Modifier.weight(1f)
                    )
                }
                is MdBlock.Paragraph -> Text(
                    text = parseInlineMarkdown(block.text, tc.textPrimary, codeBg, inlineCodeSize),
                    fontSize = chatType.body,
                    lineHeight = (chatType.body.value * 1.28f + 3f).sp,
                    color = tc.textPrimary
                )
            }
        }
    }
}

private fun parseInlineMarkdown(
    input: String,
    textColor: Color,
    codeBg: Color,
    codeSize: TextUnit
): AnnotatedString = buildAnnotatedString {
    var i = 0
    while (i < input.length) {
        if (input.startsWith("**", i)) {
            val end = input.indexOf("**", i + 2)
            if (end > i + 2) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = textColor)) {
                    append(input.substring(i + 2, end))
                }
                i = end + 2
                continue
            }
        }
        if (input[i] == '`') {
            val end = input.indexOf('`', i + 1)
            if (end > i + 1) {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg, fontSize = codeSize)) {
                    append(" ${input.substring(i + 1, end)} ")
                }
                i = end + 1
                continue
            }
        }
        if (input[i] == '*' && i + 1 < input.length && input[i + 1] != '*' && input[i + 1] != ' ') {
            val end = input.indexOf('*', i + 1)
            if (end > i + 1 && (end + 1 >= input.length || input[end + 1] != '*')) {
                withStyle(SpanStyle(fontStyle = FontStyle.Italic, color = textColor)) {
                    append(input.substring(i + 1, end))
                }
                i = end + 1
                continue
            }
        }
        append(input[i])
        i++
    }
}

@Composable
private fun ToolCallsGroup(tools: List<ToolCallRecord>) {
    val tc = LocalTelosColors.current
    var expanded by remember { mutableStateOf(false) }
    val running = tools.lastOrNull { it.status == "running" }
    val hasError = tools.any { it.status == "error" || it.status == "denied" }
    val summary = when {
        running != null -> "正在调用 ${running.name}…"
        tools.size == 1 -> "已调用 ${tools.first().name}"
        else -> "已完成 ${tools.size} 步工具调用"
    }

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier
                .telosGlassCapsule()
                .clickable { expanded = !expanded }
                .padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp)
        ) {
            when {
                running != null -> CircularProgressIndicator(strokeWidth = 1.8.dp, modifier = Modifier.size(13.dp), color = tc.accent)
                hasError -> Icon(Icons.Rounded.Error, null, tint = TelosColors.StatusOrange, modifier = Modifier.size(15.dp))
                else -> Icon(Icons.Rounded.CheckCircle, null, tint = TelosColors.StatusGreen, modifier = Modifier.size(15.dp))
            }
            Text(summary, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = tc.textSecondary, maxLines = 1)
            Icon(
                if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                contentDescription = null,
                tint = tc.textTertiary,
                modifier = Modifier.size(16.dp)
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(modifier = Modifier.padding(start = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                tools.forEach { t ->
                    Column(
                        modifier = Modifier
                            .widthIn(max = 330.dp)
                            .telosGlassCard(cornerRadius = 12.dp)
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(t.name, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                            Text(
                                t.durationMs?.let { "${it.toInt()}ms" } ?: t.status,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                                color = tc.textSecondary
                            )
                        }
                        val argSum = t.args.compactSummary()
                        if (argSum.isNotEmpty()) {
                            Text(argSum, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        if (!t.error.isNullOrEmpty()) {
                            Text(t.error, fontSize = 11.sp, color = TelosColors.StatusRed, maxLines = 3)
                        } else if (!t.result.isNullOrBlank()) {
                            Text(t.result.trim().take(240), fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textTertiary, maxLines = 3)
                        }
                    }
                }
            }
        }
    }
}

/** Muse 风格三波浪点等待动画（对应 iOS RunningStatusPill） */
@Composable
private fun RunningStatusPill(store: TelosStore) {
    val tc = LocalTelosColors.current
    val transition = rememberInfiniteTransition(label = "typing-dots")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = (2 * Math.PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1208, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "phase"
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics { contentDescription = "${store.assistantName} 正在输入" },
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .background(tc.surface.copy(alpha = if (tc.isDark) 0.92f else 0.96f))
                .padding(horizontal = 16.dp, vertical = 15.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            repeat(3) { index ->
                Box(
                    modifier = Modifier
                        .size(7.5.dp)
                        .graphicsLayer {
                            val wave = sin(phase - index * 0.75f)
                            translationY = -wave * 3.2.dp.toPx()
                            alpha = 0.42f + 0.48f * ((wave + 1f) / 2f)
                        }
                        .background(tc.textSecondary, CircleShape)
                )
            }
        }
        Spacer(Modifier.weight(1f))
    }
}

@Composable
private fun ComposerBar(
    store: TelosStore,
    draftText: String,
    onDraftChange: (String) -> Unit,
    stagedAttachments: List<PendingAttachmentDraft>,
    onRemoveAttachment: (String) -> Unit,
    isSending: Boolean,
    focusRequester: FocusRequester,
    onPickPhotos: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
    onSend: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val chatType = LocalChatType.current
    var plusMenuOpen by remember { mutableStateOf(false) }
    val canSend = !isSending && (draftText.trim().isNotEmpty() || stagedAttachments.isNotEmpty())

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (stagedAttachments.isNotEmpty()) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                stagedAttachments.forEach { item ->
                    Box {
                        val preview by produceState<Bitmap?>(
                            initialValue = null,
                            key1 = item.id,
                            key2 = item.bytes
                        ) {
                            value = if (item.mimeType.startsWith("image/")) {
                                withContext(Dispatchers.IO) {
                                    decodeChatImage(item.bytes, maxSidePx = 320)
                                }
                            } else null
                        }
                        if (preview != null) {
                            Image(
                                bitmap = preview!!.asImageBitmap(),
                                contentDescription = item.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(60.dp).clip(RoundedCornerShape(10.dp))
                            )
                        } else {
                            Column(
                                modifier = Modifier
                                    .width(78.dp)
                                    .height(60.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(tc.surfaceSecondary)
                                    .padding(6.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.Center
                            ) {
                                Icon(Icons.Rounded.InsertDriveFile, null, tint = tc.accent, modifier = Modifier.size(20.dp))
                                Text(item.name, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = tc.textPrimary)
                            }
                        }
                        Icon(
                            imageVector = Icons.Rounded.Cancel,
                            contentDescription = "移除",
                            tint = Color.Black.copy(alpha = 0.72f),
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .offset(x = 4.dp, y = (-4).dp)
                                .size(18.dp)
                                .background(Color.White, CircleShape)
                                .clickable { onRemoveAttachment(item.id) }
                        )
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Box {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .telosGlassCapsule()
                        .clickable { plusMenuOpen = true },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = "添加附件", tint = tc.textPrimary, modifier = Modifier.size(22.dp))
                }
                DropdownMenu(expanded = plusMenuOpen, onDismissRequest = { plusMenuOpen = false }) {
                    DropdownMenuItem(
                        text = { Text("从相册选择图片") },
                        leadingIcon = { Icon(Icons.Rounded.PhotoLibrary, null) },
                        onClick = { plusMenuOpen = false; onPickPhotos() }
                    )
                    DropdownMenuItem(
                        text = { Text("拍照上传") },
                        leadingIcon = { Icon(Icons.Rounded.CameraAlt, null) },
                        onClick = { plusMenuOpen = false; onTakePhoto() }
                    )
                    DropdownMenuItem(
                        text = { Text("上传文件") },
                        leadingIcon = { Icon(Icons.Rounded.FolderOpen, null) },
                        onClick = { plusMenuOpen = false; onPickFiles() }
                    )
                }
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 40.dp, max = 148.dp)
                    .telosGlassCard(cornerRadius = 21.dp)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                contentAlignment = Alignment.CenterStart
            ) {
                val placeholder = if (store.activeRunningRun != null) {
                    "随时插话补充或调整方向…"
                } else {
                    "发消息给 ${store.assistantName}…"
                }
                if (draftText.isEmpty()) {
                    Text(placeholder, fontSize = chatType.body, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                BasicTextField(
                    value = draftText,
                    onValueChange = onDraftChange,
                    maxLines = 6,
                    textStyle = TextStyle(
                        fontSize = chatType.body,
                        color = tc.textPrimary,
                        lineHeight = (chatType.body.value * 1.32f).sp
                    ),
                    cursorBrush = SolidColor(tc.accent),
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(focusRequester)
                )
            }

            if (store.activeRunningRun != null && !canSend) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .telosGlassCapsule(tint = TelosColors.StatusRed.copy(alpha = 0.88f))
                        .clickable { scope.launch { store.cancelActiveRun() } },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(Icons.Rounded.Stop, contentDescription = "停止生成", tint = Color.White, modifier = Modifier.size(20.dp))
                }
            } else {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .telosGlassCapsule(tint = if (canSend) TelosColors.AccentBlue else null)
                        .clickable(enabled = canSend, onClick = onSend),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ArrowUpward,
                        contentDescription = "发送",
                        tint = if (canSend) Color.White else tc.textSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}

private fun readUriAsDraft(
    context: Context,
    uri: Uri,
    forceImage: Boolean,
    index: Int = 0
): PendingAttachmentDraft? {
    return runCatching {
        val resolver = context.contentResolver
        val bytes = resolver.openInputStream(uri)?.use {
            readBytesLimited(it, CHAT_ATTACHMENT_MAX_BYTES)
        } ?: return null
        var mime = resolver.getType(uri)?.takeIf { it.isNotBlank() }
            ?: if (forceImage) "image/jpeg" else "application/octet-stream"
        if (forceImage) {
            parseChatImageMeta(bytes)?.mimeType?.let { detected -> mime = detected }
        }
        val ts = System.currentTimeMillis()
        var name = if (forceImage) {
            buildGalleryFileName("image-$ts-${index + 1}", mime)
        } else {
            "file-$ts-${index + 1}"
        }
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) c.getString(idx)?.takeIf { it.isNotBlank() }?.let { name = it }
            }
        }
        if (forceImage) name = buildGalleryFileName(name, mime)
        PendingAttachmentDraft(name = name, mimeType = mime, bytes = bytes)
    }.getOrNull()
}