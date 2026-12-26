package ai.telos.mobile.core

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import kotlin.math.floor

// 独立模式空间工具声明与分发：复用 SpacesController 的本地/主机隔离读写与版本记录，
// 不在引擎内另建一套存储，也不触发空间后台动作，避免与刷新手势/空间动作形成嵌套循环。
internal object LocalToolSpaces {
    val toolNames: Set<String> = setOf(
        "space_list",
        "space_read",
        "space_upsert",
        "space_update_data",
        "space_rollback",
        "space_delete"
    )

    private val prettyJson = Json { prettyPrint = true }

    fun declarations(): List<JsonObject> = listOf(
        buildJsonObject {
            put("name", "space_list")
            put("description", "列出「空间」Tab 中所有 AI 生成的交互式个人空间 App")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {}
            }
        },
        buildJsonObject {
            put("name", "space_read")
            put("description", "读取指定空间的元信息、最新 data.json 数据与快照列表（可选包含 index.html）")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    putJsonObject("id") {
                        put("type", "string")
                        put("description", "空间 ID")
                    }
                    putJsonObject("includeHtml") {
                        put("type", "boolean")
                        put("description", "是否包含 index.html 源码")
                    }
                }
                putJsonArray("required") { add("id") }
            }
        },
        buildJsonObject {
            put("name", "space_upsert")
            put(
                "description",
                "创建或更新一个交互式「空间」App（单文件 HTML + 结构化数据）。首次创建必须提供完整 index.html；仅修改数据请用 space_update_data"
            )
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    putJsonObject("id") { put("type", "string") }
                    putJsonObject("name") { put("type", "string") }
                    putJsonObject("description") { put("type", "string") }
                    putJsonObject("icon") {
                        put("type", "string")
                        put("description", "sf symbol 或 emoji，默认 sparkles")
                    }
                    putJsonObject("accent") {
                        put("type", "string")
                        put("enum", buildJsonArray {
                            listOf("cyan", "blue", "indigo", "purple", "green", "amber", "rose").forEach { add(it) }
                        })
                    }
                    putJsonObject("summary") { put("type", "string") }
                    putJsonObject("badge") { put("type", "string") }
                    putJsonObject("html") {
                        put("type", "string")
                        put("description", "单文件内联 HTML/CSS/JS（无外部依赖）")
                    }
                    putJsonObject("data") {
                        put("type", "object")
                        put("description", "结构化数据，写入 data.json")
                    }
                    putJsonObject("autoRefreshCron") {
                        put("type", "string")
                        put("description", "5 段 cron，启用定时自动刷新")
                    }
                    putJsonObject("autoRefreshPrompt") { put("type", "string") }
                    putJsonObject("note") {
                        put("type", "string")
                        put("description", "变更说明")
                    }
                }
                putJsonArray("required") {
                    add("name")
                }
            }
        },
        buildJsonObject {
            put("name", "space_update_data")
            put(
                "description",
                "更新指定空间的 data.json（支持 merge 或 replace），不更新 HTML 也不重复刷卡片"
            )
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    putJsonObject("id") { put("type", "string") }
                    putJsonObject("data") {
                        put("type", "object")
                        put("description", "最新完整/增量数据对象")
                    }
                    putJsonObject("mode") {
                        put("type", "string")
                        put("enum", buildJsonArray {
                            add("merge")
                            add("replace")
                        })
                        put("description", "默认 merge")
                    }
                    putJsonObject("summary") { put("type", "string") }
                    putJsonObject("badge") { put("type", "string") }
                }
                putJsonArray("required") {
                    add("id")
                    add("data")
                }
            }
        },
        buildJsonObject {
            put("name", "space_rollback")
            put(
                "description",
                "回滚到指定空间的历史快照（不传 version 则回滚到上一版本）"
            )
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    putJsonObject("id") { put("type", "string") }
                    putJsonObject("version") {
                        put("type", "number")
                        put("description", "目标版本号")
                    }
                }
                putJsonArray("required") { add("id") }
            }
        },
        buildJsonObject {
            put("name", "space_delete")
            put("description", "删除指定空间")
            putJsonObject("parameters") {
                put("type", "object")
                putJsonObject("properties") {
                    putJsonObject("id") { put("type", "string") }
                }
                putJsonArray("required") { add("id") }
            }
        }
    )

    fun promptSummary(controller: SpacesController?): String {
        val all = controller?.spacesById?.values?.sortedByDescending { it.updatedAt } ?: emptyList()
        if (all.isEmpty()) return "暂无"
        return all.joinToString("、") { "${it.id}「${it.name}」" }
    }

    fun prettyJsonText(data: JsonObject): String {
        return runCatching { prettyJson.encodeToString(JsonElement.serializer(), data) }
            .getOrElse { data.toString() }
    }

    suspend fun dispatch(
        name: String,
        args: JsonObject,
        controller: SpacesController
    ): Triple<String, String, GenerativeUIPayload?>? {
        return when (name) {
            "space_list" -> spaceList(controller)
            "space_read" -> spaceRead(args, controller)
            "space_upsert" -> spaceUpsert(args, controller)
            "space_update_data" -> spaceUpdateData(args, controller)
            "space_rollback" -> spaceRollback(args, controller)
            "space_delete" -> spaceDelete(args, controller)
            else -> null
        }
    }

    private fun spaceList(controller: SpacesController): Triple<String, String, GenerativeUIPayload?> {
        val all = controller.spacesById.values.sortedByDescending { it.updatedAt }
        if (all.isEmpty()) {
            return Triple("当前「空间」Tab 尚未创建任何交互式应用，可直接调用 space_upsert 创建。", "ok", null)
        }
        val lines = all.joinToString("\n") { sp ->
            val badgeText = sp.summary?.takeIf { it.isNotBlank() }?.let { " | $it" }.orEmpty()
            "- 「${sp.name}」(id=${sp.id}, v${sp.version}$badgeText)：${sp.description}"
        }
        return Triple("当前共有 ${all.size} 个空间：\n$lines", "ok", null)
    }

    private fun spaceRead(
        args: JsonObject,
        controller: SpacesController
    ): Triple<String, String, GenerativeUIPayload?> {
        val id = optStr(args, "id")?.trim().orEmpty()
        val bundle = controller.readBundleCached(id)
            ?: return Triple("未找到空间 $id", "error", null)
        val includeHtml = strictBoolean(args["includeHtml"]) == true
        val parts = mutableListOf(
            "空间「${bundle.space.name}」(${bundle.space.id}, v${bundle.space.version})",
            "data.json：\n${prettyJsonText(bundle.data)}"
        )
        if (includeHtml) parts.add("index.html：\n${bundle.html}")
        return Triple(parts.joinToString("\n\n"), "ok", null)
    }

    private fun spaceUpsert(
        args: JsonObject,
        controller: SpacesController
    ): Triple<String, String, GenerativeUIPayload?> {
        val rawId = optStr(args, "id")?.trim().orEmpty()
        val existed = rawId.isNotEmpty() && (
            controller.readBundleCached(rawId) != null ||
                controller.spacesById.containsKey(SpaceLocalStorage.sanitizeId(rawId))
            )
        val bundle = try {
            controller.upsertLocalSpace(
                id = rawId.ifEmpty { null },
                name = optStr(args, "name")?.trim().orEmpty(),
                description = optStr(args, "description"),
                icon = optStr(args, "icon"),
                accent = optStr(args, "accent"),
                summary = optStr(args, "summary"),
                badge = optStr(args, "badge"),
                html = optStr(args, "html"),
                data = args["data"] as? JsonObject,
                autoRefreshCron = optStr(args, "autoRefreshCron"),
                autoRefreshPrompt = optStr(args, "autoRefreshPrompt"),
                note = optStr(args, "note")
            )
        } catch (e: SpaceException) {
            return Triple(e.message ?: "空间保存失败", "error", null)
        }
        val sp = bundle.space
        val ui = GenerativeUIPayload(
            kind = "space_card",
            action = if (existed) "updated" else "created",
            title = sp.name,
            subtitle = sp.summary ?: sp.description,
            badge = sp.badge ?: "v${sp.version}",
            icon = sp.icon,
            accent = sp.accent,
            space = SpaceCardSnapshot(
                id = sp.id,
                name = sp.name,
                description = sp.description,
                summary = sp.summary,
                badge = sp.badge
            )
        )
        val verb = if (existed) "已更新" else "已创建"
        return Triple("${verb}空间「${sp.name}」（id=${sp.id}, v${sp.version}）", "ok", ui)
    }

    private suspend fun spaceUpdateData(
        args: JsonObject,
        controller: SpacesController
    ): Triple<String, String, GenerativeUIPayload?> {
        currentCoroutineContext().ensureActive()
        val id = optStr(args, "id")?.trim().orEmpty()
        val data = args["data"] as? JsonObject
            ?: return Triple("data 必须是 JSON 对象", "error", null)
        val mode = if (optStr(args, "mode") == "replace") "replace" else "merge"
        val updated = controller.updateSpaceData(
            id = id,
            data = data,
            mode = mode,
            summary = optStr(args, "summary"),
            badge = optStr(args, "badge")
        )
        currentCoroutineContext().ensureActive()
        val sp = updated?.space ?: return Triple("保存空间数据失败", "error", null)
        return Triple("已刷新空间「${sp.name}」的数据", "ok", null)
    }

    private suspend fun spaceRollback(
        args: JsonObject,
        controller: SpacesController
    ): Triple<String, String, GenerativeUIPayload?> {
        currentCoroutineContext().ensureActive()
        val id = optStr(args, "id")?.trim().orEmpty()
        val version = versionArg(args["version"])
        val restored = controller.rollbackSpace(id, version)
        currentCoroutineContext().ensureActive()
        val sp = restored?.space ?: return Triple("回滚空间失败", "error", null)
        return Triple("已回滚空间「${sp.name}」并发布为 v${sp.version}", "ok", null)
    }

    private suspend fun spaceDelete(
        args: JsonObject,
        controller: SpacesController
    ): Triple<String, String, GenerativeUIPayload?> {
        currentCoroutineContext().ensureActive()
        val id = optStr(args, "id")?.trim().orEmpty()
        val ok = controller.deleteSpace(id)
        currentCoroutineContext().ensureActive()
        if (!ok) return Triple("删除空间失败", "error", null)
        return Triple("已删除空间 $id", "ok", null)
    }

    private fun optStr(args: JsonObject, key: String): String? {
        val primitive = args[key] as? JsonPrimitive ?: return null
        if (primitive is JsonNull || !primitive.isString) return null
        return primitive.content
    }

    private fun strictBoolean(element: JsonElement?): Boolean? {
        val primitive = element as? JsonPrimitive ?: return null
        if (primitive is JsonNull || primitive.isString) return null
        return primitive.booleanOrNull
    }

    private fun versionArg(element: JsonElement?): Int? {
        val primitive = element as? JsonPrimitive ?: return null
        if (primitive is JsonNull || primitive.isString) return null
        val value = primitive.doubleOrNull ?: return null
        if (!value.isFinite() || value < 0 || value != floor(value)) return null
        return value.toInt()
    }
}