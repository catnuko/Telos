package ai.telos.mobile.ui.chat

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.drawable.Animatable
import android.graphics.drawable.Drawable
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BrokenImage
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.TelosApiClient
import ai.telos.mobile.core.TelosUrlPolicy
import ai.telos.mobile.core.TelosVault
import ai.telos.mobile.ui.theme.LocalTelosColors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/** 聊天图片缩略图解码上限：150dp 卡片足够清晰，同时控制列表内大图内存 */
internal const val CHAT_IMAGE_THUMB_MAX_SIDE_PX = 512

/** 全屏预览解码上限：支持最高约 8 倍缩放查看，同时限制单张位图内存 */
internal const val CHAT_IMAGE_PREVIEW_MAX_SIDE_PX = 2048

/** 单张附件（相册/文件/相机）字节上限，与 iOS 文件导入限制保持一致 */
internal const val CHAT_ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024

/**
 * 聊天图片鉴权加载策略：只有目标图片 URL 与当前服务端 origin 同主机时才附带会话 Cookie，
 * 跨主机地址（如第三方 CDN / 图床）一律匿名拉取，避免凭据泄漏。
 */
object ChatImageAuthPolicy {
    fun originHost(api: TelosApiClient): String? =
        TelosUrlPolicy.parse(api.origin)?.host?.lowercase()?.takeIf { it.isNotEmpty() }

    /** 必须协议、主机、端口完全一致才附带会话 Cookie（同源） */
    fun isSameOrigin(target: HttpUrl, origin: String): Boolean {
        val parsed = TelosUrlPolicy.parse(origin) ?: return false
        val originScheme = parsed.scheme?.lowercase() ?: return false
        val originHost = parsed.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        val originPort = if (parsed.port > 0) parsed.port else if (originScheme == "https") 443 else 80
        return target.scheme.equals(originScheme, ignoreCase = true) &&
            target.host.equals(originHost, ignoreCase = true) &&
            target.port == originPort
    }
}

/**
 * 拉取聊天附件原始字节：
 * - file:// 本地文件直接读取；
 * - 相对路径走 [TelosApiClient.requestRaw]（同源鉴权）；
 * - 绝对 http(s) URL 走同主机鉴权策略，手动跟随重定向并逐跳重新判断主机。
 */
suspend fun fetchChatAttachmentBytes(
    api: TelosApiClient?,
    vault: TelosVault,
    rawUrl: String
): ByteArray? = withContext(Dispatchers.IO) {
    val url = rawUrl.trim()
    if (url.isEmpty()) return@withContext null

    // 本地文件：兼容 file:///path 与 File.toURI() 生成的 file:/path（离线独立模式附件）
    if (url.startsWith("file:", ignoreCase = true)) {
        return@withContext runCatching {
            val path = URI(url).path ?: return@runCatching null
            File(path).takeIf { it.exists() && it.isFile }?.readBytes()
        }.getOrNull()
    }

    val client = api ?: return@withContext null

    if (url.startsWith("http://", ignoreCase = true) || url.startsWith("https://", ignoreCase = true)) {
        return@withContext runCatching { fetchAbsoluteSameHostAuth(client, vault, url) }.getOrNull()
    }

    val rel = if (url.startsWith("/")) url else "/$url"
    runCatching { client.requestRaw(rel, "GET", null, 15L) }.getOrNull()
}

