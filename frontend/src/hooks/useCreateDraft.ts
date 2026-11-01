import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { draftsApi } from '@/api/drafts'
import { isApiError, queryKeys } from '@/api'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'

/** 新建空白草稿（Compose 壳的最小可用动作；完整编辑器在 T6） */
export function useCreateDraft() {
  const { t } = useI18n()
  const setDraft = useComposerStore((state) => state.setDraft)
  const setLoading = useComposerStore((state) => state.setLoading)
  const setError = useComposerStore((state) => state.setError)
  const notify = useToastStore((state) => state.notify)
  const queryClient = useQueryClient()

  return useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await draftsApi.create()
      if (!result.success || !result.draft_id || !result.snapshot) {
        throw new Error(result.error?.message ?? '服务端未返回草稿快照')
      }
      setDraft(result.draft_id, result.snapshot, result.version ?? 1)
      notify('success', t('toast.draftCreated'), result.snapshot.title)
      void queryClient.invalidateQueries({ queryKey: queryKeys.drafts() })
    } catch (error) {
      const message = isApiError(error) ? error.message : (error as Error).message
      setError(message)
      notify('error', t('compose.createFailed'), message)
    } finally {
      setLoading(false)
    }
  }, [notify, queryClient, setDraft, setError, setLoading, t])
}
