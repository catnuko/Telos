#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parse } from 'dotenv'
import { encodeQrMatrix } from '../src/web/qr.ts'

process.umask(0o077)
const bin = fileURLToPath(import.meta.url)
const root = dirname(dirname(bin))
const home = resolve(process.env.TELOS_HOME || join(homedir(), '.telos'))
const file = join(home, 'server.env')
const service = 'telos.service'
const unit = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user', service)
const marker = '# Managed by Telos CLI'
const runtime = join(root, 'runtime', process.platform + '-' + process.arch, 'moli')
const version = JSON.parse(readFileSync(join(root, 'package.json'))).version

function help() {
  console.log(
    [
      'Telos Server ' + version + ' · Node.js 22+ · 内置 Moli',
      'telos init [--port 8787] [--public-url https://你的域名] [--lan]',
      'telos config [--port 端口] [--public-url 地址] [--local | --lan]',
      'telos run                  前台运行',
      'telos start                注册并启动当前用户的 systemd 服务',
      'telos restart | stop       重启或停止并取消自启',
      'telos status | logs        查看服务状态或最近日志',
      'telos doctor               检测 Moli 和后台运行环境',
      'telos pair                 在终端显示 5 分钟有效的单次配对码',
      'telos update <本地.tgz>    从可信安装包更新并重启已运行的服务',
    ].join('\n'),
  )
}

function publicOrigin(input) {
  if (!input) return ''
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('请填写不含账号、路径和参数的 HTTPS 域名')
  return url.origin
}

function check(conf) {
  if (!/^\d{1,5}$/.test(conf.TELOS_PORT) || +conf.TELOS_PORT < 1 || +conf.TELOS_PORT > 65535)
    throw Error('端口应在 1 到 65535 之间')
  if (!['127.0.0.1', '0.0.0.0'].includes(conf.TELOS_HOST)) throw Error('监听地址只支持本机或所有网卡')
  if (!conf.TELOS_ACCESS_TOKEN || conf.TELOS_ACCESS_TOKEN.trim().length < 16)
    throw Error('请在 ' + file + ' 中设置至少 16 位的 TELOS_ACCESS_TOKEN')
  publicOrigin(conf.TELOS_PUBLIC_URL)
}

function configure(cmd, args) {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string' },
      'public-url': { type: 'string' },
      lan: { type: 'boolean' },
      local: { type: 'boolean' },
    },
  })
  if (values.local && values.lan) throw Error('--local 和 --lan 不能同时使用')
  const exists = existsSync(file)
  if (!exists && !['init', 'start', 'run'].includes(cmd)) throw Error('请先执行 telos init')
  const changes = {}
  if (values.port !== undefined) {
    if (!/^\d{1,5}$/.test(values.port)) throw Error('端口必须是数字')
    changes.TELOS_PORT = String(Number(values.port))
  }
  if (values['public-url'] !== undefined) changes.TELOS_PUBLIC_URL = publicOrigin(values['public-url'])
  if (values.local || values.lan) changes.TELOS_HOST = values.lan ? '0.0.0.0' : '127.0.0.1'
  if (exists && cmd === 'init' && args.length) throw Error('已初始化，修改设置请使用 telos config')
  let raw = exists
    ? readFileSync(file, 'utf8')
    : [
        'TELOS_ACCESS_TOKEN=' + randomBytes(24).toString('hex'),
        'TELOS_HOST=127.0.0.1',
        'TELOS_PORT=8787',
        'TELOS_PUBLIC_URL=',
        'TELOS_APPROVAL=ask',
        '',
      ].join('\n')
  for (const [key, value] of Object.entries(changes)) {
    const re = new RegExp('^\\s*' + key + '\\s*=.*$', 'gm')
    raw = raw.replace(re, '').trimEnd() + '\n' + key + '=' + value + '\n'
  }
  const conf = parse(raw)
  check(conf)
  if (!exists || args.length) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + process.pid
    writeFileSync(tmp, raw, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, file)
    if (exists) console.log('已保存，请重启服务生效。')
  }
  return conf
}

function command(name, args) {
  execFileSync(name, args, { stdio: 'inherit' })
}

function ctl(...args) {
  command('systemctl', ['--user', ...args])
}

function quote(value) {
  if (/[\n\r\0]/.test(value)) throw Error('systemd 路径含无效字符')
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%') + '"'
}

