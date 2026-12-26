package ai.telos.mobile.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

private data class ConnectorPreset(
    val id: String,
    val name: String,
    val subtitle: String,
    val category: String,
    val defaultUrl: String,
    val requiresToken: Boolean,
    val tokenHint: String,
    val badge: String,
    val colors: List<Color>,
    val needsApprovalDefault: Boolean
)

private val ConnectorCatalog = listOf(
    ConnectorPreset("preset-deepwiki", "DeepWiki", "免密钥直连任意 GitHub 开源项目架构维基、源码脉络与深度技术问答", "精选", "https://mcp.deepwiki.com/mcp", false, "公开免密钥服务，点击下方连接即可立即启用", "DW", listOf(Color(0xFF2985F5), Color(0xFF1747B8)), false),
    ConnectorPreset("preset-github", "GitHub", "查看与管理代码仓库、Issue 跟进、Pull Request 审查及 Actions 工作流状态", "精选", "https://api.githubcopilot.com/mcp/", true, "填入 GitHub Personal Access Token", "GH", listOf(Color(0xFF2E3340), Color(0xFF14171F)), true),
    ConnectorPreset("preset-context7", "Context7 实时文档", "免密钥拉取最新框架与 SDK 官方文档（SwiftUI、React、Node、Python 等），告别过期代码", "精选", "https://mcp.context7.com/mcp", false, "免密钥即可直接连接（可选填 API Key 提升配额）", "C7", listOf(Color(0xFF14AD75), Color(0xFF0A7052)), false),
    ConnectorPreset("preset-notion", "Notion", "检索、阅读与整理你的 Notion 页面、个人知识库与数据库记录", "效率提升", "https://mcp.notion.com/mcp", true, "填入 Notion Internal Integration Secret", "N", listOf(Color(0xFF38383D), Color(0xFF1A1A1F)), true),
    ConnectorPreset("preset-exa", "Exa 联网深搜", "高质量全网语义搜索、网页正文提取、论文与最新行业动态检索", "效率提升", "https://mcp.exa.ai/mcp", true, "填入 Exa API Key", "EX", listOf(Color(0xFF3D5CF0), Color(0xFF6B2ED6)), false),
    ConnectorPreset("preset-linear", "Linear", "查询与更新团队研发任务、项目里程碑、周期看板与缺陷单", "效率提升", "https://mcp.linear.app/mcp", true, "填入 Linear Personal API Key", "LN", listOf(Color(0xFF5C61EB), Color(0xFF383BA8)), true),
    ConnectorPreset("preset-figma", "Figma", "读取设计稿图层结构、组件规范与视觉变量，辅助还原界面代码", "效率提升", "https://mcp.figma.com/mcp", true, "填入 Figma Personal Access Token", "F", listOf(Color(0xFFF24F2E), Color(0xFFA338E0)), false),
    ConnectorPreset("preset-huggingface", "Hugging Face", "检索开源大模型、数据集、Spaces 应用与最新 AI 论文前沿动态", "开发与云服务", "https://huggingface.co/mcp", false, "支持免密钥检索公开模型与论文（也可填入 HF Token 访问私有库）", "HF", listOf(Color(0xFFFAB81F), Color(0xFFEB7A14)), false),
    ConnectorPreset("preset-cloudflare", "Cloudflare", "查看与管理域名 DNS、Workers 服务、KV 存储及网络状态", "开发与云服务", "https://bindings.mcp.cloudflare.com/mcp", true, "填入 Cloudflare API Token", "CF", listOf(Color(0xFFF5821F), Color(0xFFE0540F)), true),
    ConnectorPreset("preset-supabase", "Supabase", "查询 Postgres 表结构、执行数据分析与管理后端项目状态", "开发与云服务", "https://mcp.supabase.com/mcp", true, "填入 Supabase Personal Access Token", "SB", listOf(Color(0xFF29C785), Color(0xFF127A52)), true),
    ConnectorPreset("preset-sentry", "Sentry", "追踪线上应用崩溃堆栈、高频异常告警与版本稳定性指标", "开发与云服务", "https://mcp.sentry.dev/mcp", true, "填入 Sentry User Auth Token", "ST", listOf(Color(0xFF7342C7), Color(0xFF3D2475)), false)
)

