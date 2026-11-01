/**
 * 检查器（受控）：选中音符/和弦/轨道后的属性编辑。
 * 所有修改通过回调映射为命令，不在本地直接改快照。
 */
import { useState } from 'react'
import { Music2, SlidersHorizontal, Trash2 } from 'lucide-react'
import { Button, Empty, Input } from '@/components/ui'
import { useI18n } from '@/i18n'
import type { Score } from '@/api/types'
import type { Selection } from '@/stores/composerStore'
import { parsePitch } from './music/pitch'
import { instrumentLabel } from './music/inventory'
import { ValidationPanel } from './ValidationPanel'
import type { ValidationState } from './ValidationPanel'

export interface InspectorEditorProps {
  score: Score | null
  selection: Selection
  disabled?: boolean
  validation: ValidationState
  onValidate: () => void
  onUpdateNote: (trackId: string, noteIndex: number, patch: Record<string, unknown>) => void
  onSetLyric: (noteIndex: number, lyric: string) => void
  onDeleteNote: (trackId: string, noteIndex: number) => void
  onUpdateChord: (index: number, patch: Record<string, unknown>) => void
  onDeleteChord: (index: number) => void
  onAddChord: (chord: string, beats: number) => void
}

export function InspectorEditor({
  score,
  selection,
  disabled = false,
  validation,
  onValidate,
  onUpdateNote,
  onSetLyric,
  onDeleteNote,
  onUpdateChord,
  onDeleteChord,
  onAddChord,
}: InspectorEditorProps) {
  const { t } = useI18n()
  const [newChord, setNewChord] = useState('')
  const [newChordBeats, setNewChordBeats] = useState(4)

  const track =
    selection.trackId === 'melody'
      ? undefined
      : score?.accompaniment_tracks?.find((item) => item.id === selection.trackId)
  const note =
    selection.noteIndex === null
      ? undefined
      : selection.trackId === 'melody'
        ? score?.melody[selection.noteIndex]
        : track?.events?.[selection.noteIndex]
  const chord =
    selection.chordIndex === null ? undefined : score?.chords?.[selection.chordIndex]

  const hasSelection = Boolean(note || track || chord || (score && selection.trackId === 'melody'))

  return (
    <div className="flex flex-col gap-3">
      {!score || !hasSelection ? (
        <Empty
          icon={<SlidersHorizontal className="h-7 w-7" aria-hidden="true" />}
          title={t('compose.inspectorEmpty')}
          description={t('compose.trackPanelHint')}
        />
      ) : (
        <>
          <div className="flex flex-col gap-1 rounded-md border border-border bg-surface-2/50 p-2.5 text-[11px]">
            <span className="text-muted">
              {t('compose.track', {
                track: track?.name ?? t('compose.melodyTrack'),
              })}
            </span>
            {selection.noteIndex !== null ? (
              <span className="text-muted">
                {t('compose.note', { index: selection.noteIndex })}
              </span>
            ) : null}
            {track ? (
              <span className="text-muted">
                {t('compose.instrumentValue', { name: instrumentLabel(track.program) })} ·{' '}
                {track.mode === 'auto' ? t('compose.autoTrack') : t('compose.manualTrack')} ·{' '}
                {track.events?.length ?? 0} events
              </span>
            ) : null}
          </div>

          {note ? (
            <NoteEditor
              key={`${selection.trackId}:${selection.noteIndex}:${note.pitch}:${note.beats}:${'lyric' in note ? note.lyric : ''}`}
              pitch={note.pitch}
              beats={note.beats}
              lyric={'lyric' in note ? (note.lyric ?? '') : undefined}
              disabled={disabled}
              onCommit={(patch) => {
                if (selection.noteIndex === null) return
                onUpdateNote(selection.trackId, selection.noteIndex, patch)
              }}
              onCommitLyric={(lyric) => {
                if (selection.noteIndex === null) return
                if (selection.trackId === 'melody') onSetLyric(selection.noteIndex, lyric)
                else onUpdateNote(selection.trackId, selection.noteIndex, { lyric })
              }}
              onDelete={() => {
                if (selection.noteIndex === null) return
                onDeleteNote(selection.trackId, selection.noteIndex)
              }}
            />
          ) : null}

          {chord && selection.chordIndex !== null ? (
            <ChordEditor
              key={`${selection.chordIndex}:${chord.chord}:${chord.beats}`}
              chord={chord.chord}
              beats={chord.beats}
              disabled={disabled}
              onCommit={(patch) => onUpdateChord(selection.chordIndex as number, patch)}
              onDelete={() => onDeleteChord(selection.chordIndex as number)}
            />
          ) : null}

          <div className="flex flex-col gap-2 rounded-md border border-border p-2.5">
            <h3 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
              <Music2 className="h-3 w-3" aria-hidden="true" />
              {t('compose.addChord')}
            </h3>
            <div className="flex items-end gap-1.5">
              <Input
                label={t('compose.chordName')}
                value={newChord}
                placeholder="C"
                className="h-7 text-[11px]"
                onChange={(event) => setNewChord(event.target.value)}
              />
              <Input
                label={t('compose.beats')}
                type="number"
                min={0.25}
                step={0.25}
                value={newChordBeats}
                className="h-7 w-20 text-[11px]"
                onChange={(event) => setNewChordBeats(Number(event.target.value))}
              />
              <Button
                size="sm"
                variant="secondary"
                className="h-7"
                disabled={disabled || !newChord.trim() || newChordBeats <= 0}
                onClick={() => {
                  onAddChord(newChord.trim(), newChordBeats)
                  setNewChord('')
                }}
              >
                {t('compose.add')}
              </Button>
            </div>
          </div>
        </>
      )}

      <div className="mt-auto border-t border-border pt-2">
        <ValidationPanel state={validation} onValidate={onValidate} disabled={!score || disabled} />
      </div>
    </div>
  )
}

