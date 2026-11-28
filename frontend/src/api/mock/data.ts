/**
 * Mock 种子数据（VITE_MOCK=1 时使用）。
 *
 * 目标：离线可渲染 7 页壳 + 关键空态/加载态，不模拟真实音频合成。
 * 所有返回值都以 DTO 形状提交，确保 UI 在真实后端接入时无需改结构。
 */
import type {
  CxfcSkillDefinition,
  CxfcToolDefinition,
  DraftSummary,
  DuetTask,
  McpInfo,
  ModelProfile,
  Score,
  SongSummary,
  SvcDiagnostic,
  SvcEngine,
  SvcEngineModel,
  SvcInstallTask,
  TaskInfo,
  VoiceRefCard,
  VoiceRefSummary,
} from '../types'

export const MOCK_SCORE: Score = {
  title: 'Mock 星夜练习曲',
  bpm: 96,
  time_signature: '4/4',
  key: 'C',
  melody: [
    { pitch: 'C4', beats: 1, lyric: '星' },
    { pitch: 'E4', beats: 1, lyric: '夜' },
    { pitch: 'G4', beats: 1, lyric: '练' },
    { pitch: 'C5', beats: 1, lyric: '习' },
    { pitch: 'G4', beats: 2, lyric: '曲' },
    { pitch: 'E4', beats: 2, lyric: '' },
    { pitch: 'C4', beats: 2, lyric: '' },
  ],
  chords: [
    { chord: 'C', beats: 4 },
    { chord: 'Am', beats: 4 },
  ],
  accompaniment_tracks: [
    {
      id: 'trk_0',
      name: '钢琴',
      program: 0,
      mode: 'auto',
      style: 'block_chords',
      volume: 100,
      pan: 64,
      events: [],
    },
    {
      id: 'trk_1',
      name: '弦乐',
      program: 48,
      mode: 'manual',
      volume: 86,
      pan: 70,
      events: [
        { pitch: 'C3', beats: 4, offset: 0, velocity: 72 },
        { pitch: 'A2', beats: 4, offset: 4, velocity: 72 },
      ],
    },
    {
      id: 'trk_2',
      name: '鼓组',
      program: -1,
      mode: 'auto',
      style: 'rock_4beat',
      volume: 92,
      pan: 64,
      events: [],
    },
  ],
}

export interface MockDraftRecord {
  summary: DraftSummary
  score: Score
  /** 最小 undo/redo 栈：供 E2E 验证编辑闭环，不参与生产逻辑 */
  undoStack: Score[]
  redoStack: Score[]
}

export interface MockTaskRecord {
  info: TaskInfo
  /** 模拟进度：每次轮询推进一格 */
  tick: number
}

export const mockDrafts: Record<string, MockDraftRecord> = {}
export const mockTasks: Record<string, MockTaskRecord> = {}
export const mockDuetTasks: Record<string, DuetTask> = {}

const now = '2026-10-31T09:00:00+08:00'

function seedDraft(id: string, title: string, version: number, updatedAt: string, score: Score) {
  mockDrafts[id] = {
    summary: { draft_id: id, title, version, updated_at: updatedAt },
    score,
    undoStack: [],
    redoStack: [],
  }
}

seedDraft('mock-draft-1', '星夜练习曲', 7, now, MOCK_SCORE)
seedDraft('mock-draft-2', '晨光序曲', 3, '2026-10-30T18:20:00+08:00', {
  ...MOCK_SCORE,
  title: '晨光序曲',
  bpm: 112,
  key: 'G',
})

export const mockSongs: SongSummary[] = [
  {
    song_id: 'mock-song-1',
    title: '星夜练习曲',
    status: 'completed',
    stage: 'done',
    progress: 1,
    error: null,
    created_at: '2026-10-30T20:10:00+08:00',
    finished_at: '2026-10-30T20:12:00+08:00',
    audio_url: '/api/audio-files/songs/mock-song-1/final.wav',
  },
  {
    song_id: 'mock-song-2',
    title: '晨光序曲',
    status: 'failed',
    stage: 'svc',
    progress: 0.65,
    error: 'Mock 演示：SVC 模型未就位',
    created_at: '2026-10-29T22:00:00+08:00',
    finished_at: '2026-10-29T22:01:00+08:00',
    audio_url: null,
  },
  {
    song_id: 'mock-song-3',
    title: '未命名歌曲',
    status: 'running',
    stage: 'accompaniment',
    progress: 0.35,
    error: null,
    created_at: '2026-10-31T08:40:00+08:00',
    finished_at: null,
    audio_url: null,
  },
]

