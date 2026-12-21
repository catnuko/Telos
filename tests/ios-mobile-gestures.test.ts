import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = process.cwd()

test('iOS mobile interactive pop, drawer drag, bottom sheet pull-down, and WKWebView gesture guard are wired', () => {
  const gestures = readFileSync(join(ROOT, 'src/web/gestures.tsx'), 'utf8')
  const app = readFileSync(join(ROOT, 'src/web/App.tsx'), 'utf8')
  const space = readFileSync(join(ROOT, 'src/web/components/SpaceCanvas.tsx'), 'utf8')
  const css = readFileSync(join(ROOT, 'src/web/styles.css'), 'utf8')
  const swiftApp = readFileSync(join(ROOT, 'mobile/ios/Sources/TelosMobileApp.swift'), 'utf8')
  const swiftChat = readFileSync(join(ROOT, 'mobile/ios/Sources/Features/Chat/ChatTabView.swift'), 'utf8')
  const swiftGlass = readFileSync(join(ROOT, 'mobile/ios/Sources/Core/LiquidGlassStyle.swift'), 'utf8')

  // 1. 2-layer parallax push/pop stack with iOS spring physics & zero-unmount exit retention
  assert.match(gestures, /export function IosPushStack/)
  assert.match(gestures, /cubic-bezier\(0\.32, 0\.72, 0, 1\)/)
  assert.match(gestures, /translate3d\(-28%, 0, 0\)/)
  assert.match(gestures, /ios-edge-back-zone/)

  // 2. Interactive left drawer pull-out & swipe-to-close + bottom sheet pull-down + segmented swipe
  assert.match(gestures, /export function useInteractiveDrawer/)
  assert.match(gestures, /export function useGlobalSheetGestures/)
  assert.match(gestures, /export function useSegmentedSwipe/)

  // 3. App & SpaceCanvas wire base layer + pushed subpage layer cleanly
  assert.match(app, /<IosPushStack/)
  assert.match(app, /<SpaceSubpageView/)
  assert.match(space, /export function SpaceSubpageView/)

  // 4. CSS locks horizontal overscroll and defines stack & edge guard zones
  assert.match(css, /\.ios-push-stack/)
  assert.match(css, /\.ios-edge-back-zone/)
  assert.match(css, /overscroll-behavior:\s*none/)

  // 5. Pure SwiftUI native iOS app uses TabView, interactive keyboard dismissal, Liquid Glass, and zero WKWebView
  assert.doesNotMatch(swiftApp, /WKWebView/)
  assert.match(swiftApp, /TabView\(selection:/)
  assert.match(swiftChat, /\.scrollDismissesKeyboard\(\.interactively\)/)
  assert.match(swiftGlass, /GlassEffectContainer/)
  assert.match(swiftGlass, /\.glassEffect\(/)
})
