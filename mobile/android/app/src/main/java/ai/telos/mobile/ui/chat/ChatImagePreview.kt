package ai.telos.mobile.ui.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 全屏预览的变换状态。
 * 手势循环运行在受限挂起作用域（awaitEachGesture）内，不能直接调用 Animatable 的挂起函数，
 * 因此缩放/位移/拖拽用普通快照状态同步写入，回弹与双击动画交给外部 [CoroutineScope] 驱动。
 */
private class ChatPreviewTransform {
    var scale by mutableFloatStateOf(1f)
    var offsetX by mutableFloatStateOf(0f)
    var offsetY by mutableFloatStateOf(0f)
    var drag by mutableFloatStateOf(0f)
    var animJob: Job? = null

    fun cancelAnimation() {
        animJob?.cancel()
        animJob = null
    }
}

private val PreviewSpring: AnimationSpec<Float> =
    spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow)

/**
 * 从当前值平滑动画到目标值（并发驱动指定字段，未变化的字段保持不动）。
 * 调用必须是主线程（Compose 手势回调即主线程）。
 */
private fun launchTransformAnimation(
    scope: CoroutineScope,
    t: ChatPreviewTransform,
    targetScale: Float = t.scale,
    targetX: Float = t.offsetX,
    targetY: Float = t.offsetY,
    targetDrag: Float = t.drag
) {
    t.cancelAnimation()
    val startScale = t.scale
    val startX = t.offsetX
    val startY = t.offsetY
    val startDrag = t.drag
    t.animJob = scope.launch {
        coroutineScope {
            if (targetScale != startScale) {
                launch {
                    Animatable(startScale).animateTo(targetScale, PreviewSpring) {
                        t.scale = value
                    }
                }
            }
            if (targetX != startX || targetY != startY) {
                launch {
                    if (targetX != startX) {
                        Animatable(startX).animateTo(targetX, PreviewSpring) {
                            t.offsetX = value
                        }
                    }
                    if (targetY != startY) {
                        Animatable(startY).animateTo(targetY, PreviewSpring) {
                            t.offsetY = value
                        }
                    }
                }
            }
            if (targetDrag != startDrag) {
                launch {
                    Animatable(startDrag).animateTo(targetDrag, PreviewSpring) {
                        t.drag = value
                    }
                }
            }
        }
    }
}

/**
 * 全屏聊天图片预览（对应 iOS ChatImagePreview + ChatImageScrollView）：
 * - 双指捏合缩放（1x..8x）、放大后单指平移（带边界约束）；
 * - 双击：未放大时以点击位置为中心放大到 2.5x（不超过 8x），已放大时还原；
 * - 未放大时下滑关闭：内容跟手位移 + 背景渐隐 + 内容缩放，达到距离/速度阈值关闭，否则回弹；
 * - 长按弹出「保存到相册」（保留原始字节，GIF 动画原文件不转码）；
 * - 动图通过纯 Compose 画布逐帧绘制，缩放/平移/下滑关闭手势与静态图一致；
 * - 静态图按 2048px 上限按需解码，打开预览才分配大图内存。
 */
