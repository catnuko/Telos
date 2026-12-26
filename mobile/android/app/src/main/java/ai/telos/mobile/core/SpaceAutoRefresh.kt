package ai.telos.mobile.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.io.File
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * Standard 5-field cron parser + next-run calculator used by standalone Space auto refresh.
 * Fields: minute hour day-of-month month day-of-week (0/7 = Sunday).
 * Supports `*`, `* / step`, `a-b`, `a-b/step`, `a,b,c` and common JAN..DEC / SUN..SAT names.
 */
object SpaceCron {
    data class Spec(
        val minutes: Set<Int>,
        val hours: Set<Int>,
        val daysOfMonth: Set<Int>,
        val months: Set<Int>,
        val daysOfWeek: Set<Int>,
        val domRestricted: Boolean,
        val dowRestricted: Boolean,
        val normalized: String
    )

    private val MONTH_NAMES = mapOf(
        "JAN" to 1, "FEB" to 2, "MAR" to 3, "APR" to 4, "MAY" to 5, "JUN" to 6,
        "JUL" to 7, "AUG" to 8, "SEP" to 9, "OCT" to 10, "NOV" to 11, "DEC" to 12
    )
    private val DOW_NAMES = mapOf(
        "SUN" to 0, "MON" to 1, "TUE" to 2, "WED" to 3, "THU" to 4, "FRI" to 5, "SAT" to 6
    )

    fun isValid(raw: String): Boolean = parse(raw) != null

    fun parse(raw: String): Spec? {
        val fields = raw.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (fields.size != 5) return null
        val minutes = parseField(fields[0], 0, 59) ?: return null
        val hours = parseField(fields[1], 0, 23) ?: return null
        val dom = parseField(fields[2], 1, 31) ?: return null
        val months = parseField(fields[3], 1, 12, MONTH_NAMES) ?: return null
        val dowRaw = parseField(fields[4], 0, 7, DOW_NAMES, normalizeDow = true) ?: return null
        return Spec(
            minutes = minutes,
            hours = hours,
            daysOfMonth = dom,
            months = months,
            daysOfWeek = dowRaw,
            domRestricted = fields[2].trim() != "*",
            dowRestricted = fields[4].trim() != "*",
            normalized = fields.joinToString(" ")
        )
    }

    private fun parseField(
        field: String,
        min: Int,
        max: Int,
        names: Map<String, Int> = emptyMap(),
        normalizeDow: Boolean = false
    ): Set<Int>? {
        val out = linkedSetOf<Int>()
        val tokens = field.trim().split(',')
        if (tokens.isEmpty()) return null
        for (token in tokens) {
            if (token.isEmpty()) return null
            val slash = token.split('/')
            if (slash.size > 2) return null
            val base = slash[0]
            val step = if (slash.size == 2) {
                slash[1].toIntOrNull()?.takeIf { it > 0 } ?: return null
            } else 1
            val from: Int
            val to: Int
            when {
                base == "*" -> {
                    from = min
                    to = max
                }
                base.contains('-') -> {
                    val bounds = base.split('-')
                    if (bounds.size != 2) return null
                    val a = parseValue(bounds[0], names) ?: return null
                    val b = parseValue(bounds[1], names) ?: return null
                    if (a > b) return null
                    from = a
                    to = b
                }
                else -> {
                    val v = parseValue(base, names) ?: return null
                    if (slash.size == 2) {
                        // Vixie extension: "5/15" means from 5 through max with step 15.
                        from = v
                        to = max
                    } else {
                        if (v < min || v > max) return null
                        from = v
                        to = v
                    }
                }
            }
            if (from < min || to > max || from > to) return null
            var cur = from
            while (cur <= to) {
                val value = if (normalizeDow && cur == 7) 0 else cur
                out.add(value)
                cur += step
            }
        }
        return out.ifEmpty { null }
    }

    private fun parseValue(raw: String, names: Map<String, Int>): Int? {
        raw.toIntOrNull()?.let { return it }
        return names[raw.uppercase()]
    }

