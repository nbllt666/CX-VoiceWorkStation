import { http } from './http'
import type { CommandName, CommandResult, DraftSummary, Score } from './types'

export interface ExecuteCommandOptions {
  signal?: AbortSignal
  /** 乐观并发守卫：随请求携带 X-Draft-Version（后端未启用时被忽略） */
  version?: number
}

/** TTL 清扫删除通知（后端 `GET /api/music/drafts?with_expired=true`） */
export interface ExpiredDraftNotice {
  draft_id: string
  reason: string
  deleted_at: string
}

export interface DraftListWithExpired {
  drafts: DraftSummary[]
  expired: ExpiredDraftNotice[]
}

export const draftsApi = {
  create(score?: Score | Record<string, unknown>): Promise<CommandResult> {
    return http.post<CommandResult>('/api/music/drafts', score ? { score } : {})
  },

  list(): Promise<DraftSummary[]> {
    return http.get<DraftSummary[]>('/api/music/drafts')
  },

  /**
   * 列表 + 取走「过期清扫」通知（14#B-1）。后端 `?with_expired=true` 只在有通知时
   * 返回对象 `{drafts, expired}`；Mock/旧后端返回数组时按「无通知」处理。
   */
  async listWithExpired(): Promise<{ drafts: DraftSummary[]; expired: ExpiredDraftNotice[] }> {
    const data = await http.get<DraftSummary[] | DraftListWithExpired>(
      '/api/music/drafts?with_expired=true',
    )
    if (Array.isArray(data)) return { drafts: data, expired: [] }
    return { drafts: data.drafts ?? [], expired: data.expired ?? [] }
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
