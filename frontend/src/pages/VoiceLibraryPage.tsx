/**
 * 音色库页面（Task 6）：列表（标签/质量分/音域）、上传建卡、试听（preview.wav）、
 * A/B 双引擎试听与评分、导出/导入、删除。
 */
import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Download,
  FolderInput,
  MicVocal,
  Play,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import { audioApi } from '@/api/audio'
import { queryKeys, useSvcEnginesQuery, useVoiceRefsQuery } from '@/api/queries'
import { voiceRefsApi } from '@/api/voiceRefs'
import type { SvcEngine, VoiceRefSummary } from '@/api/types'
import { AUDIO_ACCEPT, validateAudioFile } from '@/components/audio/AudioUploader'
import { EngineSelect } from '@/components/svc/EngineSelect'
import { Button, Empty, Input, Loading, Panel } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import { useToastStore } from '@/stores/toastStore'
import { PageShell } from './PageShell'

const IMPORT_ACCEPT = '.cxvoice,.cxvoicelib'

function rangeLabel(card: VoiceRefSummary): string {
  const pitch = card.pitch
  if (!pitch) return '—'
  return `${Math.round(pitch.p10_hz)}–${Math.round(pitch.p90_hz)} Hz`
}

function scoreTone(score: number): string {
  if (score >= 80) return 'text-success'
  if (score >= 60) return 'text-warning'
  return 'text-danger'
}

/**
 * 音色库主页面。
 */
