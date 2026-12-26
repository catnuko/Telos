package ai.telos.mobile.ui.components

import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.net.Uri
import android.view.Surface
import android.view.TextureView
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.ChatBubble
import androidx.compose.material.icons.rounded.Checklist
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Extension
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Inventory2
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.PanTool
import androidx.compose.material.icons.rounded.Photo
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import ai.telos.mobile.R
import ai.telos.mobile.core.CompanionMood
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.core.ToolCallRecord
import ai.telos.mobile.ui.chat.MainChatAppearance
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

private fun moodRawResId(mood: CompanionMood): Int = when (mood) {
    CompanionMood.IDLE -> R.raw.mascot_idle
    CompanionMood.THINKING -> R.raw.mascot_thinking
    CompanionMood.TALKING -> R.raw.mascot_talking
    CompanionMood.HAPPY -> R.raw.mascot_happy
    CompanionMood.SLEEPING -> R.raw.mascot_sleeping
}

/**
 * 5-State Circular Animated Companion Avatar (seamless muted looping MP4 over static fallback)
 * matching iOS CompanionAvatarView.swift 1:1.
 */
@Composable
fun CompanionAvatarView(
    mood: CompanionMood,
    customBitmap: Bitmap? = null,
    size: Dp = 62.dp,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val rawRes = moodRawResId(mood)

    Box(
        modifier = modifier
            .size(size)
            .shadow(10.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.22f))
            .clip(CircleShape)
            .border(1.dp, Color.White.copy(alpha = 0.28f), CircleShape),
        contentAlignment = Alignment.Center
    ) {
        if (customBitmap != null) {
            Image(
                bitmap = customBitmap.asImageBitmap(),
                contentDescription = "助手形象",
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            // Static mascot underneath so there is zero black flash while switching mood loops
            Image(
                painter = painterResource(id = R.drawable.mascot_avatar),
                contentDescription = "助手形象",
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )

            key(rawRes) {
                var playerRef by remember { mutableStateOf<MediaPlayer?>(null) }

                DisposableEffect(rawRes) {
                    onDispose {
                        runCatching {
                            playerRef?.stop()
                            playerRef?.release()
                        }
                        playerRef = null
                    }
                }

                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        TextureView(ctx).apply {
                            isOpaque = false
                            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                                override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) {
                                    runCatching {
                                        val mp = MediaPlayer()
                                        val uri = Uri.parse("android.resource://${context.packageName}/$rawRes")
                                        mp.setDataSource(ctx, uri)
                                        mp.setSurface(Surface(st))
                                        mp.isLooping = true
                                        mp.setVolume(0f, 0f)
                                        mp.setOnPreparedListener { it.start() }
                                        mp.prepareAsync()
                                        playerRef = mp
                                    }
                                }

                                override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) = Unit

                                override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
                                    runCatching {
                                        playerRef?.stop()
                                        playerRef?.release()
                                    }
                                    playerRef = null
                                    return true
                                }

                                override fun onSurfaceTextureUpdated(st: SurfaceTexture) = Unit
                            }
                        }
                    }
                )
            }
        }
    }
}

// MARK: - Muse style name pill (light frosted glass / dark adaption)

/**
 * 名字左侧连接状态圆点 + 助手名（字号随头像直径等比缩放，对应 iOS CompanionNameLabel）。
 */
