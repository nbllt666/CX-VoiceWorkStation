import type { SerializedDockview } from 'dockview'

export const LAYOUT_STORAGE_KEY = 'vws.workspace.layout.v1'
/**
 * 2：默认预设改为按停靠区高度分配（时间线 110–300、任务 140–190）。
 * 旧版信封一次性丢弃，让升级用户拿到新几何；代价是旧自定义比例不保留。
 */
export const LAYOUT_SCHEMA_VERSION = 2

export interface LayoutEnvelope {
  schemaVersion: number
  savedAt: string
  layout: SerializedDockview
}

export type LayoutLoadError = 'version' | 'invalid' | 'parse'

export interface LayoutLoadResult {
  layout: SerializedDockview | null
  error: LayoutLoadError | null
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

export function loadLayoutWithStatus(): LayoutLoadResult {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY)
    if (!raw) return { layout: null, error: null }
    const parsed = JSON.parse(raw) as Partial<LayoutEnvelope>
    if (parsed.schemaVersion !== LAYOUT_SCHEMA_VERSION) {
      // 旧版布局一次性丢弃，避免每次启动都回退到默认预设
      clearLayout()
      return { layout: null, error: 'version' }
    }
    if (!isSerializedDockview(parsed.layout)) {
      return { layout: null, error: 'invalid' }
    }
    return { layout: parsed.layout, error: null }
  } catch {
    return { layout: null, error: 'parse' }
  }
}

export function loadLayout(): SerializedDockview | null {
  return loadLayoutWithStatus().layout
}

/** @returns true 表示已写入本地；false 表示配额满/隐私模式等原因失败（调用方应提示）。 */
export function saveLayout(layout: SerializedDockview): boolean {
  try {
    const envelope: LayoutEnvelope = {
      schemaVersion: LAYOUT_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      layout,
    }
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(envelope))
    return true
  } catch {
    /* 配额满/隐私模式：布局持久化失败不阻断使用 */
    return false
  }
}

export function clearLayout(): void {
  try {
    localStorage.removeItem(LAYOUT_STORAGE_KEY)
  } catch {
    /* ignore */
  }
}
