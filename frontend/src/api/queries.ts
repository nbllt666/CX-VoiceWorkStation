import { QueryClient, useQuery } from '@tanstack/react-query'
import { coverApi } from './cover'
import { cxfcApi } from './cxfc'
import { draftsApi } from './drafts'
import { duetApi } from './duet'
import { healthApi } from './health'
import { musicApi } from './music'
import { protocolsApi } from './protocols'
import { settingsApi } from './settings'
import { songsApi } from './songs'
import { svcApi } from './svc'
import { voiceRefsApi } from './voiceRefs'
import type { TaskInfo } from './types'

export function getPollIntervalMs(): number {
  const parsed = Number(import.meta.env.VITE_TASK_POLL_MS)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2_000
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
        staleTime: 5_000,
      },
      mutations: { retry: 0 },
    },
  })
}

export const queryKeys = {
  all: ['vws'] as const,
  health: () => ['vws', 'health'] as const,
  drafts: () => ['vws', 'drafts'] as const,
  songs: () => ['vws', 'songs'] as const,
  song: (songId: string) => ['vws', 'song', songId] as const,
  task: (songId: string) => ['vws', 'task', songId] as const,
  svcModels: () => ['vws', 'svc-models'] as const,
  svcEngines: () => ['vws', 'svc-engines'] as const,
  svcEngineModels: (engineId: string) => ['vws', 'svc-engine-models', engineId] as const,
  svcDiagnostics: () => ['vws', 'svc-diagnostics'] as const,
  voiceRefs: () => ['vws', 'voice-refs'] as const,
  coverStatus: () => ['vws', 'cover-status'] as const,
  coverProfiles: () => ['vws', 'cover-profiles'] as const,
  duetCapability: () => ['vws', 'duet-capability'] as const,
  duetTask: (taskId: string) => ['vws', 'duet-task', taskId] as const,
  protocols: () => ['vws', 'protocols'] as const,
  settings: () => ['vws', 'settings'] as const,
  cxfcTools: () => ['vws', 'cxfc', 'tools'] as const,
  cxfcSkills: () => ['vws', 'cxfc', 'skills'] as const,
}

export function useHealthQuery() {
  return useQuery({ queryKey: queryKeys.health(), queryFn: healthApi.get, staleTime: 30_000 })
}

export function useDraftsQuery() {
  return useQuery({ queryKey: queryKeys.drafts(), queryFn: draftsApi.list })
}

export function useSongsQuery() {
  return useQuery({ queryKey: queryKeys.songs(), queryFn: songsApi.list })
}

export function useSvcModelsQuery() {
  return useQuery({ queryKey: queryKeys.svcModels(), queryFn: svcApi.models })
}

export function useSvcEnginesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.svcEngines(),
    queryFn: svcApi.engines,
    staleTime: 30_000,
    enabled,
  })
}

export function useEngineModelsQuery(engineId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.svcEngineModels(engineId),
    queryFn: () => svcApi.engineModels(engineId),
    enabled,
  })
}

export function useSvcDiagnosticsQuery() {
  return useQuery({
    queryKey: queryKeys.svcDiagnostics(),
    queryFn: svcApi.diagnostics,
    staleTime: 15_000,
  })
}

export function useVoiceRefsQuery() {
  return useQuery({ queryKey: queryKeys.voiceRefs(), queryFn: voiceRefsApi.list })
}

export function useCoverStatusQuery() {
  return useQuery({ queryKey: queryKeys.coverStatus(), queryFn: coverApi.status })
}

export function useModelProfilesQuery() {
  return useQuery({ queryKey: queryKeys.coverProfiles(), queryFn: coverApi.modelProfiles })
}

export function useDuetCapabilityQuery() {
  return useQuery({ queryKey: queryKeys.duetCapability(), queryFn: duetApi.capability })
}

export function useProtocolStatusQuery() {
  return useQuery({ queryKey: queryKeys.protocols(), queryFn: protocolsApi.status })
}

export function useSettingsStatusQuery() {
  return useQuery({ queryKey: queryKeys.settings(), queryFn: settingsApi.status })
}

export function useCxfcToolsQuery() {
  return useQuery({ queryKey: queryKeys.cxfcTools(), queryFn: cxfcApi.tools })
}

export function useCxfcSkillsQuery() {
  return useQuery({ queryKey: queryKeys.cxfcSkills(), queryFn: cxfcApi.skills })
}

export function useTaskQuery(songId: string | null | undefined) {
  const interval = getPollIntervalMs()
  return useQuery({
    queryKey: queryKeys.task(songId ?? ''),
    queryFn: () => musicApi.getTask(songId as string),
    enabled: Boolean(songId),
    refetchInterval: (query) => {
      const data = query.state.data as TaskInfo | undefined
      if (!data) return interval
      return data.status === 'completed' || data.status === 'failed' ? false : interval
    },
  })
}
