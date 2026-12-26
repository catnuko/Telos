package ai.telos.mobile.ui.resources

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.graphics.vector.ImageVector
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
import ai.telos.mobile.ui.settings.SwipeDeleteRow
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch

@Composable
fun ResourcesTabScreen(
    store: TelosStore,
    modifier: Modifier = Modifier
) {
    val tc = LocalTelosColors.current
    var editingResource by remember { mutableStateOf<TelosResource?>(null) }
    var pendingDelete by remember { mutableStateOf<TelosResource?>(null) }
    val scope = rememberCoroutineScope()

    val preferredOrder = remember {
        listOf("model", "api_key", "device", "skill", "mcp", "database", "webhook", "bookmark", "dataset", "prompt_template", "cloud_storage", "tool", "agent")
    }
    val ordered = store.orderedResources
    val groups = remember(ordered) {
        val buckets = ordered.groupBy { it.kind }
        buckets.keys.sortedWith(
            compareBy<String> { k -> preferredOrder.indexOf(k).let { if (it < 0) Int.MAX_VALUE else it } }.thenBy { it }
        ).mapNotNull { k ->
            val list = buckets[k] ?: return@mapNotNull null
            Triple(k, list.first().kindLabel, list)
        }
    }

    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        if (ordered.isEmpty()) {
                item(key = "empty") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .telosGlassCard(20.dp)
                            .padding(vertical = 28.dp, horizontal = 20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(Icons.Rounded.Inventory2, null, tint = tc.textSecondary, modifier = Modifier.size(34.dp))
                        Text("资源库初始为空", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
                        Text(
                            "在和 ${store.assistantName} 对话时，助手可动态创建任意类型的资源并弹出卡片征求你确认；确认后自动按动态分类沉淀到这里。",
                            fontSize = 12.sp,
                            color = tc.textSecondary,
                            textAlign = TextAlign.Center
                        )
                    }
                }

                item(key = "hints") {
                    Column(
                        modifier = Modifier.fillMaxWidth().telosGlassCard(20.dp).padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Text("支持开放式动态资源类型", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                        KindHintRow(Icons.Rounded.Memory, TelosColors.AccentIndigo, "单元模型的资源", "翻译、视觉、代码等专用模型接口与调用说明")
                        KindHintRow(Icons.Rounded.Key, Color(0xFFEB9E1F), "API Key", "保险箱加密保存，自动按环境变量安全注入脚本")
                        KindHintRow(Icons.Rounded.Computer, TelosColors.AccentCyan, "远程电脑设备的资源", "NAS、云服务器或远程主机连接说明与跨设备节点")
                        KindHintRow(Icons.Rounded.AutoAwesome, TelosColors.AccentPurple, "技能以及工作流处理方法", "值得长期复用的分步 SOP 与处理经验")
                        KindHintRow(Icons.Rounded.LibraryAdd, Color(0xFF14B8A6), "任意自定义新类型（随对话动态生成）", "如数据库连接、通知机器人、常用站点、数据集、提示词模板等")
                    }
                }
            } else {
                groups.forEach { (key, title, items) ->
                    item(key = "hdr-$key") {
                        Text(
                            text = title,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = tc.textSecondary,
                            modifier = Modifier.padding(start = 6.dp, top = 4.dp)
                        )
                    }
                    items(items, key = { it.id }) { res ->
                        SwipeDeleteRow(
                            onDelete = { pendingDelete = res },
                            cornerRadius = 18.dp
                        ) {
                            ResourceCardRow(res = res, isPaired = store.isPaired, onClick = { editingResource = res })
                        }
                    }
                }
            }
    }

    editingResource?.let { res ->
        ResourceEditorDialog(store = store, resource = res, onDismiss = { editingResource = null })
    }

    pendingDelete?.let { res ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("确认删除「${res.name}」？") },
            text = { Text("删除后该资源及其关联的加密凭据将从统一资源库中移除。") },
            confirmButton = {
                TextButton(onClick = {
                    pendingDelete = null
                    scope.launch { store.deleteResource(res) }
                }) { Text("删除", color = TelosColors.StatusRed) }
            },
            dismissButton = { TextButton(onClick = { pendingDelete = null }) { Text("取消") } }
        )
    }
}

@Composable
private fun KindHintRow(icon: ImageVector, color: Color, title: String, subtitle: String) {
    val tc = LocalTelosColors.current
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        Box(
            modifier = Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).background(color.copy(alpha = 0.14f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, null, tint = color, modifier = Modifier.size(17.dp))
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary)
            Text(subtitle, fontSize = 12.sp, color = tc.textSecondary)
        }
    }
}

