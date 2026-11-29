import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DraftSummary } from '@/api/types'
import { DraftLibrary } from '@/features/compose/DraftLibrary'
import { useUiStore } from '@/stores/uiStore'

const DRAFTS: DraftSummary[] = [
  { draft_id: 'd1', title: '星夜', version: 3, updated_at: '2026-10-31T09:00:00+08:00' },
  { draft_id: 'd2', title: '晨光', version: 7, updated_at: '2026-10-30T09:00:00+08:00' },
]

function handlers() {
  return {
    onRefresh: vi.fn(),
    onCreate: vi.fn(),
    onLoad: vi.fn(),
    onDelete: vi.fn(),
    onImport: vi.fn(),
  }
}

function renderLibrary(overrides: Partial<Parameters<typeof DraftLibrary>[0]> = {}) {
  const h = handlers()
  render(
    <DraftLibrary
      drafts={DRAFTS}
      currentDraftId="d1"
      {...h}
      {...overrides}
    />,
  )
  return h
}

beforeEach(() => {
  vi.clearAllMocks()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('DraftLibrary', () => {
  it('列表展示标题/版本/当前标记', () => {
    renderLibrary()
    expect(screen.getByText('2 个草稿')).toBeInTheDocument()
    expect(screen.getByText('星夜')).toBeInTheDocument()
    expect(screen.getByText('晨光')).toBeInTheDocument()
    expect(screen.getByText('当前')).toBeInTheDocument()
  })

  it('刷新 / 新建 / 载入交互', () => {
    const h = renderLibrary()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(h.onRefresh).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '新建草稿' }))
    expect(h.onCreate).toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: '载入' })[1])
    expect(h.onLoad).toHaveBeenCalledWith('d2')
  })

  it('删除草稿需二次确认，确认后才发删除（#33）', () => {
    const h = renderLibrary()
    fireEvent.click(screen.getAllByRole('button', { name: '删除草稿' })[0])
    // 一次点击不再直接删除
    expect(h.onDelete).not.toHaveBeenCalled()
    expect(screen.getByTestId('draft-delete-confirm-text')).toHaveTextContent('删除草稿「星夜」？')

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(h.onDelete).not.toHaveBeenCalled()
    expect(screen.queryByTestId('draft-delete-confirm-text')).toBeNull()

    fireEvent.click(screen.getAllByRole('button', { name: '删除草稿' })[0])
    fireEvent.click(screen.getByTestId('draft-delete-confirm'))
    expect(h.onDelete).toHaveBeenCalledWith('d1')
    // 确认后收起确认态
    expect(screen.queryByTestId('draft-delete-confirm-text')).toBeNull()
  })

  it('MusicXML 文件选择触发导入', () => {
    const h = renderLibrary()
    const input = screen.getByTestId('musicxml-input') as HTMLInputElement
    const file = new File(['<score-partwise/>'], 'demo.musicxml', { type: 'application/xml' })
    fireEvent.change(input, { target: { files: [file] } })
    expect(h.onImport).toHaveBeenCalledWith(file)
  })

  it('空态提示', () => {
    renderLibrary({ drafts: [], currentDraftId: null })
    expect(screen.getByText('暂无草稿')).toBeInTheDocument()
  })
})
