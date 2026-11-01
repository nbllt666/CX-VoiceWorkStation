import type { DockviewApi } from 'dockview'

export const PANEL_IDS = {
  tracks: 'vws-tracks',
  score: 'vws-score',
  inspector: 'vws-inspector',
  timeline: 'vws-timeline',
  tasks: 'vws-tasks',
} as const

export interface PanelTitles {
  tracks: string
  score: string
  inspector: string
  timeline: string
  tasks: string
}

/**
 * 默认 DAW 预设：轨道左 / 谱面居中 / 检查器右 / 任务底。
 * 仅在首次启动或用户主动重置时调用。
 */
export function applyDefaultPreset(api: DockviewApi, titles: PanelTitles): void {
  api.clear()

  api.addPanel({
    id: PANEL_IDS.tracks,
    component: 'tracks',
    title: titles.tracks,
    initialWidth: 286,
  })

  api.addPanel({
    id: PANEL_IDS.score,
    component: 'score',
    title: titles.score,
    initialWidth: 820,
    position: { referencePanel: PANEL_IDS.tracks, direction: 'right' },
  })

  api.addPanel({
    id: PANEL_IDS.inspector,
    component: 'inspector',
    title: titles.inspector,
    initialWidth: 304,
    position: { referencePanel: PANEL_IDS.score, direction: 'right' },
  })

  api.addPanel({
    id: PANEL_IDS.timeline,
    component: 'timeline',
    title: titles.timeline,
    initialHeight: 240,
    position: { referencePanel: PANEL_IDS.score, direction: 'below' },
  })

  api.addPanel({
    id: PANEL_IDS.tasks,
    component: 'tasks',
    title: titles.tasks,
    initialHeight: 190,
    position: { referencePanel: PANEL_IDS.timeline, direction: 'below' },
  })
}
