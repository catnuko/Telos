package ai.telos.mobile.ui.chat

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.components.CompanionCenterHeaderBadge
import ai.telos.mobile.ui.resources.ResourceEditorDialog
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.net.URI

@Composable
fun ChatTabScreen(
    store: TelosStore,
    onOpenMenu: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()

    var draftText by remember { mutableStateOf("") }
    var stagedAttachments by remember { mutableStateOf<List<PendingAttachmentDraft>>(emptyList()) }
    var isSending by remember { mutableStateOf(false) }

    // Draft injection from Goals ("讨论") or Schedule ("在聊天中编辑")
    LaunchedEffect(store.draftInjectionText) {
        val injected = store.draftInjectionText
        if (!injected.isNullOrEmpty()) {
            draftText = injected
            store.draftInjectionText = null
        }
    }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(6)) { uris ->
        scope.launch(Dispatchers.IO) {
            val added = uris.mapNotNull { uri -> readUriAsDraft(context, uri, forceImage = true) }
            if (added.isNotEmpty()) {
                withContext(Dispatchers.Main) { stagedAttachments = stagedAttachments + added }
            }
        }
    }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        scope.launch(Dispatchers.IO) {
            val added = uris.mapNotNull { uri -> readUriAsDraft(context, uri, forceImage = false) }
            if (added.isNotEmpty()) {
                withContext(Dispatchers.Main) { stagedAttachments = stagedAttachments + added }
            }
        }
    }

    val messages = store.activeMessages
    val isSideSession = store.activeSession != null && store.mainSession != null && store.activeSession?.id != store.mainSession?.id
    val otherPending = store.pendingApprovals.filter { it.sessionId != store.activeSession?.id }
    val hasOtherActivity = otherPending.isNotEmpty() || store.runsById.values.any {
        it.sessionId != store.activeSession?.id && it.agent == "dispatcher" && it.status == "running"
    }

    LaunchedEffect(messages.size, messages.lastOrNull()?.text?.length, store.activeSession?.id) {
        val total = listState.layoutInfo.totalItemsCount
        if (total > 0) {
            listState.animateScrollToItem(total - 1)
        }
    }

    Box(modifier = modifier.fillMaxSize()) {
        LiquidAmbientBackdrop()

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .imePadding()
        ) {
            // Top Floating Header: Left Menu Button ONLY | Center Avatar + ● Name Capsule | Symmetric Spacer (No Top-Right Button)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.Top
            ) {
                Box(modifier = Modifier.padding(top = 6.dp)) {
                    Box(
                        modifier = Modifier
                            .size(42.dp)
                            .telosGlassCapsule()
                            .clickable(onClick = onOpenMenu),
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
                    }
                )

                Spacer(Modifier.weight(1f))

                // Symmetric invisible spacer (no top-right button)
                Spacer(Modifier.size(42.dp).padding(top = 6.dp))
            }

            // Cross-session pending approval banner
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

            // Conversation Stream
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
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

                if (messages.isEmpty()) {
                    item(key = "empty-hero") {
                        EmptyChatHero(onSelect = { draftText = it })
                    }
                } else {
                    items(messages, key = { it.id }) { msg ->
                        MessageRow(
                            message = msg,
                            tools = store.toolsForAssistantMessage(msg, messages),
                            store = store
                        )
                    }
                }

                val unattached = store.activeSessionUnattachedTools
                if (unattached.isNotEmpty()) {
                    item(key = "unattached-genui") {
                        GenerativeUICardsStack(tools = unattached, store = store)
                    }
                }

                items(store.activeSessionPendingApprovals, key = { "apr-${it.id}" }) { app ->
                    InlineApprovalCard(approval = app, store = store)
                }

                store.activeRunningRun?.let { run ->
                    item(key = "running-pill") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .telosGlassCapsule(tint = TelosColors.AccentCyan.copy(alpha = 0.10f))
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(14.dp), color = TelosColors.AccentCyan)
                            Text(
                                text = "${store.assistantName} 正在思考与执行（第 ${maxOf(1, run.stepCount)} 步）…",
                                fontSize = 12.sp,
                                color = tc.textSecondary
                            )
                        }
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
                onPickPhotos = {
                    photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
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
            .padding(top = 24.dp, start = 10.dp, end = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text(
            text = "直接发消息调度家里电脑的文件、终端、浏览器与模型资源，或在手机本机独立运行",
            fontSize = 13.sp,
            color = tc.textSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 16.dp)
        )
        Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            suggestions.forEach { prompt ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .telosGlassCard(cornerRadius = 15.dp)
                        .clickable { onSelect(prompt) }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(prompt, fontSize = 13.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                    Icon(Icons.Rounded.NorthWest, null, tint = tc.textSecondary, modifier = Modifier.size(15.dp))
                }
            }
        }
    }
}

