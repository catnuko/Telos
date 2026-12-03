import { spawn } from 'node:child_process'
import { config } from './config'
import type { StreamEvent } from './provider'

/**
 * opencode 执行内核。
 *
 * 定位很明确：Telos 的主控只负责「记任务、派活、回填」，真正动手的是 worker；
 * worker 的执行内核可以换。默认是内置的 mock 循环（零依赖、可离线），
 * 换成 opencode 时，就是把这一层交给 opencode CLI：
 *
 *   opencode run --model <m> --dangerously-skip-permissions "<prompt>"
 *
 * opencode 自带工具集（bash / read / write / grep / webfetch）与多轮自循环，
 * 所以 Telos 这边不再注入自己的工具 schema —— 两边都定义工具只会打架。
 * Telos 保留的是「任务边界」：一个 worker run 对应一个 opencode 进程、一个工作目录。
 */

const ANSI = /\u001b\[[0-9;?]*[a-zA-Z]/g

export interface OpencodeOptions {
  prompt: string
  cwd: string
  model: string
  proxy: string
  signal: AbortSignal
}

/** 把子进程产出切成事件流：stdout 即文本增量，退出码决定成败。 */
export async function* runOpencode(opts: OpencodeOptions): AsyncGenerator<StreamEvent> {
  const args = [
    'run',
    '--model',
    opts.model,
    '--dangerously-skip-permissions',
    opts.prompt,
  ]

  const env: NodeJS.ProcessEnv = { ...process.env }
  if (opts.proxy) {
    env.HTTP_PROXY = opts.proxy
    env.HTTPS_PROXY = opts.proxy
    env.http_proxy = opts.proxy
    env.https_proxy = opts.proxy
    env.NO_PROXY = env.NO_PROXY ?? 'localhost,127.0.0.1'
  }

  const child = spawn(config.opencodeBin, args, {
    cwd: opts.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderr = ''
  child.stderr.on('data', (buf: Buffer) => {
    stderr = (stderr + buf.toString('utf8')).slice(-4000)
  })

  const onAbort = () => child.kill('SIGTERM')
  opts.signal.addEventListener('abort', onAbort, { once: true })

  const exited = new Promise<number>((resolve) => {
    child.on('error', () => resolve(-1))
    child.on('close', (code) => resolve(code ?? -1))
  })

  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      if (opts.signal.aborted) break
      const text = chunk.toString('utf8').replace(ANSI, '')
      if (text) yield { type: 'text', text }
    }
  } finally {
    opts.signal.removeEventListener('abort', onAbort)
  }

  const code = await exited
  if (opts.signal.aborted) throw new Error('cancelled')
  if (code !== 0) {
    const detail = stderr.replace(ANSI, '').trim().split('\n').slice(-6).join('\n')
    throw new Error(`opencode 退出码 ${code}${detail ? `：${detail}` : ''}`)
  }

  yield { type: 'done', toolCalls: [], usage: { in: 0, out: 0 } }
}
