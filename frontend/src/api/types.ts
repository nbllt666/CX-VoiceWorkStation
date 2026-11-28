/**
 * 后端 DTO 类型（与 workstation/api 及 contracts/ 冻结契约对齐）。
 *
 * 契约真源：contracts/score-v2.schema.json、contracts/command-protocol.schema.json。
 * 后端新增字段时先更新此文件，再由 openapi-typescript 生成结果做 diff 校验。
 */

// ---------------------------------------------------------------------------
// 歌谱与草稿命令总线
// ---------------------------------------------------------------------------

export interface ScoreNote {
  pitch: string
  beats: number
  /** 逐字歌词，空串表示延音 */
  lyric?: string
}

export interface ScoreChord {
  chord: string
  beats: number
}

export type TrackMode = 'auto' | 'manual'

export interface TrackEvent {
  pitch: string
  beats: number
  offset: number
  velocity?: number
}

export interface AccompanimentTrack {
  id: string
  name: string
  /** GM 音色号 0–127；-1 表示打击乐轨 */
  program: number
  mode: TrackMode
  style?: string
  volume?: number
  pan?: number
  events?: TrackEvent[]
}

export interface Score {
  title: string
  bpm: number
  time_signature?: string
  key?: string
  melody: ScoreNote[]
  chords?: ScoreChord[]
  accompaniment_tracks?: AccompanimentTrack[]
}

export type CommandName =
  | 'create_draft'
  | 'get_draft'
  | 'add_note'
  | 'update_note'
  | 'move_note'
  | 'delete_note'
  | 'set_lyric'
  | 'add_chord'
  | 'update_chord'
  | 'delete_chord'
  | 'add_track'
  | 'remove_track'
  | 'set_track_instrument'
  | 'set_track_mode'
  | 'rename_track'
  | 'arrange_track'
  | 'set_track_mix'
  | 'undo'
  | 'redo'
  | 'validate_draft'
  | 'submit_draft'

export interface CommandError {
  code: string
  message: string
  details?: Record<string, unknown>
}

export interface ValidateResult {
  valid: boolean
  errors?: string[]
}

export interface SubmitResult {
  task_id?: string
  song_id?: string
  status?: string
}

export interface CommandResultPayload {
  valid?: boolean
  errors?: string[]
  task_id?: string
  song_id?: string
  status?: string
  track_id?: string
  events?: TrackEvent[]
}

export interface CommandResult {
  success: boolean
  draft_id?: string
  version?: number
  snapshot?: Score
  changed_paths?: string[]
  result?: CommandResultPayload
  error?: CommandError
}

export interface DraftSummary {
  draft_id: string
  title: string
  version: number
  updated_at: string
}

export interface DraftListResponse {
  drafts: DraftSummary[]
}

// ---------------------------------------------------------------------------
// 歌曲合成与任务
// ---------------------------------------------------------------------------

export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed'
export type TaskStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export interface TaskStep {
  name: string
  status: TaskStepStatus
  error: string | null
  message: string
  started_at: string | null
  finished_at: string | null
}

export interface SynthesizeParams {
  svc_model?: string
  speaker_id?: number
  transpose?: number
  vocal_gain?: number
  accompaniment_gain?: number
  voice_bank?: string
}

export interface TaskInfo {
  version?: number
  song_id: string
  title: string
  status: TaskStatus
  stage?: string
  /** 0–1 */
  progress?: number
  error?: string | null
  created_at?: string
  finished_at?: string | null
  score?: Score | Record<string, unknown>
  params?: SynthesizeParams & Record<string, unknown>
  steps?: TaskStep[]
  files?: Record<string, string>
  audio_url?: string | null
}

export interface SynthesizeRequest {
  score: Score | Record<string, unknown>
  voice_bank?: string | null
  svc_model?: string | null
  speaker_id?: number
  transpose?: number
  vocal_gain?: number
  accompaniment_gain?: number
}

export interface SynthesizeResponse {
  song_id: string
  status: TaskStatus
}

export interface SongSummary {
  song_id: string
  title: string
  status: TaskStatus
  stage?: string
  progress?: number
  error?: string | null
  created_at?: string
  finished_at?: string | null
  audio_url?: string | null
}

