/**
 * 歌曲库：列表 / 详情 / 试听 / 下载 / 删除（409 文案）/ 导出。
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Download,
  ExternalLink,
  Music4,
  RefreshCw,
  X,
} from 'lucide-react'
import { apiUrl, isApiError } from '@/api/http'
import { exportsApi } from '@/api/exports'
import { queryKeys, useSettingsStatusQuery, useSongsQuery } from '@/api/queries'
import { songsApi } from '@/api/songs'
import type { ExportFormat, SongSummary, TaskInfo, TaskStatus } from '@/api/types'
import { Button, Empty, Loading } from '@/components/ui'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import { useToastStore } from '@/stores/toastStore'
import { ExportMenu } from '@/features/compose/ExportMenu'

const STATUS_TONE: Record<TaskStatus, string> = {
  pending: 'bg-surface-3 text-muted',
  running: 'bg-accent/15 text-accent',
  completed: 'bg-success/15 text-success',
  failed: 'bg-danger/15 text-danger',
}

export interface SongLibraryProps {
  songs: SongSummary[]
  selectedId: string | null
  detail: TaskInfo | null
  detailLoading?: boolean
  songsLoading?: boolean
  songsError?: boolean
  mp3Available?: boolean
  busyFormat?: ExportFormat | null
  deletingId?: string | null
  onRefresh: () => void
  onSelect: (songId: string) => void
  onCloseDetail: () => void
  onDelete: (songId: string) => void
  onDownload: (songId: string) => void
  onExport: (songId: string, format: ExportFormat) => void
}

export function SongLibrary({
  songs,
  selectedId,
  detail,
  detailLoading = false,
  songsLoading = false,
  songsError = false,
  mp3Available = false,
  busyFormat = null,
  deletingId = null,
  onRefresh,
  onSelect,
  onCloseDetail,
  onDelete,
  onDownload,
  onExport,
}: SongLibraryProps) {
  const { t, language } = useI18n()

  const formatTime = (value?: string | null) => {
    if (!value) return '—'
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(language)
  }

  if (songsLoading) {
    return (
      <div className="p-6">
        <Loading label={t('common.loading')} />
      </div>
    )
  }

  if (songsError) {
    return (
      <Empty
        title={t('library.loadError')}
        description={t('topbar.health.offline')}
        action={
          <Button size="sm" onClick={onRefresh}>
            {t('common.retry')}
          </Button>
        }
      />
    )
  }

  if (songs.length === 0) {
    return (
      <Empty
        icon={<Music4 className="h-8 w-8" aria-hidden="true" />}
        title={t('library.empty')}
        description={t('library.emptyDesc')}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-end">
        <Button
          size="sm"
          variant="secondary"
          iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          loading={songsLoading}
          onClick={onRefresh}
        >
          {t('common.refresh')}
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[760px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-[10px] uppercase tracking-wide text-muted">
              <th className="px-3 py-2 font-medium">{t('library.song')}</th>
              <th className="px-3 py-2 font-medium">{t('library.status')}</th>
              <th className="px-3 py-2 font-medium">{t('library.progress')}</th>
              <th className="px-3 py-2 font-medium">{t('library.created')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('library.audio')}</th>
            </tr>
          </thead>
          <tbody>
            {songs.map((song) => {
              const progress = Math.round((song.progress ?? 0) * 100)
              const running = song.status === 'running' || song.status === 'pending'
              return (
                <tr
                  key={song.song_id}
                  className={cn(
                    'border-b border-border/70 last:border-0',
                    selectedId === song.song_id && 'bg-accent/5',
                  )}
                >
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      className="text-left"
                      onClick={() => onSelect(song.song_id)}
                      aria-label={t('library.openDetail', { title: song.title })}
                    >
                      <p className="font-medium text-fg hover:text-accent">{song.title}</p>
                      <p className="font-mono text-[10px] text-muted">{song.song_id}</p>
                    </button>
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={cn('rounded px-1.5 py-0.5 text-[10px]', STATUS_TONE[song.status])}
                      title={song.status === 'failed' && song.error ? song.error : undefined}
                    >
                      {t(`task.status.${song.status}` as const)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div
                        className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-3"
                        role="progressbar"
                        aria-valuenow={progress}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className={cn(
                            'h-full rounded-full',
                            song.status === 'failed' ? 'bg-danger' : 'bg-accent',
                          )}
                          style={{ width: `${progress}%` }}
                        />
                      </div>
                      <span className="font-mono text-[10px] text-muted">{progress}%</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-[11px] text-muted">{formatTime(song.created_at)}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex items-center justify-end gap-2">
                      {song.audio_url ? (
                        <a
                          href={apiUrl(song.audio_url)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-accent hover:underline"
                        >
                          {t('library.audio')}
                        </a>
                      ) : (
                        <span className="text-[11px] text-muted">—</span>
                      )}
                      <Button
                        size="sm"
                        variant="danger"
                        className="h-6 px-1.5 text-[10px]"
                        loading={deletingId === song.song_id}
                        disabled={running || deletingId !== null}
                        title={running ? t('library.deleteConflict') : t('library.delete')}
                        aria-label={t('library.delete')}
                        onClick={() => onDelete(song.song_id)}
                      >
                        {running ? t('library.deleteRunning') : t('library.delete')}
                      </Button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {selectedId ? (
        <section className="rounded-lg border border-border bg-surface-2/30 p-3" aria-label={t('library.detail')}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-fg">{detail?.title ?? selectedId}</h2>
              <p className="font-mono text-[10px] text-muted">{selectedId}</p>
            </div>
            <Button size="sm" variant="ghost" aria-label={t('common.close')} onClick={onCloseDetail}>
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>

          {detailLoading || !detail ? (
            <div className="mt-3">
              <Loading label={t('common.loading')} />
            </div>
          ) : (
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div className="flex flex-col gap-2 text-[11px]">
                <Row label={t('library.detailStatus')} value={t(`task.status.${detail.status}` as const)} />
                {detail.error ? (
                  <Row label={t('common.error')} value={detail.error} />
                ) : null}
                <Row label={t('task.stage')} value={detail.stage ?? '—'} />
                <Row label={t('library.detailCreated')} value={formatTime(detail.created_at)} />
                <Row label={t('library.detailFinished')} value={formatTime(detail.finished_at)} />
                <Row label={t('library.detailBpm')} value={String(scoreBpm(detail.score) ?? '—')} />
                <Row label={t('library.detailMelody')} value={String(scoreMelodyCount(detail.score) ?? '—')} />
              </div>

              <div className="flex flex-col gap-2 text-[11px]">
                <Row label={t('compose.svcModel')} value={detail.params?.svc_model || t('compose.svcNone')} />
                <Row label={t('compose.speaker')} value={String(detail.params?.speaker_id ?? 0)} />
                <Row label={t('compose.transpose')} value={String(detail.params?.transpose ?? 0)} />
                <Row label={t('compose.vocalGain')} value={String(detail.params?.vocal_gain ?? '—')} />
                <Row
                  label={t('compose.accompanimentGain')}
                  value={String(detail.params?.accompaniment_gain ?? '—')}
                />
              </div>

              {detail.audio_url ? (
                <div className="md:col-span-2 flex flex-col gap-1">
                  <span className="text-[10px] text-muted">{t('library.detailPlayback')}</span>
                  <audio
                    controls
                    preload="none"
                    src={apiUrl(detail.audio_url)}
                    aria-label={t('library.detailPlayback')}
                    className="h-9 w-full"
                    data-testid="song-detail-audio"
                  />
                </div>
              ) : (
                <p className="md:col-span-2 text-[11px] text-muted">{t('library.audioMissing')}</p>
              )}

              <div className="md:col-span-2 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  iconLeft={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                  disabled={!detail.audio_url}
                  onClick={() => onDownload(detail.song_id)}
                >
                  {t('library.download')}
                </Button>
                {detail.audio_url ? (
                  <a
                    href={apiUrl(detail.audio_url)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                  >
                    {t('library.openAudio')}
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                ) : null}
                <span className="ml-auto flex items-center gap-1.5">
                  <span className="text-[10px] text-muted">{t('compose.export')}</span>
                  <ExportMenu
                    mp3Available={mp3Available}
                    allowAudio
                    busyFormat={busyFormat}
                    compact
                    onExport={(format) => onExport(detail.song_id, format)}
                  />
                </span>
              </div>

              {detail.files && Object.keys(detail.files).length > 0 ? (
                <div className="md:col-span-2 flex flex-col gap-1">
                  <span className="text-[10px] uppercase tracking-wide text-muted">{t('library.detailFiles')}</span>
                  <ul className="flex flex-col gap-0.5">
                    {Object.entries(detail.files).map(([key, value]) => (
                      <li key={key} className="font-mono text-[10px] text-muted">
                        {key}: {value}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>
      ) : (
        <p className="text-[11px] text-muted">{t('library.detailHint')}</p>
      )}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted">{label}</span>
      <span className="truncate font-mono text-fg/80">{value}</span>
    </div>
  )
}

function scoreBpm(score: TaskInfo['score']): number | undefined {
  if (!score || typeof score !== 'object') return undefined
  const value = (score as Record<string, unknown>).bpm
  return typeof value === 'number' ? value : undefined
}

function scoreMelodyCount(score: TaskInfo['score']): number | undefined {
  if (!score || typeof score !== 'object') return undefined
  const melody = (score as Record<string, unknown>).melody
  return Array.isArray(melody) ? melody.length : undefined
}

export function SongLibraryPanel() {
  const { t } = useI18n()
  const songsQuery = useSongsQuery()
  const settingsQuery = useSettingsStatusQuery()
  const queryClient = useQueryClient()
  const notify = useToastStore((state) => state.notify)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null)

  const detailQuery = useQuery({
    queryKey: queryKeys.song(selectedId ?? ''),
    queryFn: () => songsApi.get(selectedId as string),
    enabled: Boolean(selectedId),
  })

  const mp3Available = exportsApi.mp3Available(
    settingsQuery.data as { audio?: { mp3?: boolean } } | undefined,
  )

  const handleDelete = async (songId: string) => {
    setDeletingId(songId)
    try {
      await songsApi.remove(songId)
      void queryClient.invalidateQueries({ queryKey: queryKeys.songs() })
      if (selectedId === songId) setSelectedId(null)
      notify('success', t('library.deleteSuccess'))
    } catch (error) {
      const conflict = isApiError(error) && error.status === 409
      notify(
        conflict ? 'warning' : 'error',
        conflict ? t('library.deleteRunning') : t('library.deleteFailed'),
        isApiError(error) ? error.message : String(error),
      )
    } finally {
      setDeletingId(null)
    }
  }

  const handleExport = async (songId: string, format: ExportFormat) => {
    setBusyFormat(format)
    try {
      exportsApi.triggerSongDownload(songId, format)
      notify('success', t('compose.exportDone'), format.toUpperCase())
    } catch (error) {
      notify('error', t('compose.exportFailed'), isApiError(error) ? error.message : String(error))
    } finally {
      setBusyFormat(null)
    }
  }

  return (
    <SongLibrary
      songs={songsQuery.data?.songs ?? []}
      selectedId={selectedId}
      detail={detailQuery.data ?? null}
      detailLoading={detailQuery.isFetching}
      songsLoading={songsQuery.isPending}
      songsError={songsQuery.isError}
      mp3Available={mp3Available}
      busyFormat={busyFormat}
      deletingId={deletingId}
      onRefresh={() => void songsQuery.refetch()}
      onSelect={setSelectedId}
      onCloseDetail={() => setSelectedId(null)}
      onDelete={(songId) => void handleDelete(songId)}
      onDownload={(songId) => {
        const url = songsQuery.data?.songs.find((song) => song.song_id === songId)?.audio_url
        if (url) window.open(apiUrl(url), '_blank', 'noopener')
      }}
      onExport={(songId, format) => void handleExport(songId, format)}
    />
  )
}
