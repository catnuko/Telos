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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.connect.GeneratePairQrDialog
import ai.telos.mobile.ui.connect.QrScannerDialog
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

private enum class SettingsPage {
    ROOT, HOST_CONNECTION, REMOTE_ROUTES, MODELS, CONNECTORS, GUARDRAILS
}

@Composable
fun SettingsTabScreen(
    store: TelosStore,
    modifier: Modifier = Modifier
) {
    var page by remember { mutableStateOf(SettingsPage.ROOT) }

    LaunchedEffect(Unit) {
        store.refreshSettings()
        store.refreshDevices()
    }

    Box(modifier = modifier.fillMaxSize()) {
        LiquidAmbientBackdrop()

        when (page) {
            SettingsPage.ROOT -> SettingsRootList(store = store, onNavigate = { page = it })
            SettingsPage.HOST_CONNECTION -> HostAndConnectionScreen(
                store = store,
                onBack = { page = SettingsPage.ROOT },
                onOpenRemoteConfig = { page = SettingsPage.REMOTE_ROUTES }
            )
            SettingsPage.REMOTE_ROUTES -> RemoteRouteConfigScreen(
                store = store,
                onBack = { page = SettingsPage.HOST_CONNECTION }
            )
            SettingsPage.MODELS -> ModelsSettingsScreen(
                store = store,
                onBack = { page = SettingsPage.ROOT }
            )
            SettingsPage.CONNECTORS -> ConnectorsDirectoryScreen(
                store = store,
                onBack = { page = SettingsPage.ROOT }
            )
            SettingsPage.GUARDRAILS -> GuardrailsSettingsScreen(
                store = store,
                onBack = { page = SettingsPage.ROOT }
            )
        }
    }
}

@Composable
private fun SettingsRootList(store: TelosStore, onNavigate: (SettingsPage) -> Unit) {
    val tc = LocalTelosColors.current
    val connectionSummary = when {
        !store.isPaired -> "仅手机本机"
        !store.wsConnected -> "重连中…"
        else -> store.activeRoute?.shortBadge ?: "已连接"
    }
    val connectionDot = when {
        !store.isPaired -> TelosColors.StatusGray
        store.wsConnected -> TelosColors.StatusGreen
        else -> TelosColors.StatusOrange
    }
    val defaultModelName = remember(store.settings, store.meta) {
        val s = store.settings
        if (s == null || s.models.isEmpty()) store.meta?.model ?: "未配置"
        else s.models.firstOrNull { it.id == s.defaultModelId }?.name
            ?: s.models.firstOrNull { it.enabled }?.name
            ?: s.models.first().name
    }
    val mcpSummary = remember(store.settings) {
        val list = store.settings?.externalServers ?: return@remember "查看"
        if (list.isEmpty()) "未连接" else "${list.count { it.enabled }} 个已连接"
    }
    val guardrailsSummary = remember(store.settings, store.meta) {
        val preset = store.settings?.budgetPreset ?: store.meta?.budgetPreset ?: BudgetPreset.BALANCED
        val ap = store.settings?.approval ?: store.meta?.approval ?: "ask"
        "${preset.label} · ${if (ap == "ask") "需审批" else "自动"}"
    }

    // Exact 4 Level-1 Entries (zero duplicate device or assistant/memory menus)
    LazyColumn(
        modifier = Modifier.fillMaxSize().statusBarsPadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item { Text("设置", fontSize = 30.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary) }

        item {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                SettingsNavRow(
                    icon = Icons.Rounded.Computer,
                    iconColor = TelosColors.AccentBlue,
                    title = "主机与连接",
                    trailingText = connectionSummary,
                    dotColor = connectionDot,
                    onClick = { onNavigate(SettingsPage.HOST_CONNECTION) }
                )
            }
        }

        item {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                SettingsNavRow(
                    icon = Icons.Rounded.Memory,
                    iconColor = TelosColors.AccentIndigo,
                    title = "模型接口",
                    trailingText = defaultModelName,
                    onClick = { onNavigate(SettingsPage.MODELS) }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 58.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                SettingsNavRow(
                    icon = Icons.Rounded.ElectricalServices,
                    iconColor = TelosColors.StatusOrange,
                    title = "连接器",
                    trailingText = mcpSummary,
                    onClick = { onNavigate(SettingsPage.CONNECTORS) }
                )
            }
        }

        item {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                SettingsNavRow(
                    icon = Icons.Rounded.Shield,
                    iconColor = TelosColors.StatusGreen,
                    title = "预算与安全护栏",
                    trailingText = guardrailsSummary,
                    onClick = { onNavigate(SettingsPage.GUARDRAILS) }
                )
            }
        }

        item {
            Box(Modifier.fillMaxWidth().padding(top = 6.dp), contentAlignment = Alignment.Center) {
                Text(
                    "Telos v${store.settings?.version ?: store.meta?.version ?: "0.1.0"}",
                    fontSize = 11.sp,
                    color = tc.textTertiary
                )
            }
        }
    }
}

