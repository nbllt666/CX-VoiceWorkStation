import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandResult, Score } from '@/api/types'
import { draftsApi } from '@/api/drafts'
import { ComposeToolbar } from '@/features/compose/ComposeToolbar'
import { TransportProvider } from '@/features/compose/music/TransportProvider'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

const SCORE: Score = {
  title: '工具栏测试',
  bpm: 120,
  time_signature: '4/4',
  melody: [
    { pitch: 'C4', beats: 2, lyric: '星' },
    { pitch: 'E4', beats: 2, lyric: '' },
  ],
  chords: [],
  accompaniment_tracks: [],
}

function renderToolbar() {
  return renderWithQueryClient(
    <TransportProvider>
      <ComposeToolbar />
    </TransportProvider>,
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
  useComposerStore.setState({
    draftId: 'd1',
    score: SCORE,
    version: 5,
    updatedAt: null,
    selection: { trackId: 'melody', noteIndex: null, chordIndex: null },
    loading: false,
    error: null,
    conflict: false,
  })
  useToastStore.getState().clear()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('ComposeToolbar', () => {
  it('展示工程名/草稿标识与唯一走带条，撤销/重做可用', () => {
    renderToolbar()
    const toolbar = screen.getByTestId('compose-toolbar')
    expect(toolbar).toBeInTheDocument()
    expect(screen.getByTestId('compose-project-name')).toHaveTextContent('工具栏测试')
    expect(screen.getByTestId('compose-draft-badge')).toHaveTextContent('草稿 d1')
    expect(screen.getAllByTestId('compose-transport-bar')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '撤销' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '重做' })).toBeEnabled()
  })

  it('Esc 清空选择', () => {
    useComposerStore.setState({
      selection: { trackId: 'melody', noteIndex: 1, chordIndex: 0 },
    })
    renderToolbar()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useComposerStore.getState().selection).toEqual({
      trackId: 'melody',
      noteIndex: null,
      chordIndex: null,
    })
  })

  it('Ctrl+Z 撤销、Ctrl+Y 重做，成功以服务端 version 为准', async () => {
    const spy = vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 6,
      snapshot: { ...SCORE, title: '撤销后' },
      changed_paths: ['$'],
    } satisfies CommandResult)
    renderToolbar()

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith('d1', 'undo', {}, { version: 5 })
    })
    await waitFor(() => {
      expect(useComposerStore.getState().version).toBe(6)
    })

    fireEvent.keyDown(window, { key: 'y', ctrlKey: true })
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith('d1', 'redo', {}, { version: 6 })
    })
  })

  it('Delete 删除选中音符并清空音符选择', async () => {
    useComposerStore.setState({
      selection: { trackId: 'melody', noteIndex: 1, chordIndex: null },
    })
    const spy = vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 6,
      snapshot: { ...SCORE, melody: [SCORE.melody[0]] },
    } satisfies CommandResult)
    renderToolbar()

    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith(
        'd1',
        'delete_note',
        { track: 'melody', note_id: 1 },
        { version: 5 },
      )
    })
    await waitFor(() => {
      expect(useComposerStore.getState().selection.noteIndex).toBeNull()
    })
  })

  it('主旋律仅剩一个音符时 Delete 被拦截并提示', async () => {
    useComposerStore.setState({
      score: { ...SCORE, melody: [SCORE.melody[0]] },
      selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
    })
    const spy = vi.spyOn(draftsApi, 'execute')
    renderToolbar()

    fireEvent.keyDown(window, { key: 'Delete' })

    await waitFor(() => {
      expect(
        useToastStore
          .getState()
          .toasts.some((toast) => toast.title.includes('主旋律至少保留一个音符')),
      ).toBe(true)
    })
    expect(spy).not.toHaveBeenCalled()
  })

  it('走带 BPM 写回草稿：分数 BPM 编辑也会发出 set_bpm（不按四舍五入判等值）', async () => {
    useComposerStore.setState({ score: { ...SCORE, bpm: 90.4 } })
    const spy = vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 6,
      snapshot: { ...SCORE, bpm: 90 },
      changed_paths: ['bpm'],
    } satisfies CommandResult)
    renderToolbar()

    const bpmInput = screen.getByLabelText('BPM')
    expect(bpmInput).toHaveValue(90.4)
    fireEvent.change(bpmInput, { target: { value: '90' } })
    fireEvent.blur(bpmInput)

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith('d1', 'set_bpm', { bpm: 90 }, { version: 5 })
    })
    await waitFor(() => {
      expect(useComposerStore.getState().version).toBe(6)
      expect(useComposerStore.getState().score?.bpm).toBe(90)
    })
  })

  it('409 冲突弹窗提供刷新（放弃本地）与放弃修改', async () => {
    useComposerStore.setState({ conflict: true })
    const spy = vi.spyOn(draftsApi, 'get').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 9,
      snapshot: { ...SCORE, title: '服务端最新' },
    } satisfies CommandResult)
    renderToolbar()

    expect(screen.getByTestId('conflict-dialog')).toBeInTheDocument()
    expect(screen.getByText('草稿已被更新')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新（放弃本地）' }))
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith('d1')
    })
    await waitFor(() => {
      expect(useComposerStore.getState().conflict).toBe(false)
      expect(useComposerStore.getState().score?.title).toBe('服务端最新')
      expect(useComposerStore.getState().version).toBe(9)
    })
  })

  it('放弃修改关闭冲突弹窗且不改动快照', () => {
    useComposerStore.setState({ conflict: true })
    renderToolbar()
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
    expect(useComposerStore.getState().conflict).toBe(false)
    expect(screen.queryByTestId('conflict-dialog')).not.toBeInTheDocument()
    expect(useComposerStore.getState().score?.title).toBe('工具栏测试')
  })
})
