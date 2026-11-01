import { Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useCreateDraft } from '@/hooks/useCreateDraft'
import { useComposerCommands } from '@/features/compose/useComposerCommands'
import { TrackEditor } from '@/features/compose/TrackEditor'
import type { TrackAddInput } from '@/features/compose/TrackEditor'
import type { CommandCall } from '@/features/compose/music/commands'
import {
  buildAddTrackCommand,
  buildAppendEventCommand,
  buildArrangeCommand,
  buildRemoveTrackCommand,
  buildSetInstrumentCommand,
  buildSetMixCommand,
  buildSetModeCommand,
} from '@/features/compose/music/commands'

export function TracksPanel() {
  const { t } = useI18n()
  const score = useComposerStore((state) => state.score)
  const version = useComposerStore((state) => state.version)
  const selection = useComposerStore((state) => state.selection)
  const selectTrack = useComposerStore((state) => state.selectTrack)
  const createDraft = useCreateDraft()
  const commands = useComposerCommands()

  const exec = (call: CommandCall) => commands.dispatch(call.command, call.args)

  const handleAddTrack = async (input: TrackAddInput) => {
    const result = await exec(buildAddTrackCommand(input))
    const trackId = result?.result?.track_id
    if (trackId && input.mode === 'auto') {
      await exec(buildArrangeCommand(trackId, input.style))
    }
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
        selectedTrackId={score ? selection.trackId : null}
        disabled={!score || commands.busy}
        onSelectTrack={selectTrack}
        onAddTrack={(input) => void handleAddTrack(input)}
        onRemoveTrack={(trackId) => {
          void exec(buildRemoveTrackCommand(trackId))
          if (selection.trackId === trackId) selectTrack('melody')
        }}
        onSetInstrument={(trackId, program) =>
          void exec(buildSetInstrumentCommand(trackId, program))
        }
        onSetMode={(trackId, mode) => void exec(buildSetModeCommand(trackId, mode))}
        onArrange={(trackId, style) => void exec(buildArrangeCommand(trackId, style))}
        onSetMix={(trackId, patch) => void exec(buildSetMixCommand(trackId, patch))}
        onAddDrumHit={(trackId, drumKey) => {
          const track = score?.accompaniment_tracks?.find((item) => item.id === trackId)
          if (track) void exec(buildAppendEventCommand(track, drumKey, 1))
        }}
        onCreateDraft={() => void createDraft()}
      />
    </Panel>
  )
}