@Composable
private fun SettingsNavRow(
    icon: ImageVector,
    iconColor: Color,
    title: String,
    trailingText: String,
    dotColor: Color? = null,
    onClick: () -> Unit
) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(
            modifier = Modifier
                .size(30.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Brush.verticalGradient(listOf(iconColor.copy(alpha = 0.9f), iconColor))),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, null, tint = Color.White, modifier = Modifier.size(16.dp))
        }
        Text(title, fontSize = 16.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
        if (dotColor != null) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor))
        }
        Text(trailingText, fontSize = 14.sp, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun SubPageHeader(title: String, onBack: () -> Unit, trailing: (@Composable () -> Unit)? = null) {
    val tc = LocalTelosColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(onClick = onBack) {
            Icon(Icons.Rounded.ArrowBackIosNew, "返回", tint = tc.textPrimary, modifier = Modifier.size(19.dp))
        }
        Text(title, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary, modifier = Modifier.weight(1f))
        trailing?.invoke()
    }
}

// MARK: - Level 2 (1): 主机与连接

@Composable
private fun HostAndConnectionScreen(
    store: TelosStore,
    onBack: () -> Unit,
    onOpenRemoteConfig: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var showScanner by remember { mutableStateOf(false) }
    var showPairQr by remember { mutableStateOf(false) }
    var manualAddress by remember { mutableStateOf("") }
    var connectError by remember { mutableStateOf<String?>(null) }

    val orderedRoutes = remember(store.savedRoutes) {
        store.savedRoutes.sortedWith(compareBy({ it.tierRank }, { it.priority }))
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("主机与连接", onBack)
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            if (!store.isPaired) {
                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(TelosColors.StatusGray))
                            Text("仅在手机本机独立运行", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        }
                        Text(
                            "当前无需安装电脑服务端，对话、个人记忆、事务、动态资源与云端连接器均在手机本地运行。随时连上电脑即可解锁终端编译、桌面实时浏览器接管与 24 小时后台值守。",
                            fontSize = 12.sp,
                            color = tc.textSecondary
                        )
                    }
                }
                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("连接主电脑", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        Button(
                            onClick = { showScanner = true },
                            enabled = !store.isConnecting,
                            shape = CircleShape,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Icon(Icons.Rounded.QrCodeScanner, null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text("扫描电脑端配对二维码（推荐）")
                        }
                        OutlinedTextField(
                            value = manualAddress,
                            onValueChange = { manualAddress = it },
                            placeholder = { Text("http://192.168.1.12:8787 或 https://...", fontSize = 12.sp) },
                            singleLine = true,
                            textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp),
                            modifier = Modifier.fillMaxWidth()
                        )
                        connectError?.let { Text(it, fontSize = 12.sp, color = TelosColors.StatusRed) }
                        FilledTonalButton(
                            onClick = { scope.launch { connectError = store.connectWithScanOrInput(manualAddress) } },
                            enabled = !store.isConnecting && manualAddress.trim().isNotEmpty(),
                            shape = CircleShape,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(if (store.isConnecting) "正在连接电脑…" else "连接这台电脑")
                        }
                    }
                }
                if (orderedRoutes.isNotEmpty()) {
                    item {
                        Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("曾连接过的电脑通道（点按直连）", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                            orderedRoutes.forEach { r ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !store.isConnecting) {
                                            scope.launch { connectError = store.connectWithScanOrInput(r.url) }
                                        }
                                        .padding(vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(r.shortBadge, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                        Text(r.url, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1)
                                    }
                                    Icon(Icons.Rounded.Bolt, null, tint = tc.accent)
                                }
                            }
                        }
                    }
                }
            } else {
                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(if (store.wsConnected) TelosColors.StatusGreen else TelosColors.StatusOrange))
                            Column(Modifier.weight(1f)) {
                                Text(store.activeRoute?.shortBadge ?: "当前主电脑", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                                Text(store.activeOrigin, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1)
                            }
                            FilledTonalButton(onClick = { scope.launch { store.reprobeAndSwitchIfBetter(true) } }, shape = CircleShape) {
                                Text("自动优选", fontSize = 12.sp)
                            }
                        }
                        store.settings?.workspace?.takeIf { it.isNotEmpty() }?.let { ws ->
                            Text("工作区：$ws", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }

                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("连接通道（局域网 → Tailscale → 公网隧道 → 远程中继）", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                        orderedRoutes.forEach { r ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { scope.launch { store.switchManually(r) } }
                                    .padding(vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(r.shortBadge, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                    Text(r.url, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1)
                                }
                                if (r.url == store.activeOrigin) Icon(Icons.Rounded.CheckCircle, null, tint = TelosColors.StatusGreen)
                            }
                        }
                        HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.14f))
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable(onClick = onOpenRemoteConfig).padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("配置公网隧道与中继服务器", fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                            Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary)
                        }
                    }
                }

                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("登录在这台主电脑上的终端 (${maxOf(1, store.connectedDevices.size)})", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                        store.connectedDevices.forEach { dev ->
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                                Column(Modifier.weight(1f)) {
                                    Text("${dev.name}${if (dev.isCurrent) "（本机）" else ""}", fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                    Text("${dev.ip} · ${if (dev.online) "在线" else "最近活跃"}", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary)
                                }
                                if (!dev.isCurrent) {
                                    TextButton(onClick = { scope.launch { store.kickDevice(dev.id) } }) { Text("移除", color = TelosColors.StatusRed, fontSize = 12.sp) }
                                }
                            }
                        }
                        TextButton(onClick = { showPairQr = true }) {
                            Icon(Icons.Rounded.QrCode2, null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("生成配对二维码（让其他手机或平板连入）")
                        }
                    }
                }

                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        TextButton(onClick = { scope.launch { store.syncStandaloneDataToHost() } }, modifier = Modifier.fillMaxWidth()) {
                            Text("将手机单机沉淀的资源与档案合并到这台电脑")
                        }
                        TextButton(onClick = { showScanner = true }, modifier = Modifier.fillMaxWidth()) {
                            Text("扫码切换到另一台主电脑")
                        }
                        TextButton(onClick = { store.disconnectHost() }, modifier = Modifier.fillMaxWidth()) {
                            Text("断开电脑，切回仅手机本机运行", color = TelosColors.StatusRed)
                        }
                    }
                }
            }
        }
    }

    if (showScanner) {
        QrScannerDialog(
            onScan = { scanned ->
                showScanner = false
                scope.launch {
                    val err = store.connectWithScanOrInput(scanned)
                    if (err != null) store.showToast("error", err)
                }
            },
            onDismiss = { showScanner = false }
        )
    }
    if (showPairQr) {
        GeneratePairQrDialog(store = store, onDismiss = { showPairQr = false })
    }
}

