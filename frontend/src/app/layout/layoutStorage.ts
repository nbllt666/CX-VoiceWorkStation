import type { SerializedDockview } from 'dockview'

export const LAYOUT_STORAGE_KEY = 'vws.workspace.layout.v1'
export const LAYOUT_SCHEMA_VERSION = 1

export interface LayoutEnvelope {
  schemaVersion: number
  savedAt: string
  layout: SerializedDockview
}

function isSerializedDockview(value: unknown): value is SerializedDockview {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  const grid = record.grid as Record<string, unknown> | undefined
  const panels = record.panels
  return Boolean(
    grid &&
      typeof grid === 'object' &&
      'root' in grid &&
      typeof grid.height === 'number' &&
      typeof grid.width === 'number' &&
      panels &&
      typeof panels === 'object',
  )
}

export function loadLayout(): SerializedDockview | null {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<LayoutEnvelope>
    if (parsed.schemaVersion !== LAYOUT_SCHEMA_VERSION) return null
    if (!isSerializedDockview(parsed.layout)) return null
    return parsed.layout
  } catch {
    return null
  }
}

export function saveLayout(layout: SerializedDockview): void {
  try {
    const envelope: LayoutEnvelope = {
      schemaVersion: LAYOUT_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      layout,
    }
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(envelope))
  } catch {
    /* 配额满/隐私模式：布局持久化失败不阻断使用 */
  }
}

export function clearLayout(): void {
  try {
    localStorage.removeItem(LAYOUT_STORAGE_KEY)
  } catch {
    /* ignore */
  }
}