    /** Next trigger strictly after [afterMs], or null when no run exists in the next 5 years. */
    fun nextAfter(raw: String, afterMs: Long, zone: ZoneId = ZoneId.systemDefault()): Long? {
        val spec = parse(raw) ?: return null
        return nextAfter(spec, afterMs, zone)
    }

    fun nextAfter(spec: Spec, afterMs: Long, zone: ZoneId = ZoneId.systemDefault()): Long? {
        val startInstant = Instant.ofEpochMilli(afterMs)
        val start = startInstant.atZone(zone)
        val limitDay = start.toLocalDate().plusYears(5)
        val minutes = spec.minutes.sorted()
        val hours = spec.hours.sorted()
        var day = start.toLocalDate()
        // For the first day start from the current minute to avoid scanning earlier hours.
        while (!day.isAfter(limitDay)) {
            if (day.monthValue in spec.months && dayMatches(spec, day)) {
                val minHour = if (day == start.toLocalDate()) start.hour else 0
                for (h in hours) {
                    if (h < minHour) continue
                    for (m in minutes) {
                        if (day == start.toLocalDate() && h == start.hour && m < start.minute) continue
                        val candidate = ZonedDateTime.of(day, LocalTime.of(h, m), zone)
                        val instant = candidate.toInstant()
                        if (instant.isAfter(startInstant)) return instant.toEpochMilli()
                    }
                }
            }
            day = day.plusDays(1)
        }
        return null
    }

    private fun dayMatches(spec: Spec, day: java.time.LocalDate): Boolean {
        val domMatch = day.dayOfMonth in spec.daysOfMonth
        val dow = day.dayOfWeek.value % 7 // MON=1..SUN=7 -> SUN=0
        val dowMatch = dow in spec.daysOfWeek
        return when {
            spec.domRestricted && spec.dowRestricted -> domMatch || dowMatch
            else -> domMatch && dowMatch
        }
    }

    /** Short Chinese description for UI surfaces; falls back to the raw expression. */
    fun describe(raw: String): String {
        val trimmed = raw.trim()
        val spec = parse(trimmed) ?: return trimmed
        val allMonths = spec.months.size == 12
        val allDom = spec.daysOfMonth.size == 31
        val allDow = spec.daysOfWeek.size == 7
        val allHours = spec.hours.size == 24
        if (allMonths && allDom && allDow) {
            if (spec.hours.size == 1 && spec.minutes.size == 1) {
                val h = spec.hours.first()
                val m = spec.minutes.first()
                return "每天 %02d:%02d".format(h, m)
            }
            if (allHours && spec.minutes.size == 1) {
                val m = spec.minutes.first()
                return if (m == 0) "每小时整点" else "每小时第 $m 分"
            }
            if (allHours && spec.minutes.size > 1 && spec.minutes.size <= 12) {
                return "每小时第 ${spec.minutes.sorted().joinToString("、")} 分"
            }
        }
        return trimmed
    }
}

@Serializable
private data class SpaceAutoRefreshDiskState(
    val lastFiredSlots: Map<String, Long> = emptyMap()
)

/**
 * In-process scheduler for standalone Space auto refresh.
 *
 * - Only runs when the app is in standalone mode (`!store.isPaired && store.api == null`).
 *   In host-paired mode the host owns auto refresh; the local scheduler stays idle.
 * - Computes the next cron slot per space, persists the last fired slot so a recreated
 *   controller cannot double-fire the same slot, and never triggers a space that already
 *   has a refresh in flight.
 * - The loop always sleeps between 1s and 60s and advances the slot before triggering,
 *   so a failing/offline model or bad cron can never spin or retrigger in a tight loop.
 */
