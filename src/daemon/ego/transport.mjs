import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'

// ego-browser consumes stdin as a complete program. Keep one round alive on a
// private Unix socket. The CLI status output never enters the request channel.
export function connectEgo(binary, worker, timeoutMs = 30000) {
  const dir = mkdtempSync('/tmp/telos-ego-')
  const path = dir + '/rpc'
  let child,
    socket,
    terminated,
    index = 0
  const pending = new Map()
  const server = createServer((client) => {
    if (socket || terminated) return client.destroy()
    socket = client
    server.close()
    client.on('error', () => stop())
    client.on('close', () => stop())
    createInterface({ input: client }).on('line', (line) => {
      try {
        const { id, result, error } = JSON.parse(line)
        const call = pending.get(id)
        if (!call) return
        pending.delete(id)
        clearTimeout(call.timer)
        if (error) call.reject(new Error(error))
        else call.resolve(result)
      } catch {
        stop()
      }
    })
    for (const call of pending.values()) client.write(call.request)
  })
  function stop(reason = 'Ego Lite 连接已结束') {
    if (terminated) return
    terminated = true
    for (const call of pending.values()) {
      clearTimeout(call.timer)
      call.reject(new Error(reason))
    }
    pending.clear()
    socket?.destroy()
    server.close()
    rmSync(dir, { recursive: true, force: true })
    if (child && child.exitCode === null) {
      const timer = setTimeout(() => child.kill(), 1600)
      timer.unref()
      child.once('exit', () => clearTimeout(timer))
    }
  }
  server.on('error', () => stop())
  server.listen(path, () => {
    if (terminated) return
    child = spawn(binary, ['nodejs'], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', () => stop('无法启动 ego-browser'))
    child.on('exit', () => stop())
    child.stdin.on('error', () => stop())
    child.stdin.end('const rpcPath = ' + JSON.stringify(path) + '\n' + worker)
  })
  return {
    close: stop,
    get connected() {
      return !!socket && !terminated
    },
    call(input) {
      return new Promise((resolve, reject) => {
        if (terminated) throw new Error('Ego Lite 连接已结束')
        const id = ++index
        const request = JSON.stringify({ id, input }) + '\n'
        const timer = setTimeout(() => stop('Ego Lite 超时，请核对页面后继续'), timeoutMs)
        pending.set(id, { resolve, reject, timer, request })
        socket?.write(request)
      })
    },
  }
}

export const serve = `
const net = await import('node:net')
const {createInterface} = await import('node:readline')
const pipe = net.createConnection(rpcPath)
const lines = createInterface({input:pipe})
try {
  for await (const line of lines) {
    const {id, input} = JSON.parse(line)
    try {
      const result = await dispatch(input)
      pipe.write(JSON.stringify({id, result}) + '\\n')
    } catch (error) {
      const code = error.error_code || error.code || error.message
      pipe.write(JSON.stringify({id, error: /^[A-Z_]{3,64}$/.test(code) ? code : 'EGO_OPERATION_FAILED'}) + '\\n')
    }
  }
} finally {
  pipe.destroy()
}
`
