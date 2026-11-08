import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TopBar } from '@/app/TopBar'
import { renderWithQueryClient } from './testUtils'

function renderTopBar() {
  return renderWithQueryClient(
    <TopBar onOpenPalette={vi.fn()} onToggleTheme={vi.fn()} onToggleLanguage={vi.fn()} />,
  )
}

describe('TopBar（全局顶栏）', () => {
  it('只保留品牌/健康/命令/主题/语言，不再显示工程名与 transport 占位', () => {
    renderTopBar()
    expect(screen.getByText(/CX-VoiceWorkStation/)).toBeInTheDocument()
    expect(screen.getByTestId('health-badge')).toBeInTheDocument()
    expect(screen.getByLabelText('命令面板')).toBeInTheDocument()
    expect(screen.getByLabelText('切换主题')).toBeInTheDocument()
    expect(screen.getByLabelText('切换语言')).toBeInTheDocument()

    expect(screen.queryByText('工程')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('走带')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('播放')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('上一拍')).not.toBeInTheDocument()
  })
})
