# Windows Desktop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a locally packaged Windows NSIS desktop app with React HMR and automatic daemon restart during development.

**Architecture:** Electron owns the window and lifecycle, while the existing Fastify daemon remains a separate Node process. Production loads static web assets from the daemon; development loads Vite and watches both daemon and Electron sources.

**Tech Stack:** Electron 45.6.1, electron-builder 26, React 19, Vite 6, Fastify 5, TypeScript, esbuild, extract-zip.

**Spec:** `docs/superpowers/specs/2026-12-04-windows-desktop-design.md`

## Global Constraints

- Windows x64 NSIS only; build locally, no GitHub Actions.
- Do not commit, branch, push, or otherwise mutate git state.
- Preserve unrelated existing changes in `src/daemon/engine.ts`, `src/daemon/memory.ts`, `src/daemon/prompts.ts`, `src/daemon/builtin-skills.ts`, `tests/`, and `package.json`.
- Production must not require Node.js or pnpm on the user machine.
- Do not bundle opencode; download or select it at runtime.
- Use `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- User data lives under `%APPDATA%/Telos`; program files remain read-only.
- Every behavior change must have a focused test where practical; Electron UI lifecycle is also verified by build and manual smoke checks.

---

### Task 1: Make daemon paths independent of the current working directory

**Files:**
- Create: `src/daemon/paths.ts`
- Create: `tests/daemon-paths.test.ts`
- Modify: `src/daemon/config.ts`
- Modify: `src/daemon/server.ts`
- Modify: `src/daemon/mcp.ts`
- Modify: `src/daemon/opencode.ts`

**Interfaces:**
- Produces: `resolveAppRoot(env, cwd)`, `resolveHome(env, cwd)`, `resolveWorkspace(env, cwd)`, `resolveEnvFile(home, env)`, `readPackageVersion(appRoot)`.

- [ ] **Step 1: Write failing path tests**

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAppRoot, resolveHome, resolveWorkspace, resolveEnvFile } from '../src/daemon/paths'

test('desktop paths come from environment overrides', () => {
  const env = {
    TELOS_APP_ROOT: 'D:/apps/telos',
    TELOS_HOME: 'D:/data/telos',
    TELOS_WORKSPACE: 'D:/work/telos',
    TELOS_ENV_FILE: 'D:/data/telos/.env',
  }
  assert.equal(resolveAppRoot(env, 'D:/repo'), 'D:/apps/telos')
  assert.equal(resolveHome(env, 'D:/repo'), 'D:/data/telos')
  assert.equal(resolveWorkspace(env, 'D:/repo'), 'D:/work/telos')
  assert.equal(resolveEnvFile('D:/data/telos', env), 'D:/data/telos/.env')
})

test('cli defaults remain backward compatible', () => {
  assert.equal(resolveAppRoot({}, 'D:/repo'), 'D:/repo')
  assert.equal(resolveWorkspace({}, 'D:/repo'), 'D:/repo')
})
```

- [ ] **Step 2: Run the test and verify it fails because the module is missing**

Run: `pnpm exec tsx --test tests/daemon-paths.test.ts`
Expected: FAIL with module-not-found for `../src/daemon/paths`.

- [ ] **Step 3: Implement path helpers**

Create `src/daemon/paths.ts` with `resolve`, `isAbsolute`, `join`, `homedir`, and `readFileSync`. Environment overrides win; otherwise preserve CLI defaults (`process.cwd()` and `~/.telos`). `readPackageVersion` reads `package.json` from the supplied app root and falls back to `0.1.0`.

- [ ] **Step 4: Wire helpers into daemon modules**

In `config.ts`, use `resolveHome`, `resolveWorkspace`, `resolveEnvFile`, and `readPackageVersion`; call `loadEnv({ path: ENV_FILE })`; write the generated env file to `ENV_FILE`. In `server.ts`, resolve `dist/web` from `resolveAppRoot`. In `mcp.ts`, resolve built MCP and tsx paths from the app root. In `opencode.ts`, resolve project `node_modules` from the app root and include `join(config.home, '..', 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode')` as a candidate.

- [ ] **Step 5: Run focused tests and typecheck**

