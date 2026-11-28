/**
 * 最近一次打开草稿的本地记忆（localStorage）。
 *
 * 草稿本体在服务端；这里只存 draftId，供刷新/重开后自动载回上次编辑位置。
 * 读写全部 try/catch：隐私模式或存储被禁用时退化为「不记忆」，不影响编辑。
 */
const STORAGE_KEY = 'vws.compose.lastDraft.v1'

export function readLastDraftId(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value && value.trim() ? value.trim() : null
  } catch {
    return null
  }
}

export function rememberLastDraftId(draftId: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, draftId)
  } catch {
    // 存储不可用时静默降级
  }
}

export function forgetLastDraftId(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 存储不可用时静默降级
  }
}