export interface SongListResponse {
  songs: SongSummary[]
}

export interface DeleteSongResponse {
  status: 'success'
  song_id: string
}

export interface ValidateScoreResponse extends ValidateResult {
  score?: Score
}

// ---------------------------------------------------------------------------
// 翻唱 / 双人合唱 / SVC
// ---------------------------------------------------------------------------

export interface VoiceProfile {
  f0_median_hz: number
  f0_median_midi: number
  range_low_midi: number
  range_high_midi: number
  range_span_semitones: number
  voiced_ratio: number
}

export interface CoverAnalysisRequest {
  audio_path: string
  model_name?: string | null
}

export interface CoverAnalysisResult {
  status: 'success'
  audio_path: string
  separation_used: boolean
  profile: VoiceProfile
  model_name?: string
  target_profile?: Partial<VoiceProfile> & Record<string, unknown>
  recommended_transpose?: number
  range_warning?: string
  profile_unavailable?: string
}

export interface ModelProfile extends Partial<VoiceProfile> {
  model_name?: string
  speaker?: string
  dataset_md5?: string
  computed_at?: string
  [key: string]: unknown
}

export interface ModelProfilesResponse {
  status: 'success'
  profiles: ModelProfile[]
}

export interface CoverStatusResponse {
  status: 'success'
  separation_ready: boolean
  separation: {
    enabled: boolean
    demucs_engine_dir: string
    audiosep_engine_dir: string
    demucs_model: string
  }
  cover_analysis: {
    training_data_dir: string
    voice_profiles_dir: string
    f0_confidence: number
  }
}

export interface DuetCreateRequest {
  audio_path: string
  model_a?: string | null
  model_b?: string | null
  transpose_a?: number | null
  transpose_b?: number | null
  auto_transpose?: boolean
  query_a?: string | null
  query_b?: string | null
  gain_a?: number
  gain_b?: number
  accompaniment_gain?: number
  /** 引擎与音色卡选择（后端未消费时忽略，前端保持选择态） */
  engine_a?: string | null
  engine_b?: string | null
  voice_ref_a?: string | null
  voice_ref_b?: string | null
  reference_audio_a?: string | null
  reference_audio_b?: string | null
}

export interface DuetTransposes {
  a: number
  b: number
  source: 'auto' | 'explicit' | 'fallback'
  source_a: 'auto' | 'explicit' | 'fallback'
  source_b: 'auto' | 'explicit' | 'fallback'
  notes: string[]
}

export interface DuetTask {
  task_id: string
  created_at: string
  status: TaskStatus
  stage: 'pending' | 'separate' | 'split' | 'analyze' | 'svc_a' | 'svc_b' | 'mix' | 'done'
  progress: number
  stages: Record<string, TaskStepStatus>
  transposes: DuetTransposes
  analysis: { a?: VoiceProfile; b?: VoiceProfile } | Record<string, unknown>
  notes: string[]
  error: string | null
  finished_at: string | null
  params: DuetCreateRequest
  files: Record<string, string>
  audio_url: string | null
}

export interface DuetCreateResponse {
  status: 'accepted'
  task_id: string
}

export interface DuetCapabilityResponse {
  status: 'success'
  enabled: boolean
  separation_ready: boolean
  note?: string
  hint?: string
}

export interface SvcModel {
  name: string
  path: string
  created: number
  g_model: string | null
  d_model: string | null
}

export interface SvcModelsResponse {
  status: 'success'
  models: SvcModel[]
}

/** 引擎类型：trained 需要 model/speaker；zero_shot 需要音色卡或参考音频。 */
export type SvcEngineKind = 'trained' | 'zero_shot'

export interface SvcEngine {
  id: string
  name: string
  kind: SvcEngineKind | string
  ready: boolean
  reasons: string[]
  models_count: number
  install_hint: string
  sdk_version: string
}

export interface SvcEnginesResponse {
  status: string
  default_engine: string
  engines: SvcEngine[]
}

