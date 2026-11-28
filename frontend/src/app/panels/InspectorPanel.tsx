import { useEffect, useState } from 'react'
import { Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { useComposerCommands } from '@/features/compose/useComposerCommands'
import { useSharedTransportOptional } from '@/features/compose/music/TransportProvider'
import { isLastMelodyNote } from '@/features/compose/music/scoreGuards'
import { InspectorEditor } from '@/features/compose/InspectorEditor'
import type { ValidationState } from '@/features/compose/ValidationPanel'
import type { CommandCall } from '@/features/compose/music/commands'
import {
  buildAddChordCommand,
  buildDeleteChordCommand,
  buildDeleteNoteCommand,
  buildSetLyricCommand,
  buildUpdateChordCommand,
  buildUpdateNoteCommand,
} from '@/features/compose/music/commands'

const EMPTY_VALIDATION: ValidationState = { valid: null, errors: [], checking: false }

export function InspectorPanel() {
  const { t } = useI18n()
  const score = useComposerStore((state) => state.score)
  const draftId = useComposerStore((state) => state.draftId)
  const selection = useComposerStore((state) => state.selection)
  const selectNote = useComposerStore((state) => state.selectNote)
  const commands = useComposerCommands()
  const transport = useSharedTransportOptional()
  const notify = useToastStore((state) => state.notify)
  const [validation, setValidation] = useState<ValidationState>(EMPTY_VALIDATION)

  useEffect(() => {
    setValidation(EMPTY_VALIDATION)
  }, [draftId])

  const exec = (call: CommandCall) => commands.dispatch(call.command, call.args)

  const handleValidate = async () => {
    setValidation((prev) => ({ ...prev, checking: true }))
    const result = await commands.dispatch('validate_draft')
    if (!result) {
      setValidation({ valid: null, errors: [], checking: false })
      return
    }
    if (result.success) {
      setValidation({
        valid: result.result?.valid ?? true,
        errors: result.result?.errors ?? [],
        checking: false,
      })
      return
    }
    setValidation({
      valid: false,
      errors: [result.error?.message ?? t('compose.validationFailed')],
      checking: false,
    })
  }

  return (
    <Panel
      title={t('workspace.inspector')}
      subtitle={
        selection.trackId === 'melody'
          ? score?.melody_name || t('compose.melodyTrack')
          : t('compose.selection')
      }
      contentClassName="flex flex-col gap-3 p-3"
    >
      <InspectorEditor
        score={score}
        selection={selection}
        disabled={commands.busy || Boolean(transport?.playing)}
        validation={validation}
        onValidate={() => void handleValidate()}
        onUpdateNote={(trackId, noteIndex, patch) =>
          void exec(buildUpdateNoteCommand(trackId, noteIndex, patch))
        }
        onSetLyric={(noteIndex, lyric) => void exec(buildSetLyricCommand(noteIndex, lyric))}
        onDeleteNote={(trackId, noteIndex) => {
          if (isLastMelodyNote(score, trackId, noteIndex)) {
            notify('warning', t('compose.keepOneMelodyNote'))
            return
          }
          void exec(buildDeleteNoteCommand(trackId, noteIndex))
          selectNote(trackId, null)
        }}
        onUpdateChord={(index, patch) => void exec(buildUpdateChordCommand(index, patch))}
        onDeleteChord={(index) => void exec(buildDeleteChordCommand(index))}
        onAddChord={(chord, beats) => void exec(buildAddChordCommand(chord, beats))}
      />
    </Panel>
  )
}
