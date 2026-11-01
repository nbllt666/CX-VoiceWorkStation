export { AudioTimelinePanel } from './AudioTimelinePanel'
export type { AudioTimelinePanelProps } from './AudioTimelinePanel'
export { TimelineEditor, AUDIO_ACCEPT } from './TimelineEditor'
export type { TimelineEditorProps } from './TimelineEditor'
export { TimelineRuler } from './TimelineRuler'
export type { TimelineRulerProps } from './TimelineRuler'
export { ClipWaveform } from './ClipWaveform'
export type { ClipWaveformProps } from './ClipWaveform'
export {
  TIMELINE_HEADER_WIDTH,
  TIMELINE_TRACK_HEIGHT,
  TimelineEmptyTracks,
  TrackHeader,
  TrackLane,
} from './TimelineTrackRow'

export { timelineApi, mixdownAudioUrl, projectAssetUrl, projectPeaksUrl, encodePath } from './api'
export type { TimelineApi, CreateProjectInput, UploadAssetInput } from './api'

export { useProjectStore, resetTimelineStore, initialTimelineData, selectActiveClip } from './useProjectStore'
export type { TimelineStoreState } from './useProjectStore'
export { clearPeaksCache, useAssetPeaks } from './useAssetPeaks'

export { buildClipPlaybackPlan, playbackDuration, TimelinePlayer, useTimelinePlayer } from './playback'
export type { ClipPlaybackPlan, PlayOptions, TimelinePlayerDeps, TimelinePlayerState } from './playback'

export {
  buildRecordedTake,
  createRecorderSession,
  extensionForMimeType,
  isRecorderFallback,
  isRecorderSupported,
  pickRecorderMimeType,
  recorderFallback,
  RecorderSession,
} from './recorder'
export type { RecordedTake, RecorderDeps, RecorderFallback, RecorderFallbackReason } from './recorder'

export { isTerminalStatus, normalizeProgress, pollMixdownTask } from './mixdown'
export type { MixdownPollOptions } from './mixdown'

export { buildProjectPutPayload, deriveProjectSummary, timelineDuration } from './model'

export type {
  AudioProject,
  ClipPatch,
  MixdownAccepted,
  MixdownTask,
  MixdownViewState,
  ProjectSummary,
  ProjectUpdatePayload,
  SelectedClipRef,
  TimelineAsset,
  TimelineClip,
  TimelineTrack,
  TimelineTrackType,
  WaveformPeaks,
} from './types'
