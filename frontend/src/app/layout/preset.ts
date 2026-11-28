import type { DockviewApi } from 'dockview'

export const PANEL_IDS = {
  tracks: 'vws-tracks',
  score: 'vws-score',
  inspector: 'vws-inspector',
  timeline: 'vws-timeline',
  tasks: 'vws-tasks',
} as const

export const PANEL_KEYS = ['tracks', 'score', 'inspector', 'timeline', 'tasks'] as const
export type PanelKey = (typeof PANEL_KEYS)[number]

export interface PanelTitles {
  tracks: string
  score: string
  inspector: string
  timeline: string
  tasks: string
}

/** 恢复布局后校验五个面板是否齐全；缺失时调用方应回退默认预设。 */
export function hasAllPanels(api: DockviewApi): boolean {
  return PANEL_KEYS.every((key) => Boolean(api.getPanel(PANEL_IDS[key])))
}

export interface PanelPlacement {
  reference: PanelKey
  direction: 'left' | 'right' | 'below'
  initialWidth?: number
  initialHeight?: number
}

/** 顶部栏 + 作曲工具栏等非停靠区的近似占用（用于把窗口高度换算成停靠区高度） */
const DOCK_CHROME = 222

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 面板停靠与初始尺寸的唯一来源：默认预设与「关闭后重新打开」共用，
 * 避免重开时按剩余空间均分把谱面主编辑区压扁。
 *
 * 高度按停靠区可用空间换算：时间线保底 110、上限 300（谱面保留约 260），
 * 任务面板 140–190。dockview 在参考面板下方新建分组时会从参考分组切走空间，
 * 因此时间线的 initialHeight 必须叠加任务面板高度，才能得到期望的可见高度。
 */
export function computePanelPlacements(dockHeight: number): Record<PanelKey, PanelPlacement> {
  const height = Math.max(360, Math.round(dockHeight))
  const tasksHeight = clampNumber(Math.round(height * 0.22), 140, 190)
  const timelineHeight = clampNumber(height - tasksHeight - 260, 110, 300)
  return {
    tracks: { reference: 'score', direction: 'left', initialWidth: 286 },
    score: { reference: 'tracks', direction: 'right', initialWidth: 820 },
    inspector: { reference: 'score', direction: 'right', initialWidth: 304 },
    timeline: {
      reference: 'score',
      direction: 'below',
      initialHeight: timelineHeight + tasksHeight,
    },
    tasks: { reference: 'timeline', direction: 'below', initialHeight: tasksHeight },
  }
}

function currentDockHeight(): number {
  const viewport = typeof window === 'undefined' ? 1080 : window.innerHeight
  return viewport - DOCK_CHROME
}

export function panelPlacements(): Record<PanelKey, PanelPlacement> {
  return computePanelPlacements(currentDockHeight())
}

/**
 * 默认 DAW 预设：轨道左 / 谱面居中 / 检查器右 / 时间线 + 任务底。
 * 仅在首次启动或用户主动重置时调用。
 */
export function applyDefaultPreset(api: DockviewApi, titles: PanelTitles): void {
  api.clear()
  const placements = panelPlacements()

  for (const key of PANEL_KEYS) {
    api.addPanel({
      id: PANEL_IDS[key],
      component: key,
      title: titles[key],
      ...resolvePlacement(api, key, placements),
    })
  }
}

/** 依据停靠尺寸计算停靠参数；参考面板不存在时只带尺寸。 */
export function resolvePlacement(
  api: Pick<DockviewApi, 'getPanel'>,
  key: PanelKey,
  placements: Record<PanelKey, PanelPlacement> = panelPlacements(),
) {
  const placement = placements[key]
  const reference = [placement.reference, ...PANEL_KEYS].find(
    (item) => item !== key && api.getPanel(PANEL_IDS[item]),
  )
  return {
    ...(placement.initialWidth === undefined ? {} : { initialWidth: placement.initialWidth }),
    ...(placement.initialHeight === undefined ? {} : { initialHeight: placement.initialHeight }),
    ...(reference
      ? { position: { referencePanel: PANEL_IDS[reference], direction: placement.direction } }
      : {}),
  }
}

/**
 * 重开面板时是否重建默认预设。
 * 只在「布局已残缺（打开 ≤2 个）且没有录音会话」时重建，其余情况增量停靠，
 * 以免抹掉用户手工拖拽的面板比例、或中断进行中的时间线录音。
 */
export function shouldRebuildLayout(input: {
  missingCount: number
  openCount: number
  recording: boolean
}): boolean {
  return input.missingCount >= 2 && input.openCount <= 2 && !input.recording
}
