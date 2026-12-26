package ai.telos.mobile.ui.spaces

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccessTime
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.BarChart
import androidx.compose.material.icons.rounded.Checklist
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.MenuBook
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StickyNote2
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material.icons.rounded.Widgets
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.GenerativeUISpaceSnapshot
import ai.telos.mobile.core.SpaceLocalStorage
import ai.telos.mobile.core.TelosSpaceSummary
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

internal fun spaceAccentColor(name: String?): Color = when ((name ?: "blue").lowercase()) {
    "cyan" -> TelosColors.AccentCyan
    "indigo" -> TelosColors.AccentIndigo
    "purple" -> TelosColors.AccentPurple
    "green" -> TelosColors.StatusGreen
    "amber" -> TelosColors.StatusOrange
    "rose" -> Color(0xFFFF375F)
    else -> TelosColors.AccentBlue
}

internal fun spaceIconVector(iconHint: String?): ImageVector {
    val raw = iconHint?.trim()?.lowercase().orEmpty()
    return when {
        raw.contains("server") || raw.contains("rack") -> Icons.Rounded.Dns
        raw.contains("credit") || raw.contains("card") || raw.contains("bill") -> Icons.Rounded.CreditCard
        raw.contains("checklist") || raw.contains("check") || raw.contains("habit") -> Icons.Rounded.Checklist
        raw.contains("ledger") || raw.contains("list") -> Icons.Rounded.Checklist
        raw.contains("chart") || raw.contains("bar") -> Icons.Rounded.BarChart
        raw.contains("clock") || raw.contains("schedule") || raw.contains("timer") -> Icons.Rounded.Schedule
        raw.contains("flame") || raw.contains("fire") -> Icons.Rounded.LocalFireDepartment
        raw.contains("star") -> Icons.Rounded.Star
        raw.contains("heart") -> Icons.Rounded.Favorite
        raw.contains("book") -> Icons.Rounded.MenuBook
        raw.contains("note") || raw.contains("memo") -> Icons.Rounded.StickyNote2
        raw.contains("bell") || raw.contains("notify") -> Icons.Rounded.Notifications
        raw.contains("globe") || raw.contains("web") || raw.contains("link") -> Icons.Rounded.Language
        raw.contains("folder") -> Icons.Rounded.Folder
        raw.contains("cloud") -> Icons.Rounded.Cloud
        raw.contains("shield") || raw.contains("lock") -> Icons.Rounded.Shield
        raw.contains("terminal") -> Icons.Rounded.Terminal
        raw.contains("db") || raw.contains("database") || raw.contains("storage") -> Icons.Rounded.Storage
        raw.contains("doc") || raw.contains("prompt") -> Icons.Rounded.Description
        raw.contains("app") || raw.contains("widget") -> Icons.Rounded.Widgets
        raw.contains("sparkle") || raw == "" -> Icons.Rounded.AutoAwesome
        else -> Icons.Rounded.GridView
    }
}

internal fun formatSpaceTime(epochMs: Double): String {
    return runCatching {
        SimpleDateFormat("MM/dd HH:mm", Locale.getDefault()).format(Date(epochMs.toLong()))
    }.getOrDefault("--")
}

