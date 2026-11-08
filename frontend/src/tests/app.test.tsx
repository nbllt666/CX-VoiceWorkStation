import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from '@/app/App'

describe('App 壳', () => {
  it('渲染顶部走带条、8 个 Tab 与健康状态', async () => {
    render(<App />)

    expect(screen.getByRole('tablist')).toBeInTheDocument()
    expect(screen.getAllByRole('tab')).toHaveLength(8)
    expect(screen.getByText(/CX-VoiceWorkStation/)).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByTestId('health-badge')).toHaveTextContent(/后端在线|Backend online/)
    })
  })

  it('8 页壳均可进入（Mock 模式离线渲染）', async () => {
    render(<App />)

    const pages: Array<{ tab: string; heading: string }> = [
      { tab: '翻唱', heading: '翻唱' },
      { tab: '合唱', heading: '双人合唱' },
      { tab: '音色库', heading: '音色库' },
      { tab: '歌曲库', heading: '歌曲库' },
      { tab: '模型', heading: '模型' },
      { tab: '协议', heading: '协议控制台' },
      { tab: '设置', heading: '设置' },
    ]

    for (const page of pages) {
      fireEvent.click(screen.getByRole('tab', { name: page.tab }))
      await screen.findByRole('heading', { level: 1, name: page.heading })
    }

    fireEvent.click(screen.getByRole('tab', { name: '作曲' }))
    expect(screen.getByRole('tab', { name: '作曲' })).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => {
      expect(screen.getByTestId('workspace-dockview')).toBeInTheDocument()
    })
  })

  it('Ctrl+K 打开命令面板，Esc 关闭', async () => {
    render(<App />)

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toBeInTheDocument()
    expect(screen.getByPlaceholderText('输入命令名称…')).toBeInTheDocument()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