private fun fetchAbsoluteSameHostAuth(
    api: TelosApiClient,
    vault: TelosVault,
    rawUrl: String
): ByteArray? {
    val origin = api.origin
    val grant = vault.loadSessionGrant()
    val http = TelosApiClient.sharedHttpClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    var current: HttpUrl? = rawUrl.toHttpUrlOrNull()
    var hops = 0
    while (hops < 5) {
        hops++
        val target: HttpUrl = current ?: break
        val sameOrigin = ChatImageAuthPolicy.isSameOrigin(target, origin)
        // 跨主机仅允许 https，避免凭据/内容走明文并被重定向降级
        if (!sameOrigin && !target.scheme.equals("https", ignoreCase = true)) return null
        val builder = Request.Builder()
            .url(target)
            .header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT)
            .get()
        if (sameOrigin && !grant.isNullOrEmpty()) {
            val enc = URLEncoder.encode(grant, "UTF-8")
            builder.header("Cookie", "telos_session=$enc")
        }

        var next: HttpUrl? = null
        var result: ByteArray? = null
        var finished = false
        http.newCall(builder.build()).execute().use { resp ->
            if (resp.isRedirect) {
                val loc = resp.header("Location")
                next = if (loc.isNullOrBlank()) null else target.resolve(loc)
            } else if (resp.isSuccessful) {
                val body = resp.body
                val contentLength = body?.contentLength() ?: -1L
                val limit = 24L * 1024 * 1024
                if (body != null && (contentLength > limit || body.source().request(limit + 1))) {
                    throw IOException("图片过大")
                }
                result = body?.bytes() ?: ByteArray(0)
                finished = true
            } else {
                throw IOException("HTTP ${resp.code}")
            }
        }
        if (finished) return result
        current = next
    }
    return null
}

// MARK: - Image metadata, EXIF & memory-bounded decoding

/**
 * 图片展示元数据（不持有像素内存）：
 * width/height 为按 EXIF 方向校正后的显示尺寸，animated 表示 GIF / 动态 WebP。
 */
data class ChatImageMeta(
    val width: Int,
    val height: Int,
    val mimeType: String,
    val animated: Boolean
)

/** 仅解析图片尺寸、真实 MIME 与动图标记，不做像素解码 */
fun parseChatImageMeta(bytes: ByteArray): ChatImageMeta? {
    if (bytes.isEmpty()) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    val sniffed = bounds.outMimeType?.takeIf { it.startsWith("image/") } ?: sniffImageMime(bytes)
    val mime = normalizeImageMime(sniffed, "")
    val animated = when (mime) {
        "image/gif" -> isAnimatedGif(bytes)
        "image/webp" -> isAnimatedWebp(bytes)
        else -> false
    }
    val orientation = if (mime == "image/jpeg") readExifOrientation(bytes) else ExifInterface.ORIENTATION_NORMAL
    val swapDimensions = orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
        orientation == ExifInterface.ORIENTATION_ROTATE_270 ||
        orientation == ExifInterface.ORIENTATION_TRANSPOSE ||
        orientation == ExifInterface.ORIENTATION_TRANSVERSE
    val displayWidth = if (swapDimensions) bounds.outHeight else bounds.outWidth
    val displayHeight = if (swapDimensions) bounds.outWidth else bounds.outHeight
    return ChatImageMeta(
        width = displayWidth,
        height = displayHeight,
        mimeType = mime,
        animated = animated
    )
}

private fun sniffImageMime(bytes: ByteArray): String? {
    if (bytes.size >= 6) {
        val header6 = String(bytes, 0, 6, Charsets.ISO_8859_1)
        if (header6 == "GIF87a" || header6 == "GIF89a") return "image/gif"
    }
    if (bytes.size >= 8 &&
        bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() &&
        bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte() &&
        bytes[4] == 0x0D.toByte() && bytes[5] == 0x0A.toByte() &&
        bytes[6] == 0x1A.toByte() && bytes[7] == 0x0A.toByte()
    ) return "image/png"
    if (bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte()) {
        return "image/jpeg"
    }
    if (bytes.size >= 12 &&
        String(bytes, 0, 4, Charsets.ISO_8859_1) == "RIFF" &&
        String(bytes, 8, 4, Charsets.ISO_8859_1) == "WEBP"
    ) return "image/webp"
    return null
}

