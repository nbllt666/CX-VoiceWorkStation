import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { FileAudio, Upload } from 'lucide-react'
import { audioApi } from '@/api/audio'
import type { AudioUploadResult } from '@/api/types'
import { Button } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import { formatBytes } from './audioFileModel'
import { cn } from '@/lib/cn'

/**
 * 前端音频扩展名的**唯一真相源**（13#4）。
 *
 * 与后端 `workstation/services/uploads.py` 的两组集合一一对应：
 * - `DECODABLE_AUDIO_EXTENSIONS` ↔ `DECODABLE_AUDIO_SUFFIXES`：可直接送推理/播放的容器，
 *   即 `/api/audio-uploads` 收的那一组（用户上传入口）；
 * - `SUPPORTED_AUDIO_EXTENSIONS` ↔ `SUPPORTED_AUDIO_SUFFIXES`：后端全部可接收（工程素材
 *   导入 `/api/projects/{id}/assets` 收全集，webm/opus 等由 ffmpeg 转码）。
 *
 * 其它模块（时间线导入等）必须从这里引用，**禁止**再各写一份扩展名字面量。
 */
export const DECODABLE_AUDIO_EXTENSIONS = ['.wav', '.mp3', '.flac', '.ogg', '.m4a'] as const
export const SUPPORTED_AUDIO_EXTENSIONS = [
  '.wav',
  '.mp3',
  '.flac',
  '.ogg',
  '.m4a',
  '.webm',
  '.opus',
  '.oga',
  '.aac',
] as const
/** 兼容旧名：上传入口（翻唱/A-B/音色库）使用的可解码子集。 */
export const AUDIO_EXTENSIONS = DECODABLE_AUDIO_EXTENSIONS
export const AUDIO_ACCEPT = DECODABLE_AUDIO_EXTENSIONS.join(',')
export const SUPPORTED_AUDIO_ACCEPT = SUPPORTED_AUDIO_EXTENSIONS.join(',')
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024

export type AudioValidationReason = 'extension' | 'size' | 'empty'

export interface AudioValidation {
  ok: boolean
  reason?: AudioValidationReason
  extension?: string
}

/** 前端预校验（后端仍会二次校验扩展名与大小）。 */
export function validateAudioFile(
  file: File,
  maxBytes: number = MAX_AUDIO_BYTES,
): AudioValidation {
  const name = file.name ?? ''
  const dotIndex = name.lastIndexOf('.')
  const extension = dotIndex >= 0 ? name.slice(dotIndex).toLowerCase() : ''
  if (!(AUDIO_EXTENSIONS as readonly string[]).includes(extension)) {
    return { ok: false, reason: 'extension', extension: extension || '(none)' }
  }
  if (file.size === 0) return { ok: false, reason: 'empty' }
  if (file.size > maxBytes) return { ok: false, reason: 'size' }
  return { ok: true, extension }
}

export interface AudioUploaderProps {
  onUploaded?: (result: AudioUploadResult | null) => void
  disabled?: boolean
  className?: string
}

function createObjectUrl(file: File): string | null {
  if (typeof URL.createObjectURL !== 'function') return null
  return URL.createObjectURL(file)
}

function revokeObjectUrl(url: string | null): void {
  if (!url) return
  if (typeof URL.revokeObjectURL !== 'function') return
  URL.revokeObjectURL(url)
}

/**
 * 受控音频上传（T8）：扩展名/大小预校验 → POST /api/audio-uploads →
 * 展示服务端 audio_path（可直接作为分析/推理入参）+ 本地原始文件试听。
 */
export function AudioUploader({ onUploaded, disabled = false, className }: AudioUploaderProps) {
  const { t } = useI18n()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<AudioUploadResult | null>(null)

  useEffect(
    () => () => {
      revokeObjectUrl(previewUrl)
    },
    [previewUrl],
  )

  const upload = useMutation({
    mutationFn: (nextFile: File) => audioApi.upload(nextFile),
    onSuccess: (data) => {
      setResult(data)
      setError(null)
      onUploaded?.(data)
    },
    onError: (mutationError) => {
      setResult(null)
      onUploaded?.(null)
      setError(describeApiError(mutationError, t('upload.failed')))
    },
  })

  const selectFile = (nextFile: File | null) => {
    upload.reset()
    setResult(null)
    onUploaded?.(null)
    setError(null)
    setFile(nextFile)
    revokeObjectUrl(previewUrl)
    setPreviewUrl(nextFile ? createObjectUrl(nextFile) : null)

    if (!nextFile) {
      setError(t('upload.needFile'))
      return
    }

    const validation = validateAudioFile(nextFile)
    if (!validation.ok) {
      if (validation.reason === 'extension') {
        setError(t('upload.invalidExtension', { ext: validation.extension ?? '' }))
      } else if (validation.reason === 'size') {
        setError(
          t('upload.tooLarge', {
            size: formatBytes(nextFile.size),
            max: formatBytes(MAX_AUDIO_BYTES),
          }),
        )
      } else {
        setError(t('upload.emptyFile'))
      }
      return
    }

    upload.mutate(nextFile)
  }

  const uploading = upload.isPending

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <input
        ref={inputRef}
        type="file"
        accept={AUDIO_ACCEPT}
        className="hidden"
        aria-label={t('upload.choose')}
        disabled={disabled || uploading}
        onChange={(event) => {
          const nextFile = event.target.files?.[0] ?? null
          selectFile(nextFile)
          // 允许再次选择同名文件
          event.target.value = ''
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          loading={uploading}
          disabled={disabled}
          iconLeft={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? t('upload.uploading') : file ? t('upload.change') : t('upload.choose')}
        </Button>
        <span className="text-[10px] text-muted">
          {t('upload.hint', { max: formatBytes(MAX_AUDIO_BYTES) })}
        </span>
      </div>

      {file ? (
        <div className="rounded-md border border-border bg-surface-2/50 p-2.5">
          <div className="flex items-center gap-2">
            <FileAudio className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg">{file.name}</span>
            <span className="shrink-0 font-mono text-[10px] text-muted">{formatBytes(file.size)}</span>
          </div>

          {previewUrl ? (
            <div className="mt-2 flex flex-col gap-1">
              <span className="text-[10px] font-medium text-muted">{t('upload.localPreview')}</span>
              <audio controls preload="metadata" src={previewUrl} className="h-8 w-full" />
              <span className="text-[10px] text-muted/80">{t('upload.localPreviewHint')}</span>
            </div>
          ) : null}

          {result ? (
            <div className="mt-2 rounded border border-success/40 bg-success/10 p-2">
              <span className="text-[10px] font-medium text-success">{t('upload.success')}</span>
              <dl className="mt-1 flex flex-col gap-0.5">
                <dt className="text-[10px] text-muted">{t('upload.audioPath')}</dt>
                <dd className="break-all font-mono text-[10px] text-fg">{result.audio_path}</dd>
              </dl>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="break-words rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
