import { http } from './http'
import type {
  DuetCapabilityResponse,
  DuetCreateRequest,
  DuetCreateResponse,
  DuetTask,
} from './types'

export const duetApi = {
  capability(): Promise<DuetCapabilityResponse> {
    return http.get<DuetCapabilityResponse>('/api/cover/duet')
  },

  create(payload: DuetCreateRequest): Promise<DuetCreateResponse> {
    return http.post<DuetCreateResponse>('/api/cover/duet', payload)
  },

  getTask(taskId: string): Promise<DuetTask> {
    return http.get<DuetTask>(`/api/cover/duet/${encodeURIComponent(taskId)}`)
  },
}