/** 逐块扫描 GIF 结构，判断是否存在多帧（单帧 GIF 走静态解码） */
private fun isAnimatedGif(bytes: ByteArray): Boolean {
    if (bytes.size < 13) return false
    val header = String(bytes, 0, 6, Charsets.ISO_8859_1)
    if (header != "GIF87a" && header != "GIF89a") return false
    val packed = bytes[10].toInt() and 0xFF
    var pos = 13
    if (packed and 0x80 != 0) {
        pos += 3 * (1 shl ((packed and 0x07) + 1))
    }
    var frameCount = 0
    while (pos < bytes.size) {
        when (bytes[pos].toInt() and 0xFF) {
            0x3B -> return false
            0x21 -> {
                pos += 2
                if (pos > bytes.size) return false
                pos = skipGifSubBlocks(bytes, pos)
            }
            0x2C -> {
                frameCount++
                if (frameCount >= 2) return true
                if (pos + 10 > bytes.size) return false
                val imagePacked = bytes[pos + 9].toInt() and 0xFF
                pos += 10
                if (imagePacked and 0x80 != 0) {
                    pos += 3 * (1 shl ((imagePacked and 0x07) + 1))
                }
                if (pos >= bytes.size) return false
                pos += 1 // LZW minimum code size
                pos = skipGifSubBlocks(bytes, pos)
            }
            else -> return false
        }
    }
    return false
}

private fun skipGifSubBlocks(bytes: ByteArray, start: Int): Int {
    var pos = start
    while (pos < bytes.size) {
        val len = bytes[pos].toInt() and 0xFF
        pos += 1
        if (len == 0) return pos
        pos += len
    }
    return pos
}

/** 通过 RIFF 块判断 WebP 是否包含动画（VP8X 动画位或 ANIM 块） */
private fun isAnimatedWebp(bytes: ByteArray): Boolean {
    if (bytes.size < 16) return false
    if (String(bytes, 0, 4, Charsets.ISO_8859_1) != "RIFF" ||
        String(bytes, 8, 4, Charsets.ISO_8859_1) != "WEBP"
    ) return false
    var pos = 12
    while (pos + 8 <= bytes.size) {
        val fourcc = String(bytes, pos, 4, Charsets.ISO_8859_1)
        val chunkSize = (bytes[pos + 4].toLong() and 0xFF) or
            ((bytes[pos + 5].toLong() and 0xFF) shl 8) or
            ((bytes[pos + 6].toLong() and 0xFF) shl 16) or
            ((bytes[pos + 7].toLong() and 0xFF) shl 24)
        val dataStart = pos + 8
        if (fourcc == "VP8X" && dataStart < bytes.size) {
            if ((bytes[dataStart].toInt() and 0x02) != 0) return true
        }
        if (fourcc == "ANIM") return true
        val next = dataStart.toLong() + chunkSize + (chunkSize and 1L)
        if (next <= pos || next > bytes.size.toLong()) break
        pos = next.toInt()
    }
    return false
}

private fun readExifOrientation(bytes: ByteArray): Int = runCatching {
    val exif = ExifInterface(ByteArrayInputStream(bytes))
    exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
}.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

private fun applyExifOrientation(source: Bitmap, orientation: Int): Bitmap {
    val matrix = Matrix()
    when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
        ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
        ExifInterface.ORIENTATION_TRANSPOSE -> {
            matrix.setRotate(90f)
            matrix.postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
        ExifInterface.ORIENTATION_TRANSVERSE -> {
            matrix.setRotate(-90f)
            matrix.postScale(-1f, 1f)
        }
        ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(-90f)
        else -> return source
    }
    return runCatching {
        val rotated = Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
        if (rotated !== source) runCatching { source.recycle() }
        rotated
    }.getOrDefault(source)
}

/**
 * 采样解码，避免大图 OOM：输出最长边不超过 [maxSidePx]。
 * API 28+ 使用 ImageDecoder（自动处理 EXIF 方向与精确目标尺寸），低版本使用 BitmapFactory + EXIF 旋转降级。
 */