@Composable
private fun RemoteRouteConfigScreen(store: TelosStore, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val s = store.settings
    var lanEnabled by remember(s) { mutableStateOf(s?.lanEnabled ?: true) }
    var publicUrl by remember(s) { mutableStateOf(s?.publicUrl.orEmpty()) }
    var relayEnabled by remember(s) { mutableStateOf(s?.relay?.enabled ?: false) }
    var relayUrl by remember(s) { mutableStateOf(s?.relay?.relayServerUrl.orEmpty()) }
    var relayToken by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("公网隧道与远程中继", onBack) {
            TextButton(
                enabled = !saving,
                onClick = {
                    saving = true
                    scope.launch {
                        val ok = store.applySettingsPatch(
                            SettingsPatch(
                                lanEnabled = lanEnabled,
                                publicUrl = publicUrl.trim(),
                                relayEnabled = relayEnabled,
                                relayServerUrl = relayUrl.trim(),
                                relayAuthToken = relayToken.trim().ifEmpty { null }
                            )
                        )
                        saving = false
                        if (ok) onBack()
                    }
                }
            ) { Text("保存") }
        }
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(modifier = Modifier.fillMaxWidth().telosGlassCard(16.dp).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("允许局域网与 Tailscale 直连", modifier = Modifier.weight(1f))
                Switch(checked = lanEnabled, onCheckedChange = { lanEnabled = it })
            }
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(16.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("公网 HTTPS 隧道（出门在外优先）", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                OutlinedTextField(value = publicUrl, onValueChange = { publicUrl = it }, placeholder = { Text("https://telos-home.example.com") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            }
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(16.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("启用 Telos Relay 远程中继（互为备份）", modifier = Modifier.weight(1f), fontSize = 14.sp)
                    Switch(checked = relayEnabled, onCheckedChange = { relayEnabled = it })
                }
                OutlinedTextField(value = relayUrl, onValueChange = { relayUrl = it }, label = { Text("Relay 服务器地址") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = relayToken, onValueChange = { relayToken = it }, label = { Text("Relay 认证 Token（留空不改）") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
            }
        }
    }
}

// MARK: - Level 2 (2): 模型接口

@Composable
private fun ModelsSettingsScreen(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var editingModel by remember { mutableStateOf<ModelEndpointView?>(null) }
    var showNewModel by remember { mutableStateOf(false) }

    val models = store.settings?.models.orEmpty()
    val defId = store.settings?.defaultModelId

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("模型接口", onBack) {
            IconButton(onClick = { showNewModel = true }) {
                Icon(Icons.Rounded.Add, "添加模型接口", tint = tc.textPrimary)
            }
        }
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (models.isEmpty()) {
                item {
                    Column(
                        modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(28.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Rounded.Memory, null, tint = tc.textSecondary, modifier = Modifier.size(34.dp))
                        Text("尚未配置模型接口", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        Button(onClick = { showNewModel = true }, shape = CircleShape) { Text("添加 OpenAI / Anthropic / 本地网关") }
                    }
                }
            } else {
                items(models, key = { it.id }) { m ->
                    val isDef = m.id == defId
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(18.dp)
                            .clickable { editingModel = m }
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(m.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary, modifier = Modifier.weight(1f))
                            if (isDef) {
                                Text("默认", fontSize = 11.sp, color = TelosColors.AccentBlue, fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.clip(CircleShape).background(TelosColors.AccentBlue.copy(alpha = 0.14f)).padding(horizontal = 8.dp, vertical = 2.dp))
                            }
                            Text(m.tier, fontSize = 11.sp, color = tc.textSecondary)
                        }
                        Text("${m.protocolType} · ${m.model}", fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary)
                        Text(m.baseUrl, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textTertiary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (!isDef) {
                                TextButton(onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(defaultModelId = m.id)) } }) {
                                    Text("设为默认", fontSize = 12.sp)
                                }
                            }
                            Spacer(Modifier.weight(1f))
                            TextButton(onClick = {
                                val next = models.filterNot { it.id == m.id }.map {
                                    ModelEndpointInput(it.id, it.name, it.protocolType, it.baseUrl, null, it.model, it.tier, it.enabled, it.availableModels)
                                }
                                scope.launch { store.applySettingsPatch(SettingsPatch(models = next)) }
                            }) { Text("删除", color = TelosColors.StatusRed, fontSize = 12.sp) }
                        }
                    }
                }
            }
        }
    }

    if (showNewModel || editingModel != null) {
        ModelEndpointEditorDialog(
            existing = editingModel,
            store = store,
            onDismiss = { showNewModel = false; editingModel = null }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ModelEndpointEditorDialog(
    existing: ModelEndpointView?,
    store: TelosStore,
    onDismiss: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var name by remember(existing) { mutableStateOf(existing?.name.orEmpty()) }
    var protocolType by remember(existing) { mutableStateOf(existing?.protocolType ?: "openai") }
    var baseUrl by remember(existing) { mutableStateOf(existing?.baseUrl ?: "https://api.openai.com/v1") }
    var apiKey by remember(existing) { mutableStateOf("") }
    var model by remember(existing) { mutableStateOf(existing?.model.orEmpty()) }
    var tier by remember(existing) { mutableStateOf(existing?.tier ?: "balanced") }
    var enabled by remember(existing) { mutableStateOf(existing?.enabled ?: true) }
    var discovered by remember(existing) { mutableStateOf(existing?.availableModels.orEmpty()) }
    var statusNote by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(if (existing == null) "添加模型接口" else "编辑模型接口") },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text("取消") } },
                    actions = {
                        TextButton(
                            enabled = !busy && model.trim().isNotEmpty() && baseUrl.trim().isNotEmpty(),
                            onClick = {
                                busy = true
                                scope.launch {
                                    val list = store.settings?.models.orEmpty().map {
                                        ModelEndpointInput(it.id, it.name, it.protocolType, it.baseUrl, null, it.model, it.tier, it.enabled, it.availableModels)
                                    }.toMutableList()
                                    val item = ModelEndpointInput(
                                        id = existing?.id,
                                        name = name.trim().ifEmpty { model.trim() },
                                        protocolType = protocolType,
                                        baseUrl = baseUrl.trim(),
                                        apiKey = apiKey.trim().ifEmpty { null },
                                        model = model.trim(),
                                        tier = tier,
                                        enabled = enabled,
                                        availableModels = discovered
                                    )
                                    val idx = existing?.let { ex -> list.indexOfFirst { it.id == ex.id } } ?: -1
                                    if (idx >= 0) list[idx] = item else list += item
                                    val ok = store.applySettingsPatch(SettingsPatch(models = list))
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
                    FilterChip(selected = protocolType == "openai", onClick = { protocolType = "openai" }, label = { Text("OpenAI 兼容") })
                    FilterChip(selected = protocolType == "anthropic", onClick = { protocolType = "anthropic" }, label = { Text("Anthropic 兼容") })
                }
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("显示名称（如 本地网关 / DeepSeek）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = baseUrl, onValueChange = { baseUrl = it }, label = { Text("Base URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = { Text(if (existing?.hasApiKey == true) "已保存密钥（${existing.apiKeyMask}，留空不改）" else "API Key") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(value = model, onValueChange = { model = it }, label = { Text("模型 ID（如 gpt-4o / claude-sonnet-4）") }, singleLine = true, modifier = Modifier.fillMaxWidth())

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(
                        enabled = !busy,
                        onClick = {
                            busy = true
                            scope.launch {
                                val res = store.discoverModelOptions(protocolType, baseUrl, apiKey.ifEmpty { null }, existing?.id)
                                if (res.ok) {
                                    discovered = res.models
                                    if (model.isEmpty()) res.models.firstOrNull()?.let { model = it.id }
                                    statusNote = "成功发现 ${res.models.size} 个可用模型（${res.latencyMs.toInt()}ms）"
                                } else statusNote = res.error ?: "未发现可用模型"
                                busy = false
                            }
                        }
                    ) { Text("拉取模型列表", fontSize = 12.sp) }

                    FilledTonalButton(
                        enabled = !busy && model.trim().isNotEmpty(),
                        onClick = {
                            busy = true
                            scope.launch {
                                val res = store.testModelEndpoint(protocolType, baseUrl, apiKey.ifEmpty { null }, existing?.id, model.trim())
                                statusNote = if (res.ok) "连通正常（${res.latencyMs.toInt()}ms）：${res.reply ?: "OK"}" else "测试失败：${res.error ?: "未知错误"}"
                                busy = false
                            }
                        }
                    ) { Text("测试连通性", fontSize = 12.sp) }
                }

                if (discovered.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                        discovered.take(6).forEach { opt ->
                            AssistChip(onClick = { model = opt.id }, label = { Text(opt.id.take(16), fontSize = 11.sp) })
                        }
                    }
                }

                statusNote?.let { Text(it, fontSize = 12.sp, color = LocalTelosColors.current.textSecondary) }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("fast" to "轻量", "balanced" to "均衡", "strong" to "深度").forEach { (k, lbl) ->
                        FilterChip(selected = tier == k, onClick = { tier = k }, label = { Text(lbl) })
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("启用该模型接口", modifier = Modifier.weight(1f))
                    Switch(checked = enabled, onCheckedChange = { enabled = it })
                }
            }
        }
    }
}

