/**
 * 作曲工具栏：工程/草稿标识 + 共享走带 + 撤销/重做 + 提交合成 + 导出。
 *
 * 在 dockview（Workspace 顶部）与 ComposePage 紧凑布局顶部常驻；
 * 整个作曲工作区只有这里和 ScorePanel 消费 TransportProvider 的同一实例。
 */
import { useEffect, useRef, useState } from 'react'
import { Music2, Redo2, Sparkles, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui'
import { isApiError } from '@/api/http'
import { draftsApi } from '@/api/drafts'
import { exportsApi } from '@/api/exports'
import { useSvcModelsQuery, useSettingsStatusQuery } from '@/api/queries'
import type { ExportFormat } from '@/api/types'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useTaskStore } from '@/stores/taskStore'
import { useToastStore } from '@/stores/toastStore'
import { SynthesizeDialog } from '@/features/library/SynthesizeDialog'
import type { SynthesizeParams } from '@/features/library/SynthesizeDialog'
import { ConflictDialog } from './ConflictDialog'
import { ExportMenu } from './ExportMenu'
import { TransportBar } from './TransportBar'
import { useSharedTransport } from './music/TransportProvider'
import { useComposerCommands } from './useComposerCommands'
import { buildDeleteNoteCommand } from './music/commands'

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