fun decodeChatImage(bytes: ByteArray, maxSidePx: Int = CHAT_IMAGE_PREVIEW_MAX_SIDE_PX): Bitmap? {
    if (bytes.isEmpty() || maxSidePx <= 0) return null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val decoded = runCatching { decodeWithImageDecoder(bytes, maxSidePx) }.getOrNull()
        if (decoded != null) return decoded
    }
    return runCatching { decodeWithBitmapFactory(bytes, maxSidePx) }.getOrNull()
}

@RequiresApi(Build.VERSION_CODES.P)
private fun decodeWithImageDecoder(bytes: ByteArray, maxSidePx: Int): Bitmap {
    val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
    return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val w = info.size.width
        val h = info.size.height
        val maxDim = maxOf(w, h)
        if (maxDim > maxSidePx && w > 0 && h > 0) {
            val scale = maxSidePx.toFloat() / maxDim.toFloat()
            val targetW = (w * scale).roundToInt().coerceAtLeast(1)
            val targetH = (h * scale).roundToInt().coerceAtLeast(1)
            decoder.setTargetSize(targetW, targetH)
        }
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
}

private fun decodeWithBitmapFactory(bytes: ByteArray, maxSidePx: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
    val opts = BitmapFactory.Options()
    if (maxDim > 0) {
        var sample = 1
        while (maxDim / sample > maxSidePx) sample *= 2
        opts.inSampleSize = sample
    }
    val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
    return applyExifOrientation(raw, readExifOrientation(bytes))
}

// MARK: - Animated image (GIF / animated WebP) rendering

private sealed interface ChatImageLoad<out T> {
    data object Loading : ChatImageLoad<Nothing>
    data class Success<T>(val value: T) : ChatImageLoad<T>
    data object Failure : ChatImageLoad<Nothing>
}

@RequiresApi(Build.VERSION_CODES.P)
private fun decodeAnimatedDrawable(bytes: ByteArray): Drawable {
    val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
    return ImageDecoder.decodeDrawable(source)
}

/**
 * 统一图片内容渲染：
 * - 动态 GIF / WebP 在 API 28+ 使用 ImageDecoder + AnimatedImageDrawable 真动画播放；
 * - API 26-27 无 AnimatedImageDrawable，降级为静态首帧；
 * - 静态图按 maxStaticSidePx 采样解码并应用 EXIF 方向，避免大图 OOM。
 */
@Composable
fun ChatImageFrame(
    bytes: ByteArray,
    meta: ChatImageMeta,
    maxStaticSidePx: Int,
    contentScale: ContentScale,
    contentDescription: String?,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val useAnimated = meta.animated && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
    if (useAnimated) {
        val state by produceState<ChatImageLoad<Drawable>>(
            initialValue = ChatImageLoad.Loading,
            key1 = bytes
        ) {
            value = withContext(Dispatchers.IO) {
                val drawable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    runCatching { decodeAnimatedDrawable(bytes) }.getOrNull()
                } else null
                if (drawable != null) ChatImageLoad.Success(drawable) else ChatImageLoad.Failure
            }
        }
        when (val loaded = state) {
            ChatImageLoad.Loading -> ChatImageFramePlaceholder(modifier, loading = true, contentDescription = contentDescription)
            ChatImageLoad.Failure -> ChatImageFramePlaceholder(modifier, loading = false, contentDescription = contentDescription)
            is ChatImageLoad.Success -> AnimatedDrawableCanvas(
                drawable = loaded.value as Drawable,
                fallbackWidth = meta.width,
                fallbackHeight = meta.height,
                contentScale = contentScale,
                contentDescription = contentDescription,
                modifier = modifier
            )
        }
    } else {
        val state by produceState<ChatImageLoad<Bitmap>>(
            initialValue = ChatImageLoad.Loading,
            key1 = bytes,
            key2 = maxStaticSidePx
        ) {
            value = withContext(Dispatchers.IO) {
                val bmp = runCatching { decodeChatImage(bytes, maxStaticSidePx) }.getOrNull()
                if (bmp != null) ChatImageLoad.Success(bmp) else ChatImageLoad.Failure
            }
        }
        when (val loaded = state) {
            ChatImageLoad.Loading -> ChatImageFramePlaceholder(modifier, loading = true, contentDescription = contentDescription)
            ChatImageLoad.Failure -> ChatImageFramePlaceholder(modifier, loading = false, contentDescription = contentDescription)
            is ChatImageLoad.Success -> Image(
                bitmap = (loaded.value as Bitmap).asImageBitmap(),
                contentDescription = contentDescription,
                contentScale = contentScale,
                modifier = modifier
            )
        }
    }
}

