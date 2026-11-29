import { useEffect, useMemo, useRef } from 'react'
import { useUiStore } from '@/stores/uiStore'
import { matchesCombo, resolveBindings } from './registry'
import type { ShortcutId } from './registry'

export type ShortcutActions = Partial<Record<ShortcutId, () => void>>

/**
 * 焦点在可编辑元素内时**完全屏蔽**的快捷键：全局导航与布局重置。
 *
 * 这类动作会切换/卸载页面，导致表单（页面内的 `useState`）直接丢失，
 * 因此即使带 Ctrl/Cmd 修饰键也不触发；`palette` 等无害命令仍放行。
 */
function isNavigationShortcut(id: ShortcutId): boolean {
  return id.startsWith('tab.') || id === 'layout.reset'
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  // 部分环境（jsdom / 老浏览器）不实现 isContentEditable，需要同时看 contenteditable 属性
  const contentEditable = target.getAttribute('contenteditable')
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable === true ||
    contentEditable === '' ||
    contentEditable === 'true' ||
    target.getAttribute('role') === 'textbox'
  )
}

export function useGlobalShortcuts(actions: ShortcutActions, enabled = true): void {
  const overrides = useUiStore((state) => state.shortcuts)
  const actionsRef = useRef(actions)
  actionsRef.current = actions

  const bindings = useMemo(() => resolveBindings(overrides), [overrides])

  useEffect(() => {
    if (!enabled) return
    const handler = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return
      const editable = isEditableTarget(event.target)
      const hasModifier = event.ctrlKey || event.metaKey || event.altKey
      // 无修饰键组合在输入框内一律不触发（避免吞掉正常输入/导航键）
      if (editable && !hasModifier) return

      const match = (Object.entries(bindings) as Array<[ShortcutId, string]>).find(([id, combo]) => {
        // 可编辑元素内带修饰键的全局导航同样不触发：切页会丢表单
        if (editable && isNavigationShortcut(id)) return false
        return matchesCombo(event, combo)
      })
      if (!match) return
      const action = actionsRef.current[match[0]]
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      action()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [bindings, enabled])
}
