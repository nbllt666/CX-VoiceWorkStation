/**
 * 时间线编辑器：标尺/缩放/多轨（音频轨 + 谱面轨）/片段剪辑参数/本地监听/混音导出。
 *
 * 数据流：`useProjectStore.project` → 泳道渲染；所有剪辑操作先本地乐观更新，
 * 拖动结束或参数提交时 PUT 工程。录音失败时显示上传降级提示。
 */
import { useEffect, useRef, useState } from 'react'
import { Mic, Pause, Play, Plus, Save, Scissors, Square, Trash2, Undo2, Upload } from 'lucide-react'
import { Button } from '@/components/ui'
import { SUPPORTED_AUDIO_ACCEPT } from '@/components/audio/AudioUploader'
import { WaveformPlayer } from '@/components/audio/WaveformPlayer'
import { cn } from '@/lib/cn'
import { mixdownAudioUrl } from './api'
import type { TimelineApi } from './api'
import { setTimelineRecording } from './recordingRegistry'
import type { TimelineClip } from './types'
import {
  MAX_ZOOM,
  MIN_CLIP_DURATION,
  MIN_ZOOM,
  clipDuration,
  findClip,
  formatTimecode,
  timelineDuration,
} from './model'
import { useTimelinePlayer } from './playback'
import { createRecorderSession, isRecorderFallback, RecorderSession } from './recorder'
import { TimelineRuler } from './TimelineRuler'
import {
  TIMELINE_HEADER_WIDTH,
  TIMELINE_TRACK_HEIGHT,
  TimelineEmptyTracks,
  TrackHeader,
  TrackLane,
} from './TimelineTrackRow'
import { useProjectStore } from './useProjectStore'

/**
 * 时间线「导入音频」的 accept：引用 `components/audio/AudioUploader` 的唯一真相源
 * （13#4），不在此再写扩展名字面量。工程素材导入走后端 `SUPPORTED_AUDIO_SUFFIXES`
 * 全集（webm/opus 等由 ffmpeg 转码），故用 `SUPPORTED_AUDIO_ACCEPT`。
 * 保留 `AUDIO_ACCEPT` 名称以维持 `features/timeline/index.ts` 的既有再导出。
 */
export const AUDIO_ACCEPT = SUPPORTED_AUDIO_ACCEPT

const MIXDOWN_STATUS_LABEL: Record<string, string> = {
  pending: '排队中',
  running: '渲染中',
  completed: '已完成',
  failed: '失败',
}

interface ParamSliderProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
  onCommit: () => void
}

function ParamSlider({ label, value, min, max, step, format, onChange, onCommit }: ParamSliderProps) {
  return (
    <label className="flex min-w-0 items-center gap-1 text-[10px] text-muted">
      <span className="shrink-0">{label}</span>
      <input
        type="range"
        min={min}
        max={Math.max(min, max)}
        step={step}
        value={Math.min(Math.max(value, min), Math.max(min, max))}
        aria-label={label}
        className="h-1.5 w-20 cursor-pointer"
        style={{ accentColor: 'rgb(var(--vws-accent))' }}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
        onBlur={onCommit}
      />
      <span className="w-10 shrink-0 text-right font-mono tabular-nums">{format(value)}</span>
    </label>
  )
}

export interface TimelineEditorProps {
  api?: TimelineApi
  className?: string
  /** 共享 transport（谱面拍位）换算出的秒数；用于时间线播放头同步 */
  scorePlayheadSeconds?: number | null
  /** 用户点击标尺时同步共享 transport */
  onSeekSeconds?: (seconds: number) => void
}