/** 引擎模型/权重条目（各引擎形状不同，仅约束公共字段）。 */
export interface SvcEngineModel {
  id?: string
  name?: string
  path?: string
  type?: string
  revision?: string
  sha256?: string
  exists?: boolean
  created?: number
  g_model?: string | null
  d_model?: string | null
  [key: string]: unknown
}

export interface SvcEngineModelsResponse {
  status: string
  engine: string
  models: SvcEngineModel[]
}

export interface SvcDiagnostic {
  engine: string
  status: string
  elapsed_ms: number
  returncode: number | null
  error_code: string
  output_filename: string
  finished_at: string
}

export interface SvcDiagnosticsResponse {
  status: string
  capacity: number
  count: number
  items: SvcDiagnostic[]
}

/** 引擎在线安装任务状态（无任务为 idle）。 */
export type SvcInstallStatus = 'idle' | 'running' | 'succeeded' | 'failed'

/** 安装器逐行 JSON 事件：plan/step/error，step 事件含 step 与 status。 */
export interface SvcInstallEvent {
  event: 'plan' | 'step' | 'error' | string
  step?: string
  status?: string
  message?: string
  code?: string
  detail?: string
  [key: string]: unknown
}

/** POST/GET /api/svc/engines/{id}/install 的统一响应形状。 */
export interface SvcInstallTask {
  engine: string
  task_id: string | null
  status: SvcInstallStatus
  events: SvcInstallEvent[]
  log_tail: string[]
  exit_code: number | null
  error: string | null
  started_at: string | null
  finished_at: string | null
}

/** 安装触发参数：仅 device/mirror，后端不接受其他字段。 */
export interface SvcInstallRequest {
  device?: string | null
  mirror?: string | null
}

export interface SvcInferRequest {
  engine?: string | null
  audio_path: string
  model_path?: string | null
  speaker_id?: number
  transpose?: number
  reference_audio_path?: string | null
  voice_ref_id?: string | null
  engine_params?: Record<string, unknown>
  cluster_model_path?: string | null
}

export interface SvcInferResult {
  status: 'success' | string
  output_filename: string
  audio_url: string
  engine?: string
}

// ---------------------------------------------------------------------------
// 音色库（契约 contracts/voice-ref.schema.json 1.0.0）
// ---------------------------------------------------------------------------

export interface VoiceRefPitch {
  median_hz: number
  p10_hz: number
  p90_hz: number
  voiced_ratio: number
}

export interface VoiceRefQuality {
  score: number
  issues: string[]
}

export interface VoiceRefSummary {
  id: string
  name: string
  tags: string[]
  quality: VoiceRefQuality
  pitch: VoiceRefPitch
  engines: string[]
  created_at: string
  derived_from?: string
}

export interface VoiceRefSource {
  kind: 'upload' | 'import' | 'derived'
  filename?: string
  origin_id?: string
}

export interface VoiceRefAudio {
  path: string
  preview_path: string
  duration_seconds: number
  sample_rate: number
  channels: number
  bit_depth: number
}

export interface VoiceRefCard extends VoiceRefSummary {
  source: VoiceRefSource
  audio: VoiceRefAudio
  rating: number
  compatible_engines: string[]
  schema_version: string
}

export interface VoiceRefListResponse {
  status: string
  items: VoiceRefSummary[]
}

export interface VoiceRefCreateResponse {
  status: string
  card: VoiceRefCard
}

export interface VoiceRefImportResponse {
  status: string
  imported: VoiceRefCard[]
}

export interface VoiceRefAbRequest {
  audio_path: string
  engine_a: string
  engine_b: string
  ratings?: { A?: number; B?: number }
}

export interface VoiceRefAbJob {
  id: string
  status: string
  voice_ref_id: string
  audio_path: string
  engines: { A: string; B: string }
  files: Record<string, string>
  ratings?: { A?: number; B?: number } | null
  created_at: string
}

export interface VoiceRefAbResponse {
  status: string
  ab: VoiceRefAbJob
}

// ---------------------------------------------------------------------------
// 音频文件 / 上传
// ---------------------------------------------------------------------------

export type AudioCategory = 'songs' | 'svc-results' | 'duet' | 'projects'