function installService() {
  if (process.platform !== 'linux' || !process.env.XDG_RUNTIME_DIR)
    throw Error('当前环境没有 Linux 用户服务会话，可使用 telos run 前台运行')
  mkdirSync(dirname(unit), { recursive: true })
  writeFileSync(
    unit,
    [
      marker,
      '[Unit]',
      'Description=Telos personal assistant',
      'After=network.target',
      '',
      '[Service]',
      'Type=simple',
      'UMask=0077',
      'NoNewPrivileges=yes',
      'Environment=' + quote('TELOS_HOME=' + home),
      'Environment=' + quote('PATH=' + dirname(process.execPath) + ':/usr/local/bin:/usr/bin:/bin'),
      'ExecStart=:' + quote(process.execPath) + ' ' + quote(bin) + ' run',
      'Restart=on-failure',
      'RestartSec=5',
      'TimeoutStopSec=25',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n'),
    { mode: 0o600 },
  )
  ctl('daemon-reload')
  ctl('enable', service)
}

function qr(url) {
  let matrix
  try {
    matrix = encodeQrMatrix(url.href)
  } catch {
    url.searchParams.delete('r')
    matrix = encodeQrMatrix(url.href)
  }
  const pixel = (y, x) => (matrix[y]?.[x] ? 1 : 0)
  for (let y = -4; y < matrix.length + 4; y += 2) {
    let line = ''
    for (let x = -4; x < matrix.length + 4; x++) line += '█▄▀ '[pixel(y, x) + 2 * pixel(y + 1, x)]
    console.log(line)
  }
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (!cmd || ['--help', '-h', 'help'].includes(cmd)) return help()
  if (cmd === '--version' || cmd === '-v') return console.log(version)
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('需要 Node.js 22 或更新版本')
  if (cmd === 'logs') return command('journalctl', ['--user', '-u', service, '-n', '80', '--no-pager'])
  if (
    ['start', 'restart', 'stop', 'update'].includes(cmd) &&
    existsSync(unit) &&
    !readFileSync(unit, 'utf8').startsWith(marker + '\n')
  )
    throw Error('非 Telos CLI 管理的服务：' + unit)
  if (cmd === 'stop') return ctl('disable', '--now', service)
  if (cmd === 'update') {
    if (args.length !== 1 || !args[0].endsWith('.tgz') || !existsSync(args[0]))
      throw Error('请指定可信的本地 .tgz 文件')
    const prefix = resolve(root, '../../../..')
    if (root !== join(prefix, 'lib/node_modules/@catnuko/telos')) throw Error('仅支持更新 npm 全局安装')
    let active = false
    try {
      execFileSync('systemctl', ['--user', 'is-active', '--quiet', service])
      active = true
    } catch {}
    command('npm', [
      'install',
      '--global',
      '--prefix',
      prefix,
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      resolve(args[0]),
    ])
    if (active) command(process.execPath, [bin, 'restart'])
    return
  }
  if (!['init', 'config', 'run', 'start', 'restart', 'status', 'doctor', 'pair'].includes(cmd))
    throw Error('未知命令，请查看 telos --help')
  if (args.length && !['init', 'config'].includes(cmd)) throw Error('该命令不接受额外参数')
  const conf = configure(cmd, args)
  const origin = 'http://127.0.0.1:' + conf.TELOS_PORT
  const remote = conf.TELOS_PUBLIC_URL || origin
  const lan = conf.TELOS_HOST === '0.0.0.0'
  if (cmd === 'init' || cmd === 'config') {
    console.log('配置及访问口令保存在 ' + file + '\n管理页 ' + remote)
    console.log(
      lan
        ? '当前监听所有网卡，请仅在受信任的私有网络中开放。'
        : '仅监听本机。远程访问需配置 HTTPS 反向代理或私有网络。',
    )
    return
  }
  if (cmd === 'run') {
    const workspace = resolve(home, conf.TELOS_WORKSPACE || 'workspace')
    mkdirSync(workspace, { recursive: true })
    process.chdir(workspace)
    Object.assign(process.env, conf, {
      TELOS_HOME: home,
      TELOS_ENV_FILE: file,
      TELOS_WORKSPACE: workspace,
      TELOS_SERVER_MODE: '1',
      TELOS_APP_ROOT: root,
    })
    await import(pathToFileURL(join(root, 'dist/daemon.js')).href)
    return
  }
  const api = async (path, method = 'GET') => {
    const res = await fetch(origin + '/api/' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + conf.TELOS_ACCESS_TOKEN },
    })
    if (!res.ok) throw Error('Telos HTTP ' + res.status + ' ' + path)
    return res.json()
  }
  if (cmd === 'doctor') {
    console.log('Node ' + process.version + ' · ' + process.platform + '/' + process.arch)
    if (!existsSync(runtime)) throw Error('未找到匹配的内置 Moli')
    try {
      command(runtime, ['--version'])
    } catch {
      throw Error('Moli 无法启动。Ubuntu / Debian 请检查 libfontconfig1、fonts-noto-cjk 和 glibc。')
    }
    if (!existsSync(join(root, 'dist/web/index.html'))) throw Error('缺少 Web 管理页')
    const health = await api('health')
    if (!health.authRequired) throw Error('访问口令保护未启用')
    const browser = await api('settings/browser/test', 'POST')
    if (browser.engine !== 'moli' || !browser.available) throw Error('请在浏览器设置中选择 Moli')
    console.log('健康检查、访问保护、Moli 启动与新建页面均通过。')
    return
  }
  if (cmd === 'pair') {
    const { universalPairUrl } = await api('auth/pair-code', 'POST')
    const url = new URL(universalPairUrl)
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw Error('当前只有本机地址。配置 HTTPS 入口或私网后再执行 telos pair')
    console.log('iPhone → 设置 → 主机与连接 → 扫码。配对码单次有效，5 分钟后过期，请勿转发。')
    qr(url)
    console.log(url.href)
    return
  }
  if (cmd === 'start' || cmd === 'restart') {
    installService()
    ctl(cmd, service)
    for (let i = 0; i < 40; i++) {
      try {
        if ((await api('health')).ok && (await api('settings/browser')).engine) break
      } catch {}
      if (i === 39) throw Error('启动未就绪，请执行 telos logs')
      await sleep(250)
    }
  }
  const health = await api('health')
  const browser = await api('settings/browser')
  console.log(
    'Telos ' + health.version + ' · ' + remote + ' · ' + (health.ready ? '模型已配置' : '请在设置中添加模型'),
  )
  console.log('浏览器 ' + browser.engine + ' ' + browser.version + ' · ' + (browser.available ? '可用' : '未就绪'))
}

main().catch((err) => {
  console.error(
    err.cause?.code === 'ECONNREFUSED' ? '无法连接服务，请检查 telos logs 或通过 telos start 启动' : err.message,
  )
  process.exitCode = 1
})