// MARK: - Level 2 (3): 连接器目录 (搜索框 + 右侧加号 + 可连接/已连接 + 11 个精选预设)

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
    ConnectorPreset("preset-deepwiki", "DeepWiki", "免密钥直连任意 GitHub 开源项目架构维基与深度技术问答", "精选", "https://mcp.deepwiki.com/mcp", false, "公开免密钥服务，点击连接即可启用", "DW", listOf(Color(0xFF2985F5), Color(0xFF1747B8)), false),
    ConnectorPreset("preset-github", "GitHub", "查看与管理代码仓库、Issue、Pull Request 及 Actions 状态", "精选", "https://api.githubcopilot.com/mcp/", true, "填入 GitHub Personal Access Token", "GH", listOf(Color(0xFF2E3340), Color(0xFF14171F)), true),
    ConnectorPreset("preset-context7", "Context7 实时文档", "免密钥拉取最新框架与 SDK 官方文档，告别过期代码", "精选", "https://mcp.context7.com/mcp", false, "免密钥直接连接（可选填 API Key）", "C7", listOf(Color(0xFF14AD75), Color(0xFF0A7052)), false),
    ConnectorPreset("preset-notion", "Notion", "检索、阅读与整理你的 Notion 页面、知识库与数据库", "效率提升", "https://mcp.notion.com/mcp", true, "填入 Notion Internal Integration Secret", "N", listOf(Color(0xFF38383D), Color(0xFF1A1A1F)), true),
    ConnectorPreset("preset-exa", "Exa 联网深搜", "高质量全网语义搜索、网页正文提取与论文检索", "效率提升", "https://mcp.exa.ai/mcp", true, "填入 Exa API Key", "EX", listOf(Color(0xFF3D5CF0), Color(0xFF6B2ED6)), false),
    ConnectorPreset("preset-linear", "Linear", "查询与更新团队研发任务、项目里程碑与缺陷单", "效率提升", "https://mcp.linear.app/mcp", true, "填入 Linear Personal API Key", "LN", listOf(Color(0xFF5C61EB), Color(0xFF383BA8)), true),
    ConnectorPreset("preset-figma", "Figma", "读取设计稿图层结构、组件规范与视觉变量", "效率提升", "https://mcp.figma.com/mcp", true, "填入 Figma Personal Access Token", "F", listOf(Color(0xFFF24F2E), Color(0xFFA338E0)), false),
    ConnectorPreset("preset-huggingface", "Hugging Face", "检索开源大模型、数据集、Spaces 与最新 AI 论文", "开发与云服务", "https://huggingface.co/mcp", false, "支持免密钥检索公开模型（可选填 HF Token）", "HF", listOf(Color(0xFFFAB81F), Color(0xFFEB7A14)), false),
    ConnectorPreset("preset-cloudflare", "Cloudflare", "查看与管理域名 DNS、Workers 服务与 KV 存储", "开发与云服务", "https://bindings.mcp.cloudflare.com/mcp", true, "填入 Cloudflare API Token", "CF", listOf(Color(0xFFF5821F), Color(0xFFE0540F)), true),
    ConnectorPreset("preset-supabase", "Supabase", "查询 Postgres 表结构、数据分析与后端项目状态", "开发与云服务", "https://mcp.supabase.com/mcp", true, "填入 Supabase Personal Access Token", "SB", listOf(Color(0xFF29C785), Color(0xFF127A52)), true),
    ConnectorPreset("preset-sentry", "Sentry", "追踪线上应用崩溃堆栈、高频异常告警与稳定性指标", "开发与云服务", "https://mcp.sentry.dev/mcp", true, "填入 Sentry User Auth Token", "ST", listOf(Color(0xFF7342C7), Color(0xFF3D2475)), false)
)