@Composable
fun CompanionNameLabel(
    name: String,
    connected: Boolean,
    avatarDiameter: Dp = MainChatAppearance.DEFAULT_AVATAR_DIAMETER.dp,
    baseFontSize: Float = MainChatAppearance.NAME_BASE_FONT_SIZE,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val fontSize = (baseFontSize * avatarDiameter.value / MainChatAppearance.DEFAULT_AVATAR_DIAMETER).sp
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Box(
            modifier = Modifier
                .size(7.5.dp)
                .clip(CircleShape)
                .background(if (connected) TelosColors.StatusGreen else Color.Gray.copy(alpha = 0.75f))
        )
        Text(
            text = name,
            fontSize = fontSize,
            fontWeight = FontWeight.SemiBold,
            color = if (tc.isDark) Color.White else tc.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

/**
 * 名字胶囊表面（对应 iOS CompanionNameGlassModifier）：
 * - 浅色：磨砂半透明白 + 白色高光描边 + 轻柔投影；
 * - 深色：82% 黑底 + 14% 白描边 + 更深投影。
 */
fun Modifier.companionNameGlass(cornerRadius: Dp = 14.dp): Modifier = composed {
    val tc = LocalTelosColors.current
    val shape = RoundedCornerShape(cornerRadius)
    val fill: Brush = if (tc.isDark) {
        SolidColor(Color.Black.copy(alpha = 0.82f))
    } else {
        Brush.verticalGradient(
            listOf(
                Color.White.copy(alpha = 0.90f),
                Color.White.copy(alpha = 0.68f)
            )
        )
    }
    val borderColor = if (tc.isDark) Color.White.copy(alpha = 0.14f) else Color.White.copy(alpha = 0.65f)
    val shadowAlpha = if (tc.isDark) 0.22f else 0.07f
    this
        .shadow(
            elevation = if (tc.isDark) 6.dp else 4.dp,
            shape = shape,
            clip = false,
            ambientColor = Color.Black.copy(alpha = shadowAlpha),
            spotColor = Color.Black.copy(alpha = shadowAlpha)
        )
        .clip(shape)
        .background(fill)
        .border(width = 0.7.dp, color = borderColor, shape = shape)
}

// MARK: - Companion activity summary (Muse style black name capsule live hint)

data class CompanionActivitySummary(
    val icon: ImageVector,
    val text: String,
    val opensBrowser: Boolean
)

fun companionActivitySummary(store: TelosStore): CompanionActivitySummary? {
    if (store.activeSessionPendingApprovals.isNotEmpty()) {
        return CompanionActivitySummary(Icons.Rounded.PanTool, "等待你确认", false)
    }
    val browser = store.liveBrowser
    if (browser != null && browser.active && browser.controlMode == "user") {
        return CompanionActivitySummary(Icons.Rounded.Language, "等待你操作浏览器", true)
    }
    val run = store.activeRunningRun ?: return null
    val runTools = store.toolsById.values
        .filter { it.runId == run.id }
        .sortedBy { it.seq }
    val activeTool = runTools.lastOrNull { it.status == "running" }
    if (activeTool != null) return summaryForTool(activeTool)

    val hasFinalReplyStreaming = store.messagesById.values.any { msg ->
        msg.runId == run.id && msg.role == "assistant" && msg.intermediate != true && msg.text.isNotBlank()
    }
    if (hasFinalReplyStreaming) {
        return CompanionActivitySummary(Icons.Rounded.ChatBubble, "正在回复", false)
    }
    val recentTool = runTools.lastOrNull()
    if (recentTool != null) {
        val mapped = summaryForTool(recentTool)
        if (mapped.opensBrowser) {
            return CompanionActivitySummary(Icons.Rounded.Language, "正在查看浏览器", true)
        }
        return CompanionActivitySummary(Icons.Rounded.AutoAwesome, "正在整理结果", false)
    }
    return CompanionActivitySummary(Icons.Rounded.AutoAwesome, "正在工作", false)
}

private fun summaryForTool(tool: ToolCallRecord): CompanionActivitySummary {
    return when (tool.name.lowercase()) {
        "browser_open" -> CompanionActivitySummary(Icons.Rounded.Language, "正在查看浏览器", true)
        "browser_act", "browser_screenshot" -> {
            val args = tool.args as? JsonObject
            val action = (args?.get("action") as? JsonPrimitive)?.contentOrNull?.lowercase()
            when (action) {
                "read", "snapshot" -> CompanionActivitySummary(Icons.Rounded.Language, "正在查看浏览器", true)
                "fill", "type" -> CompanionActivitySummary(Icons.Rounded.Edit, "正在填写网页", true)
                else -> CompanionActivitySummary(Icons.Rounded.Language, "正在操作浏览器", true)
            }
        }
        "browser_close" -> CompanionActivitySummary(Icons.Rounded.Language, "正在关闭浏览器", false)
        "send_image" -> CompanionActivitySummary(Icons.Rounded.Photo, "正在准备图片", false)
        "web_fetch" -> CompanionActivitySummary(Icons.Rounded.Description, "正在读取文章", false)
        "fs_read", "fs_list" -> CompanionActivitySummary(Icons.Rounded.Folder, "正在查阅文件", false)
        "fs_write" -> CompanionActivitySummary(Icons.Rounded.Edit, "正在编写文件", false)
        "bash" -> CompanionActivitySummary(Icons.Rounded.Terminal, "正在执行命令", false)
        "memory_read", "memory_write", "memory_search", "persona_read", "persona_write" ->
            CompanionActivitySummary(Icons.Rounded.Memory, "正在整理记忆", false)
        "space_upsert", "space_update_data", "space_read", "space_list", "space_rollback", "space_delete" ->
            CompanionActivitySummary(Icons.Rounded.GridView, "正在构建空间", false)
        "side_chat_create", "side_chat_list" ->
            CompanionActivitySummary(Icons.Rounded.Forum, "正在创建旁聊", false)
        "mcp_call", "mcp_list_tools" ->
            CompanionActivitySummary(Icons.Rounded.Extension, "正在调用连接器", false)
        "spawn_subagents" -> CompanionActivitySummary(Icons.Rounded.Groups, "正在并行处理", false)
        "resource_create", "resource_update", "resource_read", "resource_list", "resource_delete" ->
            CompanionActivitySummary(Icons.Rounded.Inventory2, "正在调配资源", false)
        "schedule_create", "schedule_update", "schedule_list", "schedule_delete" ->
            CompanionActivitySummary(Icons.Rounded.Schedule, "正在安排定时", false)
        "task_create", "task_update", "task_list" ->
            CompanionActivitySummary(Icons.Rounded.Checklist, "正在跟进事务", false)
        else -> CompanionActivitySummary(Icons.Rounded.AutoAwesome, "正在工作", false)
    }
}

@Composable
private fun CompanionActivityLine(activity: CompanionActivitySummary, isDark: Boolean) {
    val tc = LocalTelosColors.current
    val transition = rememberInfiniteTransition(label = "companion-activity-pulse")
    val pulse by transition.animateFloat(
        initialValue = 0.55f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 820, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulse"
    )
    val iconTint = when {
        activity.opensBrowser -> TelosColors.StatusOrange
        isDark -> TelosColors.AccentCyan
        else -> Color(0xFF0E8F9E)
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.5.dp)
    ) {
        Icon(
            imageVector = activity.icon,
            contentDescription = null,
            tint = iconTint.copy(alpha = pulse),
            modifier = Modifier.size(11.dp)
        )
        Text(
            text = activity.text,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = if (isDark) Color.White.copy(alpha = 0.84f) else tc.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 190.dp)
        )
    }
}

