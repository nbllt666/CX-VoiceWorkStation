/**
 * #46 输入框内带修饰键的全局导航不得切页（会丢未提交表单）。
 */
import { fireEvent, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGlobalShortcuts } from '@/app/shortcuts/useGlobalShortcuts'
import { useUiStore } from '@/stores/uiStore'

function mountShortcuts() {
  const tabCompose = vi.fn()
  const tabSettings = vi.fn()
  const palette = vi.fn()
  const resetLayout = vi.fn()
  const hook = renderHook(() =>
    useGlobalShortcuts({
      'tab.compose': tabCompose,
      'tab.settings': tabSettings,
      palette,
      'layout.reset': resetLayout,
    }),
  )
  return { hook, tabCompose, tabSettings, palette, resetLayout }
}

function appendEditable(tag: 'input' | 'textarea' | 'select'): HTMLElement {
  const element = document.createElement(tag)
  document.body.appendChild(element)
  return element
}

beforeEach(() => {
  useUiStore.setState({ shortcuts: {} })
})

describe('#46 可编辑元素内的全局快捷键', () => {
  it('输入框内 Ctrl+1 不切页；同一组合在窗口上依然生效', () => {
    const { tabCompose } = mountShortcuts()
    const input = appendEditable('input')

    fireEvent.keyDown(input, { key: '1', ctrlKey: true })
    expect(tabCompose).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: '1', ctrlKey: true })
    expect(tabCompose).toHaveBeenCalledTimes(1)
  })

  it('textarea/select/contenteditable 内布局重置也不触发', () => {
    const { resetLayout } = mountShortcuts()
    const textarea = appendEditable('textarea')
    const select = appendEditable('select')
    const editable = document.createElement('div')
    // jsdom 不实现 isContentEditable，用属性形式（React 渲染 contentEditable 时也是属性）
    editable.setAttribute('contenteditable', 'true')
    document.body.appendChild(editable)

    for (const target of [textarea, select, editable]) {
      fireEvent.keyDown(target, { key: 'R', ctrlKey: true, shiftKey: true })
    }
    expect(resetLayout).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'R', ctrlKey: true, shiftKey: true })
    expect(resetLayout).toHaveBeenCalledTimes(1)
  })

  it('无害命令（命令面板）在输入框内仍可用', () => {
    const { palette } = mountShortcuts()
    const input = appendEditable('input')

    fireEvent.keyDown(input, { key: 'k', ctrlKey: true })
    expect(palette).toHaveBeenCalledTimes(1)
  })

  it('输入框内无修饰键组合依旧不触发任何快捷键', () => {
    const { tabCompose, palette } = mountShortcuts()
    const input = appendEditable('input')

    fireEvent.keyDown(input, { key: '1' })
    expect(tabCompose).not.toHaveBeenCalled()
    expect(palette).not.toHaveBeenCalled()
  })
})