export interface AudioUploadResult {
  status: 'success'
  filename: string
  audio_path: string
}

export interface AudioFileEntry {
  name: string
  category: AudioCategory
  size?: number
  modified?: number
  audio_url: string
}

export interface AudioFileListResponse {
  category: AudioCategory
  files: AudioFileEntry[]
}

export interface WaveformPeaksResponse {
  peaks: number[]
  duration?: number
  cached?: boolean
}

// ---------------------------------------------------------------------------
// 音频工程（T10 后端落地后启用）
// ---------------------------------------------------------------------------

export interface ProjectClip {
  id: string
  asset_id: string
  start: number
  duration: number
  trim_start?: number
  gain?: number
  fade_in?: number
  fade_out?: number
}

export interface ProjectTrack {
  id: string
  name: string
  kind: 'audio' | 'score'
  muted?: boolean
  solo?: boolean
  clips: ProjectClip[]
}

export interface AudioProject {
  id: string
  name: string
  created_at: string
  updated_at: string
  sample_rate?: number
  tracks: ProjectTrack[]
}

export interface ProjectListResponse {
  projects: AudioProject[]
}

export interface MixdownResponse {
  task_id: string
  status: string
}

// ---------------------------------------------------------------------------
// 导出（T12 后端落地后启用）
// ---------------------------------------------------------------------------

/** MP3 仅在服务端 ffmpeg 可用时暴露（条件显示） */
export type ExportFormat = 'wav' | 'midi' | 'musicxml' | 'mp3'

export interface ExportRequest {
  source: 'song' | 'draft'
  id: string
  format: ExportFormat
}

export interface ExportResult {
  status: 'success'
  format: ExportFormat
  audio_url?: string
  download_url?: string
}

// ---------------------------------------------------------------------------
// 协议 / 设置 / CXFC / MCP / 事件 / 健康
// ---------------------------------------------------------------------------

export interface ProtocolStatus {
  status?: string
  mcp?: {
    enabled?: boolean
    endpoint?: string
    protocol_version?: string
    tool_count?: number
    transports?: string[]
  }
  cxfc?: {
    enabled?: boolean
    tool_scope?: string
    tool_count?: number
    skill_count?: number
  }
  events?: { sse?: boolean; heartbeat_seconds?: number }
  [key: string]: unknown
}

export interface SettingsStatus {
  status?: string
  service?: string
  version?: string
  external_paths?: Array<{
    name: string
    path: string
    reachable: boolean
    hint?: string
  }>
  offline?: {
    npm_cache?: boolean
    wheelhouse?: boolean
    soundfonts?: boolean
  }
  safety?: {
    single_worker?: boolean
    api_key_in_logs?: boolean
    notes?: string[]
  }
  [key: string]: unknown
}

export interface CxfcToolDefinition {
  name: string
  description: string
  parameters?: Record<string, unknown>
  exposed_in?: string
}

export interface CxfcSkillDefinition {
  name: string
  description: string
  prompt_template: string
  trigger_keywords: string[]
  trigger_events: string[]
  auto_inject: boolean
}

export interface CxfcToolsResponse {
  tools: CxfcToolDefinition[]
}

export interface CxfcSkillsResponse {
  skills: CxfcSkillDefinition[]
}

export interface CxfcCallRequest {
  tool: string
  arguments: Record<string, unknown>
}

export interface CxfcCallResponse {
  success: boolean
  result?: Record<string, unknown>
  error?: string | CommandError
}

export interface McpInfo {
  enabled: boolean
  endpoint: string
  stdio_command: string
  protocol_version: string
  tool_count: number
  transports: string[]
}

export interface ServerEvent {
  id?: string
  type: string
  data: Record<string, unknown>
}

export interface HealthResponse {
  status: string
  service: string
  name: string
  version: string
}

// ---------------------------------------------------------------------------
// Mock 层内部使用的任务/歌曲种子
// ---------------------------------------------------------------------------

export interface MockDb {
  score: Score
  drafts: DraftSummary[]
  tasks: Record<string, TaskInfo>
  songs: SongSummary[]
}
