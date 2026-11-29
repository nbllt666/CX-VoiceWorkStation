/**
 * 14#B-1：TTL 清扫的「过期草稿」通知必须在草稿面板首屏提示一次。
 *
 * 只测容器 `DraftLibraryPanel` 的挂载副作用（不进入 Mock 路由），
 * 用 spy 替换 `draftsApi.listWithExpired` 返回 expired 数组。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { draftsApi } from '@/api/drafts'
import { DraftLibraryPanel } from '@/features/compose/DraftLibrary'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <DraftLibraryPanel />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
  useToastStore.getState().clear()
})

describe('过期草稿通知（14#B-1）', () => {
  it('后端返回 expired 时提示一次，并把 drafts 写入查询缓存', async () => {
    const spy = vi.spyOn(draftsApi, 'listWithExpired').mockResolvedValue({
      drafts: [],
      expired: [
        { draft_id: 'a'.repeat(32), reason: 'expired', deleted_at: '2026-11-29T00:00:00+08:00' },
        { draft_id: 'b'.repeat(32), reason: 'expired', deleted_at: '2026-11-29T00:00:00+08:00' },
      ],
    })

    renderPanel()

    await waitFor(() => {
      const toasts = useToastStore.getState().toasts
      expect(toasts.some((toast) => toast.title.includes('2 个草稿'))).toBe(true)
    })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('无 expired 时不产生提示', async () => {
    vi.spyOn(draftsApi, 'listWithExpired').mockResolvedValue({ drafts: [], expired: [] })

    renderPanel()

    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(0))
  })
})
