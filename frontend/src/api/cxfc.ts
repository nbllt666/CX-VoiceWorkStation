import { http } from './http'
import type {
  CxfcCallRequest,
  CxfcCallResponse,
  CxfcSkillsResponse,
  CxfcToolsResponse,
} from './types'

export const cxfcApi = {
  tools(): Promise<CxfcToolsResponse> {
    return http.get<CxfcToolsResponse>('/tools')
  },

  skills(): Promise<CxfcSkillsResponse> {
    return http.get<CxfcSkillsResponse>('/skills')
  },

  call(payload: CxfcCallRequest): Promise<CxfcCallResponse> {
    return http.post<CxfcCallResponse>('/call', payload, { timeoutMs: 300_000 })
  },
}