@Composable
private fun ChatImageFramePlaceholder(
    modifier: Modifier,
    loading: Boolean,
    contentDescription: String?
) {
    val tc = LocalTelosColors.current
    Box(modifier = modifier, contentAlignment = Alignment.Center) {
        if (loading) {
            CircularProgressIndicator(
                strokeWidth = 2.dp,
                modifier = Modifier.size(22.dp),
                color = tc.accent
            )
        } else {
            Icon(
                imageVector = Icons.Rounded.BrokenImage,
                contentDescription = contentDescription,
                tint = tc.textSecondary,
                modifier = Modifier.size(28.dp)
            )
        }
    }
}

/**
 * 把 AnimatedImageDrawable 帧直接画到 Compose Canvas 中：
 * 1) 动画帧通过 Drawable.Callback 驱动重绘；
 * 2) 纯 Compose 绘制，可被 graphicsLayer 正常缩放/平移（全屏预览双指缩放、下滑关闭生效）；
 * 3) 保持真实帧率播放 GIF/动态 WebP，而不是静态首帧。
 */
@Composable
private fun AnimatedDrawableCanvas(
    drawable: Drawable,
    fallbackWidth: Int,
    fallbackHeight: Int,
    contentScale: ContentScale,
    contentDescription: String?,
    modifier: Modifier
) {
    var frameTick by remember(drawable) { mutableIntStateOf(0) }
    val mainHandler = remember { Handler(Looper.getMainLooper()) }

    DisposableEffect(drawable) {
        val callback = object : Drawable.Callback {
            override fun invalidateDrawable(who: Drawable) {
                mainHandler.post { frameTick++ }
            }

            override fun scheduleDrawable(who: Drawable, what: Runnable, `when`: Long) {
                mainHandler.postAtTime(what, `when`)
            }

            override fun unscheduleDrawable(who: Drawable, what: Runnable) {
                mainHandler.removeCallbacks(what)
            }
        }
        drawable.callback = callback
        runCatching { drawable.setVisible(true, true) }
        if (drawable is Animatable) {
            runCatching { drawable.start() }
        }
        onDispose {
            if (drawable is Animatable) {
                runCatching { drawable.stop() }
            }
            runCatching { drawable.setVisible(false, true) }
            mainHandler.removeCallbacksAndMessages(null)
            drawable.callback = null
        }
    }

    val semanticsModifier = if (contentDescription != null) {
        val desc = contentDescription
        Modifier.semantics { this.contentDescription = desc }
    } else {
        Modifier
    }

    Canvas(modifier = modifier.then(semanticsModifier)) {
        val tick = frameTick
        if (tick < 0) return@Canvas
        val intrinsicW = drawable.intrinsicWidth.takeIf { it > 0 } ?: fallbackWidth
        val intrinsicH = drawable.intrinsicHeight.takeIf { it > 0 } ?: fallbackHeight
        if (intrinsicW <= 0 || intrinsicH <= 0 || size.width <= 0f || size.height <= 0f) return@Canvas

        val srcW = intrinsicW.toFloat()
        val srcH = intrinsicH.toFloat()
        val factor = if (contentScale == ContentScale.Crop || contentScale == ContentScale.FillBounds) {
            maxOf(size.width / srcW, size.height / srcH)
        } else {
            minOf(size.width / srcW, size.height / srcH)
        }
        val dstW = srcW * factor
        val dstH = srcH * factor
        val left = (size.width - dstW) / 2f
        val top = (size.height - dstH) / 2f

        drawIntoCanvas { canvas ->
            val native = canvas.nativeCanvas
            val save = native.save()
            native.clipRect(0f, 0f, size.width, size.height)
            drawable.setBounds(
                left.roundToInt(),
                top.roundToInt(),
                (left + dstW).roundToInt(),
                (top + dstH).roundToInt()
            )
            drawable.draw(native)
            native.restoreToCount(save)
        }
    }
}

