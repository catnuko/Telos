import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { getDesktopApi } from './desktop'
import { initTheme } from './theme'
import './styles.css'

initTheme()
const desktop = getDesktopApi()
if (desktop) {
  document.documentElement.dataset.desktop = 'true'
  document.documentElement.dataset.desktopPlatform = desktop.platform
}

interface BoundaryState {
  error: Error | null
}

class RootErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  override state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Telos UI ErrorBoundary]', error, info.componentStack)
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            textAlign: 'center',
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          <h2 style={{ marginBottom: '8px', fontSize: '18px' }}>界面渲染遇到了意外问题</h2>
          <p style={{ color: '#6b7a8c', fontSize: '13px', maxWidth: '420px', marginBottom: '16px' }}>
            {this.state.error.message || '后台守护进程与任务不受影响，刷新页面即可恢复。'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: '9px 18px',
              borderRadius: '10px',
              border: 'none',
              background: '#0071e3',
              color: '#fff',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            重新加载界面
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

const root = document.getElementById('root')
if (!root) throw new Error('#root not found')

createRoot(root).render(
  <StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </StrictMode>,
)