/**
 * Space list card (used in SpacesTabScreen). Mirrors iOS spaceCardRow including context menu.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SpaceSummaryCard(
    space: TelosSpaceSummary,
    isRefreshing: Boolean,
    onOpen: () -> Unit,
    onRefresh: () -> Unit,
    onModify: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    val tint = spaceAccentColor(space.accent)
    var menuOpen by remember(space.id) { mutableStateOf(false) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 20.dp, tint = tint.copy(alpha = 0.05f), elevation = 4.dp)
            .combinedClickable(onClick = onOpen, onLongClick = { menuOpen = true })
            .padding(15.dp),
        verticalArrangement = Arrangement.spacedBy(11.dp)
    ) {
        Row(
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(tint.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = spaceIconVector(space.icon),
                    contentDescription = null,
                    tint = tint,
                    modifier = Modifier.size(22.dp)
                )
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = space.name,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    val badge = space.badge
                    if (!badge.isNullOrEmpty()) {
                        Text(
                            text = badge,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = tint,
                            maxLines = 1,
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(tint.copy(alpha = 0.14f))
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                    Box {
                        Box(
                            modifier = Modifier
                                .size(26.dp)
                                .clip(CircleShape)
                                .clickable { menuOpen = true },
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.MoreVert,
                                contentDescription = "更多操作",
                                tint = tc.textSecondary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                        DropdownMenu(
                            expanded = menuOpen,
                            onDismissRequest = { menuOpen = false }
                        ) {
                            DropdownMenuItem(
                                text = { Text("打开空间", fontSize = 14.sp) },
                                leadingIcon = { Icon(Icons.Rounded.OpenInNew, null, modifier = Modifier.size(18.dp)) },
                                onClick = { menuOpen = false; onOpen() }
                            )
                            DropdownMenuItem(
                                text = { Text(if (isRefreshing) "刷新中…" else "立即刷新数据", fontSize = 14.sp) },
                                leadingIcon = { Icon(Icons.Rounded.Refresh, null, modifier = Modifier.size(18.dp)) },
                                enabled = !isRefreshing,
                                onClick = { menuOpen = false; onRefresh() }
                            )
                            DropdownMenuItem(
                                text = { Text("让助手修改", fontSize = 14.sp) },
                                leadingIcon = { Icon(Icons.Rounded.AutoFixHigh, null, modifier = Modifier.size(18.dp)) },
                                onClick = { menuOpen = false; onModify() }
                            )
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text("删除空间", fontSize = 14.sp, color = TelosColors.StatusRed) },
                                leadingIcon = {
                                    Icon(
                                        Icons.Rounded.DeleteOutline,
                                        null,
                                        tint = TelosColors.StatusRed,
                                        modifier = Modifier.size(18.dp)
                                    )
                                },
                                onClick = { menuOpen = false; onDelete() }
                            )
                        }
                    }
                }

                val summary = space.summary
                if (!summary.isNullOrEmpty()) {
                    Text(
                        text = summary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        color = tc.textPrimary.copy(alpha = 0.88f),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                } else if (space.description.isNotEmpty()) {
                    Text(
                        text = space.description,
                        fontSize = 12.sp,
                        color = tc.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }

        val summary = space.summary
        if (!summary.isNullOrEmpty() && space.description.isNotEmpty()) {
            Text(
                text = space.description,
                fontSize = 11.sp,
                color = tc.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.AccessTime,
                    contentDescription = null,
                    tint = tc.textSecondary,
                    modifier = Modifier.size(12.dp)
                )
                Text(
                    text = "更新于 ${formatSpaceTime(space.dataUpdatedAt)}",
                    fontSize = 11.sp,
                    color = tc.textSecondary
                )
            }
            if (!space.autoRefreshCron.isNullOrEmpty()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Sync,
                        contentDescription = null,
                        tint = tc.textSecondary,
                        modifier = Modifier.size(12.dp)
                    )
                    Text("自动刷新", fontSize = 11.sp, color = tc.textSecondary)
                }
            }
            Spacer(Modifier.weight(1f))
            Row(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(tint.copy(alpha = 0.13f))
                    .clickable(enabled = !isRefreshing, onClick = onRefresh)
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                if (isRefreshing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(11.dp),
                        strokeWidth = 1.5.dp,
                        color = tint
                    )
                } else {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = null,
                        tint = tint,
                        modifier = Modifier.size(13.dp)
                    )
                }
                Text(
                    text = if (isRefreshing) "刷新中" else "刷新",
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = tint
                )
            }
        }
    }
}

/**
 * Compact Space card for chat `space_card` Generative UI payloads.
 * Integrators can render it directly from GenerativeUIPayload.space.
 */
@Composable
fun SpaceChatCard(
    snapshot: GenerativeUISpaceSnapshot,
    store: TelosStore,
    modifier: Modifier = Modifier,
    onOpen: ((String) -> Unit)? = null
) {
    val tc = LocalTelosColors.current
    val controller = remember(store) { store.spacesController }
    val live = controller.spacesById[SpaceLocalStorage.sanitizeId(snapshot.id)]
    val tint = spaceAccentColor(snapshot.accent ?: live?.accent)
    val icon = spaceIconVector(snapshot.icon ?: live?.icon)
    val title = live?.name ?: snapshot.name
    val subtitle = snapshot.summary ?: live?.summary ?: snapshot.description ?: live?.description.orEmpty()
    val badge = snapshot.badge ?: live?.badge ?: "v${snapshot.version ?: live?.version ?: 1}"

    Column(
        modifier = modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 18.dp, tint = tint.copy(alpha = 0.08f), elevation = 4.dp)
            .clickable { onOpen?.invoke(snapshot.id) ?: controller.openSpace(snapshot.id) }
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(tint.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, null, tint = tint, modifier = Modifier.size(21.dp))
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = title,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Text(
                        text = badge,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tint,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(tint.copy(alpha = 0.14f))
                            .padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
                if (subtitle.isNotBlank()) {
                    Text(
                        text = subtitle,
                        fontSize = 12.sp,
                        color = tc.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            val ts = snapshot.dataUpdatedAt ?: live?.dataUpdatedAt
            if (ts != null && ts > 0) {
                Text(
                    text = "更新于 ${formatSpaceTime(ts)}",
                    fontSize = 11.sp,
                    color = tc.textSecondary,
                    modifier = Modifier.weight(1f)
                )
            } else {
                Spacer(Modifier.weight(1f))
            }
            Row(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(tint.copy(alpha = 0.13f))
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text("打开空间", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = tint)
                Icon(Icons.Rounded.OpenInNew, null, tint = tint, modifier = Modifier.size(12.dp))
            }
        }
    }
}