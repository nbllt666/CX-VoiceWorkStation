/**
 * 轨道面板（受控）：增删轨、GM 128 分组音色、打击乐鼓键、auto/manual、
 * 节奏型、音量/声像 300ms 防抖、编排、独奏/静音。
 *
 * 独奏/静音仅影响本地预览与面板状态，不写入歌谱契约（score v2 无该字段）。
 */
import { useEffect, useRef, useState } from 'react'
import { Pencil, Plus, Trash2, Volume2, VolumeX, Wand2 } from 'lucide-react'
import { Button, Input, Slider } from '@/components/ui'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import type { AccompanimentTrack, TrackMode } from '@/api/types'
import {
  DRUM_KEYS,
  INSTRUMENT_GROUPS,
  STYLES,
  instrumentLabel,
  stylesForProgram,
  trackInstrumentLabel,
} from './music/inventory'

export interface TrackAddInput {
  name: string
  program: number
  mode: TrackMode
  style?: string
}

export interface TrackEditorProps {
  tracks: AccompanimentTrack[]
  melodyName?: string
  /** 是否已有草稿：决定空态文案（无草稿时应先新建草稿） */
  hasDraft?: boolean
  selectedTrackId: string | null
  disabled?: boolean
  onSelectTrack: (trackId: string) => void
  onAddTrack: (input: TrackAddInput) => void
  onRemoveTrack: (trackId: string) => void
  onRenameTrack: (trackId: string, name: string) => void
  onSetInstrument: (trackId: string, program: number) => void
  onSetMode: (trackId: string, mode: TrackMode) => void
  onArrange: (trackId: string, style?: string) => void
  onSetMix: (trackId: string, patch: { volume?: number; pan?: number }) => void
  onAddDrumHit: (trackId: string, drumKey: string) => void
}

/** 轨道名最大长度（UI 约束；契约仅要求非空） */
const MAX_TRACK_NAME = 40

export function TrackEditor({
  tracks,
  melodyName,
  hasDraft = true,
  selectedTrackId,
  disabled = false,
  onSelectTrack,
  onAddTrack,
  onRemoveTrack,
  onRenameTrack,
  onSetInstrument,
  onSetMode,
  onArrange,
  onSetMix,
  onAddDrumHit,
}: TrackEditorProps) {
  const { t } = useI18n()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [program, setProgram] = useState(0)
  const [mode, setMode] = useState<TrackMode>('auto')
  const [style, setStyle] = useState(stylesForProgram(0)[0]?.id ?? '')
  const [soloed, setSoloed] = useState<string[]>([])
  const [muted, setMuted] = useState<string[]>([])
  const [melodyRenaming, setMelodyRenaming] = useState(false)

  useEffect(() => {
    setStyle(stylesForProgram(program)[0]?.id ?? '')
  }, [program])

  const toggle = (list: string[], setList: (next: string[]) => void, id: string) => {
    setList(list.includes(id) ? list.filter((item) => item !== id) : [...list, id])
  }

  const melodyLabel = melodyName || t('compose.melodyTrack')

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2" role="list" aria-label={t('workspace.tracks')}>
        <div
          role="listitem"
          className={cn(
            'rounded-md border px-2.5 py-2',
            selectedTrackId === 'melody'
              ? 'border-accent/60 bg-accent/10'
              : 'border-border bg-surface-2/50',
          )}
        >
        <div className="flex items-center gap-1">
          {melodyRenaming ? (
            <InlineNameInput
              initialName={melodyLabel}
              ariaLabel={t('compose.renameInput')}
              hint={t('compose.renameHint')}
              onSave={(next) => {
                setMelodyRenaming(false)
                onRenameTrack('melody', next)
              }}
              onCancel={() => setMelodyRenaming(false)}
            />
          ) : (
            <button
              type="button"
              onClick={() => onSelectTrack('melody')}
              aria-pressed={selectedTrackId === 'melody'}
              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="h-2 w-2 shrink-0 rounded-full bg-warning/80" aria-hidden="true" />
                <span className="truncate text-xs font-medium">{melodyLabel}</span>
              </span>
              <span className="shrink-0 text-[10px] text-muted">{t('compose.melodyTrackHint')}</span>
            </button>
          )}
          <button
            type="button"
            aria-label={t('compose.rename')}
            title={t('compose.rename')}
            data-testid="rename-melody"
            disabled={disabled || melodyRenaming}
            onClick={() => setMelodyRenaming(true)}
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Pencil className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

        {tracks.map((track) => (
          <div role="listitem" key={track.id}>
            <TrackRow
              track={track}
              selected={selectedTrackId === track.id}
              disabled={disabled}
              solo={soloed.includes(track.id)}
              mute={muted.includes(track.id)}
              onSelect={() => onSelectTrack(track.id)}
              onRename={(name) => onRenameTrack(track.id, name)}
              onSolo={() => toggle(soloed, setSoloed, track.id)}
              onMute={() => toggle(muted, setMuted, track.id)}
              onRemove={() => onRemoveTrack(track.id)}
              onInstrument={(value) => onSetInstrument(track.id, value)}
              onMode={(value) => onSetMode(track.id, value)}
              onArrange={(value) => onArrange(track.id, value)}
              onSetMix={(patch) => onSetMix(track.id, patch)}
              onAddDrumHit={(key) => onAddDrumHit(track.id, key)}
            />
          </div>
        ))}
      </div>

      {tracks.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-2.5 py-3 text-center text-[11px] leading-5 text-muted">
          {hasDraft ? t('compose.emptyTracks') : t('compose.emptyNoDraftTitle')}
          <br />
          {hasDraft ? t('compose.emptyTracksDesc') : t('compose.emptyNoDraftDesc')}
        </p>
      ) : null}

      <div className="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          iconLeft={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => setAdding((value) => !value)}
          disabled={disabled}
        >
          {t('compose.addTrack')}
        </Button>
      </div>

      {adding ? (
        <AddTrackForm
          name={name}
          program={program}
          mode={mode}
          style={style}
          onName={setName}
          onProgram={setProgram}
          onMode={setMode}
          onStyle={setStyle}
          onCancel={() => setAdding(false)}
          onSubmit={() => {
            onAddTrack({
              name: name.trim() || instrumentLabel(program),
              program,
              mode,
              style: mode === 'auto' ? style : undefined,
            })
            setAdding(false)
            setName('')
          }}
        />
      ) : null}

      <p className="mt-1 text-[10px] leading-4 text-muted/80">{t('compose.trackPanelHint')}</p>
    </div>
  )
}

