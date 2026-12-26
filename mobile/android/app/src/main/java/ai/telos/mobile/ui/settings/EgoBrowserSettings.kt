package ai.telos.mobile.ui.settings

import kotlinx.coroutines.launch
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.TelosJson
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlin.math.roundToInt

// Independent models for Ego Lite browser host endpoints (kept local to settings UI).

@Serializable
internal data class EgoBrowserPreferences(
    val profile: String = "@default",
    val autoStart: Boolean = true,
    val idleMinutes: Int = 3,
    val quality: Int = 65
)

@Serializable
internal data class EgoBrowserProfile(
    val id: String = "",
    val name: String = ""
)

@Serializable
internal data class EgoBrowserStatus(
    val supported: Boolean? = null,
    val available: Boolean = false,
    val version: String = "",
    val running: Boolean = false,
    val profiles: List<EgoBrowserProfile> = emptyList(),
    val prefs: EgoBrowserPreferences = EgoBrowserPreferences()
)

private fun profileDisplayLabel(id: String, profiles: List<EgoBrowserProfile>): String = when (id) {
    "@default" -> "跟随 Ego Lite 默认设置"
    "" -> "停用浏览器"
    else -> profiles.firstOrNull { it.id == id }?.let { "${it.name} · ${it.id}" } ?: id
}

