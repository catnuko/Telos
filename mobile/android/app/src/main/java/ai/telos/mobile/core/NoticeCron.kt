package ai.telos.mobile.core

import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId

/**
 * 轻量 5 段 Cron 计算（分 时 日 月 周），只在主机离线/进程重启后用于推算下一次「到点提醒」。
 * 主机在线时始终以 TelosSchedule.nextRunAt 为准，避免与主机调度结果产生偏差。
 */
object NoticeCron {
    private data class Field(val values: Set<Int>, val wildcard: Boolean)

    private data class Fields(
        val minute: Field,
        val hour: Field,
        val dom: Field,
        val month: Field,
        val dow: Field
    )

    private val MONTH_NAMES = mapOf(
        "jan" to 1, "feb" to 2, "mar" to 3, "apr" to 4, "may" to 5, "jun" to 6,
        "jul" to 7, "aug" to 8, "sep" to 9, "oct" to 10, "nov" to 11, "dec" to 12
    )

    private val DOW_NAMES = mapOf(
        "sun" to 0, "mon" to 1, "tue" to 2, "wed" to 3, "thu" to 4, "fri" to 5, "sat" to 6
    )

    fun isValid(cron: String): Boolean = parse(cron) != null

    /** 返回严格晚于 afterMillis 的下一次触发时间（epoch 毫秒）。 */
    fun next(cron: String, afterMillis: Long, zone: ZoneId): Long? {
        val fields = parse(cron) ?: return null
        val after = Instant.ofEpochMilli(afterMillis).atZone(zone)
        val start = after.plusMinutes(1).withSecond(0).withNano(0)
        val endDate = after.toLocalDate().plusYears(8)
        var date = start.toLocalDate()
        val hours = fields.hour.values.sorted()
        val minutes = fields.minute.values.sorted()
        while (!date.isAfter(endDate)) {
            if (date.monthValue in fields.month.values && dayMatches(fields, date.dayOfMonth, date.dayOfWeek)) {
                for (h in hours) {
                    for (m in minutes) {
                        val candidate = date.atTime(h, m).atZone(zone)
                        if (candidate.toInstant().toEpochMilli() > afterMillis) {
                            return candidate.toInstant().toEpochMilli()
                        }
                    }
                }
            }
            date = date.plusDays(1)
        }
        return null
    }

    private fun dayMatches(fields: Fields, dayOfMonth: Int, dow: DayOfWeek): Boolean {
        val domOk = fields.dom.wildcard || dayOfMonth in fields.dom.values
        val dowValue = dow.value % 7
        val dowOk = fields.dow.wildcard || dowValue in fields.dow.values
        return when {
            fields.dom.wildcard && fields.dow.wildcard -> true
            fields.dom.wildcard -> dowOk
            fields.dow.wildcard -> domOk
            else -> domOk || dowOk
        }
    }

    private fun parse(cron: String): Fields? {
        val parts = cron.trim().split(Regex("\\s+"))
        if (parts.size != 5) return null
        val minute = parseField(parts[0], 0, 59, emptyMap()) ?: return null
        val hour = parseField(parts[1], 0, 23, emptyMap()) ?: return null
        val dom = parseField(parts[2], 1, 31, emptyMap()) ?: return null
        val month = parseField(parts[3], 1, 12, MONTH_NAMES) ?: return null
        val dow = parseField(parts[4], 0, 7, DOW_NAMES) { if (it == 7) 0 else it } ?: return null
        return Fields(minute, hour, dom, month, dow)
    }

    private fun parseField(
        raw: String,
        min: Int,
        max: Int,
        names: Map<String, Int>,
        normalize: (Int) -> Int = { it }
    ): Field? {
        val text = raw.trim().lowercase()
        if (text.isEmpty()) return null
        val wildcard = text == "*" || text == "?"
        val values = mutableSetOf<Int>()
        for (pieceRaw in text.split(',')) {
            val piece = pieceRaw.trim()
            if (piece.isEmpty()) return null
            val slashParts = piece.split('/')
            if (slashParts.size > 2) return null
            val base = slashParts[0]
            val step = if (slashParts.size == 2) {
                slashParts[1].toIntOrNull()?.takeIf { it > 0 } ?: return null
            } else 1
            val range: IntRange = when {
                base == "*" || base == "?" -> min..max
                base.contains('-') -> {
                    val bits = base.split('-', limit = 2)
                    val s = parseValue(bits[0], min, max, names) ?: return null
                    val e = parseValue(bits[1], min, max, names) ?: return null
                    if (s > e) return null
                    s..e
                }
                else -> {
                    val v = parseValue(base, min, max, names) ?: return null
                    v..v
                }
            }
            var value = range.first
            while (value <= range.last) {
                values += normalize(value)
                value += step
            }
        }
        if (values.isEmpty()) return null
        return Field(values, wildcard)
    }

    private fun parseValue(raw: String, min: Int, max: Int, names: Map<String, Int>): Int? {
        val text = raw.trim().lowercase()
        val value = names[text] ?: text.toIntOrNull() ?: return null
        return value.takeIf { it in min..max }
    }
}