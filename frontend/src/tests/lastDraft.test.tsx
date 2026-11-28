import { StrictMode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { draftsApi } from '@/api/drafts'
import type { CommandResult, Score } from '@/api/types'
import { readLastDraftId, rememberLastDraftId } from '@/features/compose/lastDraft'
import { useRestoreLastDraft } from '@/features/compose/useRestoreLastDraft'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'

const SCORE: Score = {
  title: '恢复测试',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 1, lyric: '春' }],
}

function resetComposer(): void {
  useComposerStore.setState({
    draftId: null,
    score: null,
    version: 0,
    updatedAt: null,
    selection: { trackId: 'melody', noteIndex: null, chordIndex: null },
    loading: false,
    error: null,
    conflict: false,
  })
}

beforeEach(() => {
  localStorage.clear()
  resetComposer()
  useToastStore.getState().clear()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('useRestoreLastDraft', () => {
  it('恢复上次草稿并提示，同时记住 id', async () => {
    rememberLastDraftId('d_last')
    vi.spyOn(draftsApi, 'get').mockResolvedValue({
      success: true,
      draft_id: 'd_last',
      version: 3,
      snapshot: SCORE,
    } satisfies CommandResult)

    renderHook(() => useRestoreLastDraft())

    await waitFor(() => expect(useComposerStore.getState().draftId).toBe('d_last'))
    expect(useComposerStore.getState().version).toBe(3)
    expect(useComposerStore.getState().score?.melody[0]?.lyric).toBe('春')
    expect(
      useToastStore.getState().toasts.some((toast) => toast.title.includes('已恢复上次草稿')),
    ).toBe(true)
    expect(readLastDraftId()).toBe('d_last')
  })

  it('记忆失效（请求失败）时清理 key 并保持空态', async () => {
    rememberLastDraftId('d_gone')
    vi.spyOn(draftsApi, 'get').mockRejectedValue(new Error('draft not found'))

    renderHook(() => useRestoreLastDraft())

    await waitFor(() => expect(readLastDraftId()).toBeNull())
    expect(useComposerStore.getState().draftId).toBeNull()
  })

  it('用户已打开草稿时不覆盖，只记录当前 id', async () => {
    rememberLastDraftId('d_old')
    useComposerStore.setState({ draftId: 'd_new', score: SCORE, version: 1 })
    const get = vi.spyOn(draftsApi, 'get')

    renderHook(() => useRestoreLastDraft())

    await waitFor(() => expect(readLastDraftId()).toBe('d_new'))
    expect(get).not.toHaveBeenCalled()
    expect(useComposerStore.getState().draftId).toBe('d_new')
  })

  it('StrictMode 双调用下仍完成恢复（开发态不静默失效）', async () => {
    rememberLastDraftId('d_strict')
    vi.spyOn(draftsApi, 'get').mockResolvedValue({
      success: true,
      draft_id: 'd_strict',
      version: 2,
      snapshot: SCORE,
    } satisfies CommandResult)

    renderHook(() => useRestoreLastDraft(), { wrapper: StrictMode })

    await waitFor(() => expect(useComposerStore.getState().draftId).toBe('d_strict'))
    expect(useComposerStore.getState().version).toBe(2)
  })

  it('恢复请求在途时用户新建草稿，不覆盖用户内容', async () => {
    rememberLastDraftId('d_last')
    let release: (value: CommandResult) => void = () => undefined
    vi.spyOn(draftsApi, 'get').mockReturnValue(
      new Promise<CommandResult>((resolve) => {
        release = resolve
      }),
    )

    renderHook(() => useRestoreLastDraft())
    await waitFor(() => expect(draftsApi.get).toHaveBeenCalledWith('d_last'))

    act(() => {
      useComposerStore.setState({ draftId: 'd_user', score: SCORE, version: 1 })
    })
    await act(async () => {
      release({
        success: true,
        draft_id: 'd_last',
        version: 9,
        snapshot: { ...SCORE, title: '旧草稿' },
      })
      await Promise.resolve()
    })

    expect(useComposerStore.getState().draftId).toBe('d_user')
    expect(useComposerStore.getState().score?.title).toBe('恢复测试')
    expect(readLastDraftId()).toBe('d_user')
  })
})
