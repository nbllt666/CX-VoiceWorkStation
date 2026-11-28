/**
 * 成品试听关联：记录「草稿 → 最近一次提交合成的歌曲」。
 *
 * 任务完成（status=completed 且带 audio_url）后，走带据此自动从
 * 本地合成预览切到成品音频；关联关系是本地交互记忆，落 localStorage 以便刷新后仍生效。
 */
import { create } from 'zustand'

const STORAGE_KEY = 'vws.compose.masterAudition.v1'

export interface MasterSong {
  songId: string
  /** 提交时的草稿 BPM（成品按此速度合成，走带拍位换算以此为准） */
  bpm: number
}

interface PersistedState {
  submitted: Record<string, MasterSong>
  /** 已手动退回本地预览的歌曲；同一草稿再次提交会重新自动切换 */
  dismissed: Record<string, string>
}

interface AuditionState extends PersistedState {
  recordSubmit: (draftId: string, song: MasterSong) => void
  dismiss: (draftId: string, songId: string) => void
}

function emptyState(): PersistedState {
  return { submitted: {}, dismissed: {} }
}

function loadState(): PersistedState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyState()
    const parsed = JSON.parse(raw) as Partial<PersistedState>
    return {
      submitted: parsed.submitted && typeof parsed.submitted === 'object' ? parsed.submitted : {},
      dismissed: parsed.dismissed && typeof parsed.dismissed === 'object' ? parsed.dismissed : {},
    }
  } catch {
    return emptyState()
  }
}

function persist(state: PersistedState): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ submitted: state.submitted, dismissed: state.dismissed }),
    )
  } catch {
    // 隐私模式/配额不足：仅内存内生效，不影响草稿数据
  }
}

export const useAuditionStore = create<AuditionState>((set, get) => ({
  ...loadState(),

  recordSubmit: (draftId, song) => {
    const submitted = { ...get().submitted, [draftId]: song }
    set({ submitted })
    persist({ submitted, dismissed: get().dismissed })
  },

  dismiss: (draftId, songId) => {
    const dismissed = { ...get().dismissed, [draftId]: songId }
    set({ dismissed })
    persist({ submitted: get().submitted, dismissed })
  },
}))
