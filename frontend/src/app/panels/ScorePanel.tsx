import { useEffect, useState } from 'react'
import { FileMusic, FolderOpen, Plus, Redo2, Sparkles, Undo2 } from 'lucide-react'
import { Button, Empty, Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useTaskStore } from '@/stores/taskStore'
import { useToastStore } from '@/stores/toastStore'
import { useCreateDraft } from '@/hooks/useCreateDraft'
import { useSvcModelsQuery, useSettingsStatusQuery } from '@/api/queries'
import { exportsApi } from '@/api/exports'
import { isApiError } from '@/api/http'
import type { ExportFormat } from '@/api/types'
import { DraftLibraryPanel } from '@/features/compose/DraftLibrary'
import { ExportMenu } from '@/features/compose/ExportMenu'
import { StaffScore } from '@/features/compose/StaffScore'
import { TransportBar } from '@/features/compose/TransportBar'
import { useComposerCommands } from '@/features/compose/useComposerCommands'
import { useTransport } from '@/features/compose/music/playback'
import {
  buildAddMelodyNoteCommands,
  buildAddEventCommand,
  buildMelodyDragCommand,
  buildMoveNoteCommand,
  buildSetLyricCommand,
} from '@/features/compose/music/commands'
import { insertIndexForBeat, melodyStarts } from '@/features/compose/music/scoreLayout'
import { SynthesizeDialog } from '@/features/library/SynthesizeDialog'
import type { SynthesizeParams } from '@/features/library/SynthesizeDialog'

export function ScorePanel() {
  const { t } = useI18n()
  const score = useComposerStore((state) => state.score)
  const version = useComposerStore((state) => state.version)
  const draftId = useComposerStore((state) => state.draftId)
  const loading = useComposerStore((state) => state.loading)
  const selection = useComposerStore((state) => state.selection)
  const selectNote = useComposerStore((state) => state.selectNote)
  const selectChord = useComposerStore((state) => state.selectChord)
  const createDraft = useCreateDraft()
  const commands = useComposerCommands()
  const transport = useTransport(score)
  const notify = useToastStore((state) => state.notify)
  const modelsQuery = useSvcModelsQuery()
  const settingsQuery = useSettingsStatusQuery()

  const [libraryOpen, setLibraryOpen] = useState(false)
  const [synthesisOpen, setSynthesisOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null)

  useEffect(() => {
    if (!draftId) {
      setLibraryOpen(false)
      setSynthesisOpen(false)
    }
  }, [draftId])

  const handleAddNote = (input: { trackId: string; beat: number; pitch: string; beats: number }) => {
    if (!score) return
    if (input.trackId === 'melody') {
      const starts = melodyStarts(score.melody)
      const insertIndex = insertIndexForBeat(starts, input.beat)
      void commands.run(
        buildAddMelodyNoteCommands(score.melody, insertIndex, input.pitch, input.beats),
      )
      const appendedIndex = insertIndex >= score.melody.length ? score.melody.length : insertIndex
      selectNote('melody', Math.max(0, appendedIndex))
      return
    }
    void commands.run([buildAddEventCommand(input.trackId, input.pitch, input.beats, input.beat)])
    selectNote(input.trackId, null)
  }

  const handleMoveNote = (input: {
    trackId: string
    noteIndex: number
    beat: number
    pitch?: string
  }) => {
    if (!score) return
    if (input.trackId === 'melody') {
      void commands.run([
        buildMelodyDragCommand(score.melody, input.noteIndex, input.beat, input.pitch),
      ])
      return
    }
    void commands.run([buildMoveNoteCommand(input.trackId, input.noteIndex, input.beat, input.pitch)])
  }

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

  const mp3Available = exportsApi.mp3Available(
    settingsQuery.data as { audio?: { mp3?: boolean } } | undefined,
  )

  return (
    <Panel
      title={t('workspace.score')}
      subtitle={score ? `${score.title} · BPM ${score.bpm} · ${t('compose.version', { version })}` : t('compose.noDraft')}
      actions={
        <>
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => setLibraryOpen((value) => !value)}
            disabled={loading}
          >
            {t('compose.drafts')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void createDraft()}
            loading={loading}
          >
            {t('compose.newDraft')}
          </Button>
        </>
      }
      contentClassName="flex flex-col gap-2 p-2"
    >
      {libraryOpen ? (
        <div className="rounded-md border border-border bg-surface-2/30 p-2">
          <DraftLibraryPanel />
        </div>
      ) : null}

      {!score ? (
        <Empty
          icon={<FileMusic className="h-8 w-8" aria-hidden="true" />}
          title={t('compose.noDraft')}
          description={t('compose.scorePlaceholderDesc')}
          action={
            <Button variant="primary" size="sm" onClick={() => void createDraft()} loading={loading}>
              {t('compose.newDraft')}
            </Button>
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2"
              iconLeft={<Undo2 className="h-3.5 w-3.5" aria-hidden="true" />}
              aria-label={t('compose.undo')}
              title={t('compose.undo')}
              disabled={commands.busy}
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
              disabled={commands.busy}
              onClick={() => void commands.dispatch('redo')}
            >
              {t('compose.redo')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              className="h-7 px-2"
              iconLeft={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              disabled={commands.busy}
              onClick={() => setSynthesisOpen(true)}
            >
              {t('compose.submit')}
            </Button>
            <span className="ml-auto flex items-center gap-1.5">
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

          <TransportBar transport={transport} bpm={score.bpm} disabled={commands.busy} />

          <StaffScore
            score={score}
            selection={selection}
            beat={transport.beat}
            onSelectNote={selectNote}
            onSelectChord={selectChord}
            onAddNote={handleAddNote}
            onMoveNote={handleMoveNote}
            onEditLyric={(noteIndex, lyric) =>
              void commands.run([buildSetLyricCommand(noteIndex, lyric)])
            }
          />
        </>
      )}

      <SynthesizeDialog
        open={synthesisOpen}
        title={score?.title}
        models={modelsQuery.data?.models ?? []}
        submitting={submitting}
        onClose={() => setSynthesisOpen(false)}
        onSubmit={(params) => void handleSubmit(params)}
      />
    </Panel>
  )
}
