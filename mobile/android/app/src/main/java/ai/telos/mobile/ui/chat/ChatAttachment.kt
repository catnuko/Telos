package ai.telos.mobile.ui.chat

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BrokenImage
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.InsertDriveFile
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.TelosAttachment
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 聊天附件视图（对应 iOS AuthenticatedAttachmentView）：
 * - 图片真实加载：file:// 本地读取；服务端相对/同主机地址带会话鉴权；跨主机地址匿名获取；
 * - 点击已加载图片打开全屏缩放预览；
 * - 长按弹出「保存到相册」菜单（保留原始字节，GIF 不转码、不丢帧）；
 * - 缩略图仅按 512px 上限采样解码，GIF/动态 WebP 在 API 28+ 动画播放，避免列表内大图内存峰值。
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatAttachmentView(
    att: TelosAttachment,
    store: TelosStore,
    saver: ChatImageSaverState,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    if (att.kind != "image") {
        Row(
            modifier = modifier
                .widthIn(max = 268.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(tc.surfaceSecondary)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.InsertDriveFile,
                contentDescription = null,
                tint = tc.accent,
                modifier = Modifier.size(18.dp)
            )
            Column(modifier = Modifier.weight(1f, fill = false)) {
                Text(
                    text = att.name,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = tc.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = formatChatFileSize(att.size),
                    fontSize = 11.sp,
                    color = tc.textSecondary
                )
            }
        }
        return
    }

    val haptic = LocalHapticFeedback.current
    var meta by remember(att.id, att.url) { mutableStateOf<ChatImageMeta?>(null) }
    var originalBytes by remember(att.id, att.url) { mutableStateOf<ByteArray?>(null) }
    var failed by remember(att.id, att.url) { mutableStateOf(false) }
    var showPreview by remember(att.id) { mutableStateOf(false) }
    var menuOpen by remember(att.id) { mutableStateOf(false) }

    LaunchedEffect(att.id, att.url, store.activeOrigin, store.isPaired) {
        meta = null
        originalBytes = null
        failed = false
        val loaded = withContext(Dispatchers.IO) {
            runCatching {
                val bytes = fetchChatAttachmentBytes(store.api, store.vault, att.url)
                    ?: error("empty attachment body")
                val parsed = parseChatImageMeta(bytes) ?: error("decode attachment failed")
                bytes to parsed
            }.getOrNull()
        }
        if (loaded != null) {
            originalBytes = loaded.first
            meta = loaded.second
        } else {
            failed = true
        }
    }

    val loadedBytes = originalBytes
    val loadedMeta = meta
    val effectiveMime = loadedMeta?.mimeType ?: normalizeImageMime(att.mimeType, att.name)

    Box(modifier = modifier.size(150.dp)) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .clip(RoundedCornerShape(14.dp))
                .background(tc.surfaceSecondary)
                .combinedClickable(
                    onClick = {
                        if (originalBytes != null && meta != null) showPreview = true
                    },
                    onLongClick = {
                        if (originalBytes != null) {
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            menuOpen = true
                        }
                    }
                ),
            contentAlignment = Alignment.Center
        ) {
            if (loadedBytes != null && loadedMeta != null) {
                ChatImageFrame(
                    bytes = loadedBytes,
                    meta = loadedMeta,
                    maxStaticSidePx = CHAT_IMAGE_THUMB_MAX_SIDE_PX,
                    contentScale = ContentScale.Crop,
                    contentDescription = "查看图片，${att.name}",
                    modifier = Modifier.fillMaxSize()
                )
            } else if (failed) {
                Icon(
                    imageVector = Icons.Rounded.BrokenImage,
                    contentDescription = att.name,
                    tint = tc.textSecondary,
                    modifier = Modifier.size(28.dp)
                )
            } else {
                CircularProgressIndicator(
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(22.dp),
                    color = tc.accent
                )
            }
        }

        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(
                text = { Text("保存到相册") },
                leadingIcon = { Icon(Icons.Rounded.Download, contentDescription = null) },
                enabled = !saver.saving,
                onClick = {
                    menuOpen = false
                    originalBytes?.let { bytes -> saver.save(bytes, att.name, effectiveMime) }
                }
            )
        }
    }

    if (showPreview && loadedBytes != null && loadedMeta != null) {
        ChatImagePreviewDialog(
            originalBytes = loadedBytes,
            meta = loadedMeta,
            attachmentName = att.name,
            mimeType = effectiveMime,
            saver = saver,
            onDismiss = { showPreview = false }
        )
    }
}