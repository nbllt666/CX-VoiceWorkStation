/**
 * 零样本引擎的音色来源选择：音色卡列表 或 临时上传参考音频。
 *
 * 音色卡优先（voice_ref_id）；临时上传得到 reference_audio_path。
 */
import { useId, useState } from 'react'
import { Upload } from 'lucide-react'
import { audioApi } from '@/api/audio'
import { useVoiceRefsQuery } from '@/api/queries'
import { Loading } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import { AUDIO_ACCEPT, validateAudioFile } from '@/components/audio/AudioUploader'
import { useI18n } from '@/i18n'

export interface VoiceRefChoice {
  voiceRefId: string
  referenceAudioPath: string
}

export interface VoiceRefSelectProps {
  id?: string
  label?: string
  value: VoiceRefChoice
  onChange: (value: VoiceRefChoice) => void
  disabled?: boolean
}

export function VoiceRefSelect({
  id,
  label,
  value,
  onChange,
  disabled = false,
}: VoiceRefSelectProps) {
  const { t } = useI18n()
  const generatedId = useId()
  const selectId = id ?? generatedId
  const query = useVoiceRefsQuery()
  const cards = query.data?.items ?? []
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const uploadReference = async (file: File) => {
    const validation = validateAudioFile(file)
    if (!validation.ok) {
      setError(t('upload.needFile'))
      return
    }
    setUploading(true)
    setError(null)
    try {
      const result = await audioApi.upload(file)
      onChange({ voiceRefId: '', referenceAudioPath: result.audio_path })
    } catch (uploadError) {
      setError(describeApiError(uploadError, t('upload.failed')))
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="voice-ref-select">
      <label htmlFor={selectId} className="text-xs font-medium text-muted">
        {label ?? t('svc.voiceRef')}
      </label>

      {query.isPending ? (
        <Loading label={t('common.loading')} />
      ) : query.isError ? (
        <p role="alert" className="text-[11px] text-danger">
          {t('svc.voiceRefLoadFailed')}
        </p>
      ) : (
        <select
          id={selectId}
          value={value.voiceRefId}
          disabled={disabled || uploading}
          className="h-9 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg disabled:cursor-not-allowed disabled:opacity-60"
          onChange={(event) =>
            onChange({ voiceRefId: event.target.value, referenceAudioPath: '' })
          }
        >
          <option value="">{t('svc.chooseVoiceRef')}</option>
          {cards.map((card) => (
            <option key={card.id} value={card.id}>
              {card.name} · {t('svc.qualityShort', { score: Math.round(card.quality?.score ?? 0) })}
            </option>
          ))}
        </select>
      )}

      {cards.length === 0 && !query.isPending && !query.isError ? (
        <p className="text-[10px] text-muted">{t('svc.noVoiceRefs')}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <label
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded border border-border bg-surface-2 px-2 text-[10px] text-fg hover:bg-surface-3"
          title={t('svc.tempReferenceHint')}
        >
          <Upload className="h-3 w-3" aria-hidden="true" />
          {uploading ? t('upload.uploading') : t('svc.tempReference')}
          <input
            type="file"
            accept={AUDIO_ACCEPT}
            className="hidden"
            aria-label={t('svc.tempReferenceUpload')}
            disabled={disabled || uploading}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void uploadReference(file)
            }}
          />
        </label>
        {value.referenceAudioPath ? (
          <span className="break-all font-mono text-[10px] text-success">
            {t('svc.tempReferenceReady')}: {value.referenceAudioPath}
          </span>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
