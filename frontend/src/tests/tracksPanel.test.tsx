import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandResult, Score } from '@/api/types'
import { draftsApi } from '@/api/drafts'
import { TracksPanel } from '@/app/panels/TracksPanel'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

const TRACK_0 = {
  id: 'trk_0',
  name: '钢琴',
  program: 0,
  mode: 'auto' as const,
  style: 'block_chords',
  volume: 100,
  pan: 64,
  events: [],
}
const TRACK_1 = {
  id: 'trk_1',
  name: '弦乐',
  program: 48,
  mode: 'auto' as const,
  style: 'pad',
  volume: 90,
  pan: 64,
  events: [],
}

const SCORE: Score = {
  title: '轨道联动',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 4, lyric: '' }],
  chords: [],
  accompaniment_tracks: [TRACK_0, TRACK_1],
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

describe('TracksPanel 轨道选择联动', () => {
  it('点击轨道行切换统一选择', () => {
    renderWithQueryClient(<TracksPanel />)
    fireEvent.click(within(screen.getByTestId('track-row-trk_1')).getAllByRole('button')[0])
    expect(useComposerStore.getState().selection.trackId).toBe('trk_1')
  })

  it('新增轨道后选中新轨', async () => {
    vi.spyOn(draftsApi, 'execute').mockImplementation(async (_draft, command) => {
      if (command === 'add_track') {
        return {
          success: true,
          draft_id: 'd1',
          version: 6,
          snapshot: {
            ...SCORE,
            accompaniment_tracks: [
              ...(SCORE.accompaniment_tracks ?? []),
              { ...TRACK_1, id: 'trk_new', name: '新轨' },
            ],
          },
          result: { track_id: 'trk_new' },
        } satisfies CommandResult
      }
      return {
        success: true,
        draft_id: 'd1',
        version: 7,
        snapshot: useComposerStore.getState().score ?? SCORE,
      } satisfies CommandResult
    })

    renderWithQueryClient(<TracksPanel />)

    fireEvent.click(screen.getByRole('button', { name: '新增轨道' }))
    fireEvent.change(screen.getByLabelText('轨道名称'), { target: { value: '新轨' } })
    const addButtons = screen.getAllByRole('button', { name: '新增轨道' })
    fireEvent.click(addButtons[addButtons.length - 1])
    await waitFor(() => {
      expect(useComposerStore.getState().selection.trackId).toBe('trk_new')
    })
  })

  it('无和弦骨架时新增 auto 轨给出告警且不调用编排', async () => {
    const execute = vi.spyOn(draftsApi, 'execute').mockImplementation(async (_draft, command) => {
      if (command === 'add_track') {
        return {
          success: true,
          draft_id: 'd1',
          version: 6,
          snapshot: {
            ...SCORE,
            accompaniment_tracks: [
              ...(SCORE.accompaniment_tracks ?? []),
              { ...TRACK_1, id: 'trk_new', name: '新轨' },
            ],
          },
          result: { track_id: 'trk_new' },
        } satisfies CommandResult
      }
      return {
        success: true,
        draft_id: 'd1',
        version: 7,
        snapshot: useComposerStore.getState().score ?? SCORE,
      } satisfies CommandResult
    })

    renderWithQueryClient(<TracksPanel />)
    fireEvent.click(screen.getByRole('button', { name: '新增轨道' }))
    fireEvent.change(screen.getByLabelText('轨道名称'), { target: { value: '新轨' } })
    const addButtons = screen.getAllByRole('button', { name: '新增轨道' })
    fireEvent.click(addButtons[addButtons.length - 1])

    await waitFor(() => {
      expect(
        useToastStore
          .getState()
          .toasts.some((toast) => toast.kind === 'warning' && toast.title.includes('尚无和弦骨架')),
      ).toBe(true)
    })
    expect(execute.mock.calls.some((call) => call[1] === 'arrange_track')).toBe(false)
  })

  it('重命名轨道：命令发往 rename_track，快照更新为新名称', async () => {
    const execute = vi.spyOn(draftsApi, 'execute').mockImplementation(async (_draft, command, args) => {
      if (command === 'rename_track') {
        const name = String((args as { name?: string })?.name ?? '')
        return {
          success: true,
          draft_id: 'd1',
          version: 6,
          snapshot: {
            ...SCORE,
            accompaniment_tracks: (SCORE.accompaniment_tracks ?? []).map((track) =>
              track.id === TRACK_0.id ? { ...track, name } : track,
            ),
          },
        } satisfies CommandResult
      }
      return {
        success: true,
        draft_id: 'd1',
        version: 7,
        snapshot: useComposerStore.getState().score ?? SCORE,
      } satisfies CommandResult
    })

    renderWithQueryClient(<TracksPanel />)
    const row = screen.getByTestId('track-row-trk_0')
    fireEvent.click(within(row).getByRole('button', { name: '重命名' }))
    const input = within(row).getByLabelText('轨道新名称')
    fireEvent.change(input, { target: { value: '电钢琴' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(execute).toHaveBeenCalledWith(
        'd1',
        'rename_track',
        { track_id: 'trk_0', name: '电钢琴' },
        { version: 5 },
      )
    })
    await waitFor(() => {
      expect(useComposerStore.getState().score?.accompaniment_tracks?.[0]?.name).toBe('电钢琴')
    })
  })

  it('删除需确认，确认后选择回退到最近有效轨道', async () => {
    vi.spyOn(draftsApi, 'execute').mockImplementation(async (_draft, command) => {
      if (command === 'remove_track') {
        return {
          success: true,
          draft_id: 'd1',
          version: 6,
          snapshot: { ...SCORE, accompaniment_tracks: [TRACK_0] },
        } satisfies CommandResult
      }
      return {
        success: true,
        draft_id: 'd1',
        version: 7,
        snapshot: useComposerStore.getState().score ?? SCORE,
      } satisfies CommandResult
    })

    useComposerStore.setState({
      selection: { trackId: 'trk_1', noteIndex: null, chordIndex: null },
    })
    renderWithQueryClient(<TracksPanel />)

    fireEvent.click(
      within(screen.getByTestId('track-row-trk_1')).getByRole('button', { name: '删除轨道' }),
    )
    expect(screen.getByTestId('delete-track-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await waitFor(() => {
      expect(useComposerStore.getState().selection.trackId).toBe('trk_0')
    })
  })
})