export const mockProfiles: ModelProfile[] = [
  {
    model_name: 'mock-voice-a',
    speaker: 'speaker-0',
    f0_median_hz: 210.5,
    f0_median_midi: 62.8,
    range_low_midi: 50.2,
    range_high_midi: 74.1,
    range_span_semitones: 23.9,
    voiced_ratio: 0.71,
    dataset_md5: 'mock-md5-0001',
    computed_at: now,
  },
  {
    model_name: 'mock-voice-b',
    speaker: 'speaker-1',
    f0_median_hz: 178.2,
    f0_median_midi: 59.3,
    range_low_midi: 48.6,
    range_high_midi: 70.4,
    range_span_semitones: 21.8,
    voiced_ratio: 0.64,
    dataset_md5: 'mock-md5-0002',
    computed_at: now,
  },
]

export const mockTools: CxfcToolDefinition[] = [
  {
    name: 'music_edit_score',
    description: '命令式草稿编辑门面（21 命令经服务端命令总线执行）',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        args: { type: 'object' },
      },
      required: ['command', 'args'],
    },
  },
  {
    name: 'music_list_instruments',
    description: '列出 GM 音色、节奏型与鼓键映射',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'music_validate_score',
    description: '独立校验歌谱 JSON',
    parameters: { type: 'object', properties: { score: { type: 'object' } } },
  },
  {
    name: 'music_sing',
    description: '将草稿提交歌曲合成（含 SVC / 转调 / 增益参数）',
    parameters: { type: 'object', properties: { draft_id: { type: 'string' } } },
  },
  {
    name: 'music_get_task',
    description: '查询歌曲合成任务状态',
    parameters: { type: 'object', properties: { task_id: { type: 'string' } } },
  },
  {
    name: 'music_list_songs',
    description: '列出历史歌曲摘要',
    parameters: { type: 'object', properties: {} },
  },
]

export const mockSkills: CxfcSkillDefinition[] = [
  {
    name: 'virtual-singer-compose',
    description: '虚拟歌手作曲与演唱完整流程（歌谱→校验→合成→轮询→播放）',
    prompt_template: '你是虚拟歌手作曲与演唱助手……（Mock 摘要）',
    trigger_keywords: ['唱歌', '作曲', '写歌', '演唱'],
    trigger_events: [],
    auto_inject: true,
  },
]

export const mockMcp: McpInfo = {
  enabled: false,
  endpoint: '/mcp',
  stdio_command: 'python -m modelstation.mcp.stdio_server',
  protocol_version: '2025-06-18',
  tool_count: mockTools.length,
  transports: ['stdio', 'http'],
}

export function seedTask(songId: string, title: string, status: TaskInfo['status']): MockTaskRecord {
  const record: MockTaskRecord = {
    tick: 0,
    info: {
      version: 1,
      song_id: songId,
      title,
      status,
      stage: status === 'completed' ? 'done' : 'validate',
      progress: status === 'completed' ? 1 : 0.2,
      error: null,
      created_at: now,
      finished_at: status === 'completed' ? now : null,
      score: { ...MOCK_SCORE, title },
      params: { svc_model: '', speaker_id: 0, transpose: 0, vocal_gain: 1, accompaniment_gain: 1 },
      steps: [
        { name: 'validate', status: 'completed', error: null, message: '', started_at: now, finished_at: now },
        {
          name: 'accompaniment',
          status: status === 'completed' ? 'completed' : 'pending',
          error: null,
          message: '',
          started_at: null,
          finished_at: null,
        },
        { name: 'vocal', status: 'pending', error: null, message: '', started_at: null, finished_at: null },
        { name: 'svc', status: 'pending', error: null, message: '', started_at: null, finished_at: null },
        { name: 'mix', status: 'pending', error: null, message: '', started_at: null, finished_at: null },
      ],
      files: status === 'completed' ? { final_wav: `songs/${songId}/final.wav` } : {},
      audio_url: status === 'completed' ? `/api/audio-files/songs/${songId}/final.wav` : null,
    },
  }
  mockTasks[songId] = record
  return record
}

seedTask('mock-song-1', '星夜练习曲', 'completed')
seedTask('mock-song-3', '未命名歌曲', 'running')

