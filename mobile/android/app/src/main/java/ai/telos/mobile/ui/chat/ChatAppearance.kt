package ai.telos.mobile.ui.chat

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp

/**
 * 主聊外观配置契约（与设置页 / 其他模块共享）：
 * - SharedPreferences 文件名：telos_appearance
 * - chatSize：Float，主聊正文字号，默认 17，范围 13..25
 * - avatarDiameter：Float，主聊头像直径（dp/pt），默认 62，范围 36..110
 *
 * 旁聊（side session）始终使用默认字号与默认头像直径，与 iOS 一致。
 */
object MainChatAppearance {
    const val PREFS_NAME = "telos_appearance"
    const val KEY_CHAT_SIZE = "chatSize"
    const val KEY_AVATAR_DIAMETER = "avatarDiameter"

    const val STANDARD_CHAT_SIZE = 17f
    val CHAT_SIZE_RANGE = 13f..25f

    const val DEFAULT_AVATAR_DIAMETER = 62f
    val AVATAR_DIAMETER_RANGE = 36f..110f

    /** 名字胶囊文字的基准字号（对应 iOS CompanionNameLabel.baseFontSize = 12） */
    const val NAME_BASE_FONT_SIZE = 12f

    fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun readChatSize(prefs: SharedPreferences): Float {
        val raw = (prefs.all[KEY_CHAT_SIZE] as? Number)?.toFloat()
            ?: return STANDARD_CHAT_SIZE
        if (!raw.isFinite()) return STANDARD_CHAT_SIZE
        return raw.coerceIn(CHAT_SIZE_RANGE.start, CHAT_SIZE_RANGE.endInclusive)
    }

    fun readAvatarDiameter(prefs: SharedPreferences): Float {
        val raw = (prefs.all[KEY_AVATAR_DIAMETER] as? Number)?.toFloat()
            ?: return DEFAULT_AVATAR_DIAMETER
        if (!raw.isFinite()) return DEFAULT_AVATAR_DIAMETER
        return raw.coerceIn(AVATAR_DIAMETER_RANGE.start, AVATAR_DIAMETER_RANGE.endInclusive)
    }

    fun read(prefs: SharedPreferences): ChatAppearance =
        ChatAppearance(
            chatSize = readChatSize(prefs),
            avatarDiameter = readAvatarDiameter(prefs)
        )

    // 供设置页复用的写入助手（保持键名与类型一致）
    fun writeChatSize(context: Context, value: Float) {
        val clamped = if (value.isFinite()) value.coerceIn(CHAT_SIZE_RANGE.start, CHAT_SIZE_RANGE.endInclusive) else STANDARD_CHAT_SIZE
        prefs(context).edit().putFloat(KEY_CHAT_SIZE, clamped).apply()
    }

    fun writeAvatarDiameter(context: Context, value: Float) {
        val clamped = if (value.isFinite()) value.coerceIn(AVATAR_DIAMETER_RANGE.start, AVATAR_DIAMETER_RANGE.endInclusive) else DEFAULT_AVATAR_DIAMETER
        prefs(context).edit().putFloat(KEY_AVATAR_DIAMETER, clamped).apply()
    }
}

data class ChatAppearance(
    val chatSize: Float = MainChatAppearance.STANDARD_CHAT_SIZE,
    val avatarDiameter: Float = MainChatAppearance.DEFAULT_AVATAR_DIAMETER
)

/** 监听 telos_appearance，设置页修改后主聊立即生效 */
@Composable
fun rememberChatAppearance(): ChatAppearance {
    val context = LocalContext.current
    val prefs = remember(context) { MainChatAppearance.prefs(context) }
    var appearance by remember(prefs) { mutableStateOf(MainChatAppearance.read(prefs)) }
    DisposableEffect(prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { sp, key ->
            if (key == null || key == MainChatAppearance.KEY_CHAT_SIZE || key == MainChatAppearance.KEY_AVATAR_DIAMETER) {
                appearance = MainChatAppearance.read(sp)
            }
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        appearance = MainChatAppearance.read(prefs)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    return appearance
}

/**
 * 对齐 iOS `ChatType`：
 * size == null 表示使用系统默认层级（正文 17、引用 16、代码 13、标题 17/15）；
 * 非默认主聊字号时基于 chatSize 等比派生（引用 16/17、代码 14/17、二级三级标题 15/17）。
 */
data class ChatType(val size: Float?) {
    val body: TextUnit get() = (size ?: 17f).sp
    val quote: TextUnit get() = (size?.let { it * 16f / 17f } ?: 16f).sp
    val code: TextUnit get() = (size?.let { it * 14f / 17f } ?: 13f).sp
    val heading1: TextUnit get() = (size ?: 17f).sp
    val heading2: TextUnit get() = (size?.let { it * 15f / 17f } ?: 15f).sp
    val heading3: TextUnit get() = heading2

    companion object {
        val Default = ChatType(null)
    }
}

val LocalChatType = staticCompositionLocalOf { ChatType.Default }

/** 与 iOS 一致：仅主聊且字号偏离默认值时应用自定义字号，旁聊始终保持默认 */
fun chatTypeFor(isSideSession: Boolean, chatSize: Float): ChatType {
    if (isSideSession || chatSize == MainChatAppearance.STANDARD_CHAT_SIZE) return ChatType.Default
    return ChatType(chatSize)
}