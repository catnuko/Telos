package ai.telos.mobile.core

import android.content.Context
import java.io.File

class StandalonePersonaDisk(context: Context) {
    private data class CoreFileSpec(val key: String, val title: String, val subtitle: String, val seed: String)

    private val coreFileSpecs = listOf(
        CoreFileSpec("IDENTITY.md", "身份档案", "名字、自我介绍与基本设定", "# IDENTITY\n- Name: 小海豚\n- Role: 随身个人 AI 伙伴\n"),
        CoreFileSpec("SOUL.md", "性格与灵魂", "沟通语气、价值观与相处分寸", "# SOUL\n温和真诚、实事求是、干脆利落，像懂事可靠的朋友一样陪伴与协助。\n"),
        CoreFileSpec("USER.md", "关于主人", "称呼、偏好、作息与关注重点", "# USER\n（在日常对话中自然了解并记录主人的习惯与偏好）\n"),
        CoreFileSpec("MEMORY.md", "长期记忆", "跨对话值得记住的重要事实与决定", "# MEMORY\n（记录长期有效的背景信息、关键决定与经验）\n"),
        CoreFileSpec("CUSTOM_PROMPT.md", "自定义指令", "主人显式设定的额外长期规则", ""),
        CoreFileSpec("AGENTS.md", "协作经验", "工具使用偏好与避坑约定", "# AGENTS\n优先给出直接可执行的结论，在手机独立模式下善用本地记忆、动态资源与云端连接器。\n"),
        CoreFileSpec("PROACTIVE_PREFERENCES.md", "主动关怀偏好", "提醒节奏与打扰边界", "# PROACTIVE\n只在真正重要或主人交代跟进的事项上提醒。\n")
    )

    val baseDir: File = File(context.filesDir, "TelosStandalone").apply { mkdirs() }
    val personaDir: File = File(baseDir, "persona").apply {
        mkdirs()
        File(this, "people").mkdirs()
        File(this, "groups").mkdirs()
    }
    val attachmentsDir: File = File(baseDir, "attachments").apply { mkdirs() }

    fun ensureSeeded() {
        for (spec in coreFileSpecs) {
            val f = File(personaDir, spec.key)
            if (!f.exists()) {
                runCatching { f.writeText(spec.seed) }
            }
        }
    }

    fun absorbHostPersona(snap: PersonaSnapshot, preservingDirty: Set<String>) {
        ensureSeeded()
        for (f in snap.files) {
            if (f.key !in preservingDirty) {
                runCatching { File(personaDir, f.key).writeText(f.content) }
            }
        }
        for (rel in snap.relationships) {
            if (rel.target !in preservingDirty) {
                resolveSafeTarget(rel.target)?.let { (_, file) ->
                    file.parentFile?.mkdirs()
                    runCatching { file.writeText(rel.content) }
                }
            }
        }
        if ("IDENTITY.md" !in preservingDirty && snap.assistantName.trim().isNotEmpty()) {
            setAssistantName(snap.assistantName)
        }
    }

    fun getAssistantName(): String {
        ensureSeeded()
        val f = File(personaDir, "IDENTITY.md")
        val txt = runCatching { f.readText() }.getOrDefault("")
        for (line in txt.lines()) {
            val t = line.trim()
            val lower = t.lowercase()
            if (lower.startsWith("- name:") || t.startsWith("名字：") || t.startsWith("- 名字:")) {
                val sepIdx = t.indexOfFirst { it == ':' || it == '：' }
                if (sepIdx >= 0) {
                    val value = t.substring(sepIdx + 1).trim()
                    if (value.isNotEmpty()) return value.take(24)
                }
            }
        }
        return "小海豚"
    }

    fun setAssistantName(raw: String): String {
        ensureSeeded()
        val clean = raw.trim().take(24)
        if (clean.isEmpty()) return getAssistantName()
        val f = File(personaDir, "IDENTITY.md")
        val content = runCatching { f.readText() }.getOrDefault("# IDENTITY\n")
        val lines = content.lines().toMutableList()
        var replaced = false
        for (i in lines.indices) {
            if (lines[i].trim().lowercase().startsWith("- name:")) {
                lines[i] = "- Name: $clean"
                replaced = true
                break
            }
        }
        if (!replaced) {
            lines.add(minOf(1, lines.size), "- Name: $clean")
        }
        runCatching { f.writeText(lines.joinToString("\n")) }
        return clean
    }

