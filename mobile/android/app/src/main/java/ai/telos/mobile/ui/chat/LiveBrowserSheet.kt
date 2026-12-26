package ai.telos.mobile.ui.chat

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.telos.mobile.core.LiveBrowserActionPayload
import ai.telos.mobile.core.LiveBrowserState
import ai.telos.mobile.core.TelosJson
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.util.UUID
import kotlin.math.abs
import kotlin.math.roundToInt

// Independent rich state models aligned with iOS LiveBrowserSheet.swift.
// Core LiveBrowserState does not carry tasks / focusedInput / needsVerification,
// so the sheet keeps its own JSON-decoded view while mirroring back to store.liveBrowser.

@Serializable
internal data class BrowserFocusedInputInfo(
    val tag: String = "",
    val inputType: String = "text",
    val autocomplete: String? = null,
    val label: String? = null,
    val placeholder: String? = null,
    val value: String? = null,
    val domain: String? = null
)

@Serializable
internal data class BrowserTaskItemInfo(
    val id: String = "",
    val title: String = "",
    val sessionId: String = ""
)

@Serializable
internal data class RichLiveBrowserState(
    val available: Boolean = false,
    val active: Boolean = false,
    val taskId: String? = null,
    val tasks: List<BrowserTaskItemInfo>? = null,
    val macControl: Boolean? = null,
    val needsVerification: Boolean? = null,
    val controlMode: String = "agent",
    val url: String = "",
    val title: String = "",
    val loading: Boolean = false,
    val viewportWidth: Int = 1280,
    val viewportHeight: Int = 800,
    val updatedAt: Double = 0.0,
    val frameSeq: Int = 0,
    val lastAction: String? = null,
    val focusedInput: BrowserFocusedInputInfo? = null,
    val error: String? = null
) {
    fun toCore(): LiveBrowserState = LiveBrowserState(
        taskId = taskId,
        macControl = macControl == true,
        available = available,
        active = active,
        controlMode = controlMode,
        url = url,
        title = title,
        loading = loading,
        viewportWidth = viewportWidth,
        viewportHeight = viewportHeight,
        updatedAt = updatedAt,
        frameSeq = frameSeq,
        lastAction = lastAction,
        error = error
    )
}

private fun LiveBrowserState.toRich(): RichLiveBrowserState = RichLiveBrowserState(
    available = available,
    active = active,
    taskId = taskId,
    macControl = macControl,
    controlMode = controlMode,
    url = url,
    title = title,
    loading = loading,
    viewportWidth = viewportWidth,
    viewportHeight = viewportHeight,
    updatedAt = updatedAt,
    frameSeq = frameSeq,
    lastAction = lastAction,
    error = error
)

private data class TapMarker(val id: String, val xRatio: Double, val yRatio: Double)

private data class FitRect(val left: Float, val top: Float, val width: Float, val height: Float)

private fun computeFitRect(imgW: Int, imgH: Int, boxW: Int, boxH: Int): FitRect {
    if (boxW <= 0 || boxH <= 0) return FitRect(0f, 0f, 0f, 0f)
    val aspect = if (imgH > 0) imgW.toFloat() / imgH.toFloat() else 1280f / 800f
    val availRatio = boxW.toFloat() / boxH.toFloat()
    val fitW: Float
    val fitH: Float
    if (availRatio > aspect) {
        fitH = boxH.toFloat()
        fitW = fitH * aspect
    } else {
        fitW = boxW.toFloat()
        fitH = fitW / aspect
    }
    return FitRect((boxW - fitW) / 2f, (boxH - fitH) / 2f, fitW, fitH)
}

