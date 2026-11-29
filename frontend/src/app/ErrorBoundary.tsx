/**
 * 渲染错误边界：兜住页面区/面板的渲染异常，避免整页白屏。
 *
 * 设计要点：
 * - 只捕获**渲染期**异常（React 语义：事件回调、异步 Promise 里的错误不会进来）；
 * - 回退 UI 自带两个动作：「重新加载」（整页刷新）与「重置布局」（清掉用户布局后重试渲染）；
 * - 文案刻意不走 i18n：i18n 本身可能就是异常源，兜底 UI 必须无外部依赖；
 * - `resetKey` 变化（如切页）时自动复位，不会让用户一直卡在错误页。
 */
import { Component, Fragment } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { useUiStore } from '@/stores/uiStore'

export interface ErrorBoundaryProps {
  children: ReactNode
  /** 变化时自动清除错误状态（例如当前页 id） */
  resetKey?: string | null
  /** 出错时的上下文标签，便于用户/日志定位是哪个区域崩了 */
  scope?: string
  /** 自定义复位钩子（默认整体重新挂载子树的 key） */
  onReset?: () => void
}

interface ErrorBoundaryState {
  error: Error | null
  errorInfo: ErrorInfo | null
  resetToken: number
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, errorInfo: null, resetToken: 0 }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState({ errorInfo })
    // 保留控制台原始栈，便于开发/桌面端日志抓取
    console.error('[ErrorBoundary] 渲染异常', this.props.scope ?? '', error, errorInfo)
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, errorInfo: null })
    }
  }

  private reset = (): void => {
    this.props.onReset?.()
    this.setState((state) => ({
      error: null,
      errorInfo: null,
      resetToken: state.resetToken + 1,
    }))
  }

  private resetLayout = (): void => {
    useUiStore.getState().resetLayout()
    this.reset()
  }

  render(): ReactNode {
    if (!this.state.error) {
      // resetToken 变化时卸载并重建子树，保证不残留半坏状态；Fragment 不引入额外 DOM 层
      return <Fragment key={this.state.resetToken}>{this.props.children}</Fragment>
    }
    const message = this.state.error.message || String(this.state.error)
    const stack = this.state.errorInfo?.componentStack ?? ''
    return (
      <div
        role="alert"
        data-testid="error-boundary"
        className="m-3 flex flex-col gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3"
      >
        <h2 className="text-sm font-semibold text-danger">界面渲染出错</h2>
        <p className="text-[11px] leading-5 text-fg">
          {this.props.scope ? `「${this.props.scope}」区域` : '当前页面'}渲染失败，已阻止整页白屏。
          可以先尝试重新加载；若与面板布局有关，用「重置布局」恢复默认布局后再试。
        </p>
        <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-surface p-2 font-mono text-[10px] text-muted">
          {message}
          {stack ? `\n${stack.trim()}` : ''}
        </pre>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-md bg-accent px-3 py-1 text-[11px] text-accent-fg"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
          <button
            type="button"
            className="rounded-md border border-border bg-surface px-3 py-1 text-[11px] text-fg"
            onClick={this.resetLayout}
          >
            重置布局
          </button>
          <button
            type="button"
            className="rounded-md border border-border bg-surface px-3 py-1 text-[11px] text-fg"
            onClick={this.reset}
          >
            重试渲染
          </button>
        </div>
      </div>
    )
  }
}