interface InlineNameInputProps {
  initialName: string
  ariaLabel: string
  hint: string
  onSave: (name: string) => void
  onCancel: () => void
}

/**
 * 轨道名内联编辑：Enter 保存、Esc 取消、点击外部取消（不隐式保存，避免误改）。
 * 长度上限 40（UI 约束，契约仅要求非空）。
 */
function InlineNameInput({ initialName, ariaLabel, hint, onSave, onCancel }: InlineNameInputProps) {
  const [value, setValue] = useState(initialName)
  const settledRef = useRef(false)
  const commit = () => {
    settledRef.current = true
    const next = value.trim().slice(0, MAX_TRACK_NAME)
    if (!next || next === initialName) {
      onCancel()
      return
    }
    onSave(next)
  }
  return (
    <input
      autoFocus
      aria-label={ariaLabel}
      title={hint}
      placeholder={ariaLabel}
      maxLength={MAX_TRACK_NAME}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          settledRef.current = true
          onCancel()
        }
      }}
      onBlur={() => {
        if (settledRef.current) return
        onCancel()
      }}
      className="h-6 min-w-0 flex-1 rounded border border-accent/50 bg-surface px-1 text-xs text-fg outline-none focus:border-accent"
    />
  )
}

interface TrackRowProps {
  track: AccompanimentTrack
  selected: boolean
  disabled: boolean
  solo: boolean
  mute: boolean
  onSelect: () => void
  onRename: (name: string) => void
  onSolo: () => void
  onMute: () => void
  onRemove: () => void
  onInstrument: (program: number) => void
  onMode: (mode: TrackMode) => void
  onArrange: (style?: string) => void
  onSetMix: (patch: { volume?: number; pan?: number }) => void
  onAddDrumHit: (key: string) => void
}

