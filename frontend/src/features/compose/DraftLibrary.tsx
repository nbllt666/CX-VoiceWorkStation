/**
 * 草稿库：列表 / 新建 / 载入 / 删除 / MusicXML 导入。
 *
 * 展示组件（DraftLibrary）纯受控，容器（DraftLibraryPanel）负责 API 与落库到
 * composerStore；两者分离便于单测与后续在其它页面复用。
 */
import { useEffect, useRef, useState } from 'react'
import { FileUp, FolderOpen, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Empty } from '@/components/ui'
import { draftsApi } from '@/api/drafts'
import { isApiError } from '@/api/http'
import { musicApi } from '@/api/music'
import { queryKeys, useDraftsQuery } from '@/api/queries'
import type { CommandResult, DraftSummary, Score } from '@/api/types'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useCreateDraft } from '@/hooks/useCreateDraft'
import { cn } from '@/lib/cn'

export interface DraftLibraryProps {
  drafts: DraftSummary[]
  currentDraftId: string | null
  loading?: boolean
  busy?: boolean
  onRefresh: () => void
  onCreate: () => void
  onLoad: (draftId: string) => void
  onDelete: (draftId: string) => void
  onImport: (file: File) => void
}

export function DraftLibrary({
  drafts,
  currentDraftId,
  loading = false,
  busy = false,
  onRefresh,
  onCreate,
  onLoad,
  onDelete,
  onImport,
}: DraftLibraryProps) {
  const { t, language } = useI18n()
  const fileRef = useRef<HTMLInputElement>(null)
  /** 待确认删除的草稿 id：删除是不可恢复操作，必须先二次确认 */
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)

  const formatTime = (value: string) => {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(language)
  }

  return (
    <section className="flex flex-col gap-2" aria-label={t('compose.drafts')}>
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
          {t('compose.drafts')}
        </h3>
        <span className="text-[10px] text-muted/70">{t('compose.draftsCount', { count: drafts.length })}</span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2"
            aria-label={t('common.refresh')}
            loading={loading}
            onClick={onRefresh}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-7 px-2 text-[10px]"
            iconLeft={<Plus className="h-3 w-3" aria-hidden="true" />}
            disabled={busy}
            onClick={onCreate}
          >
            {t('compose.newDraft')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-7 px-2 text-[10px]"
            iconLeft={<FileUp className="h-3 w-3" aria-hidden="true" />}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {t('compose.importMusicXml')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".xml,.musicxml,application/vnd.recordare.musicxml+xml"
            className="hidden"
            aria-label={t('compose.importMusicXml')}
            data-testid="musicxml-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) onImport(file)
              event.target.value = ''
            }}
          />
        </div>
      </div>

      {drafts.length === 0 ? (
        <Empty title={t('compose.draftEmpty')} description={t('compose.draftEmptyDesc')} />
      ) : (
        <ul className="flex max-h-56 flex-col gap-1 overflow-auto pr-1" role="list">
          {drafts.map((draft) => (
            <li
              key={draft.draft_id}
              className={cn(
                'flex items-center justify-between gap-2 rounded border px-2 py-1.5',
                draft.draft_id === currentDraftId
                  ? 'border-accent/60 bg-accent/10'
                  : 'border-border bg-surface-2/40',
              )}
            >
              <div className="min-w-0">
                <p className="truncate text-[11px] font-medium text-fg">
                  {draft.title}
                  {draft.draft_id === currentDraftId ? (
                    <span className="ml-1 rounded bg-accent/15 px-1 text-[9px] text-accent">
                      {t('compose.current')}
                    </span>
                  ) : null}
                </p>
                <p className="truncate font-mono text-[9px] text-muted">
                  {draft.draft_id} · v{draft.version} · {formatTime(draft.updated_at)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {pendingDeleteId === draft.draft_id ? (
                  <>
                    <span className="text-[10px] text-danger" data-testid="draft-delete-confirm-text">
                      {t('compose.deleteDraft')}「{draft.title}」？
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-[10px]"
                      onClick={() => setPendingDeleteId(null)}
                    >
                      {t('common.cancel')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-6 px-1.5 text-[10px] text-danger"
                      data-testid="draft-delete-confirm"
                      onClick={() => {
                        setPendingDeleteId(null)
                        onDelete(draft.draft_id)
                      }}
                    >
                      {t('common.confirm')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-[10px]"
                      disabled={busy}
                      iconLeft={<FolderOpen className="h-3 w-3" aria-hidden="true" />}
                      onClick={() => onLoad(draft.draft_id)}
                    >
                      {t('compose.loadDraft')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-[10px] text-danger"
                      disabled={busy}
                      aria-label={t('compose.deleteDraft')}
                      data-testid={`draft-delete-${draft.draft_id}`}
                      onClick={() => setPendingDeleteId(draft.draft_id)}
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** 容器：API 编排 + composerStore 同步 */
export function DraftLibraryPanel() {
  const { t } = useI18n()
  const draftsQuery = useDraftsQuery()
  const createDraft = useCreateDraft()
  const setDraft = useComposerStore((state) => state.setDraft)
  const clearDraft = useComposerStore((state) => state.clear)
  const draftId = useComposerStore((state) => state.draftId)
  const loading = useComposerStore((state) => state.loading)
  const notify = useToastStore((state) => state.notify)
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)

  const applyResult = (result: CommandResult): boolean => {
    if (!result.success || !result.snapshot || !result.draft_id) {
      notify('error', t('compose.commandFailed'), result.error?.message)
      return false
    }
    setDraft(result.draft_id, result.snapshot as Score, result.version ?? 0)
    void queryClient.invalidateQueries({ queryKey: queryKeys.drafts() })
    return true
  }

  // 14#B-1：首屏带回「过期清扫」通知并提示（后端取走即清，只会提示一次）。
  // GN-004 F1：StrictMode 会 mount→cleanup→mount，第一次响应可能落在 cancelled 分支；
  // 用 ref 累积通知，避免「取走即清」的语义在 dev 下静默丢失。
  const expiredRef = useRef<{ draft_id: string }[]>([])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { drafts, expired } = await draftsApi.listWithExpired()
        if (expired.length > 0) expiredRef.current.push(...expired)
        if (cancelled) return
        queryClient.setQueryData(queryKeys.drafts(), drafts)
        const pending = expiredRef.current.splice(0)
        if (pending.length > 0) {
          notify('warning', t('compose.expiredDrafts', { count: pending.length }))
        }
      } catch {
        // 通知是旁路增强，失败不影响草稿列表的常规查询
      }
    })()
    return () => {
      cancelled = true
    }
  }, [notify, queryClient, t])

  const handleLoad = async (id: string) => {
    setBusy(true)
    try {
      const result = await draftsApi.get(id)
      if (applyResult(result)) notify('success', t('compose.draftLoaded'), result.snapshot?.title)
    } catch (error) {
      notify('error', t('compose.loadFailed'), errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (id: string) => {
    setBusy(true)
    try {
      await draftsApi.remove(id)
      if (draftId === id) clearDraft()
      void queryClient.invalidateQueries({ queryKey: queryKeys.drafts() })
      notify('success', t('compose.draftDeleted'))
    } catch (error) {
      notify('error', t('compose.draftDeleteFailed'), errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const handleImport = async (file: File) => {
    setBusy(true)
    try {
      const score = await musicApi.importMusicXml(file)
      const result = await draftsApi.create(score)
      if (applyResult(result)) notify('success', t('compose.importDone'), score.title)
    } catch (error) {
      notify('error', t('compose.importFailed'), errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DraftLibrary
      drafts={draftsQuery.data ?? []}
      currentDraftId={draftId}
      loading={draftsQuery.isFetching || loading}
      busy={busy}
      onRefresh={() => void draftsQuery.refetch()}
      onCreate={() => void createDraft()}
      onLoad={(id) => void handleLoad(id)}
      onDelete={(id) => void handleDelete(id)}
      onImport={(file) => void handleImport(file)}
    />
  )
}

function errorMessage(error: unknown): string {
  if (isApiError(error)) return error.message
  return error instanceof Error ? error.message : String(error)
}
