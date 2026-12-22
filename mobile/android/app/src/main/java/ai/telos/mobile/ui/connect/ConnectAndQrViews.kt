package ai.telos.mobile.ui.connect

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import ai.telos.mobile.core.PairCodeResult
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import com.google.zxing.*
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

@Composable
fun PasscodeUnlockDialog(store: TelosStore) {
    val scope = rememberCoroutineScope()
    var passcode by remember { mutableStateOf("") }
    var errorText by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var showScanner by remember { mutableStateOf(false) }

    Dialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false)
    ) {
        Surface(shape = RoundedCornerShape(24.dp), tonalElevation = 8.dp) {
            Column(
                modifier = Modifier.padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Rounded.Lock, null, tint = TelosColors.AccentBlue)
                    Text("需要验证访问口令", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                }
                Text(
                    store.authLockMessage ?: "请输入电脑端设置的访问口令，或重新扫描电脑端配对二维码获取设备凭证。",
                    fontSize = 13.sp,
                    color = LocalTelosColors.current.textSecondary
                )
                if (store.activeOrigin.isNotEmpty()) {
                    Text(store.activeOrigin, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = LocalTelosColors.current.textTertiary)
                }
                OutlinedTextField(
                    value = passcode,
                    onValueChange = { passcode = it },
                    label = { Text("电脑端访问口令") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                errorText?.let { Text(it, fontSize = 12.sp, color = TelosColors.StatusRed) }

                Button(
                    onClick = {
                        busy = true
                        scope.launch {
                            errorText = store.unlockWithPasscode(passcode)
                            busy = false
                        }
                    },
                    enabled = !busy && passcode.trim().isNotEmpty(),
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(if (busy) "验证中…" else "解锁并连接")
                }

                OutlinedButton(
                    onClick = { showScanner = true },
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(Icons.Rounded.QrCodeScanner, null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("重新扫描配对二维码")
                }

                TextButton(
                    onClick = { store.disconnectHost() },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("切回仅手机本机运行", color = TelosColors.StatusRed)
                }
            }
        }
    }

    if (showScanner) {
        QrScannerDialog(
            onScan = { scanned ->
                showScanner = false
                scope.launch { errorText = store.connectWithScanOrInput(scanned) }
            },
            onDismiss = { showScanner = false }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QrScannerDialog(
    onScan: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var hasCameraPerm by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    var cameraError by remember { mutableStateOf<String?>(null) }
    var emitted by remember { mutableStateOf(false) }

    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCameraPerm = granted
        if (!granted) cameraError = "请在系统设置中允许 Telos 使用相机以扫描配对二维码。"
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPerm) permLauncher.launch(Manifest.permission.CAMERA)
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("扫码配对", color = Color.White) },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text("关闭", color = Color.White) } },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Black.copy(alpha = 0.72f))
                )
            },
            containerColor = Color.Black
        ) { pad ->
            Box(
                modifier = Modifier.fillMaxSize().padding(pad).background(Color.Black),
                contentAlignment = Alignment.Center
            ) {
                if (hasCameraPerm && cameraError == null) {
                    val executor = remember { Executors.newSingleThreadExecutor() }
                    DisposableEffect(Unit) { onDispose { executor.shutdown() } }

                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            val previewView = PreviewView(ctx)
                            val future = ProcessCameraProvider.getInstance(ctx)
                            future.addListener({
                                runCatching {
                                    val provider = future.get()
                                    val preview = Preview.Builder().build().also {
                                        it.setSurfaceProvider(previewView.surfaceProvider)
                                    }
                                    val reader = MultiFormatReader().apply {
                                        setHints(mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE)))
                                    }
                                    val analyzer = ImageAnalysis.Builder()
                                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                        .build()
                                    analyzer.setAnalyzer(executor) { imageProxy ->
                                        try {
                                            if (emitted) return@setAnalyzer
                                            val plane = imageProxy.planes[0]
                                            val buf = plane.buffer
                                            val data = ByteArray(buf.remaining())
                                            buf.get(data)
                                            val source = PlanarYUVLuminanceSource(
                                                data,
                                                imageProxy.width,
                                                imageProxy.height,
                                                0,
                                                0,
                                                imageProxy.width,
                                                imageProxy.height,
                                                false
                                            )
                                            val binary = BinaryBitmap(HybridBinarizer(source))
                                            val result = runCatching { reader.decodeWithState(binary) }.getOrNull()
                                            val txt = result?.text?.trim().orEmpty()
                                            if (txt.isNotEmpty() && !emitted) {
                                                emitted = true
                                                previewView.post { onScan(txt) }
                                            }
                                        } finally {
                                            imageProxy.close()
                                        }
                                    }
                                    provider.unbindAll()
                                    provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analyzer)
                                }.onFailure {
                                    cameraError = "当前设备无法打开后置摄像头，可在上一页手动输入电脑端地址。"
                                }
                            }, ContextCompat.getMainExecutor(ctx))
                            previewView
                        }
                    )

                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(20.dp)) {
                        Box(
                            modifier = Modifier
                                .size(248.dp)
                                .border(2.5.dp, Color.White.copy(alpha = 0.85f), RoundedCornerShape(24.dp))
                        )
                        Text(
                            "对准电脑端 Telos「设置 → 移动端连接」的二维码",
                            fontSize = 13.sp,
                            color = Color.White,
                            modifier = Modifier
                                .telosGlassCapsule(tint = Color.Black.copy(alpha = 0.45f))
                                .padding(horizontal = 16.dp, vertical = 9.dp)
                        )
                    }
                } else {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.padding(28.dp)) {
                        Icon(Icons.Rounded.NoPhotography, null, tint = Color.White.copy(alpha = 0.8f), modifier = Modifier.size(44.dp))
                        Text(cameraError ?: "正在请求相机权限…", color = Color.White, textAlign = TextAlign.Center)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GeneratePairQrDialog(
    store: TelosStore,
    onDismiss: () -> Unit
) {
    val clipboard = LocalClipboardManager.current
    var pairInfo by remember { mutableStateOf<PairCodeResult?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        val api = store.api
        if (api == null) {
            errorText = "请先在「设置 → 主机与连接」绑定主电脑后再生成多端配对码。"
            return@LaunchedEffect
        }
        runCatching { api.request<PairCodeResult>("/api/auth/pair-code", method = "POST") }
            .onSuccess { pairInfo = it }
            .onFailure { errorText = it.localizedMessage ?: "生成失败" }
    }

    Dialog(onDismissRequest = onDismiss) {
        Surface(shape = RoundedCornerShape(24.dp), tonalElevation = 6.dp) {
            Column(
                modifier = Modifier.padding(22.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text("设备配对码", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                when {
                    pairInfo != null -> {
                        val qrBmp = remember(pairInfo!!.universalPairUrl) { generateQrBitmap(pairInfo!!.universalPairUrl, 520) }
                        if (qrBmp != null) {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(20.dp))
                                    .background(Color.White)
                                    .padding(14.dp)
                            ) {
                                Image(qrBmp.asImageBitmap(), contentDescription = "配对二维码", modifier = Modifier.size(210.dp))
                            }
                        }
                        Text("全通道一码通用（5 分钟内单次有效）", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        Text("按 局域网 → Tailscale → 公网隧道 → 远程中继 自动优选", fontSize = 12.sp, color = LocalTelosColors.current.textSecondary, textAlign = TextAlign.Center)
                        OutlinedButton(
                            onClick = {
                                clipboard.setText(AnnotatedString(pairInfo!!.universalPairUrl))
                                store.showToast("info", "已复制配对链接")
                            },
                            shape = CircleShape
                        ) {
                            Icon(Icons.Rounded.ContentCopy, null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("复制配对链接")
                        }
                    }
                    errorText != null -> Text(errorText!!, fontSize = 13.sp, color = TelosColors.StatusRed, textAlign = TextAlign.Center)
                    else -> CircularProgressIndicator()
                }
                TextButton(onClick = onDismiss) { Text("完成") }
            }
        }
    }
}

private fun generateQrBitmap(text: String, size: Int): Bitmap? = runCatching {
    val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
    val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.RGB_565)
    for (x in 0 until size) {
        for (y in 0 until size) {
            bmp.setPixel(x, y, if (matrix.get(x, y)) android.graphics.Color.BLACK else android.graphics.Color.WHITE)
        }
    }
    bmp
}.getOrNull()
