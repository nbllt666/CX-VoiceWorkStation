import { beforeEach, describe, expect, it } from 'vitest'
import type { SerializedDockview } from 'dockview'
import {
  LAYOUT_SCHEMA_VERSION,
  LAYOUT_STORAGE_KEY,
  clearLayout,
  loadLayout,
  saveLayout,
} from '@/app/layout/layoutStorage'
import { comboFromKeyboardEvent, matchesCombo, resolveBindings } from '@/app/shortcuts/registry'

const LAYOUT = {
  grid: {
    root: { type: 'branch', data: [] },
    width: 1280,
    height: 800,
    orientation: 'horizontal',
  },
  panels: {},
} as unknown as SerializedDockview

beforeEach(() => {
  clearLayout()
})

describe('布局持久化（带 schema 版本）', () => {
  it('保存后可读回', () => {
    saveLayout(LAYOUT)
    const loaded = loadLayout()
    expect(loaded).not.toBeNull()
    expect(loaded?.grid.width).toBe(1280)
    expect(JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) ?? '{}').schemaVersion).toBe(
      LAYOUT_SCHEMA_VERSION,
    )
  })

  it('schema 版本不匹配时丢弃旧布局', () => {
    localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 99, savedAt: 'x', layout: LAYOUT }),
    )
    expect(loadLayout()).toBeNull()
  })

  it('损坏 JSON 回退为默认预设（null）', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, '{not-json')
    expect(loadLayout()).toBeNull()
  })
})

describe('快捷键注册表', () => {
  it('自定义键位覆盖默认组合', () => {
    const bindings = resolveBindings({ palette: 'Alt+K' })
    expect(bindings.palette).toBe('Alt+K')
    expect(bindings['tab.compose']).toBe('Ctrl+1')
  })

  it('组合键捕获与匹配', () => {
    const event = { key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }
    expect(comboFromKeyboardEvent(event as KeyboardEvent)).toBe('Ctrl+K')
    expect(matchesCombo(event as KeyboardEvent, 'Ctrl+K')).toBe(true)
    expect(matchesCombo({ ...event, shiftKey: true } as KeyboardEvent, 'Ctrl+K')).toBe(false)
    expect(comboFromKeyboardEvent({ key: 'Control', ctrlKey: true } as KeyboardEvent)).toBeNull()
  })
})
