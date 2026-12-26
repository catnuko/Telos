package ai.telos.mobile.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.FormatSize
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.CompanionMood
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.chat.MainChatAppearance
import ai.telos.mobile.ui.components.CompanionAvatarView
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlin.math.roundToInt

@Composable
internal fun AppearanceSettingsScreen(
    store: TelosStore,
    onBack: () -> Unit
) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current

    var chatSize by remember {
        mutableFloatStateOf(MainChatAppearance.readChatSize(MainChatAppearance.prefs(context)))
    }
    var avatarDiameter by remember {
        mutableFloatStateOf(MainChatAppearance.readAvatarDiameter(MainChatAppearance.prefs(context)))
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("外观", onBack)

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // MARK: 主聊头像
            Column(
                modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text("主聊头像", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        CompanionAvatarView(
                            mood = CompanionMood.IDLE,
                            customBitmap = store.customAvatarBitmap,
                            size = avatarDiameter.dp
                        )
                        // CompanionNameLabel aligned with iOS
                        Row(
                            modifier = Modifier
                                .telosGlassCapsule(elevation = 4.dp)
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size((7.5f * avatarDiameter / MainChatAppearance.DEFAULT_AVATAR_DIAMETER).coerceIn(6f, 10f).dp)
                                    .clip(CircleShape)
                                    .background(if (store.wsConnected) TelosColors.StatusGreen else TelosColors.StatusGray)
                            )
                            Text(
                                text = store.assistantName,
                                fontSize = (12f * avatarDiameter / MainChatAppearance.DEFAULT_AVATAR_DIAMETER).coerceIn(10f, 20f).sp,
                                fontWeight = FontWeight.SemiBold,
                                color = tc.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("头像与名字大小", fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                        Text(
                            "${avatarDiameter.roundToInt()} pt",
                            fontSize = 14.sp,
                            fontFamily = FontFamily.Monospace,
                            color = tc.textSecondary
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(10.dp)
                                .clip(CircleShape)
                                .background(tc.textSecondary.copy(alpha = 0.55f))
                        )
                        Slider(
                            value = avatarDiameter,
                            onValueChange = { raw ->
                                val snapped = (raw / 2f).roundToInt() * 2
                                val next = snapped.coerceIn(
                                    MainChatAppearance.AVATAR_DIAMETER_RANGE.start.toInt(),
                                    MainChatAppearance.AVATAR_DIAMETER_RANGE.endInclusive.toInt()
                                ).toFloat()
                                avatarDiameter = next
                                MainChatAppearance.writeAvatarDiameter(context, next)
                            },
                            valueRange = MainChatAppearance.AVATAR_DIAMETER_RANGE,
                            steps = 36,
                            modifier = Modifier.weight(1f)
                        )
                        Box(
                            modifier = Modifier
                                .size(22.dp)
                                .clip(CircleShape)
                                .background(tc.textSecondary.copy(alpha = 0.55f))
                        )
                    }

                    TextButton(
                        onClick = {
                            avatarDiameter = MainChatAppearance.DEFAULT_AVATAR_DIAMETER
                            MainChatAppearance.writeAvatarDiameter(context, MainChatAppearance.DEFAULT_AVATAR_DIAMETER)
                        },
                        enabled = avatarDiameter != MainChatAppearance.DEFAULT_AVATAR_DIAMETER
                    ) {
                        Text("恢复默认头像大小")
                    }
                }
            }

            // MARK: 主聊文字预览
            Column(
                modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text("主聊文字预览", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)

                Column(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text(
                        text = "今天有什么安排？",
                        fontSize = chatSize.sp,
                        lineHeight = (chatSize * 1.4f).sp,
                        color = Color.White,
                        modifier = Modifier
                            .align(Alignment.End)
                            .clip(RoundedCornerShape(18.dp))
                            .background(tc.accent)
                            .padding(horizontal = 14.dp, vertical = 10.dp)
                    )
                    Text(
                        text = "上午开会，下午留点时间去散步。",
                        fontSize = chatSize.sp,
                        lineHeight = (chatSize * 1.4f).sp,
                        color = tc.textPrimary,
                        modifier = Modifier
                            .align(Alignment.Start)
                            .clip(RoundedCornerShape(18.dp))
                            .background(tc.surfaceSecondary)
                            .padding(horizontal = 14.dp, vertical = 11.dp)
                    )
                }
            }

            // MARK: 主聊字号
            Column(
                modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("主聊字号", fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                    Text(
                        "${chatSize.roundToInt()} pt",
                        fontSize = 14.sp,
                        fontFamily = FontFamily.Monospace,
                        color = tc.textSecondary
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(Icons.Rounded.FormatSize, null, tint = tc.textSecondary, modifier = Modifier.size(15.dp))
                    Slider(
                        value = chatSize,
                        onValueChange = { raw ->
                            val next = raw.roundToInt().toFloat().coerceIn(
                                MainChatAppearance.CHAT_SIZE_RANGE.start,
                                MainChatAppearance.CHAT_SIZE_RANGE.endInclusive
                            )
                            chatSize = next
                            MainChatAppearance.writeChatSize(context, next)
                        },
                        valueRange = MainChatAppearance.CHAT_SIZE_RANGE,
                        steps = 11,
                        modifier = Modifier.weight(1f)
                    )
                    Icon(Icons.Rounded.FormatSize, null, tint = tc.textSecondary, modifier = Modifier.size(24.dp))
                }

                TextButton(
                    onClick = {
                        chatSize = MainChatAppearance.STANDARD_CHAT_SIZE
                        MainChatAppearance.writeChatSize(context, MainChatAppearance.STANDARD_CHAT_SIZE)
                    },
                    enabled = chatSize != MainChatAppearance.STANDARD_CHAT_SIZE
                ) {
                    Text("恢复默认字号")
                }
            }

            Text(
                "头像大小和字号仅对本机主聊生效，旁聊保持默认大小。",
                fontSize = 12.sp,
                color = tc.textTertiary,
                modifier = Modifier.padding(horizontal = 4.dp)
            )
        }
    }
}