internal class SpaceAutoRefreshScheduler(
    private val store: TelosStore,
    private val stateFile: File,
    private val spacesProvider: () -> List<TelosSpaceSummary>,
    private val isBusy: (String) -> Boolean,
    private val onTrigger: (TelosSpaceSummary) -> Unit
) {
    private data class Slot(val cron: String, val nextAt: Long)

    private val nextBySpace = HashMap<String, Slot>()
    private val lastFiredSlots = HashMap<String, Long>()
    private var stateLoaded = false
    private var loopJob: Job? = null

    fun ensureStarted() {
        if (loopJob?.isActive == true) return
        loopJob = store.scope.launch {
            loadState()
            while (isActive) {
                val waitMs = try {
                    tick()
                } catch (c: CancellationException) {
                    throw c
                } catch (_: Exception) {
                    60_000L
                }
                delay(waitMs.coerceIn(1_000L, 60_000L))
            }
        }
    }

    fun stop() {
        loopJob?.cancel()
        loopJob = null
    }

    /** Host mode became active: drop cached slots so returning to standalone schedules from "now". */
    fun suspendForHostMode() {
        nextBySpace.clear()
    }

    fun onSpacesChanged() {
        // Slots are recalculated lazily inside tick(); nothing heavy to do here.
    }

    fun onSpaceRemoved(spaceId: String) {
        val id = SpaceLocalStorage.sanitizeId(spaceId)
        nextBySpace.remove(id)
        if (lastFiredSlots.remove(id) != null) persistState()
    }

    private fun tick(): Long {
        if (store.isPaired || store.api != null) {
            if (nextBySpace.isNotEmpty()) nextBySpace.clear()
            return 60_000L
        }
        val now = System.currentTimeMillis()
        val zone = ZoneId.systemDefault()
        val spaces = spacesProvider()
        val activeIds = spaces.map { it.id }.toSet()
        if (nextBySpace.keys.any { it !in activeIds }) {
            nextBySpace.keys.retainAll(activeIds)
        }
        var minWait = 60_000L
        for (sp in spaces) {
            val cron = sp.autoRefreshCron?.trim().orEmpty()
            if (cron.isEmpty()) {
                nextBySpace.remove(sp.id)
                continue
            }
            val spec = SpaceCron.parse(cron)
            if (spec == null) {
                nextBySpace.remove(sp.id)
                continue
            }
            val cached = nextBySpace[sp.id]
            var nextAt: Long
            if (cached != null && cached.cron == spec.normalized) {
                nextAt = cached.nextAt
            } else {
                val computed = SpaceCron.nextAfter(spec, now, zone)
                if (computed == null) {
                    nextBySpace.remove(sp.id)
                    continue
                }
                nextAt = computed
            }
            if (now >= nextAt) {
                val slot = nextAt
                val last = lastFiredSlots[sp.id]
                if (last == null || slot > last) {
                    // Record the slot before triggering so a crash/retry cannot double fire it.
                    lastFiredSlots[sp.id] = slot
                    persistState()
                    if (!store.isPaired && store.api == null && !isBusy(sp.id)) {
                        runCatching { onTrigger(sp) }
                    }
                }
                // Advance past now (skipping any missed slots) to guarantee forward progress.
                val next = SpaceCron.nextAfter(spec, maxOf(now, slot), zone)
                if (next == null) {
                    nextBySpace.remove(sp.id)
                    continue
                }
                nextAt = next
            }
            nextBySpace[sp.id] = Slot(spec.normalized, nextAt)
            val remain = (nextAt - now).coerceAtLeast(1_000L)
            if (remain < minWait) minWait = remain
        }
        return minWait.coerceIn(1_000L, 60_000L)
    }

    private fun loadState() {
        if (stateLoaded) return
        stateLoaded = true
        runCatching {
            if (!stateFile.exists()) return@runCatching
            val disk = TelosJson.decodeFromString<SpaceAutoRefreshDiskState>(stateFile.readText())
            lastFiredSlots.clear()
            lastFiredSlots.putAll(disk.lastFiredSlots)
        }
    }

    private fun persistState() {
        runCatching {
            stateFile.parentFile?.let { if (!it.exists()) it.mkdirs() }
            val payload = TelosJson.encodeToString(
                SpaceAutoRefreshDiskState(lastFiredSlots.toMap())
            )
            val tmp = File(stateFile.parentFile, stateFile.name + ".tmp")
            tmp.writeText(payload)
            if (!tmp.renameTo(stateFile)) {
                stateFile.writeText(payload)
                tmp.delete()
            }
        }
    }
}