@Composable
private fun ConnectorsDirectoryScreen(store: TelosStore, onBack: () -> Unit) {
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
                val list = ConnectorCatalog.filter { q.isEmpty() || it.name.lowercase().contains(q) || it.subtitle.lowercase().contains(q) }
                items(list, key = { it.id }) { preset ->
                    val existing = connected.firstOrNull { it.id == preset.id || it.url.equals(preset.defaultUrl, true) || it.name.equals(preset.name, true) }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(18.dp)
                            .clickable { if (existing != null) editingExternal = existing else selectedPreset = preset }
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Box(
                            modifier = Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(Brush.linearGradient(preset.colors)),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(preset.badge, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(preset.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                            Text(preset.subtitle, fontSize = 12.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        Text(
                            text = if (existing != null) "已连接" else "连接",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = if (existing != null) TelosColors.StatusGreen else tc.accent,
                            modifier = Modifier
                                .clip(CircleShape)
                                .background((if (existing != null) TelosColors.StatusGreen else tc.accent).copy(alpha = 0.14f))
                                .padding(horizontal = 10.dp, vertical = 5.dp)
                        )
                    }
                }
            } else {
                val list = connected.filter { q.isEmpty() || it.name.lowercase().contains(q) || it.url.lowercase().contains(q) }
                if (list.isEmpty()) {
                    item {
                        Box(Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(28.dp), contentAlignment = Alignment.Center) {
                            Text("暂未连接任何 MCP 连接器，可在「可连接」中一键接入或点右上角 + 手动添加。", fontSize = 13.sp, color = tc.textSecondary)
                        }
                    }
                } else {
                    items(list, key = { it.id }) { srv ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .telosGlassCard(18.dp)
                                .clickable { editingExternal = srv }
                                .padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Icon(Icons.Rounded.ElectricalServices, null, tint = if (srv.enabled) TelosColors.StatusGreen else tc.textSecondary)
                            Column(Modifier.weight(1f)) {
                                Text(srv.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                                Text(srv.url, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1)
                            }
                            Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary)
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
    val scope = rememberCoroutineScope()
    var token by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("连接 ${preset.name}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(preset.subtitle, fontSize = 13.sp)
                Text(preset.defaultUrl, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = LocalTelosColors.current.textSecondary)
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it },
                    label = { Text(preset.tokenHint, fontSize = 12.sp) },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            TextButton(
                enabled = !busy && (!preset.requiresToken || token.trim().isNotEmpty()),
                onClick = {
                    busy = true
                    scope.launch {
                        val list = store.settings?.externalServers.orEmpty().map {
                            ExternalServerInput(it.id, it.kind, it.name, it.description, it.url, null, it.costTier, it.needsApproval, it.enabled)
                        } + ExternalServerInput(
                            id = preset.id,
                            kind = "mcp",
                            name = preset.name,
                            description = preset.subtitle,
                            url = preset.defaultUrl,
                            bearerToken = token.trim().ifEmpty { null },
                            needsApproval = preset.needsApprovalDefault,
                            enabled = true
                        )
                        val ok = store.applySettingsPatch(SettingsPatch(externalServers = list))
                        busy = false
                        if (ok) onDismiss()
                    }
                }
            ) { Text(if (busy) "连接中…" else "立即连接") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } }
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
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("扩展名称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = url, onValueChange = { url = it }, label = { Text("Streamable HTTP 地址") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = token, onValueChange = { token = it }, label = { Text(if (existing?.hasToken == true) "已保存 Bearer Token（留空不改）" else "Bearer Token（可选）") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = desc, onValueChange = { desc = it }, label = { Text("用途说明") }, modifier = Modifier.fillMaxWidth())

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
                            statusNote = if (res.ok) "探测成功：发现 ${res.tools.size} 个工具（${res.latencyMs.toInt()}ms）" else "探测失败：${res.error}"
                            busy = false
                        }
                    },
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) { Text("探测连通性并同步工具清单") }

                statusNote?.let { Text(it, fontSize = 12.sp, color = LocalTelosColors.current.textSecondary) }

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

// MARK: - Level 2 (4): 预算与安全护栏

@Composable
private fun GuardrailsSettingsScreen(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val preset = store.settings?.budgetPreset ?: store.meta?.budgetPreset ?: BudgetPreset.BALANCED
    val approval = store.settings?.approval ?: store.meta?.approval ?: "ask"
    val maxSteps = store.settings?.maxSteps ?: 16
    var showPasscode by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("预算与安全护栏", onBack)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("默认算力档位", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    BudgetPreset.entries.forEach { p ->
                        FilterChip(
                            selected = preset == p,
                            onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(budgetPreset = p)) } },
                            label = { Text(p.label) }
                        )
                    }
                }
                Text(preset.subtitle, fontSize = 12.sp, color = tc.textSecondary)

                HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.14f))

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("单轮最大推理步数：$maxSteps", fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                    IconButton(enabled = maxSteps > 4, onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(maxSteps = (maxSteps - 2).coerceAtLeast(4))) } }) {
                        Icon(Icons.Rounded.RemoveCircleOutline, null)
                    }
                    IconButton(enabled = maxSteps < 40, onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(maxSteps = (maxSteps + 2).coerceAtMost(40))) } }) {
                        Icon(Icons.Rounded.AddCircleOutline, null)
                    }
                }
            }

            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("敏感操作审批策略", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = approval == "ask",
                        onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(approval = "ask")) } },
                        label = { Text("写操作前需批准") }
                    )
                    FilterChip(
                        selected = approval == "auto",
                        onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(approval = "auto")) } },
                        label = { Text("全部自动放行") }
                    )
                }

                if (store.isPaired) {
                    HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.14f))
                    Row(
                        modifier = Modifier.fillMaxWidth().clickable { showPasscode = true }.padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("远程访问口令保护", fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                        Text(if (store.settings?.accessTokenEnabled == true) "已启用" else "未设置", fontSize = 13.sp, color = tc.textSecondary)
                        Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary)
                    }
                }
            }
        }
    }

    if (showPasscode) {
        var newPass by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showPasscode = false },
            title = { Text("远程访问口令") },
            text = {
                OutlinedTextField(
                    value = newPass,
                    onValueChange = { newPass = it },
                    label = { Text("输入新口令（留空清除）") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    scope.launch {
                        store.applySettingsPatch(SettingsPatch(accessToken = newPass.trim()))
                        showPasscode = false
                    }
                }) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { showPasscode = false }) { Text("取消") } }
        )
    }
}