Run: `pnpm exec tsx --test tests/daemon-paths.test.ts && pnpm typecheck`
Expected: PASS.

---

### Task 2: Add Electron main process, preload bridge, and daemon lifecycle

**Files:**
- Create: `desktop/main.ts`
- Create: `desktop/daemon.ts`
- Create: `desktop/preload.ts`
- Create: `desktop/opencode-installer.ts`
- Create: `scripts/build-desktop.mjs`
- Modify: `package.json`
- Modify: `tsconfig.json`

**Interfaces:**
- `DaemonController.start(): Promise<void>`
- `DaemonController.stop(): Promise<void>`
- Preload exposes `window.telosDesktop.installOpencode()` and `window.telosDesktop.chooseOpencode()`.
- Main process uses `TELOS_DESKTOP_DEV=1` to skip spawning daemon and `TELOS_RENDERER_URL` to load Vite.

- [ ] **Step 1: Add failing tests for pure desktop helpers**

Create `tests/desktop-helpers.test.ts`:

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { daemonUrl, restartDelayMs, pickWindowsOpencodeAsset } from '../desktop/desktop-helpers'

test('daemon URL uses IPv4 loopback', () => {
  assert.equal(daemonUrl(8788), 'http://127.0.0.1:8788')
})

test('restart backoff is bounded', () => {
  assert.equal(restartDelayMs(0), 500)
  assert.equal(restartDelayMs(10), 8000)
})

