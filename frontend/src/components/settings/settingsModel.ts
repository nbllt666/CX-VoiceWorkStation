/**
 * 运行状态归一化（T9）。
 *
 * 后端 GET /api/settings/status 返回：
 * `server {host, port, workers, debug, cors_origins}`
 * `external_paths {<name>: {path, exists}}`
 * `features {singing_engine, separation_enabled, cxfc_enabled, mcp_enabled, ...}`
 * 基座 DTO 早期形态为 external_paths 数组 + offline/safety。这里同时兼容，
 * 页面只做只读展示，不写入配置，也不接收任何密钥字段。
 */

export interface ServerView {
  host: string
  port: string
  workers: number
  debug: boolean
  corsOrigins: string[]
}

export interface ExternalPathView {
  key: string
  path: string
  reachable: boolean
  hint?: string
}

export interface FeatureView {
  key: string
  value: string | boolean
}

export interface OfflineAssetView {
  key: string
  value: boolean | null
}

export interface SettingsView {
  server: ServerView
  externalPaths: ExternalPathView[]
  features: FeatureView[]
  offline: OfflineAssetView[]
  safetyNotes: string[]
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function text(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback
}

function normalizeExternalPaths(raw: unknown): ExternalPathView[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((item): ExternalPathView[] => {
      const entry = asRecord(item)
      const key = text(entry.key ?? entry.name, '')
      const path = text(entry.path, '')
      if (!key && !path) return []
      return [
        {
          key: key || path,
          path,
          reachable: Boolean(entry.reachable ?? entry.exists),
          hint: typeof entry.hint === 'string' && entry.hint ? entry.hint : undefined,
        },
      ]
    })
  }
  const record = asRecord(raw)
  return Object.entries(record).map(([key, value]) => {
    const entry = asRecord(value)
    return {
      key,
      path: text(entry.path, ''),
      reachable: Boolean(entry.exists ?? entry.reachable),
      hint: typeof entry.hint === 'string' && entry.hint ? entry.hint : undefined,
    }
  })
}

export function normalizeSettingsStatus(payload: unknown): SettingsView {
  const record = asRecord(payload)
  const server = asRecord(record.server)
  const features = asRecord(record.features)
  const offline = asRecord(record.offline)
  const safety = asRecord(record.safety)

  return {
    server: {
      host: text(server.host, '—'),
      port: text(server.port, '—'),
      workers: typeof server.workers === 'number' ? server.workers : 1,
      debug: Boolean(server.debug),
      corsOrigins: Array.isArray(server.cors_origins)
        ? server.cors_origins.map((item) => text(item)).filter(Boolean)
        : [],
    },
    externalPaths: normalizeExternalPaths(record.external_paths),
    features: Object.entries(features).map(([key, value]) => ({
      key,
      value:
        typeof value === 'boolean' || typeof value === 'string'
          ? value
          : text(value, String(value)),
    })),
    offline: Object.entries(offline).map(([key, value]) => ({
      key,
      value: typeof value === 'boolean' ? value : null,
    })),
    safetyNotes: Array.isArray(safety.notes)
      ? safety.notes.map((note) => text(note)).filter(Boolean)
      : [],
  }
}