private fun clampPan(offset: Offset, zoom: Float, boxW: Float, boxH: Float, fit: FitRect): Offset {
    if (zoom <= 1.001f) return Offset.Zero
    val maxX = maxOf(0f, (fit.width * zoom - boxW) / 2f)
    val maxY = maxOf(0f, (fit.height * zoom - boxH) / 2f)
    return Offset(offset.x.coerceIn(-maxX, maxX), offset.y.coerceIn(-maxY, maxY))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LiveBrowserModal(
    store: TelosStore,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current

    var rich by remember { mutableStateOf<RichLiveBrowserState?>(store.liveBrowser?.let { it.toRich() }) }
    var frameBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var displayedTask by remember { mutableStateOf<String?>(null) }
    var lastLoadedSeq by remember { mutableIntStateOf(-1) }
    var lastChangeAt by remember { mutableLongStateOf(0L) }
    var quality by remember { mutableIntStateOf(85) }
    var fetchingFrame by remember { mutableStateOf(false) }
    var isActing by remember { mutableStateOf(false) }
    var lastStatePollAt by remember { mutableLongStateOf(0L) }

    var urlInput by remember { mutableStateOf(store.liveBrowser?.url.orEmpty()) }
    var urlFocused by remember { mutableStateOf(false) }
    var typeInput by remember { mutableStateOf("") }
    var manualInputBarOpen by remember { mutableStateOf(false) }

    var zoom by remember { mutableFloatStateOf(1f) }
    var pan by remember { mutableStateOf(Offset.Zero) }
    var viewSize by remember { mutableStateOf(IntSize.Zero) }
    var observeHintVisible by remember { mutableStateOf(false) }
    var hintToken by remember { mutableIntStateOf(0) }
    var tapMarker by remember { mutableStateOf<TapMarker?>(null) }
    var menuOpen by remember { mutableStateOf(false) }

    fun decodeRich(bytes: ByteArray): RichLiveBrowserState? =
        runCatching { TelosJson.decodeFromString<RichLiveBrowserState>(String(bytes, Charsets.UTF_8)) }.getOrNull()

    suspend fun refreshState(): RichLiveBrowserState? {
        val api = store.api ?: return null
        val bytes = runCatching { api.requestRaw("/api/live/browser", timeoutSec = 5) }.getOrNull() ?: return null
        val next = decodeRich(bytes) ?: return null
        rich = next
        store.liveBrowser = next.toCore()
        return next
    }

    suspend fun fetchLatestFrame(forceRefresh: Boolean) {
        if (fetchingFrame) return
        val api = store.api ?: return
        val state = rich ?: store.liveBrowser?.let { it.toRich() } ?: return
        val id = state.taskId ?: return
        if (!state.active || state.macControl == true) return
        fetchingFrame = true
        try {
            val seq = if (forceRefresh || displayedTask != id) -1 else lastLoadedSeq
            val start = SystemClock.elapsedRealtime()
            val path = "/api/live/browser/frame?taskId=$id&clientSeq=$seq&quality=$quality"
            val bytes = runCatching { api.requestRaw(path, timeoutSec = 6) }.getOrNull()
            if (bytes != null && bytes.isNotEmpty()) {
                val bmp = withContext(Dispatchers.IO) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
                val current = rich
                if (bmp != null && current?.taskId == id && current.macControl != true) {
                    lastChangeAt = SystemClock.elapsedRealtime()
                    displayedTask = id
                    frameBitmap = bmp
                    lastLoadedSeq = current.frameSeq
                    val elapsed = SystemClock.elapsedRealtime() - start
                    quality = if (elapsed > 650) maxOf(35, quality - 10) else minOf(90, quality + 3)
                }
            }
        } finally {
            fetchingFrame = false
        }
    }

    suspend fun performActionAndRefresh(payload: LiveBrowserActionPayload) {
        isActing = true
        try {
            var command = payload
            if (payload.action !in listOf("takeover", "handback", "open")) {
                val id = displayedTask
                if (id == null || id != rich?.taskId) return
                command = payload.copy(taskId = id)
            }
            store.performBrowserAction(command)
            refreshState()
            fetchLatestFrame(forceRefresh = false)
        } finally {
            isActing = false
        }
    }

    suspend fun selectTask(id: String) {
        val api = store.api ?: return
        runCatching {
            val bytes = api.requestRaw(
                "/api/live/browser/select",
                "POST",
                TelosJson.encodeToString(mapOf("id" to id))
            )
            decodeRich(bytes)?.let { next ->
                rich = next
                store.liveBrowser = next.toCore()
                frameBitmap = null
                lastLoadedSeq = -1
                displayedTask = null
                zoom = 1f
                pan = Offset.Zero
            }
        }
    }

    fun showObserveModeHint() {
        observeHintVisible = true
        hintToken += 1
        val token = hintToken
        scope.launch {
            delay(2200)
            if (hintToken == token) observeHintVisible = false
        }
    }

    fun handleCanvasTap(xRatio: Double, yRatio: Double) {
        val s = rich
        val user = s?.controlMode == "user" && s.macControl != true
        if (!user) {
            showObserveModeHint()
            return
        }
        val marker = TapMarker(UUID.randomUUID().toString(), xRatio, yRatio)
        tapMarker = marker
        scope.launch {
            performActionAndRefresh(LiveBrowserActionPayload(action = "click", xRatio = xRatio, yRatio = yRatio))
            val focused = rich?.focusedInput
            if (focused != null) {
                typeInput = if (focused.inputType != "password") focused.value.orEmpty() else ""
                manualInputBarOpen = true
            }
            delay(350)
            if (tapMarker?.id == marker.id) tapMarker = null
        }
    }

    fun submitWebInput(pressEnter: Boolean) {
        val text = typeInput
        val kind = rich?.focusedInput?.inputType ?: "text"
        if (kind == "password" || pressEnter) typeInput = ""
        if (pressEnter) {
            manualInputBarOpen = false
            focusManager.clearFocus()
        }
        scope.launch {
            performActionAndRefresh(LiveBrowserActionPayload(action = "fill_active", text = text, submit = pressEnter))
        }
    }

    fun setZoom(target: Float) {
        zoom = target.coerceIn(1f, 5f)
        if (zoom <= 1.001f) pan = Offset.Zero
    }

    fun stepZoom(delta: Float) {
        val snapped = ((zoom + delta) * 2f).let { kotlin.math.round(it) / 2f }
        setZoom(snapped)
    }

    fun openFromInput() {
        val target = urlInput.trim()
        if (target.isEmpty()) return
        focusManager.clearFocus()
        scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "open", url = target)) }
    }

    fun closeCurrentTask() {
        focusManager.clearFocus()
        manualInputBarOpen = false
        typeInput = ""
        scope.launch {
            store.performBrowserAction(LiveBrowserActionPayload(action = "close", taskId = displayedTask))
            rich = rich?.copy(active = false, taskId = null)
            store.liveBrowser = store.liveBrowser?.copy(active = false, taskId = null)
            frameBitmap = null
            lastLoadedSeq = -1
            displayedTask = null
            zoom = 1f
            pan = Offset.Zero
            refreshState()
        }
    }

    // Demand-driven state + frame polling aligned with iOS LiveBrowserSheet.pollFramesLoop
    LaunchedEffect(Unit) {
        while (isActive) {
            val api = store.api
            if (api != null && SystemClock.elapsedRealtime() - lastStatePollAt >= 1250) {
                refreshState()
                lastStatePollAt = SystemClock.elapsedRealtime()
            }
            val s = rich ?: store.liveBrowser?.let { it.toRich() }
            if (s != null && (s.macControl == true || !s.active || s.error != null)) {
                frameBitmap = null
                lastLoadedSeq = -1
            }
            val actingNow = isActing
            if (s?.active == true && s.macControl != true && !actingNow) {
                fetchLatestFrame(forceRefresh = frameBitmap == null)
            }
            val changing = SystemClock.elapsedRealtime() - lastChangeAt < 900
            val userNow = s?.controlMode == "user" && s.macControl != true
            val waitMs = if (userNow) {
                if (changing) 120L else 300L
            } else {
                if (changing) 180L else 550L
            }
            delay(waitMs)
        }
    }

    // Reset transient view state when switching Ego Lite tasks
    LaunchedEffect(rich?.taskId) {
        frameBitmap = null
        typeInput = ""
        lastLoadedSeq = -1
        displayedTask = null
        manualInputBarOpen = false
        zoom = 1f
        pan = Offset.Zero
        tapMarker = null
    }

    LaunchedEffect(rich?.url) {
        val nextUrl = rich?.url
        if (!urlFocused && !nextUrl.isNullOrEmpty()) {
            urlInput = nextUrl
        }
    }

    LaunchedEffect(rich?.focusedInput, rich?.controlMode) {
        val focused = rich?.focusedInput
        val user = rich?.controlMode == "user" && rich?.macControl != true
        if (user && focused != null) {
            typeInput = if (focused.inputType != "password") focused.value.orEmpty() else ""
            manualInputBarOpen = true
        }
    }

    val browser = rich ?: store.liveBrowser?.let { it.toRich() }
    val isUserControl = browser?.controlMode == "user" && browser.macControl != true
    val isBrowserActive = browser?.active == true
    val focusedWebInput = if (isUserControl) browser?.focusedInput else null
    val shouldShowWebInputBar = isUserControl && (focusedWebInput != null || manualInputBarOpen)
    val frameVisible = frameBitmap != null && browser?.taskId != null &&
        displayedTask == browser?.taskId && browser.macControl != true

    fun browserStatusText(): String = when {
        !store.isPaired -> "请先连接主机"
        browser == null -> "正在获取浏览器状态…"
        browser.macControl == true -> "等待主机交还控制权"
        !browser.available -> "主机实时浏览器不可用"
        browser.active -> "正在同步实时浏览器画面…"
        else -> "主机浏览器当前未打开页面"
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Text(
                            browser?.title?.takeIf { it.isNotEmpty() } ?: "实时浏览器视窗",
                            fontSize = 16.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    },
                    navigationIcon = {
                        Box {
                            IconButton(onClick = { menuOpen = true }) {
                                Icon(Icons.Rounded.MoreHoriz, "更多操作", tint = tc.textPrimary)
                            }
                            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                                DropdownMenuItem(
                                    text = { Text("前进一页") },
                                    leadingIcon = { Icon(Icons.Rounded.ArrowForward, null) },
                                    onClick = {
                                        menuOpen = false
                                        scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "forward")) }
                                    }
                                )
                                browser?.tasks.orEmpty().forEach { item ->
                                    DropdownMenuItem(
                                        text = { Text(item.title.ifEmpty { "浏览器任务" }, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                        leadingIcon = { Icon(Icons.Rounded.Public, null) },
                                        onClick = {
                                            menuOpen = false
                                            scope.launch { selectTask(item.id) }
                                        }
                                    )
                                }
                                if (isBrowserActive) {
                                    HorizontalDivider()
                                    DropdownMenuItem(
                                        text = { Text("结束当前 Ego Lite 任务", color = TelosColors.StatusRed) },
                                        leadingIcon = { Icon(Icons.Rounded.PowerSettingsNew, null, tint = TelosColors.StatusRed) },
                                        onClick = {
                                            menuOpen = false
                                            closeCurrentTask()
                                        }
                                    )
                                }
                            }
                        }
                    },
                    actions = { TextButton(onClick = onDismiss) { Text("收起") } }
                )
            }
        ) { pad ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(pad)
                    .padding(horizontal = 12.dp, vertical = 6.dp)
                    .imePadding(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                // Top notices
                when {
                    browser?.macControl == true -> Text(
                        "主机正在操作，请在主机浏览器中交还",
                        fontSize = 12.sp,
                        color = tc.textSecondary
                    )
                    !browser?.error.isNullOrEmpty() -> Text(
                        browser?.error.orEmpty(),
                        fontSize = 12.sp,
                        color = TelosColors.StatusOrange
                    )
                    browser?.needsVerification == true -> Text(
                        "网站需要登录或验证，请接管当前任务",
                        fontSize = 12.sp,
                        color = TelosColors.StatusOrange
                    )
                }

                // Address & Navigation Controls
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    IconButton(
                        onClick = { scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "back")) } }
                    ) {
                        Icon(Icons.Rounded.ArrowBackIosNew, "后退", modifier = Modifier.size(18.dp))
                    }
                    OutlinedTextField(
                        value = urlInput,
                        onValueChange = { urlInput = it },
                        placeholder = { Text("输入网址打开页面…", fontSize = 12.sp) },
                        singleLine = true,
                        textStyle = LocalTextStyle.current.copy(fontSize = 12.sp, fontFamily = FontFamily.Monospace),
                        shape = CircleShape,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { openFromInput() }),
                        modifier = Modifier
                            .weight(1f)
                            .onFocusChanged { urlFocused = it.isFocused }
                    )
                    IconButton(
                        onClick = { scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "reload")) } }
                    ) {
                        Icon(Icons.Rounded.Refresh, "刷新", modifier = Modifier.size(20.dp))
                    }
                }

                // Control Mode Status Strip
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(
                                when {
                                    !isBrowserActive -> tc.textSecondary.copy(alpha = 0.6f)
                                    isUserControl -> TelosColors.StatusOrange
                                    else -> TelosColors.StatusGreen
                                }
                            )
                    )
                    Text(
                        text = when {
                            !isBrowserActive -> "浏览器待命"
                            isUserControl -> "已接管 · 点击网页输入框即自动弹键盘"
                            else -> "只读观察中 · 双指缩放/双击放大查看"
                        },
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (isUserControl) TelosColors.StatusOrange else tc.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    if (isActing) {
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                    } else {
                        browser?.lastAction?.takeIf { it.isNotEmpty() }?.let { actionText ->
                            Text(
                                actionText,
                                fontSize = 11.sp,
                                color = tc.textTertiary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 130.dp)
                            )
                        }
                    }
                }

                // Live Zoomable & Pannable Viewport Canvas
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color.Black.copy(alpha = 0.94f))
                        .border(
                            width = if (isUserControl) 1.8.dp else 0.8.dp,
                            color = if (isUserControl) Color(0xFFFF9500).copy(alpha = 0.85f) else tc.textPrimary.copy(alpha = 0.10f),
                            shape = RoundedCornerShape(14.dp)
                        )
                        .onSizeChanged { viewSize = it },
                    contentAlignment = Alignment.Center
                ) {
                    if (frameVisible && frameBitmap != null) {
                        Image(
                            bitmap = frameBitmap!!.asImageBitmap(),
                            contentDescription = "浏览器实时画面",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .pointerInput(Unit) {
                                    var pendingScroll = 0f

                                    fun dispatchScroll(minThreshold: Float, resetIfNotSent: Boolean) {
                                        val amount = pendingScroll
                                        if (abs(amount) < minThreshold) {
                                            if (resetIfNotSent) pendingScroll = 0f
                                            return
                                        }
                                        val st = rich
                                        val id = displayedTask
                                        val user = st != null && st.controlMode == "user" && st.macControl != true
                                        if (!user || st == null || id == null || id != st.taskId || zoom > 1.02f || isActing) {
                                            if (resetIfNotSent) pendingScroll = 0f
                                            return
                                        }
                                        pendingScroll = 0f
                                        isActing = true
                                        scope.launch {
                                            performActionAndRefresh(
                                                LiveBrowserActionPayload(action = "scroll", deltaY = amount.toDouble())
                                            )
                                        }
                                    }

                                    awaitEachGesture {
                                        val down = awaitFirstDown(requireUnconsumed = false)
                                        pendingScroll = 0f
                                        var dragging = false
                                        var multiTouch = false
                                        var consumedFirstDelta = false
                                        while (true) {
                                            val event = awaitPointerEvent()
                                            val pressed = event.changes.filter { it.pressed }
                                            if (pressed.isEmpty()) {
                                                dispatchScroll(minThreshold = 24f, resetIfNotSent = true)
                                                break
                                            }
                                            val boxW = size.width.toFloat()
                                            val boxH = size.height.toFloat()
                                            val bmp = frameBitmap
                                            val fit = if (bmp != null) {
                                                computeFitRect(bmp.width, bmp.height, size.width, size.height)
                                            } else FitRect(0f, 0f, boxW, boxH)

                                            if (pressed.size >= 2) {
                                                multiTouch = true
                                                pendingScroll = 0f
                                                consumedFirstDelta = true
                                                val prev = zoom
                                                val next = (prev * event.calculateZoom()).coerceIn(1f, 5f)
                                                val factor = next / prev
                                                val centroid = event.calculateCentroid(useCurrent = false)
                                                val cx = centroid.x - boxW / 2f
                                                val cy = centroid.y - boxH / 2f
                                                val panChange = event.calculatePan()
                                                val rawPan = Offset(
                                                    (pan.x + cx) * factor - cx + panChange.x,
                                                    (pan.y + cy) * factor - cy + panChange.y
                                                )
                                                zoom = next
                                                pan = if (next <= 1.001f) Offset.Zero
                                                else clampPan(rawPan, next, boxW, boxH, fit)
                                                event.changes.forEach { change ->
                                                    if (change.position != change.previousPosition) change.consume()
                                                }
                                            } else {
                                                val change = pressed.first()
                                                if (change.position == change.previousPosition) continue
                                                val delta = change.position - change.previousPosition
                                                val total = change.position - down.position
                                                if (!dragging && total.getDistance() > viewConfiguration.touchSlop) {
                                                    dragging = true
                                                }
                                                if (!dragging) continue
                                                val dragDelta = if (!consumedFirstDelta) {
                                                    consumedFirstDelta = true
                                                    total
                                                } else delta

                                                val currentZoom = zoom
                                                if (currentZoom > 1.02f) {
                                                    pendingScroll = 0f
                                                    pan = clampPan(pan + dragDelta, currentZoom, boxW, boxH, fit)
                                                    change.consume()
                                                } else {
                                                    val st = rich
                                                    val user = st != null && st.controlMode == "user" && st.macControl != true
                                                    if (!multiTouch && user && st != null && bmp != null && fit.height > 0f &&
                                                        abs(dragDelta.y) >= abs(dragDelta.x)
                                                    ) {
                                                        val viewportH = (st.viewportHeight.takeIf { it > 0 } ?: 800).toFloat()
                                                        // 与 iOS 一致：手指上滑（内容上移）→ deltaY 为正，页面向下滚动
                                                        val deltaViewport = -(dragDelta.y / fit.height) * viewportH
                                                        if (pendingScroll != 0f && (pendingScroll > 0f) != (deltaViewport > 0f)) {
                                                            pendingScroll = 0f
                                                        }
                                                        pendingScroll += deltaViewport
                                                        dispatchScroll(minThreshold = 120f, resetIfNotSent = false)
                                                    }
                                                    change.consume()
                                                }
                                            }
                                        }
                                    }
                                }
                                .pointerInput(isUserControl) {
                                    detectTapGestures(
                                        // iOS 接管模式下禁用双击放大，单击立即命中网页元素（无双击等待延迟）
                                        onDoubleTap = if (isUserControl) null else { tap ->
                                            if (zoom > 1.15f) {
                                                zoom = 1f
                                                pan = Offset.Zero
                                            } else {
                                                val target = 2.5f
                                                val boxW = size.width.toFloat()
                                                val boxH = size.height.toFloat()
                                                val dx = tap.x - boxW / 2f
                                                val dy = tap.y - boxH / 2f
                                                val bmp = frameBitmap
                                                val fit = if (bmp != null) {
                                                    computeFitRect(bmp.width, bmp.height, size.width, size.height)
                                                } else FitRect(0f, 0f, boxW, boxH)
                                                zoom = target
                                                pan = clampPan(Offset(-dx * (target - 1f), -dy * (target - 1f)), target, boxW, boxH, fit)
                                            }
                                        },
                                        onTap = { tap ->
                                            val bmp = frameBitmap ?: return@detectTapGestures
                                            val boxW = size.width.toFloat()
                                            val boxH = size.height.toFloat()
                                            if (boxW <= 0f || boxH <= 0f) return@detectTapGestures
                                            val fit = computeFitRect(bmp.width, bmp.height, size.width, size.height)
                                            val centerX = boxW / 2f + pan.x
                                            val centerY = boxH / 2f + pan.y
                                            val contentX = (tap.x - centerX) / zoom + boxW / 2f
                                            val contentY = (tap.y - centerY) / zoom + boxH / 2f
                                            if (contentX < fit.left || contentX > fit.left + fit.width ||
                                                contentY < fit.top || contentY > fit.top + fit.height
                                            ) return@detectTapGestures
                                            val xr = ((contentX - fit.left) / fit.width).coerceIn(0f, 1f).toDouble()
                                            val yr = ((contentY - fit.top) / fit.height).coerceIn(0f, 1f).toDouble()
                                            handleCanvasTap(xr, yr)
                                        }
                                    )
                                }
                                .graphicsLayer(
                                    scaleX = zoom,
                                    scaleY = zoom,
                                    translationX = pan.x,
                                    translationY = pan.y
                                )
                        )

                        // Tap feedback ring (user control mode)
                        tapMarker?.let { marker ->
                            val bmp = frameBitmap
                            if (bmp != null && viewSize.width > 0 && viewSize.height > 0) {
                                val anim = remember(marker.id) { Animatable(0f) }
                                LaunchedEffect(marker.id) {
                                    anim.animateTo(1f, tween(durationMillis = 280))
                                }
                                val fit = computeFitRect(bmp.width, bmp.height, viewSize.width, viewSize.height)
                                val baseX = fit.left + marker.xRatio.toFloat() * fit.width
                                val baseY = fit.top + marker.yRatio.toFloat() * fit.height
                                val markerX = viewSize.width / 2f + pan.x + (baseX - viewSize.width / 2f) * zoom
                                val markerY = viewSize.height / 2f + pan.y + (baseY - viewSize.height / 2f) * zoom
                                val t = anim.value
                                Canvas(modifier = Modifier.fillMaxSize()) {
                                    val radius = 13.dp.toPx() * (0.65f + 0.6f * t)
                                    val alpha = (1f - t).coerceIn(0f, 1f)
                                    val center = Offset(markerX, markerY)
                                    drawCircle(
                                        color = Color(0xFFFF9500).copy(alpha = alpha * 0.24f),
                                        radius = radius,
                                        center = center
                                    )
                                    drawCircle(
                                        color = Color(0xFFFF9500).copy(alpha = alpha),
                                        radius = radius,
                                        center = center,
                                        style = Stroke(width = 2.dp.toPx() / zoom.coerceAtLeast(1f))
                                    )
                                }
                            }
                        }
                    } else {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                Icons.Rounded.Public,
                                null,
                                tint = Color.White.copy(alpha = 0.5f),
                                modifier = Modifier.size(38.dp)
                            )
                            Text(
                                browserStatusText(),
                                fontSize = 14.sp,
                                color = Color.White.copy(alpha = 0.78f),
                                textAlign = TextAlign.Center
                            )
                            Text(
                                if (browser?.available == false) "请在「设置 → 浏览器」查看主机支持情况。" else "遇到登录或验证时，请接管当前任务。",
                                fontSize = 12.sp,
                                color = Color.White.copy(alpha = 0.45f),
                                textAlign = TextAlign.Center,
                                modifier = Modifier.padding(horizontal = 24.dp)
                            )
                        }
                    }

                    // Non-intrusive observe mode hint
                    if (observeHintVisible && !isUserControl) {
                        Row(
                            modifier = Modifier
                                .align(Alignment.TopCenter)
                                .padding(top = 10.dp)
                                .telosGlassCapsule(elevation = 5.dp)
                                .padding(horizontal = 12.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(Icons.Rounded.PanTool, null, tint = TelosColors.StatusOrange, modifier = Modifier.size(14.dp))
                            Text(
                                "当前为只读观察模式，请点下方「接管操作」",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                color = tc.textPrimary
                            )
                        }
                    }

                    // Floating zoom controls (bottom-right)
                    if (frameBitmap != null) {
                        Row(
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(10.dp)
                                .telosGlassCapsule(elevation = 4.dp)
                                .padding(horizontal = 4.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            IconButton(
                                onClick = { stepZoom(-0.5f) },
                                enabled = zoom > 1.02f,
                                modifier = Modifier.size(32.dp)
                            ) {
                                Icon(
                                    Icons.Rounded.Remove,
                                    "缩小画面",
                                    tint = if (zoom <= 1.02f) tc.textSecondary else tc.textPrimary,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                            Text(
                                "${(zoom * 100).roundToInt()}%",
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                color = tc.textPrimary,
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .clickable { setZoom(1f) }
                                    .padding(horizontal = 8.dp, vertical = 6.dp)
                            )
                            IconButton(
                                onClick = { stepZoom(0.5f) },
                                enabled = zoom < 4.95f,
                                modifier = Modifier.size(32.dp)
                            ) {
                                Icon(
                                    Icons.Rounded.Add,
                                    "放大画面",
                                    tint = if (zoom >= 4.95f) tc.textSecondary else tc.textPrimary,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                    }
                }

                // Remote takeover + page input controls
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Button(
                            onClick = {
                                focusManager.clearFocus()
                                if (isUserControl) {
                                    manualInputBarOpen = false
                                    scope.launch {
                                        performActionAndRefresh(LiveBrowserActionPayload(action = "handback"))
                                        if (rich?.controlMode == "agent") {
                                            store.showToast("info", "已交还给助手，正在自动继续处理…")
                                            delay(320)
                                            onDismiss()
                                        }
                                    }
                                } else {
                                    scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "takeover")) }
                                }
                            },
                            enabled = browser?.macControl != true && !isActing,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = if (isUserControl) TelosColors.StatusOrange else tc.accent
                            ),
                            shape = CircleShape,
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)
                        ) {
                            Text(
                                if (isUserControl) "交还给助手" else "接管操作",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        }

                        Spacer(Modifier.weight(1f))

                        IconButton(onClick = {
                            scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "scroll", deltaY = -380.0)) }
                        }) {
                            Icon(Icons.Rounded.ArrowUpward, "向上滚动网页", modifier = Modifier.size(20.dp))
                        }
                        IconButton(onClick = {
                            scope.launch { performActionAndRefresh(LiveBrowserActionPayload(action = "scroll", deltaY = 380.0)) }
                        }) {
                            Icon(Icons.Rounded.ArrowDownward, "向下滚动网页", modifier = Modifier.size(20.dp))
                        }
                        if (isUserControl) {
                            IconButton(onClick = {
                                if (manualInputBarOpen) {
                                    manualInputBarOpen = false
                                    focusManager.clearFocus()
                                } else {
                                    manualInputBarOpen = true
                                }
                            }) {
                                Icon(
                                    if (manualInputBarOpen) Icons.Rounded.KeyboardArrowDown else Icons.Rounded.Keyboard,
                                    "切换键盘输入条",
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }

                    if (shouldShowWebInputBar) {
                        SmartWebInputBar(
                            focusedInput = focusedWebInput,
                            typeInput = typeInput,
                            onTypeInputChange = { typeInput = it },
                            onFill = { submitWebInput(pressEnter = false) },
                            onEnter = { submitWebInput(pressEnter = true) }
                        )
                    }
                }
            }
        }
    }
}

