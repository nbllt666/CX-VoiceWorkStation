import type { TranslationKey } from '@/i18n/zh-CN'
import type { ShortcutOverrides } from '@/stores/uiStore'

export const SHORTCUT_DEFINITIONS = [
  { id: 'palette', defaultCombo: 'Ctrl+K', labelKey: 'command.title', group: 'global' },
  { id: 'theme.toggle', defaultCombo: 'Ctrl+Shift+L', labelKey: 'topbar.theme', group: 'global' },
  { id: 'language.toggle', defaultCombo: 'Ctrl+Shift+J', labelKey: 'topbar.language', group: 'global' },
  { id: 'layout.reset', defaultCombo: 'Ctrl+Shift+R', labelKey: 'workspace.reset', group: 'global' },
  { id: 'tab.compose', defaultCombo: 'Ctrl+1', labelKey: 'tabs.compose', group: 'navigation' },
  { id: 'tab.cover', defaultCombo: 'Ctrl+2', labelKey: 'tabs.cover', group: 'navigation' },
  { id: 'tab.duet', defaultCombo: 'Ctrl+3', labelKey: 'tabs.duet', group: 'navigation' },
  { id: 'tab.voices', defaultCombo: 'Ctrl+4', labelKey: 'tabs.voices', group: 'navigation' },
  { id: 'tab.library', defaultCombo: 'Ctrl+5', labelKey: 'tabs.library', group: 'navigation' },
  { id: 'tab.models', defaultCombo: 'Ctrl+6', labelKey: 'tabs.models', group: 'navigation' },
  { id: 'tab.protocol', defaultCombo: 'Ctrl+7', labelKey: 'tabs.protocol', group: 'navigation' },
  { id: 'tab.settings', defaultCombo: 'Ctrl+8', labelKey: 'tabs.settings', group: 'navigation' },
] as const satisfies ReadonlyArray<{
  id: string
  defaultCombo: string
  labelKey: TranslationKey
  group: 'global' | 'navigation'
}>

export type ShortcutId = (typeof SHORTCUT_DEFINITIONS)[number]['id']

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta'])

function normalizeKey(key: string): string {
  if (key === ' ') return 'Space'
  if (key.length === 1) return key.toUpperCase()
  return key
}

function parseCombo(combo: string): {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  key: string
} {
  const parts = combo.split('+').map((part) => part.trim())
  const key = parts.filter((part) => !['Ctrl', 'Alt', 'Shift', 'Meta', 'Cmd'].includes(part)).join('+')
  return {
    ctrl: parts.includes('Ctrl') || parts.includes('Cmd'),
    alt: parts.includes('Alt'),
    shift: parts.includes('Shift'),
    meta: parts.includes('Meta') || parts.includes('Cmd'),
    key: normalizeKey(key),
  }
}

export function resolveBindings(overrides: ShortcutOverrides = {}): Record<ShortcutId, string> {
  const bindings = {} as Record<ShortcutId, string>
  SHORTCUT_DEFINITIONS.forEach((definition) => {
    bindings[definition.id] = overrides[definition.id]?.trim() || definition.defaultCombo
  })
  return bindings
}

export function matchesCombo(event: KeyboardEvent, combo: string): boolean {
  const parsed = parseCombo(combo)
  if (!parsed.key) return false
  const key = normalizeKey(event.key)
  const wantsMeta = parsed.ctrl || parsed.meta
  const hasMeta = event.ctrlKey || event.metaKey
  return (
    key === parsed.key &&
    (wantsMeta ? hasMeta : !hasMeta) &&
    event.altKey === parsed.alt &&
    event.shiftKey === parsed.shift
  )
}

/** 捕获键盘事件为组合键字符串；仅按下修饰键或 Esc 时返回 null */
export function comboFromKeyboardEvent(event: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(event.key) || event.key === 'Escape') return null
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  parts.push(normalizeKey(event.key))
  return parts.join('+')
}

export function definitionFor(id: ShortcutId) {
  return SHORTCUT_DEFINITIONS.find((definition) => definition.id === id)
}