function TrackRow({
  track,
  selected,
  disabled,
  solo,
  mute,
  onSelect,
  onRename,
  onSolo,
  onMute,
  onRemove,
  onInstrument,
  onMode,
  onArrange,
  onSetMix,
  onAddDrumHit,
}: TrackRowProps) {
  const { t } = useI18n()
  const isPercussion = track.program === -1
  const [mix, setMix] = useState({
    volume: track.volume ?? 100,
    pan: track.pan ?? 64,
  })
  const [drumKey, setDrumKey] = useState(DRUM_KEYS[0].key)
  const [renaming, setRenaming] = useState(false)
  const styles = stylesForProgram(track.program)
  const styleValue = track.style || styles[0]?.id || ''

  useEffect(() => {
    setMix({ volume: track.volume ?? 100, pan: track.pan ?? 64 })
  }, [track.id, track.volume, track.pan])

  // 300ms 防抖：滑杆连续变化只在停手后发一次 set_track_mix
  useEffect(() => {
    const nextVolume = track.volume ?? 100
    const nextPan = track.pan ?? 64
    if (mix.volume === nextVolume && mix.pan === nextPan) return
    const timer = setTimeout(() => {
      onSetMix({ volume: mix.volume, pan: mix.pan })
    }, 300)
    return () => clearTimeout(timer)
  }, [mix, onSetMix, track.pan, track.volume])

  return (
    <div
      className={cn(
        'rounded-md border transition-colors',
        selected ? 'border-accent/60 bg-accent/10' : 'border-border bg-surface-2/50',
      )}
      data-testid={`track-row-${track.id}`}
    >
      <div className="flex items-center gap-1 px-2.5 py-2">
        {renaming ? (
          <InlineNameInput
            initialName={track.name}
            ariaLabel={t('compose.renameInput')}
            hint={t('compose.renameHint')}
            onSave={(next) => {
              setRenaming(false)
              onRename(next)
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <button
            type="button"
            onClick={onSelect}
            aria-pressed={selected}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-accent/70" aria-hidden="true" />
            <span className="truncate text-xs font-medium text-fg">{track.name}</span>
            <span className="truncate text-[10px] text-muted">
              {isPercussion ? t('compose.percussion') : trackInstrumentLabel(track)}
            </span>
          </button>
        )}
        <button
          type="button"
          aria-label={t('compose.rename')}
          title={t('compose.rename')}
          data-testid={`rename-${track.id}`}
          disabled={disabled}
          onClick={() => setRenaming(true)}
          className="grid h-6 w-6 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Pencil className="h-3 w-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={t('compose.solo')}
          aria-pressed={solo}
          title={t('compose.solo')}
          onClick={onSolo}
          className={cn(
            'grid h-6 w-6 place-items-center rounded text-[10px] font-semibold',
            solo ? 'bg-warning/20 text-warning' : 'text-muted hover:bg-surface-3 hover:text-fg',
          )}
        >
          S
        </button>
        <button
          type="button"
          aria-label={t('compose.mute')}
          aria-pressed={mute}
          title={t('compose.mute')}
          onClick={onMute}
          className={cn(
            'grid h-6 w-6 place-items-center rounded',
            mute ? 'bg-danger/15 text-danger' : 'text-muted hover:bg-surface-3 hover:text-fg',
          )}
        >
          {mute ? (
            <VolumeX className="h-3 w-3" aria-hidden="true" />
          ) : (
            <Volume2 className="h-3 w-3" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          aria-label={t('compose.removeTrack')}
          title={t('compose.removeTrack')}
          onClick={onRemove}
          disabled={disabled}
          className="grid h-6 w-6 place-items-center rounded text-muted hover:bg-danger/10 hover:text-danger disabled:opacity-40"
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2 px-2.5 pb-2">
        <label className="col-span-2 flex flex-col gap-1 text-[10px] text-muted">
          {t('compose.instrument')}
          <ProgramSelect
            value={track.program}
            disabled={disabled}
            ariaLabel={t('compose.instrument')}
            onChange={onInstrument}
          />
        </label>

        <label className="flex flex-col gap-1 text-[10px] text-muted">
          {t('compose.trackMode')}
          <select
            aria-label={t('compose.trackMode')}
            value={track.mode}
            disabled={disabled}
            className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-fg"
            onChange={(event) => onMode(event.target.value as TrackMode)}
          >
            <option value="auto">{t('compose.autoTrack')}</option>
            <option value="manual">{t('compose.manualTrack')}</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[10px] text-muted">
          {t('compose.style')}
          <select
            aria-label={t('compose.style')}
            value={styleValue}
            disabled={disabled || track.mode !== 'auto'}
            className="h-6 rounded border border-border bg-surface px-1 text-[11px] text-fg disabled:opacity-50"
            onChange={(event) => onArrange(event.target.value)}
          >
            {styles.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>

        {track.mode === 'manual' ? (
          <p className="col-span-2 rounded border border-border bg-surface-2/40 px-1.5 py-1 text-[10px] leading-4 text-muted">
            {t('compose.manualArrangeDisabled')}
          </p>
        ) : null}

        {isPercussion ? (
          <label className="col-span-2 flex flex-col gap-1 text-[10px] text-muted">
            {t('compose.drumKey')}
            <span className="flex items-center gap-1.5">
              <select
                aria-label={t('compose.drumKey')}
                value={drumKey}
                disabled={disabled}
                className="h-6 flex-1 rounded border border-border bg-surface px-1 text-[11px] text-fg"
                onChange={(event) => setDrumKey(event.target.value)}
              >
                {DRUM_KEYS.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.name}（{entry.key}）
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                className="h-6 px-2 text-[10px]"
                disabled={disabled}
                onClick={() => onAddDrumHit(drumKey)}
              >
                {t('compose.insertDrumHit')}
              </Button>
            </span>
          </label>
        ) : null}

        <div className="col-span-2 flex items-end gap-1">
          <Slider
            label={t('compose.trackVolume')}
            value={mix.volume}
            disabled={disabled}
            className="flex-1 [&_label]:text-[10px]"
            onChange={(value) => setMix((prev) => ({ ...prev, volume: value }))}
          />
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[10px]"
            disabled={disabled || track.mode !== 'auto'}
            title={track.mode === 'auto' ? t('compose.arrange') : t('compose.manualArrangeDisabled')}
            onClick={() => onArrange(styleValue)}
          >
            <Wand2 className="mr-1 h-3 w-3" aria-hidden="true" />
            {t('compose.arrange')}
          </Button>
        </div>
        <Slider
          label={t('compose.trackPan')}
          value={mix.pan}
          disabled={disabled}
          className="col-span-2 [&_label]:text-[10px]"
          onChange={(value) => setMix((prev) => ({ ...prev, pan: value }))}
        />
      </div>
    </div>
  )
}

interface ProgramSelectProps {
  value: number
  disabled?: boolean
  ariaLabel: string
  onChange: (program: number) => void
}

function ProgramSelect({ value, disabled, ariaLabel, onChange }: ProgramSelectProps) {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      className="h-7 rounded border border-border bg-surface px-1 text-[11px] text-fg"
      onChange={(event) => onChange(Number(event.target.value))}
    >
      <option value={-1}>打击乐（GM 鼓键）</option>
      {INSTRUMENT_GROUPS.map((group) => (
        <optgroup key={group.id} label={`${group.name}（${group.programRange[0]}–${group.programRange[1]}）`}>
          {group.instruments.map((instrument) => (
            <option key={instrument.program} value={instrument.program}>
              {instrument.program} · {instrument.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}

interface AddTrackFormProps {
  name: string
  program: number
  mode: TrackMode
  style: string
  onName: (value: string) => void
  onProgram: (value: number) => void
  onMode: (value: TrackMode) => void
  onStyle: (value: string) => void
  onCancel: () => void
  onSubmit: () => void
}

function AddTrackForm({
  name,
  program,
  mode,
  style,
  onName,
  onProgram,
  onMode,
  onStyle,
  onCancel,
  onSubmit,
}: AddTrackFormProps) {
  const { t } = useI18n()
  const styles = stylesForProgram(program)
  const effectiveStyle = style || styles[0]?.id || ''
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/40 p-2.5">
      <Input
        label={t('compose.trackName')}
        value={name}
        placeholder={instrumentLabel(program)}
        onChange={(event) => onName(event.target.value)}
      />
      <label className="flex flex-col gap-1 text-[10px] text-muted">
        {t('compose.instrument')}
        <ProgramSelect value={program} ariaLabel={t('compose.instrument')} onChange={onProgram} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-[10px] text-muted">
          {t('compose.trackMode')}
          <select
            aria-label={t('compose.trackMode')}
            value={mode}
            className="h-7 rounded border border-border bg-surface px-1 text-[11px] text-fg"
            onChange={(event) => onMode(event.target.value as TrackMode)}
          >
            <option value="auto">{t('compose.autoTrack')}</option>
            <option value="manual">{t('compose.manualTrack')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[10px] text-muted">
          {t('compose.style')}
          <select
            aria-label={t('compose.style')}
            value={effectiveStyle}
            disabled={mode !== 'auto'}
            className="h-7 rounded border border-border bg-surface px-1 text-[11px] text-fg disabled:opacity-50"
            onChange={(event) => onStyle(event.target.value)}
          >
            {styles.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button size="sm" variant="primary" onClick={onSubmit}>
          {t('compose.addTrack')}
        </Button>
      </div>
      <p className="text-[10px] leading-4 text-muted/80">
        {STYLES.find((item) => item.id === effectiveStyle)?.description ?? ''}
      </p>
    </div>
  )
}
