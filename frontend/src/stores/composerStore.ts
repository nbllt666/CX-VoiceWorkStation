import { create } from 'zustand'
import type { CommandResult, Score } from '@/api/types'
import { broadcastUi, onUiBroadcast } from '@/lib/broadcast'

export interface Selection {
  trackId: string
  noteIndex: number | null
  chordIndex: number | null
}

interface ComposerState {
  draftId: string | null
  score: Score | null
  version: number
  updatedAt: string | null
  selection: Selection
  loading: boolean
  error: string | null
  /** 编辑冲突（HTTP 409）：由工具栏统一弹窗处理，避免静默丢失 */
  conflict: boolean
  /** 应用服务端 CommandResult（成功后同步快照与 version） */
  applyCommandResult: (result: CommandResult) => void
  setDraft: (draftId: string, score: Score, version: number) => void
  setScore: (score: Score) => void
  selectTrack: (trackId: string) => void
  selectNote: (trackId: string, noteIndex: number | null) => void
  selectChord: (chordIndex: number | null) => void
  clearSelection: () => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
  setConflict: (conflict: boolean) => void
  clear: () => void
}

const EMPTY_SELECTION: Selection = { trackId: 'melody', noteIndex: null, chordIndex: null }

export function isStaleVersion(current: number, incoming: number | undefined): boolean {
  if (incoming === undefined) return false
  return incoming < current
}

export const useComposerStore = create<ComposerState>((set) => ({
  draftId: null,
  score: null,
  version: 0,
  updatedAt: null,
  selection: EMPTY_SELECTION,
  loading: false,
  error: null,
  conflict: false,

  applyCommandResult: (result) =>
    set((state) => {
      if (!result.success) {
        return {
          error: result.error?.message ?? '命令执行失败',
          conflict: state.conflict || result.error?.code === 'CONFLICT',
        }
      }
      // 草稿归属守卫：跨草稿的迟到响应整包丢弃，避免覆盖当前草稿的工作区
      if (result.draft_id && state.draftId && result.draft_id !== state.draftId) {
        return state
      }
      // version 守卫：过期响应整包丢弃，避免旧快照覆盖新编辑
      if (isStaleVersion(state.version, result.version)) {
        return state
      }
      return {
        draftId: result.draft_id ?? state.draftId,
        score: result.snapshot ?? state.score,
        version: result.version ?? state.version,
        updatedAt: new Date().toISOString(),
        error: null,
        conflict: false,
      }
    }),

  setDraft: (draftId, score, version) =>
    set({
      draftId,
      score,
      version,
      updatedAt: new Date().toISOString(),
      error: null,
      conflict: false,
    }),

  setScore: (score) => set({ score, updatedAt: new Date().toISOString() }),

  selectTrack: (trackId) => {
    const selection = { trackId, noteIndex: null, chordIndex: null }
    set({ selection })
    broadcastUi({ type: 'selection', value: selection })
  },

  selectNote: (trackId, noteIndex) => {
    const selection = { trackId, noteIndex, chordIndex: null }
    set({ selection })
    broadcastUi({ type: 'selection', value: selection })
  },

  selectChord: (chordIndex) => {
    set((state) => {
      const selection = { ...state.selection, chordIndex }
      broadcastUi({ type: 'selection', value: selection })
      return { selection }
    })
  },

  clearSelection: () => {
    set({ selection: EMPTY_SELECTION })
    broadcastUi({ type: 'selection', value: EMPTY_SELECTION })
  },

  setLoading: (loading) => set({ loading }),

  setError: (error) => set({ error }),

  setConflict: (conflict) => set({ conflict }),

  clear: () =>
    set({
      draftId: null,
      score: null,
      version: 0,
      updatedAt: null,
      selection: EMPTY_SELECTION,
      error: null,
      conflict: false,
    }),
}))

// 接收其他标签的选中状态（仅 UI 同步，不广播回去）
onUiBroadcast((message) => {
  if (message.type === 'selection' && message.value && typeof message.value === 'object') {
    useComposerStore.setState({ selection: message.value as Selection })
  }
})
