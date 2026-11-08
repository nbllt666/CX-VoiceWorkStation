/**
 * 作曲工作区唯一的 transport 实例。
 *
 * 约束（spec 4.1）：全站只允许 Provider 内部调用一次 `useTransport`；
 * ComposeToolbar / ScorePanel / StaffScore（经 props）/ AudioTimelinePanel 共享同一状态。
 */
import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { useComposerStore } from '@/stores/composerStore'
import { useTransport } from './playback'
import type { TransportState } from './playback'

const TransportContext = createContext<TransportState | null>(null)

export function TransportProvider({ children }: { children: ReactNode }) {
  const score = useComposerStore((state) => state.score)
  const transport = useTransport(score)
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
