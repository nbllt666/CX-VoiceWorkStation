/**
 * 歌曲合成对话框：SVC 模型 / 说话人 / 转调 / 歌声与伴奏增益。
 */
import { useEffect, useState } from 'react'
import { Sparkles, X } from 'lucide-react'
import { Button, Input } from '@/components/ui'
import { useI18n } from '@/i18n'
import type { SvcModel } from '@/api/types'

export interface SynthesizeParams {
  svc_model?: string
  speaker_id?: number
  transpose?: number
  vocal_gain?: number
  accompaniment_gain?: number
}

export interface SynthesizeDialogProps {
  open: boolean
  title?: string
  models: SvcModel[]
  submitting?: boolean
  onClose: () => void
  onSubmit: (params: SynthesizeParams) => void
}

export function SynthesizeDialog({
  open,
  title,
  models,
  submitting = false,
  onClose,
  onSubmit,
}: SynthesizeDialogProps) {
  const { t } = useI18n()
  const [model, setModel] = useState('')
  const [speakerId, setSpeakerId] = useState(0)
  const [transpose, setTranspose] = useState(0)
  const [vocalGain, setVocalGain] = useState(1)
  const [accompanimentGain, setAccompanimentGain] = useState(0.8)

  useEffect(() => {
    if (!open) return
    setModel('')
    setSpeakerId(0)
    setTranspose(0)
    setVocalGain(1)
    setAccompanimentGain(0.8)
  }, [open])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('compose.synthesis')}
        className="w-full max-w-md rounded-lg border border-border bg-surface p-4 shadow-pop"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-fg">{t('compose.synthesis')}</h2>
            {title ? <p className="mt-0.5 text-[11px] text-muted">{title}</p> : null}
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-surface-2 hover:text-fg"
            onClick={onClose}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-[11px] text-muted">
            {t('compose.svcModel')}
            <select
              aria-label={t('compose.svcModel')}
              value={model}
              className="h-8 rounded border border-border bg-surface px-2 text-xs text-fg"
              onChange={(event) => setModel(event.target.value)}
            >
              <option value="">{t('compose.svcNone')}</option>
              {models.map((item) => (
                <option key={item.path} value={item.path}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <Input
              label={t('compose.speaker')}
              type="number"
              min={0}
              step={1}
              value={speakerId}
              className="h-8 text-xs"
              onChange={(event) => setSpeakerId(Number(event.target.value) || 0)}
            />
            <Input
              label={t('compose.transpose')}
              type="number"
              step={1}
              value={transpose}
              className="h-8 text-xs"
              onChange={(event) => setTranspose(Number(event.target.value) || 0)}
            />
            <Input
              label={t('compose.vocalGain')}
              type="number"
              min={0}
              step={0.1}
              value={vocalGain}
              className="h-8 text-xs"
              onChange={(event) => setVocalGain(Number(event.target.value) || 0)}
            />
            <Input
              label={t('compose.accompanimentGain')}
              type="number"
              min={0}
              step={0.1}
              value={accompanimentGain}
              className="h-8 text-xs"
              onChange={(event) => setAccompanimentGain(Number(event.target.value) || 0)}
            />
          </div>

          <div className="mt-1 flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={submitting}
              iconLeft={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() =>
                onSubmit({
                  svc_model: model,
                  speaker_id: speakerId,
                  transpose,
                  vocal_gain: vocalGain,
                  accompaniment_gain: accompanimentGain,
                })
              }
            >
              {t('compose.submitSynthesis')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