test('latest release selection chooses the Windows x64 CLI zip', () => {
  const assets = [{ name: 'opencode-windows-x64.zip' }, { name: 'opencode-desktop-win-x64.exe' }]
  assert.equal(pickWindowsOpencodeAsset(assets)?.name, 'opencode-windows-x64.zip')
})
```

- [ ] **Step 2: Verify RED**

Run: `pnpm exec tsx --test tests/desktop-helpers.test.ts`
Expected: FAIL because `desktop/desktop-helpers.ts` does not exist.

- [ ] **Step 3: Implement helpers and Electron modules**

Create `desktop/desktop-helpers.ts` with the three tested functions. Create `desktop/daemon.ts` using `spawn(process.execPath, [daemonEntry], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TELOS_APP_ROOT, TELOS_HOME, TELOS_ENV_FILE, TELOS_WORKSPACE, TELOS_OPENCODE_BIN } })`; poll `/api/health`; restart unexpected exits at most three times with bounded backoff; stop via Windows `taskkill /pid <pid> /T /F` for the owned child. Create `desktop/preload.ts` with a minimal contextBridge API. Create `desktop/opencode-installer.ts` with download, SHA256 verification, zip extraction, atomic replace, and file-picker support. Create `desktop/main.ts` with single-instance lock, secure BrowserWindow, dev/prod URL selection, startup error dialog, and cleanup on quit.

- [ ] **Step 4: Add desktop build script**

`scripts/build-desktop.mjs` builds `desktop/main.ts` and `desktop/preload.ts` with esbuild to `dist/desktop/main.cjs` and `dist/desktop/preload.cjs`, using `platform: 'node'`, `format: 'cjs'`, `external: ['electron']`, and `sourcemap: true`; support `--watch`.

- [ ] **Step 5: Update package and TypeScript config**

Add `electron@45.6.1` and `electron-builder` dev dependencies, `extract-zip` dependency, `main: dist/desktop/main.cjs`, and scripts `dev:desktop`, `build:desktop`, `package:win`. Include `desktop` in `tsconfig.json`.

- [ ] **Step 6: Verify**

Run: `pnpm exec tsx --test tests/desktop-helpers.test.ts && pnpm typecheck && pnpm exec esbuild desktop/main.ts desktop/preload.ts --bundle --platform=node --format=cjs --external:electron --outdir=dist/desktop`
Expected: PASS.

---

### Task 3: Add desktop development orchestration and hot reload

**Files:**
- Create: `scripts/run-electron.mjs`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- `pnpm dev:desktop` starts daemon watch, Vite, desktop build watch, and Electron.
- Electron restarts when `dist/desktop/*.cjs` changes.

- [ ] **Step 1: Write a failing script smoke test**

Create `tests/desktop-scripts.test.ts` asserting `package.json` contains `dev:desktop`, `build:desktop`, and `package:win`, and that `dev:desktop` uses `concurrently` with `scripts/run-electron.mjs`.

- [ ] **Step 2: Verify RED**

Run: `pnpm exec tsx --test tests/desktop-scripts.test.ts`
Expected: FAIL because scripts are missing.

- [ ] **Step 3: Implement orchestration**

Create `scripts/run-electron.mjs`: poll daemon health, Vite, and built desktop files; spawn Electron; watch `dist/desktop` with a 300ms debounce; restart Electron on output changes; terminate Electron when the parent exits. Set `dev:desktop` to `concurrently -k -n daemon,web,desktop,electron -c yellow,cyan,magenta,green "pnpm dev:daemon" "pnpm dev:web" "node scripts/build-desktop.mjs --watch" "node scripts/run-electron.mjs"`.

- [ ] **Step 4: Document commands**

Add a Windows desktop section to `README.md` covering `pnpm dev:desktop`, `pnpm build:desktop`, `pnpm package:win`, output under `release/`, user data under `%APPDATA%/Telos`, and external opencode installation.

- [ ] **Step 5: Verify**

Run: `pnpm exec tsx --test tests/desktop-scripts.test.ts && pnpm typecheck`
Expected: PASS.

---

### Task 4: Connect packaged settings UI to desktop opencode installation

**Files:**
- Create: `src/web/desktop.ts`
- Modify: `src/web/components/SettingsDialog.tsx`
- Modify: `src/shared/protocol.ts` only if a new response type is required.

**Interfaces:**
- `getDesktopApi(): TelosDesktopApi | null`
- `TelosDesktopApi.installOpencode(): Promise<{ ok: boolean; output: string }>`
- `TelosDesktopApi.chooseOpencode(): Promise<{ ok: boolean; output: string }>`

- [ ] **Step 1: Write failing desktop API tests**

Create `tests/web-desktop-api.test.ts` asserting `getDesktopApi()` returns `null` when `window.telosDesktop` is absent and returns the injected API when present.

- [ ] **Step 2: Verify RED**

Run: `pnpm exec tsx --test tests/web-desktop-api.test.ts`
Expected: FAIL because `src/web/desktop.ts` does not exist.

- [ ] **Step 3: Implement renderer bridge**

Create `src/web/desktop.ts` with a structural interface and no Electron import. Update `SettingsDialog.install()` to use the desktop API when present; otherwise keep the existing HTTP install endpoint. Add a “选择 opencode.exe” button visible only when the desktop API exists, then call `/api/settings/engine/probe` and reload models after success.

- [ ] **Step 4: Verify**

Run: `pnpm exec tsx --test tests/web-desktop-api.test.ts && pnpm typecheck && pnpm build:web`
Expected: PASS.

---

### Task 5: Configure local NSIS packaging and final validation

**Files:**
- Create: `electron-builder.yml`
- Create: `assets/telos.svg` and `assets/telos.ico` if tooling is available
- Modify: `.gitignore`
- Modify: `README.md`

**Interfaces:**
- `pnpm package:win` produces `release/Telos-0.1.0-setup.exe`.
- Packaged app runs daemon from `dist/daemon.js` and MCP from `dist/mcp-server.js`.

- [ ] **Step 1: Add electron-builder configuration**

Configure `appId: ai.telos.desktop`, `productName: Telos`, `directories.output: release`, `files: [dist/**, package.json, node_modules/**/*]`, `asar: false`, `win.target: [nsis]`, `nsis.oneClick: false`, `nsis.allowToChangeInstallationDirectory: true`, and `nsis.shortcutName: Telos`.

- [ ] **Step 2: Ignore release output**

Add `release/` to `.gitignore`.

- [ ] **Step 3: Run full validation**

Run:

```bash
pnpm typecheck
pnpm test
pnpm build:desktop
pnpm package:win
```

Expected: all commands succeed and `release/Telos-0.1.0-setup.exe` exists.

- [ ] **Step 4: Manual Windows smoke checks**

Launch the packaged app, verify the window opens, settings can select/download opencode, and closing the app stops daemon/opencode child processes. Record any environment-specific limitation instead of claiming unverified success.