export function VoiceLibraryPage() {
  const { t } = useI18n()
  const notify = useToastStore((state) => state.notify)
  const queryClient = useQueryClient()
  const refsQuery = useVoiceRefsQuery()
  const [importing, setImporting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [abCardId, setAbCardId] = useState<string | null>(null)

  const cards = refsQuery.data?.items ?? []

  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.voiceRefs() })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => voiceRefsApi.remove(id),
    onSuccess: async () => {
      await invalidate()
      notify('success', t('voices.deleteSuccess'))
    },
    onError: (error) => notify('error', t('voices.deleteFailed'), describeApiError(error, t('common.error'))),
    onSettled: () => setDeletingId(null),
  })

  return (
    <PageShell
      title={t('voices.title')}
      description={t('voices.subtitle')}
      actions={
        <Button
          size="sm"
          variant="secondary"
          iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          loading={refsQuery.isFetching}
          onClick={() => void refsQuery.refetch()}
        >
          {t('common.refresh')}
        </Button>
      }
    >
      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel
          title={t('voices.title')}
          subtitle={
            cards.length > 0 ? t('voices.count', { count: cards.length }) : t('voices.subtitle')
          }
        >
          {refsQuery.isPending ? (
            <Loading label={t('common.loading')} />
          ) : refsQuery.isError ? (
            <Empty
              title={t('voices.loadFailed')}
              description={describeApiError(refsQuery.error, t('common.error'))}
              action={
                <Button size="sm" onClick={() => void refsQuery.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            />
          ) : cards.length === 0 ? (
            <Empty
              icon={<MicVocal className="h-8 w-8" aria-hidden="true" />}
              title={t('voices.empty')}
              description={t('voices.emptyDesc')}
            />
          ) : (
            <ul className="flex flex-col gap-2" aria-label={t('voices.title')}>
              {cards.map((card) => {
                const score = Math.round(card.quality?.score ?? 0)
                return (
                  <li
                    key={card.id}
                    data-testid={`voice-card-${card.id}`}
                    className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/40 p-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-fg">{card.name}</p>
                        <p className="font-mono text-[10px] text-muted">{card.id}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn('text-[11px] font-semibold', scoreTone(score))}
                          title={card.quality?.issues?.join('; ') || undefined}
                        >
                          {t('voices.qualityScore', { score })}
                        </span>
                        <a
                          href={voiceRefsApi.exportUrl(card.id)}
                          download
                          className="inline-flex items-center gap-1 text-[10px] text-accent hover:underline"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          {t('voices.export')}
                        </a>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-[10px]"
                          iconLeft={<Play className="h-3 w-3" aria-hidden="true" />}
                          aria-label={t('voices.abNamed', { name: card.name })}
                          onClick={() => setAbCardId((current) => (current === card.id ? null : card.id))}
                        >
                          {t('voices.ab')}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          className="h-6 px-1.5 text-[10px]"
                          loading={deletingId === card.id}
                          aria-label={t('voices.delete')}
                          iconLeft={<Trash2 className="h-3 w-3" aria-hidden="true" />}
                          onClick={() => {
                            setDeletingId(card.id)
                            deleteMutation.mutate(card.id)
                          }}
                        >
                          {t('common.delete')}
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted">
                      <span>{t('voices.range')}: <span className="font-mono text-fg">{rangeLabel(card)}</span></span>
                      <span>
                        {t('voices.median')}:{' '}
                        <span className="font-mono text-fg">
                          {card.pitch?.median_hz ? `${Math.round(card.pitch.median_hz)} Hz` : '—'}
                        </span>
                      </span>
                      <span>
                        {t('voices.engines')}:{' '}
                        <span className="font-mono text-fg">{card.engines?.join(', ') || '—'}</span>
                      </span>
                    </div>

                    {card.tags.length > 0 ? (
                      <ul className="flex flex-wrap gap-1" aria-label={t('voices.tags')}>
                        {card.tags.map((tag) => (
                          <li
                            key={tag}
                            className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-muted"
                          >
                            {tag}
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] text-muted">{t('voices.preview')}</span>
                      <audio
                        controls
                        preload="none"
                        src={voiceRefsApi.previewUrl(card.id)}
                        aria-label={`${t('voices.preview')} ${card.name}`}
                        className="h-8 w-full"
                        data-testid={`voice-preview-${card.id}`}
                      />
                    </div>

                    {abCardId === card.id ? <VoiceRefAbPanel card={card} onClose={() => setAbCardId(null)} /> : null}
                  </li>
                )
              })}
            </ul>
          )}
        </Panel>

        <div className="flex flex-col gap-3">
          <CreateVoiceRefPanel />
          <Panel title={t('voices.import')}>
            <div className="flex flex-col gap-2">
              <p className="text-[10px] leading-4 text-muted">{t('voices.importHint')}</p>
              <label className="inline-flex h-8 w-fit cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-xs text-fg hover:bg-surface-3">
                <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                {importing ? t('voices.importing') : t('voices.importPick')}
                <input
                  type="file"
                  accept={IMPORT_ACCEPT}
                  className="hidden"
                  aria-label={t('voices.importFile')}
                  disabled={importing}
                  onChange={async (event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (!file) return
                    setImporting(true)
                    try {
                      const result = await voiceRefsApi.importFile(file)
                      await invalidate()
                      notify('success', t('voices.importSuccess', { count: result.imported?.length ?? 0 }))
                    } catch (error) {
                      notify('error', t('voices.importFailed'), describeApiError(error, t('common.error')))
                    } finally {
                      setImporting(false)
                    }
                  }}
                />
              </label>
            </div>
          </Panel>
        </div>
      </div>
    </PageShell>
  )
}

function CreateVoiceRefPanel() {
  const { t } = useI18n()
  const notify = useToastStore((state) => state.notify)
  const queryClient = useQueryClient()
  const nameId = useId()
  const tagsId = useId()
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [tags, setTags] = useState('')
  const [error, setError] = useState<string | null>(null)

  const createMutation = useMutation({
    mutationFn: () => {
      if (!file) throw new Error(t('voices.needFile'))
      return voiceRefsApi.create(file, { name, tags })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.voiceRefs() })
      notify('success', t('voices.createSuccess'))
      setFile(null)
      setName('')
      setTags('')
      setError(null)
    },
    onError: (mutationError) => {
      setError(describeApiError(mutationError, t('voices.createFailed')))
    },
  })

  return (
    <Panel title={t('voices.create')}>
      <div className="flex flex-col gap-2">
        <label className="inline-flex h-8 w-fit cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-xs text-fg hover:bg-surface-3">
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          {file ? file.name : t('voices.pickFile')}
          <input
            type="file"
            accept={AUDIO_ACCEPT}
            className="hidden"
            aria-label={t('voices.uploadFile')}
            onChange={(event) => {
              const next = event.target.files?.[0] ?? null
              event.target.value = ''
              if (!next) return
              const validation = validateAudioFile(next)
              if (!validation.ok) {
                setFile(null)
                setError(
                  validation.reason === 'extension'
                    ? t('upload.invalidExtension', { ext: validation.extension ?? '' })
                    : validation.reason === 'size'
                      ? t('upload.tooLarge', { size: next.size, max: 50 * 1024 * 1024 })
                      : t('upload.emptyFile'),
                )
                return
              }
              setError(null)
              setFile(next)
            }}
          />
        </label>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-xs font-medium text-muted">
            {t('voices.name')}
          </label>
          <input
            id={nameId}
            value={name}
            placeholder={t('voices.namePlaceholder')}
            onChange={(event) => setName(event.target.value)}
            className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={tagsId} className="text-xs font-medium text-muted">
            {t('voices.tags')}
          </label>
          <input
            id={tagsId}
            value={tags}
            placeholder={t('voices.tagsPlaceholder')}
            onChange={(event) => setTags(event.target.value)}
            className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg"
          />
        </div>

        {error ? (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        ) : null}

        <Button
          size="sm"
          variant="primary"
          loading={createMutation.isPending}
          disabled={!file}
          iconLeft={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => createMutation.mutate()}
        >
          {createMutation.isPending ? t('voices.creating') : t('voices.createSubmit')}
        </Button>
      </div>
    </Panel>
  )
}

/**
 * 后端 `/api/audio-files` 的受控类别白名单
 * （与 `workstation/api/protocol_status.py` 的 `_AUDIO_CATEGORIES` 同源）。
 */
const AUDIO_FILE_CATEGORIES = [
  'songs',
  'svc-results',
  'duet',
  'projects',
  // A/B 试听产物 data/voice_refs/ab/<job>/{A,B}.wav（14#C-1 残余）
  'voice_refs',
] as const

function encodeMediaPath(value: string): string {
  return value
    .split('/')
    .filter((segment) => segment && segment !== '.')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/**
 * 音频路径 → 可播放 URL（不得把 `C:\...` 直接塞进 `<audio src>`）。
 *
 * - `http(s)://`：原样（外部源）；
 * - `/api/`、`/ui/` 开头：原样（后端已给的站内相对路径）；
 * - 文件系统路径（绝对或相对）：按受控类别根转成站内代理
 *   `/api/audio-files/<category>/<rel>`，类别取路径中**最后**一次出现的
 *   `/<category>/`（避免同名目录误判）；
 * - 其余 `/` 开头：原样（同源相对路径的既有约定）；
 * - 不在任何受控类别内：返回 `null`（调用方不渲染播放器，仅展示路径）。
 */
export function mediaUrlForPath(value: string | undefined | null): string | null {
  const raw = value?.trim()
  if (!raw) return null
  if (/^https?:\/\//i.test(raw)) return raw
  if (raw.startsWith('/api/') || raw.startsWith('/ui/')) return raw

  const normalized = raw.replace(/\\/g, '/')
  for (const category of AUDIO_FILE_CATEGORIES) {
    const marker = `/${category}/`
    const index = normalized.lastIndexOf(marker)
    if (index < 0) continue
    const relative = encodeMediaPath(normalized.slice(index + marker.length))
    if (!relative) continue
    return `/api/audio-files/${category}/${relative}`
  }
  if (normalized.startsWith('/')) return raw
  return null
}

interface VoiceRefAbPanelProps {
  card: VoiceRefSummary
  onClose: () => void
}

function VoiceRefAbPanel({ card, onClose }: VoiceRefAbPanelProps) {
  const { t } = useI18n()
  const enginesQuery = useSvcEnginesQuery()
  const engines: SvcEngine[] = enginesQuery.data?.engines ?? []
  const defaultEngine = enginesQuery.data?.default_engine || 'sovits_svc'
  const [engineA, setEngineA] = useState('')
  const [engineB, setEngineB] = useState('')
  const [audioPath, setAudioPath] = useState('')
  const [uploading, setUploading] = useState(false)
  const [ratingA, setRatingA] = useState(0)
  const [ratingB, setRatingB] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const effectiveA = engineA || defaultEngine
  const effectiveB = engineB || engines.find((engine) => engine.id !== effectiveA)?.id || defaultEngine
  const engineAInfo = engines.find((engine) => engine.id === effectiveA)
  const engineBInfo = engines.find((engine) => engine.id === effectiveB)
  const enginesUsable =
    Boolean(engineAInfo?.ready) &&
    Boolean(engineBInfo?.ready) &&
    effectiveA !== effectiveB
  const canRun = Boolean(audioPath) && enginesUsable && !uploading

  const abMutation = useMutation({
    mutationFn: () =>
      voiceRefsApi.ab(card.id, {
        audio_path: audioPath,
        engine_a: effectiveA,
        engine_b: effectiveB,
        ratings: { A: ratingA, B: ratingB },
      }),
    onError: (mutationError) => setError(describeApiError(mutationError, t('voices.abFailed'))),
  })

  const job = abMutation.data?.ab

  return (
    <div
      className="mt-1 flex flex-col gap-2 rounded-md border border-accent/40 bg-accent/5 p-2.5"
      aria-label={t('voices.abNamed', { name: card.name })}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-fg">{t('voices.abTitle', { name: card.name })}</span>
        <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <EngineSelect
          id={`ab-engine-a-${card.id}`}
          label={t('voices.abEngineA')}
          value={effectiveA}
          onChange={setEngineA}
        />
        <EngineSelect
          id={`ab-engine-b-${card.id}`}
          label={t('voices.abEngineB')}
          value={effectiveB}
          onChange={setEngineB}
        />
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted">{t('voices.abInputAudio')}</span>
          <label className="inline-flex h-8 w-fit cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-xs text-fg hover:bg-surface-3">
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            {uploading ? t('upload.uploading') : t('voices.abPickAudio')}
            <input
              type="file"
              accept={AUDIO_ACCEPT}
              className="hidden"
              aria-label={t('voices.abInputUpload')}
              disabled={uploading}
              onChange={async (event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (!file) return
                setUploading(true)
                setError(null)
                try {
                  const result = await audioApi.upload(file)
                  setAudioPath(result.audio_path)
                } catch (uploadError) {
                  setError(describeApiError(uploadError, t('upload.failed')))
                } finally {
                  setUploading(false)
                }
              }}
            />
          </label>
        </div>
        <Input
          label={t('voices.ratingA')}
          type="number"
          min={0}
          max={5}
          value={ratingA}
          className="w-24"
          onChange={(event) => setRatingA(Math.min(5, Math.max(0, Number(event.target.value) || 0)))}
        />
        <Input
          label={t('voices.ratingB')}
          type="number"
          min={0}
          max={5}
          value={ratingB}
          className="w-24"
          onChange={(event) => setRatingB(Math.min(5, Math.max(0, Number(event.target.value) || 0)))}
        />
      </div>

      {audioPath ? (
        <p className="break-all font-mono text-[10px] text-muted">
          {t('upload.audioPath')}: {audioPath}
        </p>
      ) : null}

      {engineAInfo && engineBInfo && effectiveA === effectiveB ? (
        <p className="text-[10px] text-warning">{t('voices.abDifferentEngines')}</p>
      ) : null}
      {engineAInfo && engineBInfo && (!engineAInfo.ready || !engineBInfo.ready) ? (
        <p className="text-[10px] text-warning">{t('voices.abNotReady')}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          loading={abMutation.isPending}
          disabled={!canRun}
          onClick={() => {
            setError(null)
            abMutation.mutate()
          }}
        >
          {abMutation.isPending ? t('voices.abRunning') : t('voices.abRun')}
        </Button>
        {!audioPath ? <span className="text-[10px] text-warning">{t('voices.abNeedAudio')}</span> : null}
      </div>

      {error ? (
        <p role="alert" className="break-words text-[11px] text-danger">
          {error}
        </p>
      ) : null}

      {job ? (
        <div className="flex flex-col gap-1.5 rounded border border-border bg-surface p-2">
          <p className="text-[11px] font-medium text-fg">{t('voices.abResult')}</p>
          {(['A', 'B'] as const).map((label) => {
            const value = job.files?.[label]
            const url = mediaUrlForPath(value)
            return (
              <div key={label} className="flex flex-col gap-1">
                <span className="text-[10px] text-muted">
                  {label}:{' '}
                  <span className="font-mono">
                    {job.engines?.[label]} · {value ?? '—'}
                  </span>
                </span>
                {url ? (
                  <audio
                    controls
                    preload="none"
                    src={url}
                    aria-label={`${t('voices.abResult')} ${label}`}
                    data-testid={`ab-audio-${label}`}
                    className="h-8 w-full"
                  />
                ) : null}
              </div>
            )
          })}
          {job.ratings ? (
            <p className="text-[10px] text-muted">
              {t('voices.ratingA')} {job.ratings.A ?? 0} · {t('voices.ratingB')} {job.ratings.B ?? 0}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