    private fun resolveSafeTarget(target: String): Pair<String, File>? {
        val trimmed = target.trim()
        if (coreFileSpecs.any { it.key == trimmed }) {
            return trimmed to File(personaDir, trimmed)
        }
        if (trimmed.startsWith("people/") || trimmed.startsWith("groups/")) {
            val isPerson = trimmed.startsWith("people/")
            val rawSlug = trimmed.drop(7)
                .replace(".md", "")
                .replace("/", "_")
                .replace("..", "")
                .trim()
            if (rawSlug.isEmpty()) return null
            val sub = if (isPerson) "people" else "groups"
            val canonical = "$sub/$rawSlug.md"
            return canonical to File(personaDir, canonical)
        }
        return null
    }

    fun readTarget(target: String): String {
        ensureSeeded()
        val (canonical, file) = resolveSafeTarget(target) ?: return "不支持的档案路径：$target"
        return if (file.exists()) runCatching { file.readText() }.getOrDefault("") else "（档案尚未创建：$canonical）"
    }

    fun writeTarget(target: String, content: String, mode: String = "replace"): Triple<String, Int, String>? {
        ensureSeeded()
        val (canonical, file) = resolveSafeTarget(target) ?: return null
        val finalText = if (mode == "append" && file.exists()) {
            val existing = runCatching { file.readText() }.getOrDefault("")
            if (existing.isEmpty()) content
            else if (existing.endsWith("\n")) "$existing\n$content"
            else "$existing\n\n$content"
        } else {
            content
        }
        file.parentFile?.mkdirs()
        runCatching { file.writeText(finalText) }
        return Triple(canonical, finalText.toByteArray(Charsets.UTF_8).size, getAssistantName())
    }

    fun deleteRelationship(target: String): Boolean {
        if (!target.startsWith("people/") && !target.startsWith("groups/")) return false
        val (_, file) = resolveSafeTarget(target) ?: return false
        return runCatching { file.delete() }.getOrDefault(false)
    }

    fun searchAll(query: String): List<Pair<String, String>> {
        ensureSeeded()
        val terms = query.lowercase().split(" ").filter { it.isNotBlank() }
        if (terms.isEmpty()) return emptyList()
        val snap = snapshot(null)
        val hits = mutableListOf<Pair<String, String>>()
        for (f in snap.files) {
            val lower = f.content.lowercase()
            if (terms.any { lower.contains(it) }) {
                hits += f.key to f.content.replace("\n", " ").take(180)
            }
        }
        for (r in snap.relationships) {
            val lower = "${r.title} ${r.content}".lowercase()
            if (terms.any { lower.contains(it) }) {
                hits += r.target to r.content.replace("\n", " ").take(180)
            }
        }
        return hits
    }

    fun snapshot(avatarUpdatedAt: Double?): PersonaSnapshot {
        ensureSeeded()
        val files = coreFileSpecs.map { spec ->
            val f = File(personaDir, spec.key)
            val content = runCatching { f.readText() }.getOrDefault("")
            val mtime = if (f.exists()) f.lastModified().toDouble() else System.currentTimeMillis().toDouble()
            PersonaFileView(
                key = spec.key,
                title = spec.title,
                subtitle = spec.subtitle,
                content = content,
                size = content.toByteArray(Charsets.UTF_8).size,
                updatedAt = mtime
            )
        }
        val relationships = mutableListOf<RelationshipEntry>()
        for ((kind, folder) in listOf("person" to "people", "group" to "groups")) {
            val dir = File(personaDir, folder)
            dir.listFiles()?.filter { it.extension == "md" }?.forEach { file ->
                val slug = file.nameWithoutExtension
                val content = runCatching { file.readText() }.getOrDefault("")
                val lines = content.lines()
                val firstLine = lines.map { it.replace("#", "").trim() }.firstOrNull { it.isNotEmpty() } ?: slug
                val summary = lines.map { it.trim() }.drop(1).firstOrNull { it.isNotEmpty() }.orEmpty().take(120)
                relationships += RelationshipEntry(
                    kind = kind,
                    slug = "$kind:$slug",
                    target = "$folder/$slug.md",
                    title = firstLine,
                    summary = summary,
                    content = content,
                    updatedAt = file.lastModified().toDouble()
                )
            }
        }
        relationships.sortByDescending { it.updatedAt }
        return PersonaSnapshot(
            assistantName = getAssistantName(),
            avatarUpdatedAt = avatarUpdatedAt,
            files = files,
            relationships = relationships,
            systemPromptPath = "Android 与电脑端共享记忆档案"
        )
    }

    fun promptContextBlock(): String {
        val snap = snapshot(null)
        val sections = mutableListOf<String>()
        for (f in snap.files) {
            if (f.content.trim().isNotEmpty()) {
                sections += "### ${f.key}\n${f.content.take(2500)}"
            }
        }
        if (snap.relationships.isNotEmpty()) {
            val idx = snap.relationships.joinToString("\n") { "- ${it.target}：${it.title} ${it.summary}" }
            sections += "### 人脉与群组关系索引\n$idx"
        }
        return sections.joinToString("\n\n")
    }
}
