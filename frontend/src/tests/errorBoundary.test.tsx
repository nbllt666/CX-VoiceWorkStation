/**
 * #45 渲染错误边界：页面区渲染异常时显示可读错误与两个恢复入口，而不是整页白屏。
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 用会抛错的页面替身验证「App 页面区确实被错误边界包住」（去掉 App.tsx 的包裹后本用例会失败）
vi.mock('@/pages', () => {
  const Ok = () => <h1>占位页</h1>
  const Boom = (): JSX.Element => {
    throw new Error('页面组件崩了')
  }
  return {
    ComposePage: Ok,
    CoverPage: Boom,
    DuetPage: Ok,
    VoicesPage: Ok,
    VoiceLibraryPage: Ok,
    LibraryPage: Ok,
    ModelsPage: Ok,
    ProtocolPage: Ok,
    SettingsPage: Ok,
  }
})

import { App } from '@/app/App'
import { ErrorBoundary } from '@/app/ErrorBoundary'
import { useUiStore } from '@/stores/uiStore'

function Boom(): JSX.Element {
  throw new Error('谱面渲染炸了')
}

function Ok(): JSX.Element {
  return <p>正常内容</p>
}

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  // React 会把渲染异常打到 console.error，这里静音以免污染测试输出
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  useUiStore.setState({ shortcuts: {} })
})

afterEach(() => {
  consoleError.mockRestore()
})

describe('#45 ErrorBoundary', () => {
  it('捕获渲染异常并给出可读错误与恢复入口', () => {
    render(
      <ErrorBoundary scope="作曲">
        <Boom />
      </ErrorBoundary>,
    )

    const fallback = screen.getByTestId('error-boundary')
    expect(fallback).toBeInTheDocument()
    expect(fallback).toHaveTextContent('界面渲染出错')
    expect(fallback).toHaveTextContent('谱面渲染炸了')
    expect(screen.getByRole('button', { name: '重新加载' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重置布局' })).toBeInTheDocument()
    expect(screen.queryByText('正常内容')).not.toBeInTheDocument()
  })

  it('resetKey 变化时自动复位并重新渲染子内容', () => {
    const { rerender } = render(
      <ErrorBoundary resetKey="compose">
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('error-boundary')).toBeInTheDocument()

    rerender(
      <ErrorBoundary resetKey="settings">
        <Ok />
      </ErrorBoundary>,
    )
    expect(screen.queryByTestId('error-boundary')).not.toBeInTheDocument()
    expect(screen.getByText('正常内容')).toBeInTheDocument()
  })

  it('「重置布局」调用 uiStore.resetLayout 并复位边界', () => {
    const resetLayout = vi.fn()
    useUiStore.setState({ resetLayout })
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )

    fireEvent.click(screen.getByRole('button', { name: '重置布局' }))
    expect(resetLayout).toHaveBeenCalledTimes(1)
    // 子内容仍是会抛错的组件 → 立刻重新进入错误态（说明确实重建了子树）
    expect(screen.getByTestId('error-boundary')).toBeInTheDocument()
  })

  it('App 页面区被错误边界包裹：某个页面抛错时不整页白屏', async () => {
    window.location.hash = '#/compose'
    render(<App />)

    fireEvent.click(screen.getByRole('tab', { name: '翻唱' }))
    const fallback = await screen.findByTestId('error-boundary')
    expect(fallback).toHaveTextContent('页面组件崩了')
    // 壳层（Tab 导航）仍在，用户还能切回其它页面
    expect(screen.getByRole('tablist')).toBeInTheDocument()
  })
})