@Composable
private fun MessageRow(
    message: TelosMessage,
    tools: List<ToolCallRecord>,
    store: TelosStore
) {
    val isUser = message.role == "user"
    val nonPureUiTools = remember(tools) { tools.filter { it.name != "render_ui_card" } }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        if (!isUser && nonPureUiTools.isNotEmpty()) {
            ToolCallsGroup(tools = nonPureUiTools)
        }

        val atts = message.attachments.orEmpty()
        if (atts.isNotEmpty()) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                atts.forEach { att -> AttachmentThumb(att, store) }
            }
        }

        if (message.text.trim().isNotEmpty()) {
            if (isUser) {
                SelectionContainer {
                    Text(
                        text = message.text,
                        fontSize = 15.sp,
                        lineHeight = 21.sp,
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

        if (!isUser && tools.isNotEmpty()) {
            GenerativeUICardsStack(tools = tools, store = store)
        }
    }
}

private data class MdSegment(val isCode: Boolean, val language: String, val content: String)

@Composable
private fun RichAssistantBubble(text: String, store: TelosStore) {
    val tc = LocalTelosColors.current
    val clipboard = LocalClipboardManager.current

    val segments = remember(text) {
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
        out
    }

    Column(
        modifier = Modifier
            .widthIn(max = 344.dp)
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
                            fontSize = 12.sp,
                            lineHeight = 18.sp,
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
                    MarkdownProse(clean)
                }
            }
        }
    }
}

@Composable
private fun MarkdownProse(raw: String) {
    val tc = LocalTelosColors.current
    val lines = remember(raw) { raw.lines() }
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            lines.forEach { line ->
                val trimmed = line.trim()
                when {
                    trimmed.isEmpty() -> Spacer(Modifier.height(2.dp))
                    trimmed == "---" || trimmed == "***" -> HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.2f))
                    trimmed.startsWith("### ") -> Text(
                        parseInlineMarkdown(trimmed.drop(4), tc.textPrimary, tc.surfaceSecondary),
                        fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary
                    )
                    trimmed.startsWith("## ") -> Text(
                        parseInlineMarkdown(trimmed.drop(3), tc.textPrimary, tc.surfaceSecondary),
                        fontSize = 16.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary
                    )
                    trimmed.startsWith("# ") -> Text(
                        parseInlineMarkdown(trimmed.drop(2), tc.textPrimary, tc.surfaceSecondary),
                        fontSize = 17.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary
                    )
                    trimmed.startsWith("> ") -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.width(3.dp).height(18.dp).background(tc.accent.copy(alpha = 0.6f), CircleShape))
                        Text(
                            parseInlineMarkdown(trimmed.drop(2), tc.textSecondary, tc.surfaceSecondary),
                            fontSize = 14.sp, lineHeight = 20.sp, color = tc.textSecondary
                        )
                    }
                    else -> Text(
                        parseInlineMarkdown(line, tc.textPrimary, tc.surfaceSecondary),
                        fontSize = 15.sp, lineHeight = 22.sp, color = tc.textPrimary
                    )
                }
            }
        }
    }
}

