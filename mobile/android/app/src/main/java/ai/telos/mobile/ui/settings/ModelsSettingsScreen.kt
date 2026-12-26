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
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

@Composable
internal fun ModelsSettingsScreen(store: TelosStore, onBack: () -> Unit) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var editingModel by remember { mutableStateOf<ModelEndpointView?>(null) }
    var showNewModel by remember { mutableStateOf(false) }
    var showDefaultPicker by remember { mutableStateOf(false) }

    val models = store.settings?.models.orEmpty()
    val enabledModels = models.filter { it.enabled }
    val selectedDefaultId = store.settings?.defaultModelId
        ?: enabledModels.firstOrNull()?.id
        ?: models.firstOrNull()?.id
        ?: ""
    val selectedDefaultModel = enabledModels.firstOrNull { it.id == selectedDefaultId }
        ?: models.firstOrNull { it.id == selectedDefaultId }

    fun deleteModelEndpoint(id: String) {
        val remaining = store.settings?.models.orEmpty()
            .filter { it.id != id }
            .map {
                ModelEndpointInput(
                    id = it.id,
                    name = it.name,
                    protocolType = it.protocolType,
                    baseUrl = it.baseUrl,
                    apiKey = null,
                    model = it.model,
                    tier = it.tier,
                    enabled = it.enabled,
                    availableModels = it.availableModels
                )
            }
        scope.launch { store.applySettingsPatch(SettingsPatch(models = remaining)) }
    }

    if (showDefaultPicker) {
        DefaultModelPickerScreen(
            store = store,
            models = enabledModels,
            selectedEndpointId = selectedDefaultId,
            selectedModelName = selectedDefaultModel?.model.orEmpty(),
            onBack = { showDefaultPicker = false }
        )
        return
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("模型接口", onBack)
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (models.isNotEmpty()) {
                item(key = "default-header") {
                    Text(
                        "主力默认模型",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(start = 4.dp)
                    )
                }
                item(key = "default-model") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(18.dp)
                            .clickable { showDefaultPicker = true }
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("当前使用模型", fontSize = 11.sp, color = tc.textSecondary)
                                if (selectedDefaultModel != null) {
                                    Text(
                                        selectedDefaultModel.protocolType.uppercase(),
                                        fontSize = 10.sp,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.SemiBold,
                                        color = tc.textSecondary,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .background(tc.textSecondary.copy(alpha = 0.14f))
                                            .padding(horizontal = 6.dp, vertical = 1.5.dp)
                                    )
                                }
                            }
                            if (selectedDefaultModel != null) {
                                Text(
                                    selectedDefaultModel.model,
                                    fontSize = 15.sp,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.SemiBold,
                                    color = tc.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                if (selectedDefaultModel.name != selectedDefaultModel.model && selectedDefaultModel.name.isNotEmpty()) {
                                    Text(
                                        selectedDefaultModel.name,
                                        fontSize = 12.sp,
                                        color = tc.textSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            } else {
                                Text("请选择默认模型", fontSize = 14.sp, color = tc.textSecondary)
                            }
                        }
                        Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary, modifier = Modifier.size(18.dp))
                    }
                }

                item(key = "configured-header") {
                    Text(
                        "已配置接口 (${models.size})",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(start = 4.dp, top = 4.dp)
                    )
                }

                items(models, key = { it.id }) { item ->
                    val isDefault = store.settings?.defaultModelId == item.id
                    SwipeDeleteRow(
                        onDelete = { deleteModelEndpoint(item.id) },
                        label = "删除",
                        cornerRadius = 18.dp
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .telosGlassCard(18.dp)
                                .clickable { editingModel = item }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(
                                        item.name,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.Medium,
                                        color = tc.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false)
                                    )
                                    Text(
                                        item.protocolType.uppercase(),
                                        fontSize = 10.sp,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = FontWeight.SemiBold,
                                        color = tc.textSecondary,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .background(tc.textSecondary.copy(alpha = 0.15f))
                                            .padding(horizontal = 6.dp, vertical = 2.dp)
                                    )
                                }
                                Text(
                                    item.model,
                                    fontSize = 12.sp,
                                    fontFamily = FontFamily.Monospace,
                                    color = tc.textSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            if (isDefault) {
                                Text(
                                    "默认",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = tc.accent
                                )
                            }
                            Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }

            item(key = "add") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .telosGlassCard(18.dp)
                        .clickable { showNewModel = true }
                        .padding(horizontal = 14.dp, vertical = 15.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Icon(Icons.Rounded.AddCircleOutline, null, tint = tc.accent, modifier = Modifier.size(20.dp))
                    Text(
                        "添加模型接口（OpenAI / Anthropic 兼容）",
                        fontSize = 15.sp,
                        color = tc.textPrimary
                    )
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

// MARK: - 全屏模型选择列表（含右上角刷新可用模型列表）

private data class SelectableModelChoice(
    val endpoint: ModelEndpointView,
    val modelId: String,
    val label: String
)

@Composable
private fun DefaultModelPickerScreen(
    store: TelosStore,
    models: List<ModelEndpointView>,
    selectedEndpointId: String,
    selectedModelName: String,
    onBack: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    var searchText by remember { mutableStateOf("") }
    var isRefreshing by remember { mutableStateOf(false) }

    suspend fun refreshAllEndpointModels() {
        val s = store.settings ?: return
        if (s.models.isEmpty()) return
        isRefreshing = true
        try {
            var changed = false
            val updatedInputs = s.models.map { ep ->
                val res = store.discoverModelOptions(
                    protocolType = ep.protocolType,
                    baseUrl = ep.baseUrl,
                    apiKey = null,
                    endpointId = ep.id
                )
                val nextAvail = if (res.ok && res.models.isNotEmpty()) res.models else ep.availableModels
                if (nextAvail != ep.availableModels) changed = true
                ModelEndpointInput(
                    id = ep.id,
                    name = ep.name,
                    protocolType = ep.protocolType,
                    baseUrl = ep.baseUrl,
                    apiKey = null,
                    model = ep.model,
                    tier = ep.tier,
                    enabled = ep.enabled,
                    availableModels = nextAvail
                )
            }
            if (changed) {
                store.applySettingsPatch(SettingsPatch(models = updatedInputs))
            }
        } finally {
            isRefreshing = false
        }
    }

    LaunchedEffect(Unit) {
        val s = store.settings
        if (s != null && s.models.isNotEmpty() && s.models.all { it.availableModels.isEmpty() }) {
            refreshAllEndpointModels()
        }
    }

    val q = searchText.trim().lowercase()
    val groupedChoices = remember(models, q) {
        models.mapNotNull { ep ->
            val seen = mutableSetOf<String>()
            val raw = mutableListOf<SelectableModelChoice>()
            if (ep.model.isNotEmpty()) {
                seen += ep.model
                raw += SelectableModelChoice(ep, ep.model, ep.model)
            }
            ep.availableModels.forEach { opt ->
                if (seen.add(opt.id)) raw += SelectableModelChoice(ep, opt.id, opt.label)
            }
            val filtered = if (q.isEmpty()) raw else raw.filter {
                it.modelId.lowercase().contains(q)
                    || it.label.lowercase().contains(q)
                    || ep.name.lowercase().contains(q)
                    || ep.protocolType.lowercase().contains(q)
            }
            if (filtered.isEmpty()) null else ep to filtered
        }
    }

    suspend fun switchDefaultModel(endpoint: ModelEndpointView, targetModelId: String) {
        val s = store.settings ?: run { onBack(); return }
        val updatedInputs = s.models.map { item ->
            val isTarget = item.id == endpoint.id
            val nextModel = if (isTarget) targetModelId else item.model
            val nextName = if (isTarget && item.name == item.model) targetModelId else item.name
            ModelEndpointInput(
                id = item.id,
                name = nextName,
                protocolType = item.protocolType,
                baseUrl = item.baseUrl,
                apiKey = null,
                model = nextModel,
                tier = item.tier,
                enabled = item.enabled,
                availableModels = item.availableModels
            )
        }
        val ok = store.applySettingsPatch(
            SettingsPatch(models = updatedInputs, defaultModelId = endpoint.id)
        )
        if (ok) {
            store.showToast("info", "已切换模型：$targetModelId")
            onBack()
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        SubPageHeader("选择模型", onBack) {
            IconButton(
                onClick = { scope.launch { refreshAllEndpointModels() } },
                enabled = !isRefreshing
            ) {
                if (isRefreshing) {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                } else {
                    Icon(Icons.Rounded.Refresh, "刷新可用模型列表", tint = tc.textPrimary)
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp)
                .height(42.dp)
                .telosGlassCapsule()
                .padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(Icons.Rounded.Search, null, tint = tc.textSecondary, modifier = Modifier.size(18.dp))
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (searchText.isEmpty()) {
                    Text("搜索模型名称或 ID", fontSize = 14.sp, color = tc.textSecondary)
                }
                BasicTextField(
                    value = searchText,
                    onValueChange = { searchText = it },
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 14.sp, color = tc.textPrimary),
                    cursorBrush = SolidColor(tc.accent),
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (groupedChoices.isEmpty()) {
                item {
                    Box(
                        modifier = Modifier.fillMaxWidth().telosGlassCard(18.dp).padding(28.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text("没有匹配的模型，可点击右上角刷新重试", fontSize = 13.sp, color = tc.textSecondary, textAlign = TextAlign.Center)
                    }
                }
            }
            groupedChoices.forEach { (endpoint, choices) ->
                item(key = "hdr-${endpoint.id}") {
                    Text(
                        "${endpoint.name} · ${endpoint.protocolType.uppercase()}",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = tc.textSecondary,
                        modifier = Modifier.padding(start = 4.dp, top = 2.dp)
                    )
                }
                items(choices, key = { "ch-${it.endpoint.id}::${it.modelId}" }) { choice ->
                    val isCurrent = choice.endpoint.id == selectedEndpointId && choice.modelId == selectedModelName
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(16.dp)
                            .clickable { scope.launch { switchDefaultModel(choice.endpoint, choice.modelId) } }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            if (choice.label.isNotEmpty() && choice.label != choice.modelId) {
                                Text(
                                    choice.label,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = tc.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    choice.modelId,
                                    fontSize = 12.sp,
                                    fontFamily = FontFamily.Monospace,
                                    color = tc.textSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            } else {
                                Text(
                                    choice.modelId,
                                    fontSize = 14.sp,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                                    color = tc.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                        if (isCurrent) {
                            Icon(Icons.Rounded.Check, null, tint = tc.accent, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
    }
}

// MARK: - 模型接口编辑 / 添加

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ModelEndpointEditorDialog(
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
    var discoverFailed by remember(existing) { mutableStateOf(false) }
    var busyAction by remember { mutableStateOf<String?>(null) }
    var statusNote by remember { mutableStateOf<String?>(null) }
    var showDiscoveredPicker by remember { mutableStateOf(false) }

    suspend fun discoverModels() {
        if (busyAction != null) return
        busyAction = "discover"
        try {
            val res = store.discoverModelOptions(protocolType, baseUrl.trim(), apiKey.ifEmpty { null }, existing?.id)
            if (res.ok && res.models.isNotEmpty()) {
                discoverFailed = false
                discovered = res.models
                if (model.isEmpty()) res.models.firstOrNull()?.let { model = it.id }
                statusNote = "已同步 ${res.models.size} 个可用模型（${res.latencyMs.toInt()}ms）"
            } else {
                discoverFailed = true
                statusNote = res.error ?: "未发现可用模型"
            }
        } finally {
            busyAction = null
        }
    }

    suspend fun testConnection() {
        if (busyAction != null) return
        busyAction = "test"
        try {
            val res = store.testModelEndpoint(
                protocolType = protocolType,
                baseUrl = baseUrl.trim(),
                apiKey = apiKey.ifEmpty { null },
                endpointId = existing?.id,
                model = model.trim()
            )
            statusNote = if (res.ok) "连通正常（${res.latencyMs.toInt()}ms）：${res.reply ?: "OK"}" else "测试失败：${res.error ?: "未知错误"}"
        } finally {
            busyAction = null
        }
    }

    suspend fun saveModel(dismissSheet: Boolean, showSwitchToast: Boolean) {
        val s = store.settings ?: return
        busyAction = "save"
        try {
            val list = s.models.map {
                ModelEndpointInput(
                    id = it.id,
                    name = it.name,
                    protocolType = it.protocolType,
                    baseUrl = it.baseUrl,
                    apiKey = null,
                    model = it.model,
                    tier = it.tier,
                    enabled = it.enabled,
                    availableModels = it.availableModels
                )
            }.toMutableList()
            val cleanModel = model.trim()
            val cleanName = name.trim()
            val item = ModelEndpointInput(
                id = existing?.id,
                name = cleanName.ifEmpty { cleanModel },
                protocolType = protocolType,
                baseUrl = baseUrl.trim(),
                apiKey = apiKey.ifEmpty { null },
                model = cleanModel,
                tier = tier,
                enabled = enabled,
                availableModels = discovered
            )
            val idx = existing?.let { ex -> list.indexOfFirst { it.id == ex.id } } ?: -1
            if (idx >= 0) list[idx] = item else list += item
            val ok = store.applySettingsPatch(SettingsPatch(models = list))
            if (ok) {
                if (showSwitchToast) {
                    statusNote = "已自动切换并保存模型：$cleanModel"
                    store.showToast("info", "已切换模型：$cleanModel")
                }
                if (dismissSheet) onDismiss()
            }
        } finally {
            busyAction = null
        }
    }

    LaunchedEffect(existing?.id) {
        if (existing != null && existing.availableModels.isEmpty()) {
            discoverModels()
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(if (existing == null) "添加模型接口" else "编辑模型接口") },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text(if (existing == null) "取消" else "关闭") } },
                    actions = {
                        TextButton(
                            enabled = busyAction == null && model.trim().isNotEmpty() && baseUrl.trim().isNotEmpty(),
                            onClick = { scope.launch { saveModel(dismissSheet = true, showSwitchToast = false) } }
                        ) { Text("保存") }
                    }
                )
            }
        ) { pad ->
            Column(
                modifier = Modifier.fillMaxSize().padding(pad).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text("接口协议与地址", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = LocalTelosColors.current.textSecondary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = protocolType == "openai", onClick = { protocolType = "openai" }, label = { Text("OpenAI 兼容") })
                    FilterChip(selected = protocolType == "anthropic", onClick = { protocolType = "anthropic" }, label = { Text("Anthropic 兼容") })
                }
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("显示名称（如 本地网关 / DeepSeek）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = baseUrl, onValueChange = { baseUrl = it }, label = { Text("Base URL") }, singleLine = true, textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = { Text(if (existing?.hasApiKey == true) "已保存密钥（${existing.apiKeyMask}，留空不改）" else "API Key") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                HorizontalDivider(color = LocalTelosColors.current.textSecondary.copy(alpha = 0.14f))
                Text("模型选择", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = LocalTelosColors.current.textSecondary)

                FilledTonalButton(
                    enabled = busyAction == null && baseUrl.trim().isNotEmpty(),
                    onClick = { scope.launch { discoverModels() } },
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    if (busyAction == "discover") {
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(8.dp))
                    }
                    Icon(Icons.Rounded.Sync, null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(if (discovered.isEmpty()) "拉取网关可用模型列表" else "刷新可用模型列表", fontSize = 13.sp)
                }

                if (discovered.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(14.dp)
                            .clickable(enabled = busyAction == null) { showDiscoveredPicker = true }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("当前选择模型", fontSize = 11.sp, color = LocalTelosColors.current.textSecondary)
                                Text(
                                    "${discovered.size} 可选",
                                    fontSize = 10.sp,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.SemiBold,
                                    color = LocalTelosColors.current.textSecondary,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(LocalTelosColors.current.textSecondary.copy(alpha = 0.14f))
                                        .padding(horizontal = 6.dp, vertical = 1.5.dp)
                                )
                            }
                            Text(
                                model.ifEmpty { "点此选择模型" },
                                fontSize = 14.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                color = if (model.isEmpty()) LocalTelosColors.current.textSecondary else LocalTelosColors.current.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Icon(Icons.Rounded.ChevronRight, null, tint = LocalTelosColors.current.textTertiary)
                    }
                } else if (model.isNotEmpty() && !discoverFailed) {
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("当前模型", fontSize = 14.sp)
                        Spacer(Modifier.weight(1f))
                        Text(model, fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = LocalTelosColors.current.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }

                if (discovered.isEmpty() && discoverFailed) {
                    OutlinedTextField(
                        value = model,
                        onValueChange = { model = it },
                        label = { Text("该网关未返回列表，请填写模型名称") },
                        singleLine = true,
                        textStyle = LocalTextStyle.current.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("启用该模型接口", modifier = Modifier.weight(1f))
                    Switch(checked = enabled, onCheckedChange = { enabled = it })
                }

                HorizontalDivider(color = LocalTelosColors.current.textSecondary.copy(alpha = 0.14f))

                FilledTonalButton(
                    enabled = busyAction == null && model.trim().isNotEmpty(),
                    onClick = { scope.launch { testConnection() } },
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    if (busyAction == "test") {
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(8.dp))
                    }
                    Icon(Icons.Rounded.Bolt, null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("测试模型连通性", fontSize = 13.sp)
                }

                statusNote?.let {
                    Text(it, fontSize = 12.sp, color = LocalTelosColors.current.textSecondary)
                }
            }
        }
    }

    if (showDiscoveredPicker) {
        DiscoveredModelPickerDialog(
            options = discovered,
            selectedModel = model,
            onSelect = { chosen ->
                val prevModel = model
                if (name.trim().isEmpty() || name == prevModel) {
                    name = chosen.id
                }
                model = chosen.id
                showDiscoveredPicker = false
                if (existing != null) {
                    scope.launch { saveModel(dismissSheet = false, showSwitchToast = true) }
                }
            },
            onDismiss = { showDiscoveredPicker = false }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DiscoveredModelPickerDialog(
    options: List<DiscoveredModelOption>,
    selectedModel: String,
    onSelect: (DiscoveredModelOption) -> Unit,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    var searchText by remember { mutableStateOf("") }
    val filtered = remember(options, searchText) {
        val q = searchText.trim().lowercase()
        if (q.isEmpty()) options else options.filter {
            it.id.lowercase().contains(q)
                || it.label.lowercase().contains(q)
                || (it.provider?.lowercase()?.contains(q) == true)
        }
    }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("选择模型 (${options.size})", fontSize = 17.sp) },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text("取消") } }
                )
            }
        ) { pad ->
            Column(modifier = Modifier.fillMaxSize().padding(pad)) {
                OutlinedTextField(
                    value = searchText,
                    onValueChange = { searchText = it },
                    placeholder = { Text("搜索模型名称", fontSize = 13.sp) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)
                )
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(filtered, key = { it.id }) { opt ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .telosGlassCard(14.dp)
                                .clickable { onSelect(opt) }
                                .padding(horizontal = 14.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                if (opt.label.isNotEmpty() && opt.label != opt.id) {
                                    Text(opt.label, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = tc.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(opt.id, fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                } else {
                                    Text(opt.id, fontSize = 14.sp, fontFamily = FontFamily.Monospace, fontWeight = if (opt.id == selectedModel) FontWeight.SemiBold else FontWeight.Normal, color = tc.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    if (!opt.provider.isNullOrEmpty()) {
                                        Text(opt.provider, fontSize = 11.sp, color = tc.textSecondary, maxLines = 1)
                                    }
                                }
                            }
                            if (opt.id == selectedModel) {
                                Icon(Icons.Rounded.Check, null, tint = tc.accent, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}