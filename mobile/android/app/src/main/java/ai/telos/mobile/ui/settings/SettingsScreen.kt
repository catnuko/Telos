package ai.telos.mobile.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.telos.mobile.core.*
import ai.telos.mobile.ui.connect.GeneratePairQrDialog
import ai.telos.mobile.ui.connect.QrScannerDialog
import ai.telos.mobile.ui.resources.ResourcesTabScreen
import ai.telos.mobile.ui.theme.LiquidAmbientBackdrop
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

private enum class SettingsPage {
    ROOT,
    HOST_CONNECTION,
    REMOTE_ROUTES,
    MODELS,
    CONNECTORS,
    RESOURCES,
    BROWSER,
    NOTIFICATIONS,
    APPEARANCE,
    GUARDRAILS
}

@Composable
fun SettingsTabScreen(
    store: TelosStore,
    modifier: Modifier = Modifier
) {
    var page by remember { mutableStateOf(SettingsPage.ROOT) }

    // 对齐 iOS NavigationStack：系统返回键逐级回退到上级设置页
    BackHandler(enabled = page != SettingsPage.ROOT) {
        page = when (page) {
            SettingsPage.REMOTE_ROUTES -> SettingsPage.HOST_CONNECTION
            else -> SettingsPage.ROOT
        }
    }

    LaunchedEffect(Unit) {
        store.refreshSettings()
        store.refreshDevices()
        store.syncLatestRoutesQuietly()
        runCatching { TelosNotices.refreshPermission() }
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
            SettingsPage.RESOURCES -> ResourcesSettingsScreen(
                store = store,
                onBack = { page = SettingsPage.ROOT }
            )
            SettingsPage.BROWSER -> EgoBrowserSettingsScreen(
                store = store,
                onBack = { page = SettingsPage.ROOT }
            )
            SettingsPage.NOTIFICATIONS -> NoticeSettings(
                store = store,
                onBack = { page = SettingsPage.ROOT }
            )
            SettingsPage.APPEARANCE -> AppearanceSettingsScreen(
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsRootList(store: TelosStore, onNavigate: (SettingsPage) -> Unit) {
    val tc = LocalTelosColors.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }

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
        if (s == null || s.models.isEmpty()) {
            store.meta?.model ?: "未配置"
        } else {
            val matched = s.models.firstOrNull { it.id == s.defaultModelId }
            if (matched != null) {
                if (matched.model.isEmpty()) matched.name else matched.model
            } else {
                val first = s.models.firstOrNull { it.enabled } ?: s.models.first()
                if (first.model.isNotEmpty()) first.model else first.name.ifEmpty { "未配置" }
            }
        }
    }
    val mcpSummary = remember(store.settings) {
        val list = store.settings?.externalServers
        when {
            list == null -> "查看"
            list.isEmpty() -> "未连接"
            else -> "${list.count { it.enabled }} 个已连接"
        }
    }
    val browserSummary = when {
        !store.isPaired -> "需连接主机"
        store.settings?.browser == null -> "查看"
        store.settings?.browser?.available == true -> "已检测到 Ego Lite"
        else -> "未检测到浏览器"
    }
    val noticesEnabled = TelosNotices.permitted
    val chatSize = remember {
        ai.telos.mobile.ui.chat.MainChatAppearance.readChatSize(
            ai.telos.mobile.ui.chat.MainChatAppearance.prefs(context)
        )
    }
    val resourcesSummary = remember(store.resourcesById) {
        val count = store.resourcesById.size
        if (count <= 0) "查看" else "${count} 项资源"
    }
    val guardrailsSummary = remember(store.settings, store.meta) {
        val ap = store.settings?.approval ?: store.meta?.approval ?: "ask"
        if (ap == "ask") "需审批" else "自动"
    }

    // Settings groups aligned with iOS SettingsTabView (3 level-1 sections + footer version)
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            if (!refreshing) {
                refreshing = true
                scope.launch {
                    store.refreshSettings()
                    store.refreshDevices()
                    store.syncLatestRoutesQuietly()
                    refreshing = false
                }
            }
        },
        modifier = Modifier.fillMaxSize()
    ) {
    LazyColumn(
        modifier = Modifier.fillMaxSize().statusBarsPadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 32.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item { Text("设置", fontSize = 30.sp, fontWeight = FontWeight.Bold, color = tc.textPrimary) }

        // Section 1: 主机与连接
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

        // Section 2: 模型接口 / 连接器 / 资源管理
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
                HorizontalDivider(modifier = Modifier.padding(start = 58.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                SettingsNavRow(
                    icon = Icons.Rounded.Inventory2,
                    iconColor = TelosColors.AccentCyan,
                    title = "资源管理",
                    trailingText = resourcesSummary,
                    onClick = { onNavigate(SettingsPage.RESOURCES) }
                )
            }
        }

        // Section 3: 浏览器 / 通知 / 外观 / 审批与安全
        item {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp)) {
                SettingsNavRow(
                    icon = Icons.Rounded.Public,
                    iconColor = TelosColors.AccentBlue,
                    title = "浏览器",
                    trailingText = browserSummary,
                    onClick = { onNavigate(SettingsPage.BROWSER) }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 58.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                SettingsNavRow(
                    icon = Icons.Rounded.Notifications,
                    iconColor = TelosColors.StatusRed,
                    title = "通知",
                    trailingText = if (noticesEnabled) "已开启" else "未开启",
                    onClick = { onNavigate(SettingsPage.NOTIFICATIONS) }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 58.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                SettingsNavRow(
                    icon = Icons.Rounded.FormatSize,
                    iconColor = TelosColors.AccentPurple,
                    title = "外观",
                    trailingText = "主聊字号 ${chatSize.toInt()}",
                    onClick = { onNavigate(SettingsPage.APPEARANCE) }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 58.dp), color = tc.textSecondary.copy(alpha = 0.14f))
                SettingsNavRow(
                    icon = Icons.Rounded.Lock,
                    iconColor = TelosColors.StatusGreen,
                    title = "审批与安全",
                    trailingText = guardrailsSummary,
                    onClick = { onNavigate(SettingsPage.GUARDRAILS) }
                )
            }
        }

        item {
            Box(Modifier.fillMaxWidth().padding(top = 6.dp), contentAlignment = Alignment.Center) {
                Text(
                    "Telos v${store.settings?.version ?: store.meta?.version ?: "0.2.0"}",
                    fontSize = 11.sp,
                    color = tc.textTertiary
                )
            }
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

/**
 * 对齐 iOS `.swipeActions(edge: .trailing)`：左滑露出删除/移除操作。
 * 只做滑动触发，不常驻显示按钮，避免破坏玻璃卡片的原有布局。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SwipeDeleteRow(
    onDelete: () -> Unit,
    label: String = "删除",
    cornerRadius: Dp = 18.dp,
    content: @Composable () -> Unit
) {
    val state = rememberSwipeToDismissBoxState(
        confirmValueChange = { value ->
            if (value == SwipeToDismissBoxValue.EndToStart) {
                onDelete()
            }
            false
        }
    )
    SwipeToDismissBox(
        state = state,
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = true,
        backgroundContent = {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(RoundedCornerShape(cornerRadius))
                    .background(TelosColors.StatusRed.copy(alpha = 0.88f))
                    .padding(horizontal = 20.dp),
                contentAlignment = Alignment.CenterEnd
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(Icons.Rounded.DeleteOutline, null, tint = Color.White, modifier = Modifier.size(18.dp))
                    Text(label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
                }
            }
        }
    ) {
        content()
    }
}

@Composable
internal fun SubPageHeader(title: String, onBack: () -> Unit, trailing: @Composable () -> Unit = {}) {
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
        trailing()
    }
}

// MARK: - Level 2: 资源管理（ResourcesTabScreen 从第三 Tab 迁入设置）

@Composable
private fun ResourcesSettingsScreen(store: TelosStore, onBack: () -> Unit) {
    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("资源管理", onBack)
        ResourcesTabScreen(store = store, modifier = Modifier.weight(1f))
    }
}

// MARK: - Level 2 (1): 主机与连接

private fun routeDisplayTitle(route: TelosRoute): String {
    val host = runCatching { java.net.URI(route.url).host?.lowercase() }.getOrNull().orEmpty()
    if (route.isLoopback) return "本机直连"
    return when (route.kind) {
        "lan" -> if (host.endsWith(".local")) "局域网 Bonjour (.local)" else "局域网直连 IP"
        "tailscale" -> if (host.endsWith(".ts.net")) "Tailscale MagicDNS" else "Tailscale 直连 IP"
        "public" -> "公网隧道"
        "relay" -> "远程中继"
        else -> route.shortBadge
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HostAndConnectionScreen(
    store: TelosStore,
    onBack: () -> Unit,
    onOpenRemoteConfig: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    var showScanner by remember { mutableStateOf(false) }
    var showPairQr by remember { mutableStateOf(false) }
    var manualAddress by remember { mutableStateOf("") }
    var connectError by remember { mutableStateOf<String?>(null) }
    var channelExpanded by remember { mutableStateOf(false) }

    LaunchedEffect(store.isPaired) {
        if (store.isPaired) store.refreshDevices()
    }

    val orderedRoutes = remember(store.savedRoutes) {
        store.savedRoutes.sortedWith(compareBy({ it.tierRank }, { it.priority }))
    }
    val remoteConfigBadge = remember(store.settings) {
        val s = store.settings
        if (s == null) {
            "配置"
        } else {
            val hasPub = s.publicUrl.trim().isNotEmpty()
            val hasRelay = s.relay.enabled
            when {
                hasPub && hasRelay -> "隧道 + 中继热备"
                hasPub -> "已开启公网隧道"
                hasRelay -> "已开启远程中继"
                else -> "仅局域网 / Tailscale"
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("主机与连接", onBack)
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                if (!refreshing) {
                    refreshing = true
                    scope.launch {
                        store.refreshSettings()
                        store.refreshDevices()
                        store.syncLatestRoutesQuietly()
                        refreshing = false
                    }
                }
            },
            modifier = Modifier.weight(1f).fillMaxWidth()
        ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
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
                                        Text(routeDisplayTitle(r), fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                        Text(r.url, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1)
                                    }
                                    Icon(Icons.Rounded.Bolt, null, tint = tc.accent)
                                }
                            }
                        }
                    }
                }
            } else {
                // 1. 连接通道（默认仅显示当前连接方式，点按展开切换）+ 隧道/中继配置入口
                item {
                    Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("连接通道", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { channelExpanded = !channelExpanded }
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("连接方式", fontSize = 15.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                            Box(Modifier.size(7.dp).clip(CircleShape).background(if (store.wsConnected) TelosColors.StatusGreen else TelosColors.StatusOrange))
                            Text(
                                store.activeRoute?.let { routeDisplayTitle(it) } ?: (if (store.wsConnected) "已连接" else "重连中…"),
                                fontSize = 13.sp,
                                color = tc.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Icon(
                                if (channelExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                null,
                                tint = tc.textTertiary,
                                modifier = Modifier.size(18.dp)
                            )
                        }

                        if (channelExpanded) {
                            HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.14f))
                            orderedRoutes.forEach { r ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            scope.launch { store.switchManually(r) }
                                            channelExpanded = false
                                        }
                                        .padding(start = 8.dp, top = 6.dp, bottom = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(routeDisplayTitle(r), fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                                        Text(r.url, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    if (r.url == store.activeOrigin) {
                                        Icon(Icons.Rounded.CheckCircle, null, tint = TelosColors.StatusGreen, modifier = Modifier.size(18.dp))
                                    }
                                }
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        scope.launch { store.reprobeAndSwitchIfBetter(true) }
                                        channelExpanded = false
                                    }
                                    .padding(start = 8.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Icon(Icons.Rounded.AutoAwesome, null, tint = tc.accent, modifier = Modifier.size(16.dp))
                                Text("自动优选最快通道", fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                            }
                        }

                        HorizontalDivider(color = tc.textSecondary.copy(alpha = 0.14f))
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable(onClick = onOpenRemoteConfig).padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("配置公网隧道与中继服务器", fontSize = 14.sp, color = tc.textPrimary, modifier = Modifier.weight(1f))
                            Text(remoteConfigBadge, fontSize = 12.sp, color = tc.textSecondary, maxLines = 1)
                            Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary)
                        }
                        store.settings?.workspace?.takeIf { it.isNotEmpty() }?.let { ws ->
                            Text("工作区：$ws", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }

                // 2. 登录在这台主电脑上的终端
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("登录在这台主电脑上的终端 (${maxOf(1, store.connectedDevices.size)})", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                            store.connectedDevices.forEach { dev ->
                                if (dev.isCurrent) {
                                    ConnectedDeviceRow(dev = dev)
                                } else {
                                    SwipeDeleteRow(
                                        onDelete = { scope.launch { store.kickDevice(dev.id) } },
                                        label = "移除",
                                        cornerRadius = 12.dp
                                    ) {
                                        ConnectedDeviceRow(dev = dev)
                                    }
                                }
                            }
                            TextButton(onClick = { showPairQr = true }) {
                                Icon(Icons.Rounded.QrCode2, null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("生成配对二维码（让其他手机或平板连入）")
                            }
                        }
                        Text(
                            "向其他终端提供扫码配对，或左滑移除不再使用的手机客户端。",
                            fontSize = 11.sp,
                            color = tc.textTertiary,
                            modifier = Modifier.padding(horizontal = 6.dp)
                        )
                    }
                }

                // 3. 换一台主电脑或退回纯手机模式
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
private fun ConnectedDeviceRow(dev: ConnectedClientView) {
    val tc = LocalTelosColors.current
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(dev.name, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                if (dev.isCurrent) {
                    Text(
                        "本机",
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.accent,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(tc.accent.copy(alpha = 0.14f))
                            .padding(horizontal = 6.dp, vertical = 1.5.dp)
                    )
                }
            }
            Text("${dev.ip} · ${if (dev.online) "在线" else "最近活跃"}", fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary)
        }
        Box(Modifier.size(8.dp).clip(CircleShape).background(if (dev.online) TelosColors.StatusGreen else tc.textPrimary.copy(alpha = 0.25f)))
    }
}

@Composable
private fun RemoteRouteConfigScreen(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val s = store.settings
    var lanEnabled by remember { mutableStateOf(true) }
    var publicUrl by remember { mutableStateOf("") }
    var relayEnabled by remember { mutableStateOf(false) }
    var relayUrl by remember { mutableStateOf("") }
    var relayToken by remember { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var didHydrate by remember { mutableStateOf(false) }

    // 对齐 iOS didHydrate：仅在首次拿到设置时回填，避免后台刷新覆盖正在编辑的输入
    LaunchedEffect(s != null) {
        if (!didHydrate) {
            val current = store.settings ?: return@LaunchedEffect
            lanEnabled = current.lanEnabled
            publicUrl = current.publicUrl
            relayEnabled = current.relay.enabled
            relayUrl = current.relay.relayServerUrl
            didHydrate = true
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("隧道与中继配置", onBack) {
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
                        store.syncLatestRoutesQuietly()
                        saving = false
                        if (ok) {
                            store.showToast("info", "已更新通道配置")
                            onBack()
                        }
                    }
                }
            ) { Text(if (saving) "保存中…" else "保存") }
        }
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(16.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("局域网与 Tailscale", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("允许局域网与 Tailscale 直连", modifier = Modifier.weight(1f))
                    Switch(checked = lanEnabled, onCheckedChange = { lanEnabled = it })
                }
            }
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(16.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("公网 HTTPS 隧道（出门在外优先）", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                OutlinedTextField(
                    value = publicUrl,
                    onValueChange = { publicUrl = it },
                    placeholder = { Text("https://telos-home.example.com", fontSize = 12.sp) },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp),
                    modifier = Modifier.fillMaxWidth()
                )
                Text("填写绑定到主电脑的 Cloudflare Named Tunnel 或 HTTPS 反向代理域名。", fontSize = 11.sp, color = tc.textSecondary)
            }
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(16.dp).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("远程中继服务器（备用兜底）", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("启用 Telos Relay 远程中继（互为备份）", modifier = Modifier.weight(1f), fontSize = 14.sp)
                    Switch(checked = relayEnabled, onCheckedChange = { relayEnabled = it })
                }
                OutlinedTextField(
                    value = relayUrl,
                    onValueChange = { relayUrl = it },
                    label = { Text("https://relay.example.com") },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp),
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = relayToken,
                    onValueChange = { relayToken = it },
                    label = { Text("私有中继口令（可选，留空不改）") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                store.settings?.relay?.publicRelayUrl?.takeIf { it.isNotEmpty() }?.let { pubRelay ->
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("已分配子域名", fontSize = 13.sp, color = tc.textSecondary)
                        Spacer(Modifier.weight(1f))
                        Text(pubRelay, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Text("与公网隧道同时开启时互为热备：隧道不可达时自动无感切换至中继。", fontSize = 11.sp, color = tc.textSecondary)
            }
        }
    }
}

// MARK: - 审批与安全

@Composable
private fun GuardrailsSettingsScreen(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val approval = store.settings?.approval ?: store.meta?.approval ?: "ask"
    var showPasscode by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("审批与安全", onBack)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Column(modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("操作审批与访问保护", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                Text("敏感操作审批策略", fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = approval == "ask",
                        onClick = { scope.launch { store.applySettingsPatch(SettingsPatch(approval = "ask")) } },
                        label = { Text("写操作与执行命令前需批准") }
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
        var saving by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { showPasscode = false },
            title = { Text("访问口令") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = newPass,
                        onValueChange = { newPass = it },
                        label = { Text("输入新口令") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    if (store.settings?.accessTokenEnabled == true) {
                        TextButton(
                            enabled = !saving,
                            onClick = {
                                saving = true
                                scope.launch {
                                    store.applySettingsPatch(SettingsPatch(accessToken = ""))
                                    saving = false
                                    showPasscode = false
                                }
                            }
                        ) {
                            Text("关闭并清除访问口令（仅限安全局域网环境）", color = TelosColors.StatusRed, fontSize = 13.sp)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !saving && newPass.trim().isNotEmpty(),
                    onClick = {
                        saving = true
                        scope.launch {
                            val ok = store.applySettingsPatch(SettingsPatch(accessToken = newPass.trim()))
                            saving = false
                            if (ok) showPasscode = false
                        }
                    }
                ) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { showPasscode = false }) { Text("取消") } }
        )
    }
}