interface NoteEditorProps {
  pitch: string
  beats: number
  lyric?: string
  disabled: boolean
  onCommit: (patch: Record<string, unknown>) => void
  onCommitLyric: (lyric: string) => void
  onDelete: () => void
}

function NoteEditor({
  pitch,
  beats,
  lyric,
  disabled,
  onCommit,
  onCommitLyric,
  onDelete,
}: NoteEditorProps) {
  const { t } = useI18n()
  const [draftPitch, setDraftPitch] = useState(pitch)
  const [draftBeats, setDraftBeats] = useState(String(beats))
  const [draftLyric, setDraftLyric] = useState(lyric ?? '')

  const commitPitch = () => {
    const parsed = parsePitch(draftPitch)
    if (!parsed || draftPitch === pitch) {
      setDraftPitch(pitch)
      return
    }
    onCommit({ pitch: draftPitch.trim() })
  }

  const commitBeats = () => {
    const value = Number(draftBeats)
    if (!Number.isFinite(value) || value <= 0 || value === beats) {
      setDraftBeats(String(beats))
      return
    }
    onCommit({ beats: value })
  }

  const commitLyric = () => {
    if (draftLyric === (lyric ?? '')) return
    onCommitLyric(draftLyric)
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border p-2.5">
      <Input
        label={t('compose.pitch')}
        value={draftPitch}
        disabled={disabled}
        className="h-7 font-mono text-[11px]"
        onChange={(event) => setDraftPitch(event.target.value)}
        onBlur={commitPitch}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
      <Input
        label={t('compose.beats')}
        type="number"
        min={0.25}
        step={0.25}
        value={draftBeats}
        disabled={disabled}
        className="h-7 text-[11px]"
        onChange={(event) => setDraftBeats(event.target.value)}
        onBlur={commitBeats}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
      {lyric !== undefined ? (
        <Input
          label={t('compose.lyric')}
          value={draftLyric}
          disabled={disabled}
          maxLength={8}
          className="h-7 text-[11px]"
          hint={t('compose.lyricHint')}
          onChange={(event) => setDraftLyric(event.target.value)}
          onBlur={commitLyric}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
      ) : null}
      <Button
        size="sm"
        variant="danger"
        disabled={disabled}
        iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
        onClick={onDelete}
      >
        {t('compose.deleteNote')}
      </Button>
    </div>
  )
}

interface ChordEditorProps {
  chord: string
  beats: number
  disabled: boolean
  onCommit: (patch: Record<string, unknown>) => void
  onDelete: () => void
}

function ChordEditor({ chord, beats, disabled, onCommit, onDelete }: ChordEditorProps) {
  const { t } = useI18n()
  const [name, setName] = useState(chord)
  const [draftBeats, setDraftBeats] = useState(String(beats))

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border p-2.5">
      <Input
        label={t('compose.chord')}
        value={name}
        disabled={disabled}
        className="h-7 font-mono text-[11px]"
        onChange={(event) => setName(event.target.value)}
        onBlur={() => {
          if (name.trim() && name !== chord) onCommit({ chord: name.trim() })
        }}
      />
      <Input
        label={t('compose.beats')}
        type="number"
        min={0.25}
        step={0.25}
        value={draftBeats}
        disabled={disabled}
        className="h-7 text-[11px]"
        onChange={(event) => setDraftBeats(event.target.value)}
        onBlur={() => {
          const value = Number(draftBeats)
          if (Number.isFinite(value) && value > 0 && value !== beats) onCommit({ beats: value })
        }}
      />
      <Button
        size="sm"
        variant="danger"
        disabled={disabled}
        iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
        onClick={onDelete}
      >
        {t('compose.deleteChord')}
      </Button>
    </div>
  )
}
