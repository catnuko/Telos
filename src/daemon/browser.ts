import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export interface BrowserStatus {
  available: boolean
  path: string | null
}

function candidatePaths(): string[] {
  if (process.env.TELOS_BROWSER_BIN?.trim()) {
    return [process.env.TELOS_BROWSER_BIN.trim()]
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ]
  }
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const local = process.env['LOCALAPPDATA'] ?? ''
    return [
      `${pf}\\Google\\Chrome\\Application\\chrome.exe`,
      `${pf86}\\Google\\Chrome\\Application\\chrome.exe`,
      local ? `${local}\\Google\\Chrome\\Application\\chrome.exe` : '',
      `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ].filter(Boolean)
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
}

let cached: BrowserStatus | null = null

export function detectBrowser(force = false): BrowserStatus {
  if (cached && !force) return cached
  for (const path of candidatePaths()) {
    if (existsSync(path)) {
      cached = { available: true, path }
      return cached
    }
  }
  cached = { available: false, path: null }
  return cached
}

function validateHttpUrl(raw: string): string {
  const trimmed = raw.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`非法网页地址：${raw}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`浏览器仅支持 http / https 地址：${parsed.protocol}`)
  }
  return parsed.toString()
}

function runBrowser(bin: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || stdout || err.message).trim().slice(0, 600)))
        return
      }
      resolvePromise(stdout)
    })
  })
}

export function extractTextFromHtml(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleMatch ? titleMatch[1]!.replace(/\s+/g, ' ').trim() : ''
  const plain = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
  return { title, text: plain }
}

/** 用真实无头浏览器渲染页面（含 JS 动态加载内容）并提取可读文本。 */
export async function browserOpen(url: string, timeoutMs = 25_000): Promise<string> {
  const safeUrl = validateHttpUrl(url)
  const status = detectBrowser()
  if (!status.available || !status.path) {
    throw new Error('本机未检测到 Chrome / Chromium / Edge 浏览器，无法使用动态网页浏览资源。')
  }

  const html = await runBrowser(
    status.path,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--virtual-time-budget=8000',
      '--dump-dom',
      safeUrl,
    ],
    timeoutMs,
  )

  const { title, text } = extractTextFromHtml(html)
  const header = title ? `标题：${title}\n地址：${safeUrl}\n\n` : `地址：${safeUrl}\n\n`
  return `${header}${text.slice(0, 15_000) || '(页面渲染后无可见文本)'}`
}

/** 用真实无头浏览器打开网页并截取 PNG 保存到工作区指定路径。 */
export async function browserScreenshot(
  url: string,
  outputPath: string,
  width = 1440,
  height = 900,
  timeoutMs = 25_000,
): Promise<string> {
  const safeUrl = validateHttpUrl(url)
  const status = detectBrowser()
  if (!status.available || !status.path) {
    throw new Error('本机未检测到 Chrome / Chromium / Edge 浏览器，无法使用网页截图资源。')
  }

  mkdirSync(dirname(outputPath), { recursive: true })
  const w = Math.max(360, Math.min(2560, Math.round(width)))
  const h = Math.max(480, Math.min(2560, Math.round(height)))

  await runBrowser(
    status.path,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      `--window-size=${w},${h}`,
      '--virtual-time-budget=8000',
      `--screenshot=${outputPath}`,
      safeUrl,
    ],
    timeoutMs,
  )

  if (!existsSync(outputPath)) {
    throw new Error('浏览器未生成截图文件')
  }
  return outputPath
}
