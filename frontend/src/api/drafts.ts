import { http } from './http'
import type { CommandName, CommandResult, DraftSummary, Score } from './types'

export interface ExecuteCommandOptions {
  signal?: AbortSignal
  /** 乐观并发守卫：随请求携带 X-Draft-Version（后端未启用时被忽略） */
  version?: number
}

export const draftsApi = {
  create(score?: Score | Record<string, unknown>): Promise<CommandResult> {
    return http.post<CommandResult>('/api/music/drafts', score ? { score } : {})
  },

  list(): Promise<DraftSummary[]> {
    return http.get<DraftSummary[]>('/api/music/drafts')
  },

  get(draftId: string): Promise<CommandResult> {
    return http.get<CommandResult>(`/api/music/drafts/${encodeURIComponent(draftId)}`)
  },

  remove(draftId: string): Promise<{ success: boolean }> {
    return http.delete<{ success: boolean }>(`/api/music/drafts/${encodeURIComponent(draftId)}`)
  },

  execute(
    draftId: string,
    command: CommandName,
    args: Record<string, unknown> = {},
    options: ExecuteCommandOptions = {},
  ): Promise<CommandResult> {
    return http.post<CommandResult>(
      `/api/music/drafts/${encodeURIComponent(draftId)}/commands`,
      { command, args: { draft_id: draftId, ...args } },
      {
        signal: options.signal,
        headers:
          options.version === undefined ? undefined : { 'X-Draft-Version': String(options.version) },
      },
    )
  },
}