export function seedDuetTask(taskId: string): DuetTask {
  const task: DuetTask = {
    task_id: taskId,
    created_at: now,
    status: 'running',
    stage: 'svc_a',
    progress: 0.55,
    stages: {
      separate: 'completed',
      split: 'completed',
      analyze: 'completed',
      svc_a: 'running',
      svc_b: 'pending',
      mix: 'pending',
    },
    transposes: { a: 2, b: -1, source: 'fallback', source_a: 'fallback', source_b: 'fallback', notes: [] },
    analysis: {},
    notes: ['Mock 数据：分离引擎未真实运行'],
    error: null,
    finished_at: null,
    params: { audio_path: 'data/input/mock_duet.wav', auto_transpose: true, gain_a: 1, gain_b: 1, accompaniment_gain: 0.8 },
    files: {},
    audio_url: null,
  }
  mockDuetTasks[taskId] = task
  return task
}

seedDuetTask('mock-duet-1')

// ---------------------------------------------------------------------------
// Task 6：多引擎 / 音色库 Mock 种子
// ---------------------------------------------------------------------------

/** 三引擎就绪场景：sovits 与 seedvc 就绪，yingmusic 未就绪（离线渲染未就绪分支）。 */
export const mockEngines: SvcEngine[] = [
  {
    id: 'sovits_svc',
    name: 'So-VITS-SVC',
    kind: 'trained',
    ready: true,
    reasons: [],
    models_count: 1,
    install_hint: '',
    sdk_version: '4.1',
  },
  {
    id: 'seedvc',
    name: 'Seed-VC',
    kind: 'zero_shot',
    ready: true,
    reasons: [],
    models_count: 1,
    install_hint: '',
    sdk_version: '1.0.0',
  },
  {
    id: 'yingmusic',
    name: 'YingMusic-SVC',
    kind: 'zero_shot',
    ready: false,
    reasons: ['引擎目录缺失: engines/yingmusic', '清单缺少权重文件'],
    models_count: 0,
    install_hint: 'python tools/install_svc_engine.py --engine yingmusic',
    sdk_version: '2.0.0',
  },
]

export const mockEngineModels: Record<string, SvcEngineModel[]> = {
  sovits_svc: [
    {
      name: 'mock-svc-model',
      path: 'data/models/sovits_svc/mock-svc-model',
      created: 1761000000,
      g_model: 'G_mock.pth',
      d_model: 'D_mock.pth',
      exists: true,
      type: 'sovits',
    },
  ],
  seedvc: [
    {
      id: 'seedvc-ckpt',
      name: 'seedvc.ckpt',
      type: 'checkpoint',
      path: 'engines/seedvc/checkpoints/seedvc.ckpt',
      revision: 'r1',
      exists: true,
    },
    {
      id: 'vr_mock_a',
      name: 'vr_mock_a',
      type: 'voice_ref',
      path: 'data/voice_refs/vr_mock_a/ref.wav',
      exists: true,
    },
  ],
  yingmusic: [
    {
      id: 'yingmusic-weights',
      name: 'yingmusic.safetensors',
      path: 'engines/yingmusic/weights/yingmusic.safetensors',
      sha256: 'mock-sha256',
      exists: false,
    },
  ],
}

/** 安装步骤脚本：每次 GET 推进一步，全部完成即 succeeded。 */
export const MOCK_INSTALL_STEPS: readonly string[] = [
  'clone',
  'venv',
  'pip',
  'weights',
  'manifest',
]

const mockInstallTasks: Record<string, SvcInstallTask> = {}

let mockInstallSeq = 0

function copyInstallTask(task: SvcInstallTask): SvcInstallTask {
  return JSON.parse(JSON.stringify(task)) as SvcInstallTask
}

function markMockEngineReady(engineId: string): void {
  const engine = mockEngines.find((item) => item.id === engineId)
  if (!engine) return
  engine.ready = true
  engine.reasons = []
  engine.models_count = Math.max(1, engine.models_count)
}

function latestStepStatus(task: SvcInstallTask, step: string): string | undefined {
  for (let index = task.events.length - 1; index >= 0; index -= 1) {
    const event = task.events[index]
    if (event.event === 'step' && event.step === step) return event.status
  }
  return undefined
}

