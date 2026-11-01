import { beforeEach, describe, expect, it } from 'vitest'
import { waitFor } from '@testing-library/react'
import { isStaleVersion, useComposerStore } from '@/stores/composerStore'
import { resetTaskRuntime, useTaskStore } from '@/stores/taskStore'
import { useProtocolStore } from '@/stores/protocolStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import type { CommandResult, Score } from '@/api/types'

const SCORE: Score = {
  title: '测试曲',
  bpm: 120,
  key: 'C',
  melody: [{ pitch: 'C4', beats: 1, lyric: '测' }],
  chords: [{ chord: 'C', beats: 4 }],
  accompaniment_tracks: [],
}

function resetStores(): void {
  useComposerStore.setState({
    draftId: null,
    score: null,
    version: 0,
    updatedAt: null,
    selection: { trackId: 'melody', noteIndex: null, chordIndex: null },
    loading: false,
    error: null,
  })
  resetTaskRuntime()
  useTaskStore.setState({ tasks: {}, watched: [], sseState: 'idle' })
  useToastStore.getState().clear()
  useProtocolStore.setState({ calls: [] })
}

beforeEach(() => {
  resetStores()
})

describe('composerStore', () => {
  it('应用成功 CommandResult 后同步 draft/score/version', () => {
    const result: CommandResult = { success: true, draft_id: 'd1', version: 3, snapshot: SCORE }
    useComposerStore.getState().applyCommandResult(result)
    const state = useComposerStore.getState()
    expect(state.draftId).toBe('d1')
    expect(state.version).toBe(3)
    expect(state.score?.title).toBe('测试曲')
    expect(state.error).toBeNull()
  })

  it('过期 version 的响应被整包丢弃', () => {
    useComposerStore.getState().applyCommandResult({
      success: true,
      draft_id: 'd1',
      version: 5,
      snapshot: SCORE,
    })
    useComposerStore.getState().applyCommandResult({
      success: true,
      draft_id: 'd1',
      version: 4,
      snapshot: { ...SCORE, title: '旧快照' },
    })
    const state = useComposerStore.getState()
    expect(state.version).toBe(5)
    expect(state.score?.title).toBe('测试曲')
    expect(isStaleVersion(5, 4)).toBe(true)
  })

  it('失败结果写入 error 且不改变快照', () => {
    useComposerStore.getState().applyCommandResult({
      success: true,
      draft_id: 'd1',
      version: 2,
      snapshot: SCORE,
    })
    useComposerStore.getState().applyCommandResult({
      success: false,
      error: { code: 'COMMAND_ARGS_INVALID', message: '参数非法' },
    })
    const state = useComposerStore.getState()
    expect(state.version).toBe(2)
    expect(state.score?.title).toBe('测试曲')
    expect(state.error).toBe('参数非法')
  })

  it('选择轨道/音符状态流转', () => {
    useComposerStore.getState().selectTrack('trk_1')
    useComposerStore.getState().selectNote('trk_1', 2)
    const selection = useComposerStore.getState().selection
    expect(selection).toEqual({ trackId: 'trk_1', noteIndex: 2, chordIndex: null })
  })
})

describe('taskStore（Mock 轮询兜底）', () => {
  it('watchTask 拉取任务并在终态后停止监听', async () => {
    useTaskStore.getState().watchTask('mock-song-1')
    expect(useTaskStore.getState().watched).toContain('mock-song-1')
    await waitFor(
      () => {
        expect(useTaskStore.getState().tasks['mock-song-1']?.status).toBe('completed')
      },
      { timeout: 2_000 },
    )
    expect(useTaskStore.getState().watched).not.toContain('mock-song-1')
    expect(useTaskStore.getState().tasks['mock-song-1'].audio_url).toContain('/api/audio-files/songs/')
  })

  it('upsertTask 与 clearFinished', () => {
    useTaskStore.getState().upsertTask({
      song_id: 's1',
      title: '完成任务',
      status: 'completed',
    })
    useTaskStore.getState().upsertTask({
      song_id: 's2',
      title: '运行任务',
      status: 'running',
    })
    useTaskStore.getState().clearFinished()
    expect(Object.keys(useTaskStore.getState().tasks)).toEqual(['s2'])
  })
})

describe('protocolStore', () => {
  it('最多保留 20 条记录，最新在前', () => {
    for (let index = 0; index < 25; index += 1) {
      useProtocolStore.getState().addCall({
        channel: index % 2 === 0 ? 'cxfc' : 'mcp',
        tool: `tool-${index}`,
        argsSummary: '{}',
        success: true,
        durationMs: index,
      })
    }
    const calls = useProtocolStore.getState().calls
    expect(calls).toHaveLength(20)
    expect(calls[0].tool).toBe('tool-24')
    expect(calls[19].tool).toBe('tool-5')
  })

  it('清空记录', () => {
    useProtocolStore.getState().addCall({
      channel: 'cxfc',
      tool: 'music_list_songs',
      argsSummary: '{}',
      success: true,
      durationMs: 10,
    })
    useProtocolStore.getState().clearCalls()
    expect(useProtocolStore.getState().calls).toHaveLength(0)
  })
})

describe('toastStore / uiStore', () => {
  it('toast 添加与关闭', () => {
    const id = useToastStore.getState().notify('success', '已保存')
    expect(useToastStore.getState().toasts).toHaveLength(1)
    useToastStore.getState().dismiss(id)
    expect(useToastStore.getState().toasts).toHaveLength(0)
  })

  it('快捷键自定义持久化到 localStorage', () => {
    useUiStore.getState().setShortcut('palette', 'Alt+K')
    const raw = localStorage.getItem('vws.ui.v1')
    expect(raw).toContain('Alt+K')
    expect(useUiStore.getState().shortcuts.palette).toBe('Alt+K')
    useUiStore.getState().resetShortcuts()
    expect(useUiStore.getState().shortcuts).toEqual({})
  })

  it('主题与语言切换', () => {
    useUiStore.getState().setTheme('light')
    expect(useUiStore.getState().theme).toBe('light')
    useUiStore.getState().setLanguage('en-US')
    expect(useUiStore.getState().language).toBe('en-US')
    useUiStore.getState().setTheme('dark')
    useUiStore.getState().setLanguage('zh-CN')
  })
})
