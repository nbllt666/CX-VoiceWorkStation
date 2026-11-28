import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'
import { draftsApi } from '@/api/drafts'
import { InspectorPanel } from '@/app/panels/InspectorPanel'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

const SINGLE_NOTE_SCORE: Score = {
  title: '末音符',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 1, lyric: '' }],
  chords: [],
  accompaniment_tracks: [],
}

beforeEach(() => {
  vi.restoreAllMocks()
  useComposerStore.setState({
    draftId: 'd1',
    score: SINGLE_NOTE_SCORE,
    version: 1,
    updatedAt: null,
    selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
    loading: false,
    error: null,
    conflict: false,
  })
  useToastStore.getState().clear()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('InspectorPanel 删除音符', () => {
  it('主旋律仅剩一个音符时拦截并提示，不发命令', async () => {
    const execute = vi.spyOn(draftsApi, 'execute')
    renderWithQueryClient(<InspectorPanel />)

    fireEvent.click(screen.getByRole('button', { name: '删除音符' }))

    await waitFor(() => {
      expect(
        useToastStore
          .getState()
          .toasts.some((toast) => toast.title.includes('主旋律至少保留一个音符')),
      ).toBe(true)
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('主旋律有多个音符时检查器删除照常发命令', async () => {
    const execute = vi.spyOn(draftsApi, 'execute').mockResolvedValue({
      success: true,
      draft_id: 'd1',
      version: 2,
      snapshot: {
        ...SINGLE_NOTE_SCORE,
        melody: [
          { pitch: 'C4', beats: 1, lyric: '' },
          { pitch: 'D4', beats: 1, lyric: '' },
        ],
      },
    })
    useComposerStore.setState({
      score: {
        ...SINGLE_NOTE_SCORE,
        melody: [
          { pitch: 'C4', beats: 1, lyric: '' },
          { pitch: 'D4', beats: 1, lyric: '' },
        ],
      },
    })
    renderWithQueryClient(<InspectorPanel />)

    fireEvent.click(screen.getByRole('button', { name: '删除音符' }))

    await waitFor(() => {
      expect(execute).toHaveBeenCalledWith(
        'd1',
        'delete_note',
        { track: 'melody', note_id: 0 },
        { version: 1 },
      )
    })
  })
})
