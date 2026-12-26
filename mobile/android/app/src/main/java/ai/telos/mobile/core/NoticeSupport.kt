package ai.telos.mobile.core

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable
import java.time.ZoneId

/** 「到点也提醒我」的持久化排期，用于重启/后台进程被杀后恢复本机闹钟。 */
@Serializable
data class NoticeDuePlan(
    val id: String,
    val node: String = "",
    val name: String = "",
    val cron: String? = null,
    val timeZone: String? = null,
    val nextRunAt: Long? = null,
    val lastDeliveredAt: Long? = null
)

fun resolveNoticeZone(name: String?): ZoneId =
    runCatching {
        if (name.isNullOrBlank()) ZoneId.systemDefault() else ZoneId.of(name.trim())
    }.getOrElse { ZoneId.systemDefault() }

/** 将通知里的 targetMessage（含 approval-<id> 虚拟锚点）映射为聊天列表 item key。 */
fun noticeTargetLazyKey(target: String?): String? {
    if (target.isNullOrEmpty()) return null
    return if (target.startsWith("approval-")) "apr-" + target.removePrefix("approval-") else target
}

/**
 * ChatScreen 消费通知跳转目标的最小接入件（对应 iOS ChatTabView `.task(id: targetMessage)`）。
 * 回调里滚动到 noticeTargetLazyKey(target) 对应 item；延迟 350ms 等列表布局完成。
 */
@Composable
fun NoticeTargetMessageEffect(onTarget: (String) -> Unit) {
    val target = TelosNotices.targetMessage
    LaunchedEffect(target) {
        if (target.isNullOrEmpty()) return@LaunchedEffect
        delay(350)
        onTarget(target)
        TelosNotices.consumeTargetMessage(target)
    }
}