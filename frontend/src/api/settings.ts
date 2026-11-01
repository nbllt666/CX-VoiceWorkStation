import { http } from './http'
import type { SettingsStatus } from './types'

export const settingsApi = {
  status(): Promise<SettingsStatus> {
    return http.get<SettingsStatus>('/api/settings/status')
  },
}