// MARK: - Top-center Avatar + Name Capsule Badge

/**
 * 顶部居中头像 + 名字胶囊（对应 iOS CompanionCenterHeaderBadge）。
 * - avatarDiameter 跟随主聊设置（旁聊调用方传默认 62dp）；
 * - 名字胶囊在助手工作/等待确认/浏览器接管时实时展开第二行活动提示；
 * - 全部预留两行高度，状态切换不引起聊天列表抖动；
 * - 点击：活动需要接管浏览器时打开浏览器面板，否则触发 [onClick]（打开助手主页）。
 */
@Composable
fun CompanionCenterHeaderBadge(
    store: TelosStore,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    avatarDiameter: Dp = MainChatAppearance.DEFAULT_AVATAR_DIAMETER.dp
) {
    val tc = LocalTelosColors.current
    val activity = companionActivitySummary(store)

    Column(
        modifier = modifier
            .heightIn(min = avatarDiameter + 50.dp)
            .clickable {
                if (activity?.opensBrowser == true) {
                    store.showLiveBrowserSheet = true
                } else {
                    onClick()
                }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Top
    ) {
        CompanionAvatarView(
            mood = store.companionMood,
            customBitmap = store.customAvatarBitmap,
            size = avatarDiameter
        )
        Spacer(Modifier.height(6.dp))

        Box(contentAlignment = Alignment.TopCenter) {
            // 不可见占位：始终预留「名字 + 活动」两行高度，活动提示出现/消失时胶囊向上生长、列表零位移
            Column(
                modifier = Modifier
                    .alpha(0f)
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(3.dp)
            ) {
                CompanionNameLabel(
                    name = " ",
                    connected = false,
                    avatarDiameter = avatarDiameter,
                    baseFontSize = MainChatAppearance.NAME_BASE_FONT_SIZE
                )
                Text(
                    text = "正在工作",
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium
                )
            }

            Box(
                modifier = Modifier
                    .padding(horizontal = 12.dp, vertical = 6.dp)
                    .companionNameGlass(cornerRadius = if (activity == null) 14.dp else 15.dp)
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    CompanionNameLabel(
                        name = store.assistantName,
                        connected = store.wsConnected,
                        avatarDiameter = avatarDiameter,
                        baseFontSize = MainChatAppearance.NAME_BASE_FONT_SIZE
                    )
                    AnimatedContent(
                        targetState = activity,
                        transitionSpec = {
                            (fadeIn(tween(180)) + slideInVertically(tween(220)) { it / 2 }) togetherWith
                                (fadeOut(tween(120)) + slideOutVertically(tween(140)) { it / 2 })
                        },
                        label = "companion-activity"
                    ) { act ->
                        if (act != null) {
                            CompanionActivityLine(activity = act, isDark = tc.isDark)
                        } else {
                            Spacer(Modifier.height(0.dp))
                        }
                    }
                }
            }
        }
    }
}