private fun inputFieldHint(focused: BrowserFocusedInputInfo?): String {
    focused?.label?.takeIf { it.isNotEmpty() }?.let { return it }
    focused?.placeholder?.takeIf { it.isNotEmpty() }?.let { return it }
    return when (focused?.inputType) {
        "password" -> "密码输入框"
        "otp" -> "二次验证码输入框"
        "email" -> "邮箱输入框"
        else -> "网页焦点输入框"
    }
}

@Composable
private fun SmartWebInputBar(
    focusedInput: BrowserFocusedInputInfo?,
    typeInput: String,
    onTypeInputChange: (String) -> Unit,
    onFill: () -> Unit,
    onEnter: () -> Unit
) {
    val tc = LocalTelosColors.current
    val focusRequester = remember { FocusRequester() }
    val kind = focusedInput?.inputType ?: "text"
    val hint = inputFieldHint(focusedInput)

    LaunchedEffect(Unit) {
        delay(50)
        runCatching { focusRequester.requestFocus() }
    }

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Icon(
                if (kind == "password") Icons.Rounded.Lock else Icons.Rounded.Edit,
                null,
                tint = TelosColors.StatusOrange,
                modifier = Modifier.size(13.dp)
            )
            Text(
                "正在输入：$hint",
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                color = tc.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = typeInput,
                onValueChange = onTypeInputChange,
                placeholder = { Text(hint, fontSize = 13.sp) },
                singleLine = true,
                textStyle = LocalTextStyle.current.copy(fontSize = 13.sp),
                visualTransformation = if (kind == "password") PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(
                    keyboardType = when (kind) {
                        "password" -> KeyboardType.Password
                        "otp" -> KeyboardType.Number
                        "email" -> KeyboardType.Email
                        "tel" -> KeyboardType.Phone
                        "url" -> KeyboardType.Uri
                        "number" -> KeyboardType.Number
                        else -> KeyboardType.Text
                    },
                    imeAction = ImeAction.Go
                ),
                keyboardActions = KeyboardActions(onGo = { onEnter() }),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f).focusRequester(focusRequester)
            )
            OutlinedButton(
                onClick = onFill,
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                shape = RoundedCornerShape(12.dp)
            ) { Text("填入", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
            Button(
                onClick = onEnter,
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                shape = RoundedCornerShape(12.dp)
            ) { Text("回车", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
        }
    }
}