// MARK: - MIME, file naming & saving

fun normalizeImageMime(mimeType: String?, name: String): String {
    val m = mimeType?.trim()?.lowercase().orEmpty()
    if (m.startsWith("image/")) {
        return when (m) {
            "image/jpg", "image/pjpeg" -> "image/jpeg"
            else -> m
        }
    }
    return when (name.substringAfterLast('.', "").lowercase()) {
        "png" -> "image/png"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "heic", "heif" -> "image/heic"
        "bmp" -> "image/bmp"
        else -> "image/jpeg"
    }
}

private fun imageExtension(mime: String): String = when (normalizeImageMime(mime, "")) {
    "image/png" -> "png"
    "image/gif" -> "gif"
    "image/webp" -> "webp"
    "image/heic" -> "heic"
    "image/bmp" -> "bmp"
    else -> "jpg"
}

fun buildGalleryFileName(name: String, mime: String): String {
    val cleaned = name.trim().ifEmpty { "telos-image" }
        .replace(Regex("[\\\\/:*?\"<>|]"), "_")
    val base = cleaned.substringBeforeLast('.', cleaned).ifBlank { "telos-image" }
    return "$base.${imageExtension(mime)}"
}

/** 有上限地读取输入流，超限直接返回 null，避免读取超大文件时一次性占用内存 */
internal fun readBytesLimited(input: InputStream, limitBytes: Int): ByteArray? {
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(64 * 1024)
    var total = 0
    while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        total += read
        if (total > limitBytes) return null
        out.write(buffer, 0, read)
    }
    return out.toByteArray()
}

@RequiresApi(Build.VERSION_CODES.Q)
private fun saveToMediaStore(context: Context, bytes: ByteArray, fileName: String, mime: String) {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
        put(MediaStore.Images.Media.MIME_TYPE, mime)
        put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Telos")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
        ?: throw IOException("无法创建相册文件")
    try {
        val out = resolver.openOutputStream(uri) ?: throw IOException("无法写入相册文件")
        out.use { stream ->
            stream.write(bytes)
            stream.flush()
        }
        val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
    } catch (t: Throwable) {
        runCatching { resolver.delete(uri, null, null) }
        throw t
    }
}

/**
 * 图片保存状态机：
 * - API 29+ 直接写入 MediaStore Pictures/Telos（无需存储权限，保留原始字节/GIF）；
 * - API 26-28 走系统另存为（ACTION_CREATE_DOCUMENT / SAF），无需存储权限。
 */
