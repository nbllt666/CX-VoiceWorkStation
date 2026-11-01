import { create } from 'zustand'
import type { CommandResult, Score } from '@/api/types'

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
  /** 应用服务端 CommandResult（成功后同步快照与 version） */
  applyCommandResult: (result: CommandResult) => void
  setDraft: (draftId: string, score: Score, version: number) => void
  setScore: (score: Score) => void
  selectTrack: (trackId: string) => void
  selectNote: (trackId: string, noteIndex: number | null) => void
  selectChord: (chordIndex: number | null) => void
  setLoading: (loading: boolean) => void
  setError: (error: string | null) => void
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

  applyCommandResult: (result) =>
    set((state) => {
      if (!result.success) {
        return { error: result.error?.message ?? '命令执行失败' }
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
      }
    }),

  setDraft: (draftId, score, version) =>
    set({ draftId, score, version, updatedAt: new Date().toISOString(), error: null }),

  setScore: (score) => set({ score, updatedAt: new Date().toISOString() }),

  selectTrack: (trackId) =>
    set({ selection: { trackId, noteIndex: null, chordIndex: null } }),

  selectNote: (trackId, noteIndex) => set({ selection: { trackId, noteIndex, chordIndex: null } }),

  selectChord: (chordIndex) => set((state) => ({ selection: { ...state.selection, chordIndex } })),

  setLoading: (loading) => set({ loading }),

  setError: (error) => set({ error }),

  clear: () => set({ draftId: null, score: null, version: 0, updatedAt: null, selection: EMPTY_SELECTION, error: null }),
}))
