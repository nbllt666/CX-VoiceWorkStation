import { useEffect, useMemo, useRef } from 'react'
import { useUiStore } from '@/stores/uiStore'
import { matchesCombo, resolveBindings } from './registry'
import type { ShortcutId } from './registry'

export type ShortcutActions = Partial<Record<ShortcutId, () => void>>

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable ||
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
      if (editable && !hasModifier) return

      const match = (Object.entries(bindings) as Array<[ShortcutId, string]>).find(([, combo]) =>
        matchesCombo(event, combo),
      )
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
