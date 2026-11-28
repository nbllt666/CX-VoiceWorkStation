import { useState } from 'react'
import { Button, Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useComposerCommands } from '@/features/compose/useComposerCommands'
import { useSharedTransportOptional } from '@/features/compose/music/TransportProvider'
import { TrackEditor } from '@/features/compose/TrackEditor'
import type { TrackAddInput } from '@/features/compose/TrackEditor'
import type { CommandCall } from '@/features/compose/music/commands'
import {
  buildAddTrackCommand,
  buildAppendEventCommand,
  buildArrangeCommand,
  buildRemoveTrackCommand,
  buildRenameTrackCommand,
  buildSetInstrumentCommand,
  buildSetMixCommand,
  buildSetModeCommand,
} from '@/features/compose/music/commands'

interface PendingRemove {
  id: string
  name: string
  index: number
}

export function TracksPanel() {
  const { t } = useI18n()
  const score = useComposerStore((state) => state.score)
  const version = useComposerStore((state) => state.version)
  const selection = useComposerStore((state) => state.selection)
  const selectTrack = useComposerStore((state) => state.selectTrack)
  const commands = useComposerCommands()
  const transport = useSharedTransportOptional()
  const notify = useToastStore((state) => state.notify)
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(null)

  const exec = (call: CommandCall) => commands.dispatch(call.command, call.args)
  const hasChords = Boolean(score?.chords?.length)

  const warnNoChords = () => notify('warning', t('compose.arrangeNeedsChords'))

  const handleAddTrack = async (input: TrackAddInput) => {
    const result = await exec(buildAddTrackCommand(input))
    const trackId = result?.result?.track_id
    if (trackId) {
      // 新增后立即选中该轨，保证轨道/谱面/检查器联动
      selectTrack(trackId)
      if (input.mode === 'auto') {
        // 无和弦骨架时 auto 轨必然为空，直接提示而不是静默生成 0 事件
        if (!hasChords) {
          warnNoChords()
          return
        }
        await exec(buildArrangeCommand(trackId, input.style))
      }
    }
  }

  const handleArrange = (trackId: string, style?: string) => {
    if (!hasChords) {
      warnNoChords()
      return
    }
    void exec(buildArrangeCommand(trackId, style))
  }

  const handleConfirmRemove = async () => {
    if (!pendingRemove) return
    const { id, index } = pendingRemove
    setPendingRemove(null)
    await exec(buildRemoveTrackCommand(id))
    // 选择回退到删除位置附近的有效轨道；无伴奏轨时回到主旋律
    const state = useComposerStore.getState()
    const remaining = state.score?.accompaniment_tracks ?? []
    const stillExists =
      state.selection.trackId === 'melody' ||
      remaining.some((track) => track.id === state.selection.trackId)
    if (stillExists) return
    const fallback = remaining[Math.min(index, Math.max(0, remaining.length - 1))]
    selectTrack(fallback?.id ?? 'melody')
  }

  return (
    <Panel
      title={t('workspace.tracks')}
      subtitle={
        score ? `${score.title} · ${t('compose.version', { version })}` : t('compose.emptyTracks')
      }
      contentClassName="p-2"
    >
      <TrackEditor
        tracks={score?.accompaniment_tracks ?? []}
        melodyName={score?.melody_name}
        hasDraft={Boolean(score)}
        selectedTrackId={score ? selection.trackId : null}
        disabled={!score || commands.busy || Boolean(transport?.playing)}
        onSelectTrack={selectTrack}
        onAddTrack={(input) => void handleAddTrack(input)}
        onRemoveTrack={(trackId) => {
          const list = score?.accompaniment_tracks ?? []
          const index = list.findIndex((track) => track.id === trackId)
          const track = list[index]
          setPendingRemove({ id: trackId, name: track?.name ?? trackId, index })
        }}
        onRenameTrack={(trackId, name) => void exec(buildRenameTrackCommand(trackId, name))}
        onSetInstrument={(trackId, program) =>
          void exec(buildSetInstrumentCommand(trackId, program))
        }
        onSetMode={(trackId, mode) => void exec(buildSetModeCommand(trackId, mode))}
        onArrange={handleArrange}
        onSetMix={(trackId, patch) => void exec(buildSetMixCommand(trackId, patch))}
        onAddDrumHit={(trackId, drumKey) => {
          const track = score?.accompaniment_tracks?.find((item) => item.id === trackId)
          if (track) void exec(buildAppendEventCommand(track, drumKey, 1))
        }}
      />

      {pendingRemove ? (
        <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('compose.deleteTrackConfirmTitle')}
            data-testid="delete-track-dialog"
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4 shadow-xl"
          >
            <h2 className="text-sm font-semibold text-fg">{t('compose.deleteTrackConfirmTitle')}</h2>
            <p className="mt-2 text-[11px] leading-5 text-muted">
              {t('compose.deleteTrackConfirm', { name: pendingRemove.name })}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setPendingRemove(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => void handleConfirmRemove()}
                disabled={commands.busy}
              >
                {t('compose.deleteTrackConfirmYes')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </Panel>
  )
}