private fun parseInlineMarkdown(input: String, textColor: Color, codeBg: Color): AnnotatedString = buildAnnotatedString {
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
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg, fontSize = 13.sp)) {
                    append(" ${input.substring(i + 1, end)} ")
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

@Composable
private fun AttachmentThumb(att: TelosAttachment, store: TelosStore) {
    val tc = LocalTelosColors.current
    var bmp by remember(att.id) { mutableStateOf<Bitmap?>(null) }
    var fullScreen by remember { mutableStateOf(false) }

    if (att.kind == "image") {
        LaunchedEffect(att.id) {
            bmp = withContext(Dispatchers.IO) {
                runCatching {
                    val bytes = if (att.url.startsWith("file:")) {
                        File(URI(att.url)).readBytes()
                    } else {
                        store.api?.fetchAuthorizedBytes(att.url)
                    }
                    bytes?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
                }.getOrNull()
            }
        }
        Box(
            modifier = Modifier
                .size(140.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(tc.surfaceSecondary)
                .clickable(enabled = bmp != null) { fullScreen = true },
            contentAlignment = Alignment.Center
        ) {
            if (bmp != null) {
                Image(bmp!!.asImageBitmap(), contentDescription = att.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
            }
        }
        if (fullScreen && bmp != null) {
            Dialog(onDismissRequest = { fullScreen = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
                Box(modifier = Modifier.fillMaxSize().background(Color.Black).clickable { fullScreen = false }, contentAlignment = Alignment.Center) {
                    Image(bmp!!.asImageBitmap(), contentDescription = att.name, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                }
            }
        }
    } else {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(12.dp))
                .background(tc.surfaceSecondary)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(Icons.Rounded.InsertDriveFile, null, tint = tc.accent, modifier = Modifier.size(18.dp))
            Column {
                Text(att.name, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary, maxLines = 1)
                Text("${maxOf(1, att.size / 1024)} KB", fontSize = 11.sp, color = tc.textSecondary)
            }
        }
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
    onPickPhotos: () -> Unit,
    onPickFiles: () -> Unit,
    onSend: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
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
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                stagedAttachments.forEach { item ->
                    Box {
                        val preview = remember(item.id) {
                            if (item.mimeType.startsWith("image/")) BitmapFactory.decodeByteArray(item.bytes, 0, item.bytes.size) else null
                        }
                        if (preview != null) {
                            Image(
                                bitmap = preview.asImageBitmap(),
                                contentDescription = item.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(58.dp).clip(RoundedCornerShape(10.dp))
                            )
                        } else {
                            Column(
                                modifier = Modifier
                                    .width(76.dp)
                                    .height(58.dp)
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
                        .size(42.dp)
                        .telosGlassCapsule()
                        .clickable { plusMenuOpen = true },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = "添加附件与算力档位", tint = tc.textPrimary, modifier = Modifier.size(22.dp))
                }
                DropdownMenu(expanded = plusMenuOpen, onDismissRequest = { plusMenuOpen = false }) {
                    DropdownMenuItem(
                        text = { Text("从相册选择图片") },
                        leadingIcon = { Icon(Icons.Rounded.PhotoLibrary, null) },
                        onClick = { plusMenuOpen = false; onPickPhotos() }
                    )
                    DropdownMenuItem(
                        text = { Text("上传文件") },
                        leadingIcon = { Icon(Icons.Rounded.FolderOpen, null) },
                        onClick = { plusMenuOpen = false; onPickFiles() }
                    )
                    HorizontalDivider()
                    BudgetPreset.entries.forEach { preset ->
                        val active = (store.meta?.budgetPreset ?: BudgetPreset.BALANCED) == preset
                        DropdownMenuItem(
                            text = { Text("算力：${preset.label}${if (active) "（当前）" else ""}") },
                            leadingIcon = {
                                Icon(
                                    when (preset) {
                                        BudgetPreset.SAVER -> Icons.Rounded.Eco
                                        BudgetPreset.BALANCED -> Icons.Rounded.Tune
                                        BudgetPreset.MAX -> Icons.Rounded.Bolt
                                    },
                                    null,
                                    tint = if (active) tc.accent else tc.textSecondary
                                )
                            },
                            onClick = {
                                plusMenuOpen = false
                                scope.launch { store.applySettingsPatch(SettingsPatch(budgetPreset = preset)) }
                            }
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 42.dp, max = 140.dp)
                    .telosGlassCard(cornerRadius = 21.dp)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                contentAlignment = Alignment.CenterStart
            ) {
                if (draftText.isEmpty()) {
                    Text("发消息给 ${store.assistantName}…", fontSize = 15.sp, color = tc.textSecondary)
                }
                BasicTextField(
                    value = draftText,
                    onValueChange = onDraftChange,
                    maxLines = 6,
                    textStyle = TextStyle(fontSize = 15.sp, color = tc.textPrimary, lineHeight = 21.sp),
                    cursorBrush = SolidColor(tc.accent),
                    modifier = Modifier.fillMaxWidth()
                )
            }

            if (store.activeRunningRun != null && !canSend) {
                Box(
                    modifier = Modifier
                        .size(42.dp)
                        .telosGlassCapsule(tint = TelosColors.StatusRed.copy(alpha = 0.88f))
                        .clickable { scope.launch { store.cancelActiveRun() } },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(Icons.Rounded.Stop, contentDescription = "停止生成", tint = Color.White, modifier = Modifier.size(20.dp))
                }
            } else {
                Box(
                    modifier = Modifier
                        .size(42.dp)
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

private fun readUriAsDraft(context: android.content.Context, uri: Uri, forceImage: Boolean): PendingAttachmentDraft? {
    return runCatching {
        val resolver = context.contentResolver
        val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
        if (bytes.size > 15 * 1024 * 1024) return null
        var name = if (forceImage) "image-${System.currentTimeMillis()}.jpg" else "file-${System.currentTimeMillis()}"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) c.getString(idx)?.takeIf { it.isNotBlank() }?.let { name = it }
            }
        }
        val mime = resolver.getType(uri) ?: if (forceImage) "image/jpeg" else "application/octet-stream"
        PendingAttachmentDraft(name = name, mimeType = mime, bytes = bytes)
    }.getOrNull()
}
