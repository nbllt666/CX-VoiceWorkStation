import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/http'
import { draftsApi } from '@/api/drafts'
import type { CommandResult, Score } from '@/api/types'
import { useComposerCommands } from '@/features/compose/useComposerCommands'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'

const SCORE: Score = {
  title: '命令测试',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 1, lyric: '' }],
  chords: [],
  accompaniment_tracks: [],
}

function reset(): void {
  useComposerStore.setState({
    draftId: 'd1',
    score: SCORE,
    version: 5,
    selection: { trackId: 'melody', noteIndex: null, chordIndex: null },
    loading: false,
    error: null,
  })
  useToastStore.getState().clear()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
}

beforeEach(reset)

describe('useComposerCommands', () => {
  it('成功响应应用快照并推进 version', async () => {
    vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 6,
      snapshot: { ...SCORE, title: '新快照' },
      changed_paths: ['$'],
    })
    const { result } = renderHook(() => useComposerCommands())
    await act(async () => {
      await result.current.run([{ command: 'add_note', args: { track: 'melody', pitch: 'D4', beats: 1 } }])
    })
    expect(useComposerStore.getState().version).toBe(6)
    expect(useComposerStore.getState().score?.title).toBe('新快照')
    expect(result.current.error).toBeNull()
    expect(draftsApi.execute).toHaveBeenCalledWith(
      'd1',
      'add_note',
      { track: 'melody', pitch: 'D4', beats: 1 },
      { version: 5 },
    )
  })

  it('过期 version 响应整包丢弃并提示', async () => {
    vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 4,
      snapshot: { ...SCORE, title: '旧快照' },
      changed_paths: ['$'],
    })
    const { result } = renderHook(() => useComposerCommands())
    await act(async () => {
      await result.current.run([{ command: 'undo', args: {} }])
    })
    expect(useComposerStore.getState().version).toBe(5)
    expect(useComposerStore.getState().score?.title).toBe('命令测试')
    expect(result.current.error).toContain('过期响应')
    expect(useToastStore.getState().toasts[0].kind).toBe('warning')
    expect(useToastStore.getState().toasts[0].title).toBe('已丢弃过期响应')
  })

  it('失败响应翻译 10 错误码文案并写入 store error', async () => {
    vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: false,
      draft_id: 'd1',
      error: { code: 'TRACK_NOT_FOUND', message: 'track 寻址失败' },
    } satisfies CommandResult)
    const { result } = renderHook(() => useComposerCommands())
    await act(async () => {
      await result.current.dispatch('set_track_mode', { track_id: 'trk_x', mode: 'auto' })
    })
    expect(result.current.error).toContain('轨道不存在')
    expect(useComposerStore.getState().error).toContain('轨道不存在')
    expect(useToastStore.getState().toasts[0].kind).toBe('error')
  })

  it('HTTP 409 转为冲突提示', async () => {
    vi.spyOn(draftsApi, 'execute').mockRejectedValue(
      new ApiError({ status: 409, code: 'CONFLICT', message: 'draft conflict' }),
    )
    const { result } = renderHook(() => useComposerCommands())
    await act(async () => {
      await result.current.dispatch('redo')
    })
    expect(result.current.error).toContain('版本冲突')
    expect(useToastStore.getState().toasts[0].title).toBe('版本冲突：草稿已被其它编辑更新，请刷新后重试')
  })

  it('HTTP 400 携带命令错误码时仍使用统一文案', async () => {
    vi.spyOn(draftsApi, 'execute').mockRejectedValue(
      new ApiError({
        status: 400,
        code: 'SCORE_VALIDATION_FAILED',
        message: '应用后整谱校验失败',
      }),
    )
    const { result } = renderHook(() => useComposerCommands())
    await act(async () => {
      await result.current.dispatch('update_note', {
        track: 'melody',
        note_id: 0,
        patch: { pitch: 'X' },
      })
    })
    expect(result.current.error).toContain('歌谱校验失败')
  })

  it('无草稿时阻断并提示', async () => {
    useComposerStore.setState({ draftId: null })
    const { result } = renderHook(() => useComposerCommands())
    await act(async () => {
      await result.current.dispatch('undo')
    })
    expect(result.current.error).toContain('请先新建或载入草稿')
    expect(useToastStore.getState().toasts[0].kind).toBe('warning')
  })

  it('入队时快照 draftId：排队期间切换草稿后旧命令不再发出（#32）', async () => {
    const execute = vi.spyOn(draftsApi, 'execute')
    const { result } = renderHook(() => useComposerCommands())
    let pending: Promise<unknown> = Promise.resolve()
    act(() => {
      // 入队（同步快照 d1）后立刻切到 d2，此时队列任务尚未执行
      pending = result.current.run([
        { command: 'add_note', args: { track: 'melody', pitch: 'D4', beats: 1 } },
        { command: 'move_note', args: { track: 'melody', note_id: 0, new_offset: 0 } },
      ])
      useComposerStore.setState({ draftId: 'd2', score: SCORE, version: 1 })
    })
    await act(async () => {
      await pending
    })
    expect(execute).not.toHaveBeenCalled()
    expect(useComposerStore.getState().draftId).toBe('d2')
    expect(result.current.error).toContain('过期响应')
  })

  it('响应落地前校验归属：跨草稿迟到响应不覆盖当前工作区（#44）', async () => {
    let resolveCommand!: (value: CommandResult) => void
    const deferred = new Promise<CommandResult>((resolve) => {
      resolveCommand = resolve
    })
    vi.spyOn(draftsApi, 'execute').mockImplementationOnce(() => deferred)
    const { result } = renderHook(() => useComposerCommands())

    let pending: Promise<CommandResult | null> = Promise.resolve(null)
    act(() => {
      pending = result.current.run([{ command: 'add_note', args: { track: 'melody' } }])
    })
    await vi.waitFor(() => {
      expect(draftsApi.execute).toHaveBeenCalledTimes(1)
    })
    // 请求在途时用户切到 d2
    act(() => {
      useComposerStore.setState({ draftId: 'd2', score: SCORE, version: 1 })
    })
    await act(async () => {
      resolveCommand({
        success: true,
        draft_id: 'd1',
        version: 99,
        snapshot: { ...SCORE, title: 'd1 的迟到快照' },
        changed_paths: ['$'],
      })
      await pending
    })

    expect(useComposerStore.getState().draftId).toBe('d2')
    expect(useComposerStore.getState().score?.title).toBe('命令测试')
    expect(useComposerStore.getState().version).toBe(1)
    expect(result.current.error).toContain('过期响应')
  })

  it('store 层面丢弃 draft_id 不匹配的响应（#44）', () => {
    useComposerStore.setState({ draftId: 'd2', score: SCORE, version: 3 })
    useComposerStore.getState().applyCommandResult({
      success: true,
      draft_id: 'd1',
      version: 42,
      snapshot: { ...SCORE, title: 'd1 快照' },
      changed_paths: ['$'],
    })
    expect(useComposerStore.getState().draftId).toBe('d2')
    expect(useComposerStore.getState().score?.title).toBe('命令测试')
    expect(useComposerStore.getState().version).toBe(3)
  })
})
