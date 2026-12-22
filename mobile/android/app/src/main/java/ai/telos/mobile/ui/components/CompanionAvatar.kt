package ai.telos.mobile.ui.components

import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.net.Uri
import android.view.Surface
import android.view.TextureView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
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
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule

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

/**
 * Top-center Avatar + Independent Name Capsule below with status dot in front of name (● 昵称),
 * green when connected to host, gray when standalone mobile mode, zero overlap over avatar.
 */
@Composable
fun CompanionCenterHeaderBadge(
    store: TelosStore,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val statusColor = if (store.wsConnected) TelosColors.StatusGreen else TelosColors.StatusGray

    Column(
        modifier = modifier.clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        CompanionAvatarView(
            mood = store.companionMood,
            customBitmap = store.customAvatarBitmap,
            size = 62.dp
        )

        Row(
            modifier = Modifier
                .telosGlassCapsule(elevation = 4.dp)
                .padding(horizontal = 11.dp, vertical = 4.5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(7.5.dp)
                    .clip(CircleShape)
                    .background(statusColor)
            )
            Text(
                text = store.assistantName,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = tc.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}
