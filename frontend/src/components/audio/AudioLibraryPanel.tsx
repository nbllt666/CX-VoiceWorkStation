import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, RefreshCw, Trash2 } from 'lucide-react'
import { audioApi } from '@/api/audio'
import { songsApi } from '@/api/songs'
import { isApiError } from '@/api/http'
import type { AudioCategory } from '@/api/types'
import { Button, Empty, Loading, Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { useToastStore } from '@/stores/toastStore'
import { cn } from '@/lib/cn'
import {
  AUDIO_CATEGORIES,
  formatBytes,
  normalizeAudioFileList,
  normalizePeaks,
  songIdFromAudioName,
} from './audioFileModel'
import type { AudioFileView } from './audioFileModel'
import { WaveformPlayer } from './WaveformPlayer'
import { describeApiError } from '@/components/common/describeApiError'

const CATEGORY_LABEL: Record<AudioCategory, TranslationKey> = {
  songs: 'audio.category.songs',
  'svc-results': 'audio.category.svc-results',
  duet: 'audio.category.duet',
  projects: 'audio.category.projects',
}

const AUDIO_FILES_KEY = 'vws-audio-files'

/**
 * 音频库（T8）：songs / svc-results / duet / projects 浏览、波形（peaks 优先，
 * 缺失时 WaveSurfer 解码）、试听；删除仅 songs 类别（经歌曲删除端点）。
 */
export function AudioLibraryPanel() {
  const { t, language } = useI18n()
  const queryClient = useQueryClient()
  const notify = useToastStore((state) => state.notify)

  const [category, setCategory] = useState<AudioCategory>('songs')
  const [selected, setSelected] = useState<AudioFileView | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const listQuery = useQuery({
    queryKey: [AUDIO_FILES_KEY, category],
    queryFn: () => audioApi.list(category),
  })

  const files = listQuery.data ? normalizeAudioFileList(listQuery.data, category) : []

  const peaksQuery = useQuery({
    queryKey: [AUDIO_FILES_KEY, category, selected?.name, 'peaks'],
    queryFn: () => audioApi.peaks(category, selected?.name ?? ''),
    enabled: Boolean(selected?.name),
    retry: false,
    staleTime: 60_000,
  })

  const deleteMutation = useMutation({
    mutationFn: (file: AudioFileView) => {
      const songId = songIdFromAudioName(file.name)
      if (!songId) throw new Error(t('audio.deleteFailed'))
      return songsApi.remove(songId)
    },
    onSuccess: (_result, file) => {
      setConfirmDelete(null)
      setSelected((current) => (current?.name === file.name ? null : current))
      void queryClient.invalidateQueries({ queryKey: [AUDIO_FILES_KEY, 'songs'] })
      notify('success', t('audio.deleteSuccess'), file.name)
    },
    onError: (error) => {
      setConfirmDelete(null)
      if (isApiError(error) && error.status === 409) {
        notify('warning', t('audio.deleteRunning'))
        return
      }
      notify('error', t('audio.deleteFailed'), describeApiError(error, t('audio.deleteFailed')))
    },
  })

  const changeCategory = (next: AudioCategory) => {
    if (next === category) return
    setCategory(next)
    setSelected(null)
    setConfirmDelete(null)
  }

  return (
    <Panel
      title={t('audio.library')}
      subtitle={t('audio.fileCount', { count: files.length })}
      actions={
        <Button
          size="sm"
          variant="secondary"
          iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          loading={listQuery.isFetching}
          onClick={() => void listQuery.refetch()}
        >
          {t('common.refresh')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('audio.library')}>
          {AUDIO_CATEGORIES.map((item) => (
            <Button
              key={item}
              size="sm"
              variant={item === category ? 'primary' : 'secondary'}
              aria-pressed={item === category}
              onClick={() => changeCategory(item)}
            >
              {t(CATEGORY_LABEL[item])}
            </Button>
          ))}
        </div>

        {category !== 'songs' ? (
          <p className="text-[10px] text-muted">{t('audio.deleteOnlySongs')}</p>
        ) : null}

        {listQuery.isPending ? (
          <Loading label={t('common.loading')} />
        ) : listQuery.isError ? (
          <Empty
            title={t('audio.loadFailed')}
            description={describeApiError(listQuery.error, t('common.error'))}
            action={
              <Button size="sm" onClick={() => void listQuery.refetch()}>
                {t('common.retry')}
              </Button>
            }
          />
        ) : files.length === 0 ? (
          <Empty
            icon={<AudioLines className="h-8 w-8" aria-hidden="true" />}
            title={t('audio.empty')}
            description={t('audio.emptyDesc')}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[10px] uppercase tracking-wide text-muted">
                  <th className="px-2 py-1.5 font-medium">{t('audio.file')}</th>
                  <th className="px-2 py-1.5 font-medium">{t('audio.size')}</th>
                  <th className="px-2 py-1.5 font-medium">{t('audio.modified')}</th>
                  <th className="px-2 py-1.5 text-right font-medium">{t('audio.play')}</th>
                </tr>
              </thead>
              <tbody>
                {files.map((file) => {
                  const isSelected = selected?.name === file.name
                  const confirming = confirmDelete === file.name
                  return (
                    <tr
                      key={`${file.category}/${file.name}`}
                      className={cn(
                        'border-b border-border/70 last:border-0',
                        isSelected && 'bg-accent/10',
                      )}
                    >
                      <td className="max-w-[320px] truncate px-2 py-1.5 font-mono text-[11px] text-fg">
                        {file.name}
                      </td>
                      <td className="px-2 py-1.5 font-mono text-[10px] text-muted">
                        {formatBytes(file.size)}
                      </td>
                      <td className="px-2 py-1.5 text-[10px] text-muted">
                        {file.mtime ? new Date(file.mtime).toLocaleString(language) : '—'}
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-pressed={isSelected}
                            onClick={() => setSelected(isSelected ? null : file)}
                          >
                            {isSelected ? t('audio.selected') : t('audio.select')}
                          </Button>
                          {file.category === 'songs' ? (
                            confirming ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  loading={deleteMutation.isPending}
                                  onClick={() => deleteMutation.mutate(file)}
                                >
                                  {t('audio.deleteConfirm')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setConfirmDelete(null)}
                                >
                                  {t('common.cancel')}
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                                onClick={() => setConfirmDelete(file.name)}
                              >
                                {t('common.delete')}
                              </Button>
                            )
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {selected ? (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/40 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 truncate font-mono text-[11px] text-fg">{selected.name}</span>
              <span className="text-[10px] text-muted">{t('audio.waveform')}</span>
            </div>
            <WaveformPlayer
              src={selected.url}
              peaks={peaksQuery.data ? normalizePeaks(peaksQuery.data).peaks : undefined}
              downloadName={selected.name.split('/').pop()}
              label={selected.name}
            />
            {peaksQuery.isError ? (
              <p className="text-[10px] text-warning">{t('audio.peaksFailed')}</p>
            ) : null}
          </div>
        ) : (
          <p className="text-[10px] text-muted">{t('audio.selectHint')}</p>
        )}
      </div>
    </Panel>
  )
}
