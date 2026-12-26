/**
 * 零依赖 5 位标准 Cron 解析与后台调度循环。
 * 格式：分(0-59) 时(0-23) 日(1-31) 月(1-12) 周(0-7, 0/7 均为周日)
 * 支持：*、*\/n、a-b、a-b/n、逗号枚举、MON-SUN 缩写。
 */

interface ParsedCron {
  minutes: Set<number>
  hours: Set<number>
  dom: Set<number>
  months: Set<number>
  dow: Set<number>
  domRestricted: boolean
  dowRestricted: boolean
}

const DOW_NAMES: Record<string, string> = {
  SUN: '0',
  MON: '1',
  TUE: '2',
  WED: '3',
  THU: '4',
  FRI: '5',
  SAT: '6',
}

function parseField(raw: string, min: number, max: number, allowDowAlias = false): Set<number> {
  const out = new Set<number>()
  let field = raw.trim().toUpperCase()
  if (!field) throw new Error('cron 字段不能为空')
  if (allowDowAlias) {
    for (const [k, v] of Object.entries(DOW_NAMES)) {
      field = field.replaceAll(k, v)
    }
  }

  for (const part of field.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) throw new Error(`非法 cron 片段：${raw}`)
    const [rangePart, stepStr] = trimmed.split('/')
    if (trimmed.split('/').length > 2) throw new Error(`非法步长语法：${trimmed}`)

    const step = stepStr !== undefined ? Number(stepStr) : 1
    if (!Number.isInteger(step) || step <= 0) throw new Error(`步长必须是正整数：${trimmed}`)

    let start = min
    let end = max
    if (rangePart !== '*') {
      if (rangePart!.includes('-')) {
        const [a, b] = rangePart!.split('-').map(Number)
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) {
          throw new Error(`范围超出允许值（${min}-${max}）：${trimmed}`)
        }
        start = a
        end = b
      } else {
        const val = Number(rangePart)
        if (!Number.isInteger(val) || val < min || val > max) {
          throw new Error(`数值超出允许值（${min}-${max}）：${trimmed}`)
        }
        start = val
        end = stepStr !== undefined ? max : val
      }
    }

    for (let v = start; v <= end; v += step) {
      out.add(allowDowAlias && v === 7 ? 0 : v)
    }
  }

  if (out.size === 0) throw new Error(`cron 字段无有效值：${raw}`)
  return out
}

export function parseCron(expr: string): ParsedCron {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) {
    throw new Error(`cron 必须是 5 位表达式（分 时 日 月 周），当前收到：${expr}`)
  }
  const [mStr, hStr, domStr, monStr, dowStr] = parts as [string, string, string, string, string]
  return {
    minutes: parseField(mStr, 0, 59),
    hours: parseField(hStr, 0, 23),
    dom: parseField(domStr, 1, 31),
    months: parseField(monStr, 1, 12),
    dow: parseField(dowStr, 0, 7, true),
    domRestricted: domStr !== '*',
    dowRestricted: dowStr !== '*',
  }
}

export function validateCron(expr: string): void {
  parseCron(expr)
}

export function cronMatchesDate(expr: string | ParsedCron, date: Date): boolean {
  const parsed = typeof expr === 'string' ? parseCron(expr) : expr
  if (!parsed.minutes.has(date.getMinutes())) return false
  if (!parsed.hours.has(date.getHours())) return false
  if (!parsed.months.has(date.getMonth() + 1)) return false

  const domMatch = parsed.dom.has(date.getDate())
  const dowMatch = parsed.dow.has(date.getDay())
  if (parsed.domRestricted && parsed.dowRestricted) {
    return domMatch || dowMatch
  }
  return domMatch && dowMatch
}

/** 计算下一次触发时间（毫秒时间戳，向后最多扫描 366 天）。 */
export function computeNextRun(expr: string, fromMs = Date.now()): number | null {
  const parsed = parseCron(expr)
  const cursor = new Date(fromMs)
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)

  const limit = fromMs + 366 * 24 * 60 * 60 * 1000
  while (cursor.getTime() <= limit) {
    if (!parsed.months.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }
    const domMatch = parsed.dom.has(cursor.getDate())
    const dowMatch = parsed.dow.has(cursor.getDay())
    const dayOk = parsed.domRestricted && parsed.dowRestricted ? domMatch || dowMatch : domMatch && dowMatch
    if (!dayOk) {
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }
    if (!parsed.hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0)
      continue
    }
    if (!parsed.minutes.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0)
      continue
    }
    return cursor.getTime()
  }
  return null
}

/**
 * 后台轮询触发器：每 15 秒检查一次到达分钟窗口的已启用定时任务，同一分钟内每条任务只触发一次。
 */
export class SchedulerLoop {
  private timer: NodeJS.Timeout | null = null
  private readonly firedMinuteKey = new Map<string, string>()

  constructor(
    private readonly getSchedules: () => Array<{ id: string; cron: string; enabled: boolean; nextRunAt?: number | null; lastRunAt?: number | null }>,
    private readonly onTrigger: (id: string) => void,
    private readonly onMissed?: (id: string, now: number) => void,
  ) {}

  start(): void {
    if (this.timer) return
    this.tick(new Date())
    this.timer = setInterval(() => this.tick(new Date()), 15_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  tick(now: Date): void {
    const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()} ${now.getHours()}:${now.getMinutes()}`
    for (const sc of this.getSchedules()) {
      if (!sc.enabled) continue
      const minuteStart = Math.floor(now.getTime() / 60000) * 60000
      if (sc.lastRunAt && sc.lastRunAt >= minuteStart && sc.lastRunAt < minuteStart + 60000) continue
      if (this.firedMinuteKey.get(sc.id) === minuteKey) continue
      try {
        if (cronMatchesDate(sc.cron, now)) {
          this.firedMinuteKey.set(sc.id, minuteKey)
          this.onTrigger(sc.id)
        } else if (sc.nextRunAt && sc.nextRunAt < minuteStart) {
          this.onMissed?.(sc.id, now.getTime())
        }
      } catch {
        // 忽略非法 cron
      }
    }
  }
}
