/**
 * 刷新/重开后自动恢复上次编辑的草稿。
 *
 * 只在 store 初始为空时尝试一次；若用户在恢复完成前已新建/载入草稿，则放弃恢复，
 * 避免旧记忆覆盖用户刚打开的内容。记忆失效（草稿已删）时清理 key 并保持空态。
 *
 * 注意：这里**不在 effect cleanup 里取消请求**——React StrictMode 会在开发态
 * 立即执行一次 setup→cleanup→setup，取消会让唯一一次恢复被静默丢弃；
 * 幂等由 attemptedRef 保证（只发一次请求），覆盖保护由 store 现况二次确认保证。
 */
import { useEffect, useRef } from 'react'
import { draftsApi } from '@/api/drafts'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { forgetLastDraftId, readLastDraftId, rememberLastDraftId } from './lastDraft'

export function useRestoreLastDraft(): void {
  const { t } = useI18n()
  const notify = useToastStore((state) => state.notify)
  const draftId = useComposerStore((state) => state.draftId)
  const attemptedRef = useRef(false)

  useEffect(() => {
    if (draftId) {
      rememberLastDraftId(draftId)
      return
    }
    if (attemptedRef.current) return
    attemptedRef.current = true
    const lastId = readLastDraftId()
    if (!lastId) return

    void (async () => {
      try {
        const result = await draftsApi.get(lastId)
        // 请求期间用户已新建/载入草稿：放弃恢复，避免覆盖
        if (useComposerStore.getState().draftId) return
        if (!result.success || !result.snapshot || !result.draft_id) {
          forgetLastDraftId()
          return
        }
        useComposerStore
          .getState()
          .setDraft(result.draft_id, result.snapshot, result.version ?? 0)
        notify('info', t('compose.draftRestored'), result.snapshot.title)
      } catch {
        forgetLastDraftId()
      }
    })()
  }, [draftId, notify, t])
}