/** 每次 GET 推进一步：当前 running 步骤转 ok，下一个转 running；末尾转 succeeded。 */
function advanceMockInstall(task: SvcInstallTask): void {
  const runningStep = MOCK_INSTALL_STEPS.find((step) => latestStepStatus(task, step) === 'running')
  if (!runningStep) {
    task.events.push({ event: 'step', step: MOCK_INSTALL_STEPS[0], status: 'running' })
    return
  }
  for (let index = task.events.length - 1; index >= 0; index -= 1) {
    const event = task.events[index]
    if (event.event === 'step' && event.step === runningStep) {
      event.status = 'ok'
      break
    }
  }
  const next = MOCK_INSTALL_STEPS[MOCK_INSTALL_STEPS.indexOf(runningStep) + 1]
  if (next) {
    task.events.push({ event: 'step', step: next, status: 'running' })
    return
  }
  task.status = 'succeeded'
  task.exit_code = 0
  task.finished_at = '2026-11-08T12:05:00+08:00'
  task.log_tail.push('[INFO] mock install finished')
  markMockEngineReady(task.engine)
}

/** 触发 Mock 安装：运行中复用同一 task_id，结束态重新安装。 */
export function startMockInstall(engineId: string): SvcInstallTask {
  const current = mockInstallTasks[engineId]
  if (current && current.status === 'running') return copyInstallTask(current)
  mockInstallSeq += 1
  const task: SvcInstallTask = {
    engine: engineId,
    task_id: `mock-install-${engineId}-${mockInstallSeq}`,
    status: 'running',
    events: [{ event: 'plan', plan: { engine: engineId, steps: [...MOCK_INSTALL_STEPS] } }],
    log_tail: [`[INFO] mock install started: ${engineId}`],
    exit_code: null,
    error: null,
    started_at: '2026-11-08T12:00:00+08:00',
    finished_at: null,
  }
  mockInstallTasks[engineId] = task
  return copyInstallTask(task)
}

/** Mock 安装状态：无任务为 idle；running 时每次查询推进一步。 */
export function getMockInstallStatus(engineId: string): SvcInstallTask {
  const task = mockInstallTasks[engineId]
  if (!task) {
    return {
      engine: engineId,
      task_id: null,
      status: 'idle',
      events: [],
      log_tail: [],
      exit_code: null,
      error: null,
      started_at: null,
      finished_at: null,
    }
  }
  if (task.status === 'running') advanceMockInstall(task)
  return copyInstallTask(task)
}

export const mockDiagnostics: SvcDiagnostic[] = [
  {
    engine: 'sovits_svc',
    status: 'success',
    elapsed_ms: 1840.2,
    returncode: 0,
    error_code: '',
    output_filename: 'converted_mock.wav',
    finished_at: '2026-11-07T18:30:00+08:00',
  },
  {
    engine: 'seedvc',
    status: 'failed',
    elapsed_ms: 640.7,
    returncode: 2,
    error_code: 'SVC_INFER_FAILED',
    output_filename: '',
    finished_at: '2026-11-07T18:31:00+08:00',
  },
]

export const mockVoiceRefs: VoiceRefSummary[] = [
  {
    id: 'vr_mock_a',
    name: '清亮女声',
    tags: ['女声', '清亮'],
    quality: { score: 86, issues: [] },
    pitch: { median_hz: 210.5, p10_hz: 180.2, p90_hz: 264.8, voiced_ratio: 0.72 },
    engines: ['sovits_svc', 'seedvc', 'yingmusic'],
    created_at: '2026-11-05T10:00:00+08:00',
  },
  {
    id: 'vr_mock_b',
    name: '低沉男声',
    tags: ['男声'],
    quality: { score: 64, issues: ['时长偏短（<8s）'] },
    pitch: { median_hz: 118.4, p10_hz: 96.1, p90_hz: 146.7, voiced_ratio: 0.61 },
    engines: ['sovits_svc', 'seedvc'],
    created_at: '2026-11-06T09:30:00+08:00',
  },
]

export const mockVoiceRefCards: Record<string, VoiceRefCard> = Object.fromEntries(
  mockVoiceRefs.map((summary) => [
    summary.id,
    {
      ...summary,
      source: { kind: 'upload', filename: `${summary.id}.wav` },
      audio: {
        path: 'ref.wav',
        preview_path: 'preview.wav',
        duration_seconds: 12.5,
        sample_rate: 44100,
        channels: 1,
        bit_depth: 16,
      },
      rating: 0,
      compatible_engines: summary.engines,
      schema_version: '1.0.0',
    },
  ]),
)
