/**
 * 作曲工作区唯一的 transport 实例。
 *
 * 约束（spec 4.1）：全站只允许 Provider 内部调用一次 `useTransport`；
 * ComposeToolbar / ScorePanel / StaffScore（经 props）/ AudioTimelinePanel 共享同一状态。
 *
 * 音源切换：当前草稿最近一次提交的歌曲任务完成（status=completed 且带 audio_url）后，
 * 自动把走带切到成品音频；用户可「回到本地预览」，同一歌曲不再自动切换。
 */
import { createContext, useContext, useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { apiUrl, isMockEnabled } from '@/api/http'
import { useAuditionStore } from '@/stores/auditionStore'
import { useComposerStore } from '@/stores/composerStore'
import { useTaskStore } from '@/stores/taskStore'
import { useTransport, useTransportBeat } from './playback'
import type { MasterAudition, TransportState } from './playback'

const TransportContext = createContext<TransportState | null>(null)

export function TransportProvider({ children }: { children: ReactNode }) {
  const score = useComposerStore((state) => state.score)
  const draftId = useComposerStore((state) => state.draftId)
  const submitted = useAuditionStore((state) => (draftId ? state.submitted[draftId] : undefined))
  const dismissedSong = useAuditionStore((state) =>
    draftId ? state.dismissed[draftId] : undefined,
  )
  const dismiss = useAuditionStore((state) => state.dismiss)
  const task = useTaskStore((state) => (submitted ? state.tasks[submitted.songId] : undefined))

  // 刷新后任务表为空：按本地记录的歌曲补拉一次任务状态，成品试听才能恢复
  useEffect(() => {
    if (isMockEnabled() || !submitted || task) return
    useTaskStore.getState().watchTask(submitted.songId)
  }, [submitted, task])


  const master = useMemo<MasterAudition | null>(() => {
    // Mock 模式没有真实音频文件，避免播放 404
    if (isMockEnabled() || !draftId || !submitted) return null
    if (task?.status !== 'completed' || !task.audio_url) return null
    if (dismissedSong === submitted.songId) return null
    return {
      url: apiUrl(task.audio_url),
      bpm: submitted.bpm,
      exit: () => dismiss(draftId, submitted.songId),
    }
  }, [draftId, submitted, task?.status, task?.audio_url, dismissedSong, dismiss])

  const transport = useTransport(score, master)
  return <TransportContext.Provider value={transport}>{children}</TransportContext.Provider>
}

/** 作曲工作区内部使用：缺失 Provider 视为接线错误，直接抛出。 */
export function useSharedTransport(): TransportState {
  const transport = useContext(TransportContext)
  if (!transport) {
    throw new Error('useSharedTransport 必须在 TransportProvider 内使用')
  }
  return transport
}

/** 可脱离作曲工作区独立渲染的组件（如时间线面板单测）使用：缺失时返回 null。 */
export function useSharedTransportOptional(): TransportState | null {
  return useContext(TransportContext)
}

/**
 * 订阅共享走带拍位（播放期间约 10 Hz）。
 *
 * 只有必须跟随播放的部件才用：谱面跟随高亮、时间线播放头。
 * 其它组件从 `useSharedTransport()` 拿到的 `beat` 是渲染期快照，不随 tick 重渲染。
 */
export function useSharedTransportBeat(): number {
  const transport = useContext(TransportContext)
  return useTransportBeat(transport)
}
