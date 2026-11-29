import { useEffect, useState } from 'react'
import { FileMusic, FolderOpen, Plus } from 'lucide-react'
import { Button, Empty, Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useCreateDraft } from '@/hooks/useCreateDraft'
import { DraftLibraryPanel } from '@/features/compose/DraftLibrary'
import { StaffScore } from '@/features/compose/StaffScore'
import { useComposerCommands } from '@/features/compose/useComposerCommands'
import { useSharedTransport, useSharedTransportBeat } from '@/features/compose/music/TransportProvider'
import {
  buildAddMelodyNoteCommands,
  isPlaceholderMelody,
  buildAddEventCommand,
  buildDeleteNoteCommand,
  buildMelodyDragCommand,
  buildMoveNoteCommand,
  buildSetLyricCommand,
  buildUpdateNoteCommand,
} from '@/features/compose/music/commands'
import { insertIndexForBeat, melodyStarts } from '@/features/compose/music/scoreLayout'

/**
 * 谱面面板：草稿库 + 总谱编辑。
 * 走带/撤销/提交/导出已上移到 ComposeToolbar（全站唯一 transport 实例）。
 */
export function ScorePanel() {
  const { t } = useI18n()
  const score = useComposerStore((state) => state.score)
  const version = useComposerStore((state) => state.version)
  const draftId = useComposerStore((state) => state.draftId)
  const loading = useComposerStore((state) => state.loading)
  const selection = useComposerStore((state) => state.selection)
  const selectNote = useComposerStore((state) => state.selectNote)
  const selectChord = useComposerStore((state) => state.selectChord)
  const clearSelection = useComposerStore((state) => state.clearSelection)
  const createDraft = useCreateDraft()
  const commands = useComposerCommands()
  const transport = useSharedTransport()
  // 谱面跟随高亮需要实时拍位：显式订阅（这是本面板唯一的高频依赖）
  const beat = useSharedTransportBeat()

  const [libraryOpen, setLibraryOpen] = useState(false)

  useEffect(() => {
    if (!draftId) setLibraryOpen(false)
  }, [draftId])

  const handleAddNote = (input: { trackId: string; beat: number; pitch: string; beats: number }) => {
    if (!score || transport.playing) return
    if (input.trackId === 'melody') {
      const starts = melodyStarts(score.melody)
      const insertIndex = insertIndexForBeat(starts, input.beat)
      void commands.run(
        buildAddMelodyNoteCommands(score.melody, insertIndex, input.pitch, input.beats),
      )
      const appendIndex = insertIndex >= score.melody.length ? score.melody.length : insertIndex
      // 占位旋律会被首个 add_note 替换，新音符落在 0；否则按追加/插入位置选中
      const targetIndex = isPlaceholderMelody(score.melody) ? 0 : Math.max(0, appendIndex)
      selectNote('melody', targetIndex)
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
    if (!score || transport.playing) return
    if (input.trackId === 'melody') {
      void commands.run([
        buildMelodyDragCommand(score.melody, input.noteIndex, input.beat, input.pitch),
      ])
      return
    }
    void commands.run([buildMoveNoteCommand(input.trackId, input.noteIndex, input.beat, input.pitch)])
  }

  const handleSetDuration = (input: { trackId: string; noteIndex: number; beats: number }) => {
    if (transport.playing) return
    void commands.run([
      buildUpdateNoteCommand(input.trackId, input.noteIndex, { beats: input.beats }),
    ])
  }

  /** 键盘删除路径（谱面 Delete/Backspace）：与鼠标/工具栏同一命令与同一守卫 */
  const handleDeleteNote = (trackId: string, noteIndex: number) => {
    if (transport.playing) return
    void commands.run([buildDeleteNoteCommand(trackId, noteIndex)])
    clearSelection()
  }

  return (
    <Panel
      title={t('workspace.score')}
      subtitle={
        score
          ? `${score.title} · BPM ${score.bpm} · ${t('compose.version', { version })}`
          : t('compose.noDraft')
      }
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
          {transport.playing ? (
            <p
              className="rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-[10px] text-warning"
              role="status"
              data-testid="score-edit-locked"
            >
              {t('compose.playingLocked')}
            </p>
          ) : null}

          <StaffScore
            score={score}
            selection={selection}
            beat={beat}
            follow={transport.follow}
            disabled={transport.playing}
            onSeek={transport.seek}
            onSelectNote={selectNote}
            onSelectChord={selectChord}
            onAddNote={handleAddNote}
            onMoveNote={handleMoveNote}
            onSetDuration={handleSetDuration}
            onDeleteNote={handleDeleteNote}
            onClearSelection={clearSelection}
            onEditLyric={(noteIndex, lyric) =>
              void commands.run([buildSetLyricCommand(noteIndex, lyric)])
            }
          />
        </>
      )}
    </Panel>
  )
}
