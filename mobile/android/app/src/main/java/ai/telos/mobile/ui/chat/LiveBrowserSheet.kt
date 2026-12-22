package ai.telos.mobile.ui.chat

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.telos.mobile.core.LiveBrowserActionPayload
import ai.telos.mobile.core.LiveBrowserState
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LiveBrowserModal(
    store: TelosStore,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()

    var frameBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var urlInput by remember { mutableStateOf(store.liveBrowser?.url.orEmpty()) }
    var typeInput by remember { mutableStateOf("") }
    var zoomScale by remember { mutableFloatStateOf(1f) }
    var imgSize by remember { mutableStateOf(IntSize.Zero) }

    val isUserControl = store.liveBrowser?.controlMode == "user"

    LaunchedEffect(store.liveBrowser?.url) {
        store.liveBrowser?.url?.takeIf { it.isNotEmpty() }?.let { urlInput = it }
    }

    // 650ms frame polling loop aligned with iOS LiveBrowserSheet.swift
    LaunchedEffect(Unit) {
        while (isActive) {
            val api = store.api
            if (api != null) {
                runCatching { api.request<LiveBrowserState>("/api/live/browser", timeoutSec = 5) }.getOrNull()?.let {
                    store.liveBrowser = it
                }
                if (store.liveBrowser?.active == true) {
                    val bytes = runCatching { api.fetchAuthorizedBytes("/api/live/browser/frame?refresh=1", timeoutSec = 6) }.getOrNull()
                    if (bytes != null && bytes.isNotEmpty()) {
                        val bmp = withContext(Dispatchers.IO) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
                        if (bmp != null) frameBitmap = bmp
                    }
                }
            }
            delay(650)
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Text(
                            store.liveBrowser?.title?.takeIf { it.isNotEmpty() } ?: "实时浏览器视窗",
                            fontSize = 16.sp,
                            maxLines = 1
                        )
                    },
                    actions = { TextButton(onClick = onDismiss) { Text("完成") } }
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
                // Navigation bar
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    IconButton(onClick = { scope.launch { store.performBrowserAction(LiveBrowserActionPayload(action = "back")) } }) {
                        Icon(Icons.Rounded.ArrowBackIosNew, "后退", modifier = Modifier.size(18.dp))
                    }
                    IconButton(onClick = { scope.launch { store.performBrowserAction(LiveBrowserActionPayload(action = "reload")) } }) {
                        Icon(Icons.Rounded.Refresh, "刷新", modifier = Modifier.size(20.dp))
                    }
                    OutlinedTextField(
                        value = urlInput,
                        onValueChange = { urlInput = it },
                        placeholder = { Text("输入网址打开页面…", fontSize = 12.sp) },
                        singleLine = true,
                        textStyle = LocalTextStyle.current.copy(fontSize = 12.sp, fontFamily = FontFamily.Monospace),
                        shape = CircleShape,
                        modifier = Modifier.weight(1f)
                    )
                    Button(
                        onClick = {
                            val t = urlInput.trim()
                            if (t.isNotEmpty()) scope.launch { store.performBrowserAction(LiveBrowserActionPayload(action = "open", url = t)) }
                        },
                        shape = CircleShape,
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)
                    ) { Text("前往", fontSize = 13.sp) }
                }

                // Live Viewport Canvas
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color.Black.copy(alpha = 0.92f)),
                    contentAlignment = Alignment.Center
                ) {
                    if (frameBitmap != null) {
                        Image(
                            bitmap = frameBitmap!!.asImageBitmap(),
                            contentDescription = "浏览器实时画面",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .onSizeChanged { imgSize = it }
                                .graphicsLayer(scaleX = zoomScale, scaleY = zoomScale)
                                .pointerInput(isUserControl, imgSize) {
                                    detectTapGestures { offset ->
                                        val w = maxOf(1, imgSize.width).toDouble()
                                        val h = maxOf(1, imgSize.height).toDouble()
                                        val xr = (offset.x / w).coerceIn(0.0, 1.0)
                                        val yr = (offset.y / h).coerceIn(0.0, 1.0)
                                        scope.launch {
                                            if (!isUserControl) store.performBrowserAction(LiveBrowserActionPayload(action = "takeover"))
                                            store.performBrowserAction(LiveBrowserActionPayload(action = "click", xRatio = xr, yRatio = yr))
                                        }
                                    }
                                }
                                .pointerInput(Unit) {
                                    detectTransformGestures { _, _, zoom, _ ->
                                        zoomScale = (zoomScale * zoom).coerceIn(1f, 3f)
                                    }
                                }
                        )
                    } else {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Rounded.Public, null, tint = Color.White.copy(alpha = 0.5f), modifier = Modifier.size(38.dp))
                            Text(
                                if (store.liveBrowser?.active == true) "正在同步实时浏览器画面…" else "电脑端受控浏览器当前未打开页面",
                                fontSize = 14.sp,
                                color = Color.White.copy(alpha = 0.8f)
                            )
                            Text(
                                "在上方输入网址或让助手打开网页即可实时查看与触控接管",
                                fontSize = 12.sp,
                                color = Color.White.copy(alpha = 0.45f),
                                textAlign = TextAlign.Center,
                                modifier = Modifier.padding(horizontal = 24.dp)
                            )
                        }
                    }
                }

                // Controls
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            scope.launch {
                                store.performBrowserAction(LiveBrowserActionPayload(action = if (isUserControl) "handback" else "takeover"))
                            }
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (isUserControl) TelosColors.StatusOrange else tc.accent
                        ),
                        shape = CircleShape
                    ) {
                        Text(if (isUserControl) "交还给助手" else "接管触控操作", fontSize = 13.sp)
                    }
                    Spacer(Modifier.weight(1f))
                    IconButton(onClick = { scope.launch { store.performBrowserAction(LiveBrowserActionPayload(action = "scroll", deltaY = -360.0)) } }) {
                        Icon(Icons.Rounded.ArrowUpward, "上滚")
                    }
                    IconButton(onClick = { scope.launch { store.performBrowserAction(LiveBrowserActionPayload(action = "scroll", deltaY = 360.0)) } }) {
                        Icon(Icons.Rounded.ArrowDownward, "下滚")
                    }
                    IconButton(onClick = {
                        scope.launch {
                            store.performBrowserAction(LiveBrowserActionPayload(action = "close"))
                            frameBitmap = null
                        }
                    }) {
                        Icon(Icons.Rounded.Close, "关闭页面", tint = TelosColors.StatusRed)
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = typeInput,
                        onValueChange = { typeInput = it },
                        placeholder = { Text("向网页焦点输入框发送文字…", fontSize = 12.sp) },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    FilledTonalButton(
                        onClick = {
                            val txt = typeInput
                            if (txt.isNotEmpty()) {
                                typeInput = ""
                                scope.launch {
                                    store.performBrowserAction(LiveBrowserActionPayload(action = "type", text = txt, submit = true))
                                }
                            }
                        }
                    ) { Text("输入并回车", fontSize = 12.sp) }
                }
            }
        }
    }
}