@Composable
internal fun EgoBrowserSettingsScreen(
    store: TelosStore,
    onBack: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current

    var status by remember { mutableStateOf<EgoBrowserStatus?>(null) }
    var prefs by remember { mutableStateOf(EgoBrowserPreferences()) }
    var profiles by remember { mutableStateOf<List<EgoBrowserProfile>>(emptyList()) }
    var info by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var showProfilePicker by remember { mutableStateOf(false) }

    suspend fun request(mode: String) {
        val api = store.api ?: run {
            info = "尚未连接主机"
            return
        }
        info = ""
        busy = true
        try {
            val bytes: ByteArray = when (mode) {
                "save" -> api.requestRaw(
                    "/api/settings/browser",
                    "POST",
                    TelosJson.encodeToString(prefs)
                )
                "test" -> api.requestRaw("/api/settings/browser/test", "POST")
                else -> api.requestRaw("/api/settings/browser")
            }
            val next = TelosJson.decodeFromString<EgoBrowserStatus>(String(bytes, Charsets.UTF_8))
            status = next
            if (mode == "test") {
                profiles = next.profiles
                info = "已连接，切换 Profile 后请保存"
            } else {
                prefs = next.prefs
                profiles = next.profiles
                if (mode == "save") {
                    info = "已保存"
                    store.showToast("info", "浏览器设置已保存")
                }
            }
        } catch (e: Throwable) {
            info = e.localizedMessage ?: "请求失败"
        } finally {
            busy = false
        }
    }

    LaunchedEffect(store.isPaired) {
        if (store.isPaired) request("load") else {
            status = null
            info = ""
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("浏览器", onBack)

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // MARK: 主机浏览器
            Column(
                modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("主机浏览器", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)

                if (!store.isPaired) {
                    Text("连接主机后可使用实时浏览器。", fontSize = 14.sp, color = tc.textSecondary)
                } else {
                    val st = status
                    if (st == null) {
                        if (busy) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                                Text("正在检测主机浏览器", fontSize = 14.sp, color = tc.textSecondary)
                            }
                        }
                    } else if (st.supported == false) {
                        Text("当前主机暂不支持实时浏览器。", fontSize = 14.sp, color = tc.textSecondary)
                    } else {
                        LabeledValueRow(
                            label = "Ego Lite",
                            value = if (st.available) st.version.ifEmpty { "已检测到" } else "未检测到",
                            valueColor = if (st.available) TelosColors.StatusGreen else tc.textSecondary
                        )
                        if (st.available) {
                            LabeledValueRow(
                                label = "运行状态",
                                value = if (st.running) "运行中" else "未运行",
                                valueColor = if (st.running) TelosColors.StatusGreen else tc.textSecondary
                            )
                            FilledTonalButton(
                                onClick = { scope.launch { request("test") } },
                                enabled = !busy,
                                shape = RoundedCornerShape(12.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("测试连接并列出 Profile") }
                        }
                    }
                }

                if (info.isNotEmpty()) {
                    Text(info, fontSize = 12.sp, color = tc.textSecondary)
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { uriHandler.openUri("https://www.egolite.ai/document/zh/docs/product-introduce") }
                        .padding(vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(Icons.Rounded.Language, null, tint = tc.accent, modifier = Modifier.size(16.dp))
                    Text("安装与首次配置", fontSize = 14.sp, color = tc.accent, modifier = Modifier.weight(1f))
                    Icon(Icons.Rounded.OpenInNew, null, tint = tc.accent, modifier = Modifier.size(14.dp))
                }

                if (store.isPaired) {
                    TextButton(
                        onClick = { scope.launch { request("load") } },
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("重新检测") }
                }
            }

            // MARK: 浏览器配置 + 后台运行（仅检测到 Ego Lite 可用时显示）
            val st = status
            if (store.isPaired && st != null && st.available) {
                Column(
                    modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text("浏览器配置", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(enabled = !busy) { showProfilePicker = true }
                            .background(tc.surfaceSecondary.copy(alpha = 0.55f))
                            .padding(horizontal = 12.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("Profile", fontSize = 11.sp, color = tc.textSecondary)
                            Text(
                                profileDisplayLabel(prefs.profile, profiles),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                color = tc.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Icon(Icons.Rounded.ExpandMore, null, tint = tc.textSecondary)
                    }

                    Text(
                        "默认跟随 Ego Lite。助手可使用所选 Profile 的登录状态浏览网页，网页内容可能发送给模型。",
                        fontSize = 12.sp,
                        color = tc.textTertiary
                    )
                }

                Column(
                    modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text("后台运行", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("按需启动 Ego Lite", fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                        Switch(
                            checked = prefs.autoStart,
                            onCheckedChange = { prefs = prefs.copy(autoStart = it) },
                            enabled = !busy
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "闲置回收 ${prefs.idleMinutes} 分钟",
                            fontSize = 15.sp,
                            color = tc.textPrimary,
                            modifier = Modifier.weight(1f)
                        )
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            IconButton(
                                onClick = { prefs = prefs.copy(idleMinutes = (prefs.idleMinutes - 1).coerceIn(1, 120)) },
                                enabled = !busy && prefs.idleMinutes > 1
                            ) {
                                Icon(Icons.Rounded.Remove, "减少闲置回收时间", modifier = Modifier.size(18.dp))
                            }
                            Text(
                                "${prefs.idleMinutes}",
                                fontSize = 15.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                color = tc.textPrimary,
                                modifier = Modifier.widthIn(min = 28.dp)
                            )
                            IconButton(
                                onClick = { prefs = prefs.copy(idleMinutes = (prefs.idleMinutes + 1).coerceIn(1, 120)) },
                                enabled = !busy && prefs.idleMinutes < 120
                            ) {
                                Icon(Icons.Rounded.Add, "增加闲置回收时间", modifier = Modifier.size(18.dp))
                            }
                        }
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("实时画质上限 ${prefs.quality}", fontSize = 15.sp, color = tc.textPrimary)
                        Slider(
                            value = prefs.quality.toFloat(),
                            onValueChange = { raw ->
                                val snapped = ((raw / 5f).roundToInt() * 5).coerceIn(30, 90)
                                prefs = prefs.copy(quality = snapped)
                            },
                            valueRange = 30f..90f,
                            steps = 11,
                            enabled = !busy
                        )
                    }
                }

                Button(
                    onClick = { scope.launch { request("save") } },
                    enabled = status != null && !busy,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.fillMaxWidth().height(46.dp)
                ) {
                    if (busy) {
                        CircularProgressIndicator(
                            strokeWidth = 2.dp,
                            color = Color.White,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(Modifier.width(8.dp))
                    }
                    Text("保存浏览器设置", fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }

    if (showProfilePicker) {
        val options = buildList {
            add("@default" to profileDisplayLabel("@default", profiles))
            add("" to profileDisplayLabel("", profiles))
            if (prefs.profile.isNotEmpty() && prefs.profile != "@default" && profiles.none { it.id == prefs.profile }) {
                add(prefs.profile to prefs.profile)
            }
            profiles.forEach { p -> add(p.id to profileDisplayLabel(p.id, profiles)) }
        }
        AlertDialog(
            onDismissRequest = { showProfilePicker = false },
            title = { Text("选择 Profile") },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    options.forEach { (id, label) ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable {
                                    prefs = prefs.copy(profile = id)
                                    showProfilePicker = false
                                }
                                .padding(horizontal = 8.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text(
                                label,
                                fontSize = 14.sp,
                                color = tc.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                            if (prefs.profile == id) {
                                Icon(Icons.Rounded.Check, null, tint = TelosColors.StatusGreen, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showProfilePicker = false }) { Text("取消") }
            }
        )
    }
}

@Composable
private fun LabeledValueRow(label: String, value: String, valueColor: Color) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
        Text(
            value,
            fontSize = 14.sp,
            color = valueColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}