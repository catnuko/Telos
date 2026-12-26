/**
 * 极薄的第二终端：证明「守护进程 + 多终端」不是口号。
 * 它只依赖 HTTP + SSE，不需要任何前端代码。
 *
 *   pnpm cli send "帮我看看工作区里有什么"
 *   pnpm cli tasks
 *   pnpm cli status
 */
import { LOOPBACK_HOST } from '../daemon/config'
import type { HarnessEvent, Message, ServerMsg, Session, Task, WireState } from '../shared/protocol'

const base = process.env.TELOS_URL ?? `http://${LOOPBACK_HOST}:${process.env.TELOS_PORT ?? 8787}`

const authHeaders = (): Record<string, string> => {
  const token = (process.env.TELOS_ACCESS_TOKEN ?? '').trim()
  return token ? { authorization: `Bearer ${token}` } : {}
}

function printHelp(): void {
  console.log(`Telos CLI (v0.2.0)

用法:
  pnpm cli status                 查看本机守护进程在线状态与模型信息
  pnpm cli tasks                  列出当前任务库与执行阶段
  pnpm cli send "<目标指令>"      向主会话发送目标并流式输出执行进展
  pnpm cli --help                 显示此帮助说明

环境变量:
  TELOS_URL                       自定义守护进程地址（默认 ${base}）
  TELOS_ACCESS_TOKEN              若启用了访问口令保护，传入 Bearer 口令`)
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...authHeaders(), ...(init?.headers ?? {}) },
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

function paint(code: string, text: string): string {
  return process.stdout.isTTY ? `\u001b[${code}m${text}\u001b[0m` : text
}

async function status(): Promise<void> {
  const health = await api<{ provider: string; model: string; tasks: number; sessions: number; uptimeMs: number }>(
    '/api/health',
  )
  console.log(`守护进程 ${base} · ${health.provider}/${health.model}`)
  console.log(`会话 ${health.sessions} · 任务 ${health.tasks} · 在线 ${Math.round(health.uptimeMs / 1000)}s`)
}

async function tasks(): Promise<void> {
  const state = await api<WireState>('/api/bootstrap')
  if (!state.tasks.length) {
    console.log('任务库为空')
    return
  }
  const width = Math.max(...state.tasks.map((t) => t.title.length))
  for (const t of state.tasks as Task[]) {
    console.log(`${t.phase.padEnd(10)} ${t.id}  ${t.title.padEnd(width)}  ${t.blockerNote ?? ''}`)
  }
}

async function ensureSession(): Promise<Session> {
  const sessions = await api<Session[]>('/api/sessions')
  if (sessions.length) return sessions[0] as Session
  return api<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({ title: 'CLI 会话' }) })
}

async function send(text: string): Promise<void> {
  const session = await ensureSession()
  const abort = new AbortController()

  const stream = await fetch(`${base}/api/stream`, { signal: abort.signal, headers: authHeaders() })
  await api<Message>(`/api/sessions/${session.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  })

  const reader = stream.body?.getReader()
  if (!reader) throw new Error('无法打开事件流')
  const decoder = new TextDecoder()
  let buffer = ''
  let live = false

  const printEvent = (ev: HarnessEvent): boolean => {
    if (ev.sessionId && ev.sessionId !== session.id) return false
    if (ev.type === 'message.delta') {
      const delta = (ev.payload as { delta: string }).delta
      if (!live) {
        process.stdout.write(paint('36', '\n◈ '))
        live = true
      }
      process.stdout.write(delta)
      return false
    }
    if (ev.type === 'message.upsert') {
      const m = ev.payload as Message
      if (m.role === 'assistant' && !live) {
        process.stdout.write(`${paint('36', '\n◈ ')}${m.text}`)
        live = true
      }
      return false
    }
    if (ev.type === 'tool.started') {
      const p = ev.payload as { name: string }
      if (live) {
        process.stdout.write('\n')
        live = false
      }
      process.stdout.write(paint('90', `  · ${p.name}\n`))
      return false
    }
    if (ev.type === 'task.upsert') {
      const t = ev.payload as Task
      process.stdout.write(paint('33', `  ▸ 任务 ${t.id} → ${t.phase}\n`))
      return false
    }
    if (ev.type === 'notice') {
      const p = ev.payload as { level: string; text: string }
      process.stdout.write(paint('31', `  ! ${p.text}\n`))
      return false
    }
    if (ev.type === 'run.finished') {
      const run = ev.payload as { agent: string; status: string; error?: string }
      if (run.agent !== 'dispatcher') return false
      if (run.error) process.stdout.write(paint('31', `\n运行结束：${run.status} · ${run.error}\n`))
      else process.stdout.write(paint('90', `\n\n完成（${run.status}）\n`))
      return true
    }
    return false
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const frames = buffer.split('\n\n')
    buffer = frames.pop() ?? ''
    for (const frame of frames) {
      const line = frame.split('\n').find((l) => l.startsWith('data: '))
      if (!line) continue
      const msg = JSON.parse(line.slice(6)) as ServerMsg
      if (msg.t !== 'event') continue
      if (printEvent(msg.event)) {
        abort.abort()
        return
      }
    }
  }
}

const rawArgs = process.argv.slice(2).filter((arg, idx) => !(idx === 0 && arg === '--'))
const [command = 'status', ...rest] = rawArgs

try {
  if (command === '--help' || command === '-h' || command === 'help') {
    printHelp()
  } else if (command === 'send') {
    const text = rest.join(' ').trim()
    if (!text) {
      console.error('用法：pnpm cli send "要做的事"')
      process.exit(1)
    }
    await send(text)
  } else if (command === 'tasks') {
    await tasks()
  } else if (command === 'status') {
    await status()
  } else {
    console.error(`未知子命令：${command}\n`)
    printHelp()
    process.exit(1)
  }
} catch (err) {
  console.error(paint('31', `失败：${err instanceof Error ? err.message : String(err)}`))
  console.error(paint('90', `守护进程地址：${base}`))
  process.exit(1)
}