export function TimelineEditor({
  api,
  className,
  scorePlayheadSeconds = null,
  onSeekSeconds,
}: TimelineEditorProps) {
  const project = useProjectStore((state) => state.project)
  const selection = useProjectStore((state) => state.selection)
  const zoom = useProjectStore((state) => state.zoom)
  const playhead = useProjectStore((state) => state.playhead)
  const saving = useProjectStore((state) => state.saving)
  const uploading = useProjectStore((state) => state.uploading)
  const dirty = useProjectStore((state) => state.dirty)
  const error = useProjectStore((state) => state.error)
  const mixdown = useProjectStore((state) => state.mixdown)
  const setZoom = useProjectStore((state) => state.setZoom)
  const setPlayhead = useProjectStore((state) => state.setPlayhead)
  const setError = useProjectStore((state) => state.setError)
  const addTrack = useProjectStore((state) => state.addTrack)
  const saveProject = useProjectStore((state) => state.saveProject)
  const undo = useProjectStore((state) => state.undo)
  const undoStack = useProjectStore((state) => state.undoStack)
  const updateClip = useProjectStore((state) => state.updateClip)
  const splitSelected = useProjectStore((state) => state.splitSelected)
  const deleteSelected = useProjectStore((state) => state.deleteSelected)
  const importFile = useProjectStore((state) => state.importFile)
  const importSong = useProjectStore((state) => state.importSong)
  const startMixdown = useProjectStore((state) => state.startMixdown)

  const player = useTimelinePlayer(project)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const sessionRef = useRef<RecorderSession | null>(null)
  const [recording, setRecording] = useState(false)
  const [recordingNotice, setRecordingNotice] = useState<string | null>(null)
  const [songId, setSongId] = useState('')

  useEffect(
    () => () => {
      sessionRef.current?.cancel()
      sessionRef.current = null
      setTimelineRecording(false)
    },
    [],
  )

  useEffect(() => {
    setTimelineRecording(recording)
    return () => {
      if (recording) setTimelineRecording(false)
    }
  }, [recording])

  const selected =
    project && selection ? findClip(project, selection) : null
  const selectedAsset = selected
    ? project?.assets.find((asset) => asset.id === selected.clip.asset_id) ?? null
    : null

  const tracks = project?.tracks ?? []
  const totalDuration = project ? timelineDuration(tracks) : 0
  const laneWidth = Math.max(480, (Math.max(totalDuration, 10) + 4) * zoom)
  const fadesMax = selected ? Math.max(MIN_CLIP_DURATION, clipDuration(selected.clip) / 2) : 1
  const mixdownBusy = mixdown?.status === 'pending' || mixdown?.status === 'running'

  const commitClip = (clip: TimelineClip, patch: Partial<TimelineClip>) => {
    if (!selected) return
    updateClip(selected.track.id, clip.id, patch)
  }

  const toggleRecording = async () => {
    if (recording) {
      setRecording(false)
      const session = sessionRef.current
      if (!session) return
      // 会话句柄保留到 stop() 结算之后：停止挂起/失败时仍可取消或重试
      try {
        const take = await session.stop()
        if (isRecorderFallback(take)) {
          setRecordingNotice(take.message)
          return
        }
        setRecordingNotice(null)
        await importFile(take.file, undefined, api)
      } catch (cause) {
        setRecordingNotice(
          cause instanceof Error && cause.message
            ? `停止录音失败：${cause.message}（可重试或改用手动上传）`
            : '停止录音失败，请重试或改用手动上传',
        )
      } finally {
        if (sessionRef.current === session) sessionRef.current = null
      }
      return
    }

    const created = await createRecorderSession()
    if (isRecorderFallback(created)) {
      setRecordingNotice(created.message)
      return
    }
    sessionRef.current = created
    setRecordingNotice(null)
    setRecording(true)
  }

  return (
    <section
      className={cn('flex min-h-0 flex-col gap-2 p-2', className)}
      aria-label="音频时间线编辑器"
      data-testid="timeline-editor"
      tabIndex={0}
      onKeyDown={(event) => {
        // 撤销快捷键限定在编辑器内（不挂全局监听），避免抢走作曲侧草稿的 Ctrl+Z
        const mod = event.ctrlKey || event.metaKey
        if (!mod || event.key.toLowerCase() !== 'z' || event.shiftKey || event.altKey) return
        if (undoStack.length === 0) return
        event.preventDefault()
        void undo(api)
      }}
    >
      {/* 走带 / 缩放 / 保存 */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={player.playing ? 'primary' : 'secondary'}
          disabled={!project}
          iconLeft={
            player.playing ? (
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )
          }
          onClick={() => (player.playing ? player.stop() : player.play(playhead))}
        >
          {player.playing ? '停止监听' : '本地监听'}
        </Button>
        <button
          type="button"
          className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-surface-3 hover:text-fg"
          aria-label="回到起点"
          onClick={() => {
            player.stop()
            setPlayhead(0)
          }}
        >
          <Square className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-1" aria-label="输出电平">
          <span className="text-[10px] text-muted">电平</span>
          <div className="h-1.5 w-16 overflow-hidden rounded bg-surface-3">
            <div
              className="h-full rounded bg-success transition-[width] duration-75"
              style={{ width: `${Math.round(player.level * 100)}%` }}
              data-testid="timeline-level"
            />
          </div>
        </div>

        <span className="font-mono text-[10px] text-muted" data-testid="timeline-timecode">
          {formatTimecode(playhead)} / {formatTimecode(totalDuration)}
        </span>

        <label className="flex items-center gap-1 text-[10px] text-muted">
          缩放
          <input
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={1}
            value={zoom}
            aria-label="时间线缩放"
            className="h-1.5 w-28 cursor-pointer"
            style={{ accentColor: 'rgb(var(--vws-accent))' }}
            onChange={(event) => setZoom(Number(event.target.value))}
          />
          <span className="w-12 text-right font-mono">{Math.round(zoom)} px/s</span>
        </label>

        <Button
          size="sm"
          variant="secondary"
          loading={saving}
          disabled={!project}
          iconLeft={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => void saveProject(api)}
        >
          保存
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!project || undoStack.length === 0}
          iconLeft={<Undo2 className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => void undo(api)}
          title="撤销最近一次切割/删除（Ctrl+Z）"
          aria-label="撤销时间线操作"
        >
          撤销
        </Button>
        {dirty ? <span className="text-[10px] text-warning">有未保存修改</span> : null}
        {uploading ? <span className="text-[10px] text-muted">素材处理中…</span> : null}
        {player.error ? (
          <span className="text-[10px] text-danger" role="status">
            {player.error}
          </span>
        ) : null}
      </div>

      {/* 导入 / 录制 / 轨道 / 混音 */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept={AUDIO_ACCEPT}
          className="hidden"
          aria-label="导入音频文件"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void importFile(file, undefined, api)
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={!project || uploading}
          iconLeft={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => fileInputRef.current?.click()}
        >
          导入音频
        </Button>
        <Button
          size="sm"
          variant={recording ? 'danger' : 'secondary'}
          disabled={!project || uploading}
          iconLeft={
            recording ? (
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
            )
          }
          onClick={() => void toggleRecording()}
        >
          {recording ? '停止录制' : '录制'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!project}
          iconLeft={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => {
            addTrack('audio')
            void saveProject(api)
          }}
        >
          新增音频轨
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!project}
          onClick={() => {
            addTrack('score')
            void saveProject(api)
          }}
        >
          新增谱面轨
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <input
            value={songId}
            onChange={(event) => setSongId(event.target.value)}
            placeholder="歌曲 id"
            aria-label="歌曲 id"
            className="h-7 w-24 rounded border border-border bg-surface px-2 text-[11px] text-fg placeholder:text-muted/70"
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={!project || uploading || !songId.trim()}
            onClick={() => void importSong(songId, undefined, api)}
          >
            登记到谱面轨
          </Button>
        </div>
      </div>

      {recordingNotice ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5">
          <span className="text-[11px] text-warning" role="status">
            {recordingNotice}
          </span>
          <Button size="sm" variant="secondary" onClick={() => fileInputRef.current?.click()}>
            改用手动上传
          </Button>
          <button
            type="button"
            className="ml-auto text-[10px] text-muted hover:text-fg"
            onClick={() => setRecordingNotice(null)}
          >
            关闭提示
          </button>
        </div>
      ) : null}

      {/* 选中片段参数 */}
      <div
        className="flex min-h-[30px] flex-wrap items-center gap-2 rounded-md border border-border bg-surface-2/40 px-2 py-1"
        data-testid="timeline-clip-inspector"
      >
        {selected && selectedAsset ? (
          <>
            <span className="max-w-[180px] truncate text-[11px] font-medium text-fg">
              {selectedAsset.filename}
            </span>
            <span className="font-mono text-[10px] text-muted">
              {formatTimecode(selected.clip.start)} · {clipDuration(selected.clip).toFixed(2)}s
            </span>
            <ParamSlider
              label="增益"
              value={selected.clip.gain}
              min={0}
              max={2}
              step={0.01}
              format={(value) => value.toFixed(2)}
              onChange={(gain) => commitClip(selected.clip, { gain })}
              onCommit={() => void saveProject(api)}
            />
            <ParamSlider
              label="淡入"
              value={selected.clip.fade_in}
              min={0}
              max={fadesMax}
              step={0.01}
              format={(value) => `${value.toFixed(2)}s`}
              onChange={(fadeIn) => commitClip(selected.clip, { fade_in: fadeIn })}
              onCommit={() => void saveProject(api)}
            />
            <ParamSlider
              label="淡出"
              value={selected.clip.fade_out}
              min={0}
              max={fadesMax}
              step={0.01}
              format={(value) => `${value.toFixed(2)}s`}
              onChange={(fadeOut) => commitClip(selected.clip, { fade_out: fadeOut })}
              onCommit={() => void saveProject(api)}
            />
            <div className="ml-auto flex items-center gap-1">
              <Button
                size="sm"
                variant="secondary"
                iconLeft={<Scissors className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void splitSelected(api)}
              >
                在播放头切割
              </Button>
              <Button
                size="sm"
                variant="danger"
                iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void deleteSelected(api)}
              >
                删除片段
              </Button>
            </div>
          </>
        ) : (
          <span className="text-[10px] text-muted">选中片段后可调整增益、淡入淡出、切割与删除</span>
        )}
      </div>

      {/* 标尺 + 多轨 */}
      {project ? (
        <div
          className="flex min-h-[160px] flex-1 overflow-auto rounded-md border border-border bg-surface"
          data-testid="timeline-scroll"
        >
          <div
            className="sticky left-0 z-30 shrink-0 bg-surface"
            style={{ width: TIMELINE_HEADER_WIDTH }}
          >
            <div
              className="flex items-center border-b border-r border-border bg-surface-2/80 px-2 text-[10px] font-medium text-muted"
              style={{ height: 30 }}
            >
              轨道
            </div>
            {tracks.map((track) => (
              <TrackHeader key={track.id} track={track} api={api} />
            ))}
          </div>
          <div className="relative shrink-0" style={{ width: laneWidth }}>
            <TimelineRuler
              totalDuration={totalDuration}
              zoom={zoom}
              playhead={playhead}
              onSeek={(seconds) => {
                setPlayhead(seconds)
                onSeekSeconds?.(seconds)
              }}
              width={laneWidth}
            />
            {tracks.map((track) => (
              <TrackLane
                key={track.id}
                project={project}
                track={track}
                zoom={zoom}
                playhead={playhead}
                width={laneWidth}
                api={api}
              />
            ))}
            <div
              className="pointer-events-none absolute top-0 z-20 w-px bg-accent"
              style={{ left: Math.max(0, playhead) * zoom, height: 30 + tracks.length * TIMELINE_TRACK_HEIGHT }}
              data-testid="timeline-playhead"
              aria-hidden="true"
            />
            {scorePlayheadSeconds !== null ? (
              <div
                className="pointer-events-none absolute top-0 z-20 w-0.5 bg-warning/80"
                style={{
                  left: Math.max(0, scorePlayheadSeconds) * zoom,
                  height: 30 + tracks.length * TIMELINE_TRACK_HEIGHT,
                }}
                data-testid="timeline-score-playhead-marker"
                aria-hidden="true"
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-dashed border-border bg-surface-2/30 p-4 text-xs text-muted">
          请选择或新建工程后开始编辑时间线。
        </div>
      )}

      {project && tracks.length === 0 ? (
        <TimelineEmptyTracks
          onCreate={() => {
            addTrack('audio')
            void saveProject(api)
          }}
        />
      ) : null}

      {/* 混音导出 */}
      <div className="rounded-md border border-border bg-surface-2/40 p-2" data-testid="timeline-mixdown">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-fg">混音导出</span>
          <Button
            size="sm"
            variant="primary"
            loading={mixdownBusy}
            disabled={!project || tracks.length === 0}
            onClick={() => void startMixdown(api)}
          >
            导出 WAV
          </Button>
          {mixdown ? (
            <>
              <span className="text-[10px] text-muted" role="status">
                {MIXDOWN_STATUS_LABEL[mixdown.status] ?? mixdown.status}
                {mixdown.stage ? ` · ${mixdown.stage}` : ''}
              </span>
              <div className="h-1.5 min-w-[80px] flex-1 overflow-hidden rounded bg-surface-3">
                <div
                  className={cn(
                    'h-full rounded transition-[width] duration-300',
                    mixdown.status === 'failed' ? 'bg-danger' : 'bg-accent',
                  )}
                  style={{ width: `${Math.round(mixdown.progress * 100)}%` }}
                  data-testid="timeline-mixdown-progress"
                />
              </div>
              <span className="font-mono text-[10px] text-muted">
                {Math.round(mixdown.progress * 100)}%
              </span>
            </>
          ) : null}
        </div>
        {mixdown?.status === 'completed' && mixdown.audioUrl ? (
          <div className="mt-2">
            <WaveformPlayer
              src={mixdownAudioUrl(project?.id ?? '', mixdown.audioUrl)}
              downloadName="mixdown.wav"
              label="混音成品"
              height={48}
            />
          </div>
        ) : null}
        {mixdown?.error ? (
          <p className="mt-1 break-words text-[10px] text-danger" role="alert">
            {mixdown.error}
          </p>
        ) : null}
        {!mixdown && !error ? (
          <p className="mt-1 text-[10px] text-muted">
            按当前片段 start/trim/fade/gain 与静音/独奏规则在服务端渲染 WAV。
          </p>
        ) : null}
      </div>

      {error ? (
        <div className="flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5">
          <p className="min-w-0 flex-1 break-words text-[11px] text-danger" role="alert">
            {error}
          </p>
          <button
            type="button"
            className="shrink-0 text-[10px] text-muted hover:text-fg"
            onClick={() => setError(null)}
          >
            关闭
          </button>
        </div>
      ) : null}
    </section>
  )
}