export function ComposeToolbar() {
  const { t } = useI18n()
  const score = useComposerStore((state) => state.score)
  const version = useComposerStore((state) => state.version)
  const draftId = useComposerStore((state) => state.draftId)
  const conflict = useComposerStore((state) => state.conflict)
  const setConflict = useComposerStore((state) => state.setConflict)
  const setDraft = useComposerStore((state) => state.setDraft)
  const clearSelection = useComposerStore((state) => state.clearSelection)
  const commands = useComposerCommands()
  const transport = useSharedTransport()
  const notify = useToastStore((state) => state.notify)
  const modelsQuery = useSvcModelsQuery()
  const settingsQuery = useSettingsStatusQuery()

  const [synthesisOpen, setSynthesisOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null)
  const [refreshingConflict, setRefreshingConflict] = useState(false)

  useEffect(() => {
    if (!draftId) setSynthesisOpen(false)
  }, [draftId])

  // 快捷键：Space / Esc / Delete / Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y
  const ctxRef = useRef({ transport, commands, clearSelection })
  ctxRef.current = { transport, commands, clearSelection }

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return
      const { transport: player, commands: api, clearSelection: clear } = ctxRef.current
      const editable = isEditableTarget(event.target)
      const composer = useComposerStore.getState()

      if (event.key === 'Escape') {
        if (!editable) clear()
        return
      }
      if (editable) return

      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault()
        if (player.playing) player.pause()
        else player.play()
        return
      }
      if (mod && key === 'z' && !event.shiftKey) {
        if (player.playing) return
        event.preventDefault()
        void api.dispatch('undo')
        return
      }
      if ((mod && key === 'z' && event.shiftKey) || (mod && key === 'y')) {
        if (player.playing) return
        event.preventDefault()
        void api.dispatch('redo')
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (player.playing) return
        const selection = composer.selection
        if (selection.noteIndex === null) return
        event.preventDefault()
        void api
          .run([buildDeleteNoteCommand(selection.trackId, selection.noteIndex)])
          .then((result) => {
            if (result?.success) useComposerStore.getState().selectNote(selection.trackId, null)
          })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const handleSubmit = async (params: SynthesizeParams) => {
    setSubmitting(true)
    try {
      const result = await commands.dispatch(
        'submit_draft',
        params as unknown as Record<string, unknown>,
      )
      if (!result?.success) return
      const songId = result.result?.song_id ?? result.result?.task_id
      if (songId) {
        useTaskStore.getState().upsertTask({
          song_id: songId,
          title: score?.title ?? t('topbar.untitled'),
          status: 'pending',
          stage: 'pending',
          progress: 0,
          created_at: new Date().toISOString(),
        })
        useTaskStore.getState().watchTask(songId)
      }
      notify('success', t('compose.submitAccepted'), result.result?.song_id)
      setSynthesisOpen(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleExport = async (format: ExportFormat) => {
    if (!draftId) return
    setBusyFormat(format)
    try {
      const result = await exportsApi.draft(draftId, format)
      const url = result.download_url ?? result.audio_url
      if (url && typeof window !== 'undefined') window.open(url, '_blank', 'noopener')
      notify('success', t('compose.exportDone'), format.toUpperCase())
    } catch (error) {
      notify('error', t('compose.exportFailed'), isApiError(error) ? error.message : String(error))
    } finally {
      setBusyFormat(null)
    }
  }

  const handleRefreshConflict = async () => {
    if (!draftId) {
      setConflict(false)
      return
    }
    setRefreshingConflict(true)
    try {
      const result = await draftsApi.get(draftId)
      if (!result.success || !result.snapshot) {
        throw new Error(result.error?.message ?? '服务端未返回草稿快照')
      }
      setDraft(draftId, result.snapshot, result.version ?? version)
      setConflict(false)
      notify('success', t('compose.draftLoaded'), result.snapshot.title)
    } catch (error) {
      notify(
        'error',
        t('compose.conflictRefreshFailed'),
        isApiError(error) ? error.message : String(error),
      )
    } finally {
      setRefreshingConflict(false)
    }
  }

  const mp3Available = exportsApi.mp3Available(
    settingsQuery.data as { audio?: { mp3?: boolean } } | undefined,
  )
  const editable = Boolean(score && draftId)

  return (
    <div
      className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-surface px-2 py-1.5"
      role="toolbar"
      aria-label={t('compose.toolbar')}
      data-testid="compose-toolbar"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded bg-accent/15 text-accent">
            <Music2 className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span className="text-[10px] uppercase tracking-wide text-muted">
            {t('compose.projectLabel')}
          </span>
          <span
            className="max-w-[220px] truncate text-xs font-semibold text-fg"
            data-testid="compose-project-name"
          >
            {score?.title ?? t('topbar.untitled')}
          </span>
          {draftId ? (
            <span
              className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[10px] text-muted"
              data-testid="compose-draft-badge"
            >
              {t('compose.draftBadge', { id: draftId.slice(0, 8) })}
            </span>
          ) : null}
          <span className="text-[10px] text-muted" data-testid="compose-version">
            {t('compose.version', { version })}
          </span>
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2"
            iconLeft={<Undo2 className="h-3.5 w-3.5" aria-hidden="true" />}
            aria-label={t('compose.undo')}
            title={t('compose.undo')}
            disabled={!editable || commands.busy || transport.playing}
            onClick={() => void commands.dispatch('undo')}
          >
            {t('compose.undo')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2"
            iconLeft={<Redo2 className="h-3.5 w-3.5" aria-hidden="true" />}
            aria-label={t('compose.redo')}
            title={t('compose.redo')}
            disabled={!editable || commands.busy || transport.playing}
            onClick={() => void commands.dispatch('redo')}
          >
            {t('compose.redo')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            className="h-7 px-2"
            iconLeft={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            disabled={!editable || commands.busy}
            onClick={() => setSynthesisOpen(true)}
          >
            {t('compose.submit')}
          </Button>
          <span className="flex items-center gap-1.5">
            <span className="text-[10px] text-muted">{t('compose.export')}</span>
            <ExportMenu
              mp3Available={mp3Available}
              busyFormat={busyFormat}
              disabled={!draftId}
              compact
              onExport={(format) => void handleExport(format)}
            />
          </span>
        </div>
      </div>

      <TransportBar transport={transport} disabled={commands.busy} />

      <p className="truncate text-[10px] text-muted/70" title={t('compose.toolbarHint')}>
        {t('compose.toolbarHint')}
      </p>

      <ConflictDialog
        open={conflict}
        refreshing={refreshingConflict}
        onRefresh={() => void handleRefreshConflict()}
        onDiscard={() => setConflict(false)}
      />

      <SynthesizeDialog
        open={synthesisOpen}
        title={score?.title}
        models={modelsQuery.data?.models ?? []}
        submitting={submitting}
        onClose={() => setSynthesisOpen(false)}
        onSubmit={(params) => void handleSubmit(params)}
      />
    </div>
  )
}