private fun cleanUrl(raw: String): String = raw.trim().trimEnd('/').lowercase()

private fun matchedConnectedServer(servers: List<ExternalServerView>, preset: ConnectorPreset): ExternalServerView? {
    val presetUrl = cleanUrl(preset.defaultUrl)
    return servers.firstOrNull { srv ->
        srv.id == preset.id
            || cleanUrl(srv.url) == presetUrl
            || srv.name.equals(preset.name, ignoreCase = true)
    }
}

private fun presetMatching(servers: ExternalServerView, preset: ConnectorPreset): Boolean {
    val srvUrl = cleanUrl(servers.url)
    return preset.id == servers.id
        || cleanUrl(preset.defaultUrl) == srvUrl
        || preset.name.equals(servers.name, ignoreCase = true)
}

@Composable
internal fun ConnectorsDirectoryScreen(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var search by remember { mutableStateOf("") }
    var tab by remember { mutableStateOf(0) } // 0 = 可连接, 1 = 已连接
    var selectedPreset by remember { mutableStateOf<ConnectorPreset?>(null) }
    var editingExternal by remember { mutableStateOf<ExternalServerView?>(null) }
    var showNewCustom by remember { mutableStateOf(false) }

    val connected = store.settings?.externalServers.orEmpty()
    val q = search.trim().lowercase()

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("连接器", onBack)
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Top Row: [🔍 搜索连接器] + Right [+] Custom MCP Button
            item {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .height(44.dp)
                            .telosGlassCapsule()
                            .padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(Icons.Rounded.Search, null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
                        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            if (search.isEmpty()) Text("搜索连接器", fontSize = 14.sp, color = tc.textSecondary)
                            BasicTextField(
                                value = search,
                                onValueChange = { search = it },
                                singleLine = true,
                                textStyle = TextStyle(fontSize = 14.sp, color = tc.textPrimary),
                                cursorBrush = SolidColor(tc.accent),
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                        if (search.isNotEmpty()) {
                            Icon(
                                Icons.Rounded.Cancel,
                                "清空搜索",
                                tint = tc.textSecondary,
                                modifier = Modifier.size(16.dp).clickable { search = "" }
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .telosGlassCapsule()
                            .clickable { showNewCustom = true },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(Icons.Rounded.Add, "手动添加自定义连接器", tint = tc.textPrimary, modifier = Modifier.size(22.dp))
                    }
                }
            }

            // Segmented Capsule Switcher: 可连接 | 已连接
            item {
                Row(modifier = Modifier.fillMaxWidth().telosGlassCapsule().padding(4.dp)) {
                    listOf("可连接", "已连接${if (connected.isNotEmpty()) " (${connected.size})" else ""}").forEachIndexed { idx, label ->
                        val active = tab == idx
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(38.dp)
                                .clip(CircleShape)
                                .background(if (active) tc.textPrimary.copy(alpha = 0.14f) else Color.Transparent)
                                .clickable { tab = idx },
                            contentAlignment = Alignment.Center
                        ) {
                            Text(label, fontSize = 14.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium, color = if (active) tc.textPrimary else tc.textSecondary)
                        }
                    }
                }
            }

            if (tab == 0) {
                val filtered = ConnectorCatalog.filter { q.isEmpty() || it.name.lowercase().contains(q) || it.subtitle.lowercase().contains(q) }
                if (filtered.isEmpty()) {
                    item(key = "empty-available") {
                        Column(
                            modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(vertical = 30.dp, horizontal = 20.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(Icons.Rounded.Search, null, tint = tc.textSecondary, modifier = Modifier.size(30.dp))
                            Text("未找到匹配的内置连接器", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                            Text("你可以点击搜索框右侧的 + 按钮，手动输入任意连接器地址接入", fontSize = 12.sp, color = tc.textSecondary, textAlign = TextAlign.Center)
                        }
                    }
                } else {
                    listOf("精选", "效率提升", "开发与云服务").forEach { category ->
                        val list = filtered.filter { it.category == category }
                        if (list.isNotEmpty()) {
                            item(key = "cat-$category") {
                                Text(
                                    category,
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = tc.textPrimary,
                                    modifier = Modifier.padding(start = 4.dp, top = 4.dp)
                                )
                            }
                            val featured = category == "精选"
                            items(list, key = { it.id }) { preset ->
                                val existing = matchedConnectedServer(connected, preset)
                                if (featured) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .telosGlassCard(20.dp)
                                            .clickable { if (existing != null) editingExternal = existing else selectedPreset = preset }
                                            .padding(horizontal = 16.dp, vertical = 15.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                                    ) {
                                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                Text(preset.name, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                                                when {
                                                    existing != null -> Text(
                                                        "已连接",
                                                        fontSize = 11.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                        color = TelosColors.StatusGreen,
                                                        modifier = Modifier
                                                            .clip(CircleShape)
                                                            .background(TelosColors.StatusGreen.copy(alpha = 0.15f))
                                                            .padding(horizontal = 6.dp, vertical = 2.dp)
                                                    )
                                                    !preset.requiresToken -> Text(
                                                        "免密钥",
                                                        fontSize = 11.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                        color = TelosColors.AccentCyan,
                                                        modifier = Modifier
                                                            .clip(CircleShape)
                                                            .background(TelosColors.AccentCyan.copy(alpha = 0.15f))
                                                            .padding(horizontal = 6.dp, vertical = 2.dp)
                                                    )
                                                }
                                            }
                                            Text(preset.subtitle, fontSize = 12.sp, color = tc.textSecondary, maxLines = 3, overflow = TextOverflow.Ellipsis)
                                        }
                                        Box(
                                            modifier = Modifier.size(58.dp).clip(RoundedCornerShape(16.dp)).background(Brush.linearGradient(preset.colors)),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(preset.badge, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                                        }
                                    }
                                } else {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .telosGlassCard(18.dp)
                                            .clickable { if (existing != null) editingExternal = existing else selectedPreset = preset }
                                            .padding(horizontal = 16.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                                    ) {
                                        Box(
                                            modifier = Modifier.size(38.dp).clip(RoundedCornerShape(10.dp)).background(Brush.linearGradient(preset.colors)),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(preset.badge, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                        }
                                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(preset.name, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                            Text(preset.subtitle, fontSize = 12.sp, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                        Text(
                                            if (existing != null) "查看" else "连接",
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = tc.accent
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                val list = connected.filter { q.isEmpty() || it.name.lowercase().contains(q) || it.description.lowercase().contains(q) || it.url.lowercase().contains(q) }
                if (list.isEmpty()) {
                    item {
                        Box(Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(28.dp), contentAlignment = Alignment.Center) {
                            Text(
                                if (search.isEmpty()) "尚未连接任何连接器，可在「可连接」中一键启用或点右上角 + 手动添加" else "没有匹配的已连接项",
                                fontSize = 13.sp,
                                color = tc.textSecondary,
                                textAlign = TextAlign.Center
                            )
                        }
                    }
                } else {
                    items(list, key = { it.id }) { srv ->
                        val matchedPreset = ConnectorCatalog.firstOrNull { presetMatching(srv, it) }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .telosGlassCard(18.dp)
                                .clickable { editingExternal = srv }
                                .padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            if (matchedPreset != null) {
                                Box(
                                    modifier = Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(Brush.linearGradient(matchedPreset.colors)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(matchedPreset.badge, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                }
                            } else {
                                Box(
                                    modifier = Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(Brush.linearGradient(listOf(Color(0xFFFF9500), Color(0xFFFF2D55)))),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        if (srv.kind == "device") Icons.Rounded.Computer else Icons.Rounded.ElectricalServices,
                                        null,
                                        tint = Color.White,
                                        modifier = Modifier.size(19.dp)
                                    )
                                }
                            }
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(srv.name, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                    Box(Modifier.size(7.dp).clip(CircleShape).background(if (srv.enabled) TelosColors.StatusGreen else tc.textSecondary.copy(alpha = 0.4f)))
                                }
                                Text(
                                    if (srv.tools.isEmpty()) srv.url else "已同步 ${srv.tools.size} 个工具 · ${srv.url}",
                                    fontSize = 12.sp,
                                    color = tc.textSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            Text("查看", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.accent)
                        }
                    }
                }
            }
        }
    }

    selectedPreset?.let { preset ->
        ConnectorQuickConnectDialog(preset = preset, store = store, onDismiss = { selectedPreset = null })
    }

    if (showNewCustom || editingExternal != null) {
        McpServerEditorDialog(
            existing = editingExternal,
            store = store,
            onDismiss = { showNewCustom = false; editingExternal = null },
            onDelete = { id ->
                val next = connected.filterNot { it.id == id }.map {
                    ExternalServerInput(it.id, it.kind, it.name, it.description, it.url, null, it.costTier, it.needsApproval, it.enabled)
                }
                scope.launch { store.applySettingsPatch(SettingsPatch(externalServers = next)) }
            }
        )
    }
}

@Composable
private fun ConnectorQuickConnectDialog(preset: ConnectorPreset, store: TelosStore, onDismiss: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var endpointUrl by remember(preset.id) { mutableStateOf(preset.defaultUrl) }
    var token by remember(preset.id) { mutableStateOf("") }
    var needsApproval by remember(preset.id) { mutableStateOf(preset.needsApprovalDefault) }
    var connecting by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("连接 ${preset.name}") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(preset.subtitle, fontSize = 12.sp, color = tc.textSecondary)
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it },
                    label = {
                        Text(
                            if (preset.requiresToken) "输入访问令牌 (Bearer Token / API Key)" else "访问令牌（可选，免密钥可直接留空）",
                            fontSize = 12.sp
                        )
                    },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = endpointUrl,
                    onValueChange = { endpointUrl = it },
                    label = { Text("服务地址", fontSize = 12.sp) },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(fontSize = 12.sp, fontFamily = FontFamily.Monospace),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("助手调用前需我批准", fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                    Switch(checked = needsApproval, onCheckedChange = { needsApproval = it })
                }
                Text(preset.tokenHint, fontSize = 11.sp, color = tc.textTertiary)
                errorMessage?.let { Text(it, fontSize = 12.sp, color = TelosColors.StatusRed) }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !connecting && (!preset.requiresToken || token.trim().isNotEmpty()),
                onClick = {
                    connecting = true
                    errorMessage = null
                    scope.launch {
                        val s = store.settings
                        val current = s?.externalServers.orEmpty()
                        val cleanedUrl = endpointUrl.trim().ifEmpty { preset.defaultUrl }
                        val cleanedToken = token.trim().ifEmpty { null }
                        val list = current.map {
                            ExternalServerInput(it.id, it.kind, it.name, it.description, it.url, null, it.costTier, it.needsApproval, it.enabled)
                        }.toMutableList()
                        val newEntry = ExternalServerInput(
                            id = preset.id,
                            kind = "mcp",
                            name = preset.name,
                            description = preset.subtitle,
                            url = cleanedUrl,
                            bearerToken = cleanedToken,
                            costTier = "low",
                            needsApproval = needsApproval,
                            enabled = true
                        )
                        val idx = list.indexOfFirst { it.id == preset.id || it.url == cleanedUrl }
                        if (idx >= 0) list[idx] = newEntry else list += newEntry
                        val saved = store.applySettingsPatch(SettingsPatch(externalServers = list))
                        if (!saved) {
                            connecting = false
                            errorMessage = "保存连接器配置失败，请重试"
                            return@launch
                        }
                        val probeRes = store.probeExternalConnector(preset.id, cleanedUrl, cleanedToken)
                        store.refreshSettings()
                        connecting = false
                        if (probeRes.ok) {
                            store.showToast("info", "已连接 ${preset.name}（${probeRes.tools.size} 个工具）")
                            onDismiss()
                        } else {
                            errorMessage = "已保存，但工具探测未通过：${probeRes.error ?: "请检查网络或令牌"}"
                        }
                    }
                }
            ) { Text(if (connecting) "正在连接并同步工具…" else "连接 ${preset.name}") }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !connecting) { Text("取消") } }
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun McpServerEditorDialog(
    existing: ExternalServerView?,
    store: TelosStore,
    onDismiss: () -> Unit,
    onDelete: (String) -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var kind by remember(existing) { mutableStateOf(existing?.kind ?: "mcp") }
    var name by remember(existing) { mutableStateOf(existing?.name.orEmpty()) }
    var desc by remember(existing) { mutableStateOf(existing?.description.orEmpty()) }
    var url by remember(existing) { mutableStateOf(existing?.url.orEmpty()) }
    var token by remember(existing) { mutableStateOf("") }
    var needsApproval by remember(existing) { mutableStateOf(existing?.needsApproval ?: true) }
    var enabled by remember(existing) { mutableStateOf(existing?.enabled ?: true) }
    var statusNote by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val syncedTools = remember(existing?.id, store.settings?.externalServers) {
        store.settings?.externalServers?.firstOrNull { it.id == existing?.id }?.tools ?: existing?.tools.orEmpty()
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(existing?.name ?: "手动添加连接器") },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text("取消") } },
                    actions = {
                        TextButton(
                            enabled = !busy && name.trim().isNotEmpty() && url.trim().isNotEmpty(),
                            onClick = {
                                busy = true
                                scope.launch {
                                    val list = store.settings?.externalServers.orEmpty().map {
                                        ExternalServerInput(it.id, it.kind, it.name, it.description, it.url, null, it.costTier, it.needsApproval, it.enabled)
                                    }.toMutableList()
                                    val item = ExternalServerInput(
                                        id = existing?.id,
                                        kind = kind,
                                        name = name.trim(),
                                        description = desc.trim(),
                                        url = url.trim(),
                                        bearerToken = token.trim().ifEmpty { null },
                                        costTier = "low",
                                        needsApproval = needsApproval,
                                        enabled = enabled
                                    )
                                    val idx = existing?.let { ex -> list.indexOfFirst { it.id == ex.id } } ?: -1
                                    if (idx >= 0) list[idx] = item else list += item
                                    val ok = store.applySettingsPatch(SettingsPatch(externalServers = list))
                                    busy = false
                                    if (ok) onDismiss()
                                }
                            }
                        ) { Text("保存") }
                    }
                )
            }
        ) { pad ->
            Column(
                modifier = Modifier.fillMaxSize().padding(pad).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = kind == "mcp", onClick = { kind = "mcp" }, label = { Text("标准工具插件") })
                    FilterChip(selected = kind == "device", onClick = { kind = "device" }, label = { Text("跨机执行节点") })
                }
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("扩展名称（如 GitHub MCP / 搜索服务）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it },
                    label = { Text("Streamable HTTP 地址") },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it },
                    label = { Text(if (existing?.hasToken == true) "已保存 Bearer Token（留空保持不变）" else "Bearer Token（可选）") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(value = desc, onValueChange = { desc = it }, label = { Text("用途说明（帮助助手理解何时调用）") }, modifier = Modifier.fillMaxWidth())

                Text("安全与连通测试", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("调用前需要人工批准", modifier = Modifier.weight(1f))
                    Switch(checked = needsApproval, onCheckedChange = { needsApproval = it })
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("启用该扩展", modifier = Modifier.weight(1f))
                    Switch(checked = enabled, onCheckedChange = { enabled = it })
                }

                FilledTonalButton(
                    enabled = !busy && url.trim().isNotEmpty(),
                    onClick = {
                        busy = true
                        scope.launch {
                            val res = store.probeExternalConnector(existing?.id, url.trim(), token.ifEmpty { null })
                            statusNote = if (res.ok) "探测成功：共发现 ${res.tools.size} 个工具（${res.latencyMs.toInt()}ms）" else "探测失败：${res.error ?: "未知错误"}"
                            store.refreshSettings()
                            busy = false
                        }
                    },
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) { Text("探测连通性并同步工具清单") }

                statusNote?.let { Text(it, fontSize = 12.sp, color = tc.textSecondary) }

                if (syncedTools.isNotEmpty()) {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(14.dp).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("已同步工具 (${syncedTools.size})", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                        syncedTools.forEach { tool ->
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(tool.name, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                                if (tool.description.isNotEmpty()) {
                                    Text(tool.description, fontSize = 11.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }

                if (existing != null) {
                    OutlinedButton(
                        onClick = { onDelete(existing.id); onDismiss() },
                        shape = CircleShape,
                        modifier = Modifier.fillMaxWidth()
                    ) { Text("断开并移除该连接器", color = TelosColors.StatusRed) }
                }
            }
        }
    }
}