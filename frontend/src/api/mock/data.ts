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
  TaskInfo,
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
    description: '命令式草稿编辑门面（20 命令经服务端命令总线执行）',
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