class ChatImageSaverState internal constructor(
    private val appContext: Context,
    private val scope: CoroutineScope
) {
    var saving by mutableStateOf(false)
        private set
    var saved by mutableStateOf(false)
        private set
    var savedLabel by mutableStateOf("已保存到相册")
        private set
    var failure by mutableStateOf<String?>(null)
    var permissionDenied by mutableStateOf(false)
        private set

    private var savedJob: Job? = null
    private var pendingSafBytes: ByteArray? = null
    internal var launchSaf: ((String) -> Unit)? = null

    fun save(bytes: ByteArray, name: String, mimeType: String) {
        if (saving || bytes.isEmpty()) return
        val mime = normalizeImageMime(mimeType, name)
        val fileName = buildGalleryFileName(name, mime)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saving = true
            scope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching {
                        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw IOException("当前系统版本不支持直接写入相册")
                        saveToMediaStore(appContext, bytes, fileName, mime)
                    }
                }
                saving = false
                result.onSuccess {
                    markSaved("已保存到相册")
                }.onFailure { err ->
                    permissionDenied = err is SecurityException
                    failure = err.message?.takeIf { it.isNotBlank() } ?: "保存图片失败"
                }
            }
        } else {
            val launcher = launchSaf
            if (launcher == null) {
                permissionDenied = false
                failure = "当前设备不支持保存图片"
                return
            }
            pendingSafBytes = bytes
            saving = true
            val launched = runCatching { launcher(fileName) }.isSuccess
            if (!launched) {
                pendingSafBytes = null
                saving = false
                failure = "无法调起系统另存为"
            }
        }
    }

    fun onSafResult(uri: Uri?) {
        val bytes = pendingSafBytes
        pendingSafBytes = null
        if (uri == null || bytes == null) {
            saving = false
            return
        }
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val out = appContext.contentResolver.openOutputStream(uri)
                        ?: throw IOException("无法写入文件")
                    out.use { stream ->
                        stream.write(bytes)
                        stream.flush()
                    }
                }
            }
            saving = false
            result.onSuccess {
                markSaved("已保存")
            }.onFailure { err ->
                permissionDenied = false
                failure = err.message?.takeIf { it.isNotBlank() } ?: "保存图片失败"
            }
        }
    }

    private fun markSaved(label: String) {
        savedLabel = label
        saved = true
        savedJob?.cancel()
        savedJob = scope.launch {
            delay(1700)
            saved = false
        }
    }

    fun dismissFailure() {
        failure = null
        permissionDenied = false
    }

    fun openSettings() {
        runCatching {
            val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", appContext.packageName, null)
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
        }
    }
}

@Composable
fun rememberChatImageSaver(): ChatImageSaverState {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state = remember(context) { ChatImageSaverState(context.applicationContext, scope) }
    val createDocLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/*")) { uri ->
        state.onSafResult(uri)
    }
    SideEffect {
        state.launchSaf = { fileName -> createDocLauncher.launch(fileName) }
    }
    return state
}

/** 底部「已保存到相册」轻提示（对应 iOS ChatImageSaveMenu 的 saved overlay） */
@Composable
fun ChatImageSavedToast(saver: ChatImageSaverState, modifier: Modifier = Modifier) {
    AnimatedVisibility(
        visible = saver.saved,
        enter = fadeIn(),
        exit = fadeOut(),
        modifier = modifier
    ) {
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.75f))
                .padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.CheckCircle,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier.size(15.dp)
            )
            Text(
                text = saver.savedLabel,
                color = Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium
            )
        }
    }
}

@Composable
fun ChatImageSaveFailureDialog(saver: ChatImageSaverState) {
    val message = saver.failure ?: return
    AlertDialog(
        onDismissRequest = { saver.dismissFailure() },
        title = { Text("无法保存图片") },
        text = { Text(message) },
        confirmButton = {
            TextButton(onClick = { saver.dismissFailure() }) { Text("知道了") }
        },
        dismissButton = {
            if (saver.permissionDenied) {
                TextButton(onClick = {
                    saver.openSettings()
                    saver.dismissFailure()
                }) { Text("前往设置") }
            }
        }
    )
}

fun formatChatFileSize(bytes: Int): String {
    val b = bytes.toLong().coerceAtLeast(0L)
    if (b < 1024L) return "$b bytes"
    val units = arrayOf("bytes", "KB", "MB", "GB")
    var value = b.toDouble()
    var idx = 0
    while (value >= 1024.0 && idx < units.size - 1) {
        value /= 1024.0
        idx++
    }
    val text = if (value >= 100.0 || value == value.toLong().toDouble()) {
        String.format(Locale.US, "%.0f", value)
    } else {
        String.format(Locale.US, "%.1f", value)
    }
    return "$text ${units[idx]}"
}