@Composable
fun ChatImagePreviewDialog(
    originalBytes: ByteArray,
    meta: ChatImageMeta,
    attachmentName: String,
    mimeType: String,
    saver: ChatImageSaverState,
    onDismiss: () -> Unit
) {
    val density = LocalDensity.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val transform = remember { ChatPreviewTransform() }
    var viewport by remember { mutableStateOf(IntSize.Zero) }
    var showSaveMenu by remember { mutableStateOf(false) }

    val imageWidth = meta.width.toFloat()
    val imageHeight = meta.height.toFloat()

    fun fitScale(vw: Float, vh: Float): Float =
        if (vw <= 0f || vh <= 0f || imageWidth <= 0f || imageHeight <= 0f) 0f
        else min(vw / imageWidth, vh / imageHeight)

    fun clampX(rawX: Float, s: Float): Float {
        val fit = fitScale(viewport.width.toFloat(), viewport.height.toFloat())
        if (fit <= 0f) return 0f
        val maxX = ((s - 1f) * imageWidth * fit / 2f).coerceAtLeast(0f)
        return rawX.coerceIn(-maxX, maxX)
    }

    fun clampY(rawY: Float, s: Float): Float {
        val fit = fitScale(viewport.width.toFloat(), viewport.height.toFloat())
        if (fit <= 0f) return 0f
        val maxY = ((s - 1f) * imageHeight * fit / 2f).coerceAtLeast(0f)
        return rawY.coerceIn(-maxY, maxY)
    }

    val pxPerDp = density.density
    val dragDistance = transform.drag
    val backgroundAlpha = 1f - (dragDistance / (360f * pxPerDp)).coerceIn(0f, 0.85f)

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            dismissOnBackPress = true,
            dismissOnClickOutside = false,
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false
        )
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = backgroundAlpha))
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .onSizeChanged { viewport = it }
                    .graphicsLayer {
                        translationY = transform.drag
                        val s = 1f - min(transform.drag / (1500f * pxPerDp), 0.16f)
                        scaleX = s
                        scaleY = s
                    }
                    .pointerInput(viewport, meta) {
                        val tracker = VelocityTracker()
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            transform.cancelAnimation()
                            tracker.resetTracking()
                            tracker.addPosition(down.uptimeMillis, down.position)
                            var dismissing = false
                            var singleStart = down.position
                            var lastPointerCount = 1

                            while (true) {
                                val event = awaitPointerEvent()
                                val pressed = event.changes.filter { it.pressed }
                                if (pressed.isEmpty()) {
                                    if (dismissing) {
                                        val velocityY = tracker.calculateVelocity().y
                                        val distance = transform.drag
                                        val farEnough = distance >= min(120.dp.toPx(), viewport.height * 0.16f)
                                        val flick = distance > 30.dp.toPx() && velocityY > 850.dp.toPx()
                                        val shouldClose = (farEnough || flick) &&
                                            velocityY > -300.dp.toPx() && transform.scale <= 1.01f
                                        if (shouldClose) {
                                            onDismiss()
                                        } else {
                                            launchTransformAnimation(scope, transform, targetDrag = 0f)
                                        }
                                    }
                                    break
                                }

                                val currentScale = transform.scale
                                val zoom = event.calculateZoom()
                                val pan = event.calculatePan()
                                if (pressed.size >= 2) {
                                    singleStart = pressed.first().position
                                    if (dismissing) {
                                        dismissing = false
                                        launchTransformAnimation(scope, transform, targetDrag = 0f)
                                    }
                                    if (zoom != 1f) {
                                        val centroid = event.calculateCentroid(useCurrent = true)
                                        val newScale = (currentScale * zoom).coerceIn(1f, 8f)
                                        if (newScale != currentScale) {
                                            val ratio = newScale / currentScale
                                            val centerX = viewport.width / 2f
                                            val centerY = viewport.height / 2f
                                            val rawX = (centroid.x - centerX) - (centroid.x - centerX - transform.offsetX) * ratio
                                            val rawY = (centroid.y - centerY) - (centroid.y - centerY - transform.offsetY) * ratio
                                            transform.scale = newScale
                                            transform.offsetX = clampX(rawX, newScale)
                                            transform.offsetY = clampY(rawY, newScale)
                                        }
                                    }
                                    if (pan != Offset.Zero && transform.scale > 1.01f) {
                                        val s = transform.scale
                                        transform.offsetX = clampX(transform.offsetX + pan.x, s)
                                        transform.offsetY = clampY(transform.offsetY + pan.y, s)
                                    }
                                    event.changes.forEach { change ->
                                        if (change.position != change.previousPosition) change.consume()
                                    }
                                } else {
                                    val change = pressed.first()
                                    // 双指变单指（或单指开始）时重置基准，避免残余手指产生跳变误触关闭
                                    if (lastPointerCount != 1) {
                                        singleStart = change.position
                                        tracker.resetTracking()
                                        tracker.addPosition(change.uptimeMillis, change.position)
                                    }
                                    val delta = change.position - change.previousPosition
                                    tracker.addPosition(change.uptimeMillis, change.position)
                                    if (transform.scale > 1.01f) {
                                        if (dismissing) {
                                            dismissing = false
                                            launchTransformAnimation(scope, transform, targetDrag = 0f)
                                        }
                                        if (delta != Offset.Zero) {
                                            val s = transform.scale
                                            transform.offsetX = clampX(transform.offsetX + delta.x, s)
                                            transform.offsetY = clampY(transform.offsetY + delta.y, s)
                                            change.consume()
                                        }
                                    } else {
                                        val total = change.position - singleStart
                                        if (!dismissing && total.y > 0f &&
                                            abs(total.y) >= abs(total.x) && total.y > 8.dp.toPx()
                                        ) {
                                            dismissing = true
                                        }
                                        if (dismissing) {
                                            transform.drag = total.y.coerceAtLeast(0f)
                                            change.consume()
                                        }
                                    }
                                }
                                lastPointerCount = pressed.size
                            }
                        }
                    }
                    .pointerInput(viewport, meta) {
                        detectTapGestures(
                            onDoubleTap = { pos ->
                                val vw = viewport.width.toFloat()
                                val vh = viewport.height.toFloat()
                                val fit = fitScale(vw, vh)
                                if (fit > 0f) {
                                    val currentScale = transform.scale
                                    if (currentScale > 1.01f) {
                                        launchTransformAnimation(
                                            scope, transform,
                                            targetScale = 1f, targetX = 0f, targetY = 0f
                                        )
                                    } else {
                                        val fittedW = imageWidth * fit
                                        val target = min(8f, max(2.5f, vw / fittedW))
                                        val centerX = vw / 2f
                                        val centerY = vh / 2f
                                        val nextX = clampX((pos.x - centerX) * (1f - target), target)
                                        val nextY = clampY((pos.y - centerY) * (1f - target), target)
                                        launchTransformAnimation(
                                            scope, transform,
                                            targetScale = target, targetX = nextX, targetY = nextY
                                        )
                                    }
                                }
                            },
                            onLongPress = {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                showSaveMenu = true
                            }
                        )
                    },
                contentAlignment = Alignment.Center
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            scaleX = transform.scale
                            scaleY = transform.scale
                            translationX = transform.offsetX
                            translationY = transform.offsetY
                            transformOrigin = TransformOrigin.Center
                        },
                    contentAlignment = Alignment.Center
                ) {
                    ChatImageFrame(
                        bytes = originalBytes,
                        meta = meta,
                        maxStaticSidePx = CHAT_IMAGE_PREVIEW_MAX_SIDE_PX,
                        contentScale = ContentScale.Fit,
                        contentDescription = attachmentName,
                        modifier = Modifier.fillMaxSize()
                    )
                }

                DropdownMenu(expanded = showSaveMenu, onDismissRequest = { showSaveMenu = false }) {
                    DropdownMenuItem(
                        text = { Text("保存到相册") },
                        leadingIcon = { Icon(Icons.Rounded.Download, contentDescription = null) },
                        enabled = !saver.saving,
                        onClick = {
                            showSaveMenu = false
                            saver.save(originalBytes, attachmentName, mimeType)
                        }
                    )
                }
            }

            // 关闭按钮：随下滑渐隐
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .statusBarsPadding()
                    .padding(12.dp)
                    .graphicsLayer {
                        alpha = (1f - transform.drag / (80f * pxPerDp)).coerceIn(0f, 1f)
                    }
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.55f))
                    .clickable(onClick = onDismiss),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = "关闭图片",
                    tint = Color.White,
                    modifier = Modifier.size(20.dp)
                )
            }

            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = 24.dp)
            ) {
                ChatImageSavedToast(saver)
            }
        }
    }
}