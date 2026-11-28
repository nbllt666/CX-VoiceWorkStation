import { describe, expect, it } from 'vitest'
import type { DockviewApi } from 'dockview'
import {
  applyDefaultPreset,
  computePanelPlacements,
  PANEL_IDS,
  PANEL_KEYS,
  panelPlacements,
  resolvePlacement,
  shouldRebuildLayout,
} from '@/app/layout/preset'
import type { PanelKey } from '@/app/layout/preset'

interface AddedPanel {
  id: string
  initialWidth?: number
  initialHeight?: number
  position?: { referencePanel: string; direction: string }
}

function fakeApi(existing: PanelKey[] = []) {
  const added: AddedPanel[] = []
  const present = new Set<string>(existing.map((key) => PANEL_IDS[key]))
  const api = {
    clear: () => {
      present.clear()
      added.length = 0
    },
    getPanel: (id: string) => (present.has(id) ? { id } : undefined),
    addPanel: (options: AddedPanel) => {
      added.push(options)
      present.add(options.id)
    },
  }
  return { api: api as unknown as DockviewApi, added }
}

const TITLES = {
  tracks: '轨道',
  score: '谱面',
  inspector: '检查器',
  timeline: '音频时间线',
  tasks: '任务',
}

describe('面板停靠尺寸来源', () => {
  it('每个面板都有尺寸与参考面板，且参考面板合法', () => {
    const placements = computePanelPlacements(858)
    PANEL_KEYS.forEach((key) => {
      const placement = placements[key]
      expect(PANEL_KEYS).toContain(placement.reference)
      expect(placement.initialWidth === undefined || placement.initialHeight === undefined).toBe(true)
      expect(placement.initialWidth ?? placement.initialHeight ?? 0).toBeGreaterThan(0)
    })
  })

  it('时间线可见高度随停靠区高度增加，且已扣除任务面板占用', () => {
    const tall = computePanelPlacements(858)
    const short = computePanelPlacements(498)
    const visible = (placements: ReturnType<typeof computePanelPlacements>) =>
      (placements.timeline.initialHeight ?? 0) - (placements.tasks.initialHeight ?? 0)
    // 1080 高窗口：时间线可见 300、任务 189；720 高窗口：时间线 110、任务 140
    expect(visible(tall)).toBe(300)
    expect(visible(short)).toBe(110)
    expect(visible(tall)).toBeGreaterThan(visible(short))
  })

  it('默认预设按同一份尺寸来源落位', () => {
    const { api, added } = fakeApi()
    applyDefaultPreset(api, TITLES)
    const placements = panelPlacements()

    expect(added.map((panel) => panel.id)).toEqual(PANEL_KEYS.map((key) => PANEL_IDS[key]))
    const tracks = added.find((panel) => panel.id === PANEL_IDS.tracks)
    // 首个面板没有参考面板，只带宽度
    expect(tracks?.position).toBeUndefined()
    expect(tracks?.initialWidth).toBe(286)
    const score = added.find((panel) => panel.id === PANEL_IDS.score)
    expect(score?.position).toEqual({ referencePanel: PANEL_IDS.tracks, direction: 'right' })
    expect(score?.initialWidth).toBe(820)
    const tasks = added.find((panel) => panel.id === PANEL_IDS.tasks)
    expect(tasks?.position).toEqual({ referencePanel: PANEL_IDS.timeline, direction: 'below' })
    expect(tasks?.initialHeight).toBe(placements.tasks.initialHeight)
  })

  it('重新打开面板时沿用预设尺寸，不再按剩余空间均分', () => {
    const { api } = fakeApi(['tracks', 'score', 'inspector', 'timeline'])
    const placements = panelPlacements()

    expect(resolvePlacement(api, 'tracks')).toEqual({
      initialWidth: 286,
      position: { referencePanel: PANEL_IDS.score, direction: 'left' },
    })
    expect(resolvePlacement(api, 'timeline')).toEqual({
      initialHeight: placements.timeline.initialHeight,
      position: { referencePanel: PANEL_IDS.score, direction: 'below' },
    })
    expect(resolvePlacement(api, 'tasks')).toEqual({
      initialHeight: placements.tasks.initialHeight,
      position: { referencePanel: PANEL_IDS.timeline, direction: 'below' },
    })
  })

  it('参考面板不存在时退化为仅带尺寸', () => {
    const { api } = fakeApi()

    expect(resolvePlacement(api, 'score')).toEqual({ initialWidth: 820 })
  })

  it('仅在布局残缺且未录音时重建预设', () => {
    // 只剩 1 个面板、无录音 → 重建（否则增量停靠会把它挤成窄条）
    expect(shouldRebuildLayout({ missingCount: 4, openCount: 1, recording: false })).toBe(true)
    expect(shouldRebuildLayout({ missingCount: 2, openCount: 2, recording: false })).toBe(true)
    // 仍有多个面板 → 增量停靠，保留用户手工比例
    expect(shouldRebuildLayout({ missingCount: 2, openCount: 3, recording: false })).toBe(false)
    // 时间线正在录音 → 绝不重建（重建会卸载编辑器并取消录音）
    expect(shouldRebuildLayout({ missingCount: 4, openCount: 1, recording: true })).toBe(false)
    // 只缺一个面板 → 不重建
    expect(shouldRebuildLayout({ missingCount: 1, openCount: 4, recording: false })).toBe(false)
  })
})