@Composable
private fun ResourceCardRow(res: TelosResource, isPaired: Boolean, onClick: () -> Unit) {
    val tc = LocalTelosColors.current
    val needsHost = !isPaired && (res.kind == "device" || res.id.startsWith("dev-"))
    val dotColor = when {
        needsHost -> TelosColors.StatusOrange
        res.online -> TelosColors.StatusGreen
        else -> tc.textTertiary
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(18.dp)
            .clickable(onClick = onClick)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(7.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(
                imageVector = TelosIconResolver.resolve(res.icon, res.kind),
                contentDescription = null,
                tint = if (res.online) tc.accent else tc.textSecondary,
                modifier = Modifier.size(19.dp)
            )
            Text(res.name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = tc.textPrimary, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor))
            Text(
                text = if (needsHost) "需连电脑" else if (res.online) "启用" else "停用",
                fontSize = 11.sp,
                color = if (needsHost) TelosColors.StatusOrange else tc.textSecondary
            )
            Icon(Icons.Rounded.ChevronRight, null, tint = tc.textTertiary, modifier = Modifier.size(16.dp))
        }

        if (res.description.isNotEmpty()) {
            Text(res.description, fontSize = 12.sp, color = tc.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }

        val pairs = res.fields.orEmpty().entries.sortedBy { it.key }
        if (pairs.isNotEmpty() || !res.envName.isNullOrEmpty() || res.hasSecret == true || res.tags.isNotEmpty()) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                pairs.take(3).forEach { (k, v) ->
                    Text(
                        "$k: $v",
                        fontSize = 11.sp,
                        color = tc.textPrimary.copy(alpha = 0.85f),
                        modifier = Modifier.clip(CircleShape).background(TelosColors.AccentIndigo.copy(alpha = 0.12f)).padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                }
                res.envName?.takeIf { it.isNotEmpty() }?.let { env ->
                    Text(
                        "\$$env",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = TelosColors.AccentCyan,
                        modifier = Modifier.clip(CircleShape).background(TelosColors.AccentCyan.copy(alpha = 0.12f)).padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                }
                if (res.hasSecret == true) {
                    Text(
                        res.secretMask ?: "已加密",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = tc.textSecondary,
                        modifier = Modifier.clip(CircleShape).background(tc.surfaceSecondary).padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                }
                res.tags.take(3).forEach { tag ->
                    Text(
                        tag,
                        fontSize = 11.sp,
                        color = tc.textSecondary,
                        modifier = Modifier.clip(CircleShape).background(tc.surfaceSecondary).padding(horizontal = 7.dp, vertical = 2.dp)
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ResourceEditorDialog(
    store: TelosStore,
    resource: TelosResource,
    onDismiss: () -> Unit
) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val isManagedMcp = resource.id.startsWith("mcp-") || resource.kind == "mcp"

    var kind by remember(resource.id) { mutableStateOf(resource.kind) }
    var categoryLabel by remember(resource.id) { mutableStateOf(resource.kindLabel) }
    var iconHint by remember(resource.id) { mutableStateOf(resource.icon.orEmpty()) }
    var fieldPairs by remember(resource.id) {
        mutableStateOf(resource.fields.orEmpty().entries.sortedBy { it.key }.map { it.key to it.value })
    }
    var name by remember(resource.id) { mutableStateOf(resource.name) }
    var desc by remember(resource.id) { mutableStateOf(resource.description) }
    var content by remember(resource.id) { mutableStateOf(resource.content.orEmpty()) }
    var envName by remember(resource.id) { mutableStateOf(resource.envName.orEmpty()) }
    var newSecret by remember(resource.id) { mutableStateOf("") }
    var clearSecret by remember(resource.id) { mutableStateOf(false) }
    var tagsText by remember(resource.id) { mutableStateOf(resource.tags.joinToString(", ")) }
    var online by remember(resource.id) { mutableStateOf(resource.online) }
    var needsApproval by remember(resource.id) { mutableStateOf(resource.needsApproval) }
    var saving by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }

    val presets = listOf(
        Triple("model", "单元模型的资源", "cpu"),
        Triple("api_key", "API Key", "key"),
        Triple("device", "远程电脑设备的资源", "desktop"),
        Triple("skill", "技能以及工作流处理方法", "sparkles"),
        Triple("database", "数据库连接", "database"),
        Triple("webhook", "通知与机器人", "bell"),
        Triple("bookmark", "站点与账号入口", "globe")
    )

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("编辑资源", fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
                    navigationIcon = { TextButton(onClick = onDismiss) { Text("取消") } },
                    actions = {
                        TextButton(
                            enabled = !saving && name.trim().isNotEmpty() && desc.trim().isNotEmpty(),
                            onClick = {
                                saving = true
                                scope.launch {
                                    val dict = fieldPairs.mapNotNull { (k, v) ->
                                        val ck = k.trim(); val cv = v.trim()
                                        if (ck.isNotEmpty() && cv.isNotEmpty()) ck to cv else null
                                    }.toMap()
                                    val parsedTags = tagsText.split(",", "，").map { it.trim() }.filter { it.isNotEmpty() }
                                    val secField = when {
                                        newSecret.trim().isNotEmpty() -> newSecret.trim()
                                        clearSecret -> ""
                                        else -> null
                                    }
                                    val payload = PatchResourcePayload(
                                        kind = if (!isManagedMcp && kind.trim().isNotEmpty()) kind.trim() else null,
                                        categoryLabel = if (!isManagedMcp) categoryLabel.trim() else null,
                                        icon = if (!isManagedMcp) iconHint.trim() else null,
                                        fields = dict,
                                        name = name.trim(),
                                        description = desc.trim(),
                                        content = content,
                                        envName = envName.trim(),
                                        secret = secField,
                                        tags = parsedTags,
                                        online = online,
                                        needsApproval = needsApproval
                                    )
                                    val ok = store.updateResource(resource, payload)
                                    saving = false
                                    if (ok) onDismiss()
                                }
                            }
                        ) { Text(if (saving) "保存中…" else "保存") }
                    }
                )
            }
        ) { pad ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(pad)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (!isManagedMcp) {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        presets.forEach { (pk, pl, pi) ->
                            FilterChip(
                                selected = kind == pk,
                                onClick = { kind = pk; categoryLabel = pl; iconHint = pi },
                                label = { Text(pl, fontSize = 12.sp) }
                            )
                        }
                    }
                    OutlinedTextField(value = categoryLabel, onValueChange = { categoryLabel = it }, label = { Text("分类显示名") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = kind, onValueChange = { kind = it }, label = { Text("类型英文标识") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }

                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("资源名称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = desc, onValueChange = { desc = it }, label = { Text("用途说明") }, minLines = 2, maxLines = 4, modifier = Modifier.fillMaxWidth())

                Text("动态结构化字段", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = tc.textSecondary)
                fieldPairs.forEachIndexed { idx, (k, v) ->
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            value = k,
                            onValueChange = { nk -> fieldPairs = fieldPairs.toMutableList().also { it[idx] = nk to v } },
                            placeholder = { Text("属性名", fontSize = 12.sp) },
                            singleLine = true,
                            modifier = Modifier.weight(0.4f)
                        )
                        OutlinedTextField(
                            value = v,
                            onValueChange = { nv -> fieldPairs = fieldPairs.toMutableList().also { it[idx] = k to nv } },
                            placeholder = { Text("属性值", fontSize = 12.sp) },
                            singleLine = true,
                            modifier = Modifier.weight(0.6f)
                        )
                        IconButton(onClick = { fieldPairs = fieldPairs.toMutableList().also { it.removeAt(idx) } }) {
                            Icon(Icons.Rounded.RemoveCircle, null, tint = TelosColors.StatusRed)
                        }
                    }
                }
                TextButton(onClick = { fieldPairs = fieldPairs + ("" to "") }) {
                    Icon(Icons.Rounded.AddCircleOutline, null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("添加动态字段")
                }

                OutlinedTextField(value = envName, onValueChange = { envName = it }, label = { Text("环境变量名（如 DEEPSEEK_API_KEY）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (resource.hasSecret == true && !clearSecret) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Text("当前密钥：${resource.secretMask ?: "已加密"}", fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = tc.textSecondary, modifier = Modifier.weight(1f))
                        TextButton(onClick = { clearSecret = true; newSecret = "" }) { Text("清除", color = TelosColors.StatusRed) }
                    }
                }
                OutlinedTextField(
                    value = newSecret,
                    onValueChange = { newSecret = it },
                    label = { Text(if (resource.hasSecret == true) "输入新密钥以替换（留空不改）" else "可选：加密保存的 API Key / 密码") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(
                    value = content,
                    onValueChange = { content = it },
                    label = { Text(if (kind == "skill") "工作流 SOP 与处理方法" else "详细配置 / 调用说明") },
                    minLines = 4,
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(value = tagsText, onValueChange = { tagsText = it }, label = { Text("标签（逗号分隔）") }, singleLine = true, modifier = Modifier.fillMaxWidth())

                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("启用该资源", modifier = Modifier.weight(1f))
                    Switch(checked = online, onCheckedChange = { online = it })
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("敏感操作需审批", modifier = Modifier.weight(1f))
                    Switch(checked = needsApproval, onCheckedChange = { needsApproval = it })
                }

                OutlinedButton(
                    onClick = { confirmDelete = true },
                    shape = CircleShape,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(Icons.Rounded.DeleteOutline, null, tint = TelosColors.StatusRed)
                    Spacer(Modifier.width(6.dp))
                    Text("删除该资源", color = TelosColors.StatusRed)
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("确认删除「${resource.name}」？") },
            text = { Text("删除后该资源及其关联的加密凭据将从统一资源库中移除。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch { store.deleteResource(resource); onDismiss() }
                }) { Text("删除", color = TelosColors.StatusRed) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("取消") } }
        )
    }
}
