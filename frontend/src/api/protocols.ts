import { http } from './http'
import type { ProtocolStatus } from './types'

export const protocolsApi = {
  status(): Promise<ProtocolStatus> {
    return http.get<ProtocolStatus>('/api/protocols/status')
  },
}
