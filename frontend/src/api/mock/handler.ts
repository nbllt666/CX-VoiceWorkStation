/**
 * Mock 请求处理器：按 METHOD + pathname 匹配后端现有/规划端点。
 *
 * 仅在 VITE_MOCK=1 时由 http.ts 调用；不参与生产构建路径。
 * 未覆盖的路径抛出 404，避免“静默返回空数据”掩盖真实缺口。
 */
import type {
  AudioFileEntry,
  AudioFileListResponse,
  CommandResult,
  CoverAnalysisResult,
  CoverStatusResponse,
  CxfcCallResponse,
  DuetCapabilityResponse,
  HealthResponse,
  ModelProfilesResponse,
  Score,
  SettingsStatus,
  SongListResponse,
  TaskInfo,
  TaskStep,
  VoiceRefCard,
} from '../types'
import {
  MOCK_SCORE,
  getMockInstallStatus,
  mockDiagnostics,
  mockDrafts,
  mockDuetTasks,
  mockEngineModels,
  mockEngines,
  mockMcp,
  mockProfiles,
  mockSongs,
  mockSkills,
  mockTasks,
  mockTools,
  mockVoiceRefCards,
  mockVoiceRefs,
  seedTask,
  startMockInstall,
} from './data'
import type { MockDraftRecord } from './data'

const MOCK_DEVICE_PATH = 'data/input/mock_audio.wav'

/**
 * 草稿导出的二进制响应（与真实后端同形）。
 *
 * 导出端点是附件流，不能走 `handleMockRequest` 的 JSON 分支；`api/exports.ts` 在
 * Mock 模式下改为调用 `handleMockBinaryRequest`，复用同一条 blob → `<a download>` 链路。
 */
export interface MockBinaryFile {
  blob: Blob
  filename: string
  contentType: string
}

/** 草稿可直接导出的格式 → Content-Type（与后端口径一致） */
const MOCK_EXPORT_CONTENT_TYPE: Record<string, string> = {
  midi: 'audio/midi',
  musicxml: 'application/vnd.recordare.musicxml+xml',
}

const MOCK_EXPORT_SUFFIX: Record<string, string> = {
  midi: '.mid',
  musicxml: '.musicxml',
}

/** 最小合法 SMF：MThd（format 0，1 轨，96 tick/四分）+ 空 MTrk（End of Track） */
const MOCK_MIDI_BYTES = [
  0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x01, 0x00, 0x60,
  0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x04, 0x00, 0xff, 0x2f, 0x00,
]

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 最小 `score-partwise`：标题 + 调号 + 拍号 + 主旋律音高序列 */
function buildMockMusicXml(score: Score): string {
  const steps: Record<string, string> = { C: 'C', D: 'D', E: 'E', F: 'F', G: 'G', A: 'A', B: 'B' }
  const notes = (score.melody ?? [])
    .map((note) => {
      const match = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(note.pitch.trim())
      if (!match) return ''
      const step = steps[match[1].toUpperCase()] ?? 'C'
      const alter = match[2] === '#' ? '<alter>1</alter>' : match[2] === 'b' ? '<alter>-1</alter>' : ''
      const octave = Number(match[3]) + 1
      return `      <note><pitch><step>${step}</step>${alter}<octave>${octave}</octave></pitch><duration>${Math.max(1, Math.round(note.beats * 4))}</duration></note>`
    })
    .filter(Boolean)
    .join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">',
    `  <work><work-title>${escapeXml(score.title ?? '未命名')}</work-title></work>`,
    '  <part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list>',
    '  <part id="P1">',
    `    <attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>`,
    notes,
    '  </part>',
    '</score-partwise>',
  ]
    .filter((line) => line !== '')
    .join('\n')
}

function buildMockMidiBlob(): Blob {
  return new Blob([new Uint8Array(MOCK_MIDI_BYTES)], { type: MOCK_EXPORT_CONTENT_TYPE.midi })
}

const AUDIO_CATEGORY_NAMES = ['songs', 'svc-results', 'duet', 'projects'] as const

const MOCK_EXTRA_AUDIO: Record<string, Array<{ name: string; size: number }>> = {
  'svc-results': [{ name: 'converted_mock.wav', size: 980_000 }],
  duet: [{ name: 'mock-duet-1/final.wav', size: 1_400_000 }],
  projects: [{ name: 'mock-project-1/mixdown.wav', size: 2_100_000 }],
}

function mockAudioFiles(category: string): AudioFileEntry[] {
  if (category === 'songs') {
    return mockSongs
      .filter((song) => song.audio_url)
      .map((song) => ({
        name: `${song.song_id}/final.wav`,
        category: 'songs',
        size: 1_200_000,
        modified: 1761000000,
        audio_url: song.audio_url ?? '',
      }))
  }
  return (MOCK_EXTRA_AUDIO[category] ?? []).map((file) => ({
    name: file.name,
    category: category as AudioFileEntry['category'],
    size: file.size,
    modified: 1761000000,
    audio_url: `/api/audio-files/${category}/${file.name}`,
  }))
}

const NOW = '2026-10-31T09:00:00+08:00'

const STAGES: Array<{ name: string; until: number }> = [
  { name: 'validate', until: 0.2 },
  { name: 'accompaniment', until: 0.5 },
  { name: 'vocal', until: 0.7 },
  { name: 'svc', until: 0.85 },
  { name: 'mix', until: 1 },
]

class MockHttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'MockHttpError'
    this.status = status
  }
}

function delay(ms = 120): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function splitPath(path: string): { pathname: string; query: URLSearchParams } {
  const [pathname, search = ''] = path.split('?')
  return { pathname: pathname.replace(/\/+$/, '') || '/', query: new URLSearchParams(search) }
}

function applyProgress(task: TaskInfo): TaskInfo {
  if (task.status === 'completed' || task.status === 'failed') {
    return task
  }
  const progress = Math.min(1, Math.round(((task.progress ?? 0) + 0.18) * 100) / 100)
  const nextStage = STAGES.find((stage) => progress <= stage.until)?.name ?? 'done'
  const completed = progress >= 1
  const steps: TaskStep[] = (task.steps ?? []).map((step) => {
    const stageIndex = STAGES.findIndex((stage) => stage.name === step.name)
    const reached = stageIndex !== -1 && progress >= STAGES[stageIndex].until
    return {
      ...step,
      status: completed || reached ? 'completed' : step.status === 'running' ? 'completed' : 'pending',
    }
  })
  return {
    ...task,
    status: completed ? 'completed' : 'running',
    stage: completed ? 'done' : nextStage,
    progress,
    steps,
    finished_at: completed ? NOW : null,
    audio_url: completed ? `/api/audio-files/songs/${task.song_id}/final.wav` : null,
  }
}

function syncSongFromTask(task: TaskInfo): void {
  const song = mockSongs.find((item) => item.song_id === task.song_id)
  if (!song) return
  song.status = task.status
  song.stage = task.stage
  song.progress = task.progress
  song.finished_at = task.finished_at ?? null
  song.audio_url = task.audio_url ?? null
}

interface MutableNote {
  pitch: string
  beats: number
  lyric?: string
  offset?: number
}

/** 最小命令语义：让 Mock 下的编辑闭环（时值/歌词/删除/撤销/重做）可被 E2E 验证。 */
const EDIT_COMMANDS = new Set([
  'add_note',
  'update_note',
  'move_note',
  'delete_note',
  'set_lyric',
  'add_chord',
  'update_chord',
  'delete_chord',
  'add_track',
  'remove_track',
  'set_track_instrument',
  'set_track_mode',
  'rename_track',
  'arrange_track',
  'set_track_mix',
  'set_bpm',
])

function noteAt(record: MockDraftRecord, trackId: string, noteId: number): MutableNote | undefined {
  if (!Number.isInteger(noteId) || noteId < 0) return undefined
  if (trackId === 'melody') return record.score.melody[noteId]
  const track = record.score.accompaniment_tracks?.find((item) => item.id === trackId)
  return track?.events?.[noteId]
}

function applyEdit(record: MockDraftRecord, command: string, args: Record<string, unknown>): void {
  const score = record.score
  const trackId = typeof args.track === 'string' ? args.track : 'melody'
  const noteId = Number(args.note_id)

  if (command === 'set_bpm') {
    score.bpm = Number(args.bpm ?? score.bpm)
    return
  }

  if (command === 'add_note') {
    if (trackId === 'melody') {
      score.melody.push({
        pitch: String(args.pitch ?? 'C4'),
        beats: Number(args.beats ?? 1),
        lyric: typeof args.lyric === 'string' ? args.lyric : '',
      })
      return
    }
    const track = score.accompaniment_tracks?.find((item) => item.id === trackId)
    if (track) {
      track.events = track.events ?? []
      track.events.push({
        pitch: String(args.pitch ?? 'C4'),
        beats: Number(args.beats ?? 1),
        offset: Number(args.offset ?? 0),
      })
    }
    return
  }

  if (command === 'update_note') {
    const note = noteAt(record, trackId, noteId)
    const patch = args.patch
    if (note && patch && typeof patch === 'object') {
      Object.assign(note, patch as Partial<MutableNote>)
    }
    return
  }

  if (command === 'set_lyric') {
    const note = noteAt(record, 'melody', noteId)
    if (note) note.lyric = typeof args.lyric === 'string' ? args.lyric : ''
    return
  }

  if (command === 'move_note') {
    if (trackId === 'melody') {
      const [moved] = score.melody.splice(noteId, 1)
      if (!moved) return
      if (typeof args.new_pitch === 'string') moved.pitch = args.new_pitch
      const target = Math.max(0, Math.min(Number(args.new_offset ?? noteId), score.melody.length))
      score.melody.splice(target, 0, moved)
      return
    }
    const note = noteAt(record, trackId, noteId)
    if (note) {
      note.offset = Number(args.new_offset ?? note.offset ?? 0)
      if (typeof args.new_pitch === 'string') note.pitch = args.new_pitch
    }
    return
  }

  if (command === 'delete_note') {
    if (trackId === 'melody') {
      score.melody.splice(noteId, 1)
      return
    }
    const track = score.accompaniment_tracks?.find((item) => item.id === trackId)
    track?.events?.splice(noteId, 1)
    return
  }

  // 轨道命令：仅维持最小可验证语义（新增/删除/乐器/模式/混音），编排不生成事件
  const trackIdArg = typeof args.track_id === 'string' ? args.track_id : ''
  const findTrack = () => score.accompaniment_tracks?.find((item) => item.id === trackIdArg)

  if (command === 'add_track') {
    const list = (score.accompaniment_tracks = score.accompaniment_tracks ?? [])
    // id 取现有 trk_N 的最大序号 + 1，避免删除后再新增与现存轨道撞 id
    const nextIndex =
      list.reduce((max, item) => {
        const match = /^trk_(\d+)$/.exec(item.id)
        return match ? Math.max(max, Number(match[1])) + 1 : max
      }, 0) || list.length
    list.push({
      id: `trk_${nextIndex}`,
      name: String(args.name ?? `轨道 ${list.length + 1}`),
      program: Number(args.program ?? 0),
      mode: args.mode === 'manual' ? 'manual' : 'auto',
      style: typeof args.style === 'string' ? args.style : undefined,
      volume: 100,
      pan: 64,
      events: [],
    })
    return
  }

  if (command === 'remove_track') {
    score.accompaniment_tracks = (score.accompaniment_tracks ?? []).filter(
      (item) => item.id !== trackIdArg,
    )
    return
  }

  if (command === 'set_track_instrument') {
    const track = findTrack()
    if (track) track.program = Number(args.program ?? track.program)
    return
  }

  if (command === 'set_track_mode') {
    const track = findTrack()
    if (track) track.mode = args.mode === 'manual' ? 'manual' : 'auto'
    return
  }

  if (command === 'rename_track') {
    if (trackIdArg === 'melody') {
      score.melody_name = String(args.name ?? '')
      return
    }
    const track = findTrack()
    if (track && typeof args.name === 'string' && args.name) track.name = args.name
    return
  }

  if (command === 'set_track_mix') {
    const track = findTrack()
    if (!track) return
    if (Number.isFinite(Number(args.volume))) track.volume = Number(args.volume)
    if (Number.isFinite(Number(args.pan))) track.pan = Number(args.pan)
  }
}

/** 只读命令（契约 x-notes）：version 不增、changed_paths=[] */
const READ_COMMANDS = new Set(['get_draft', 'validate_draft'])

/** 提交参数中必须为 ≥0 有限数值的增益（与 SongPipelineService.submit 的 ValueError 判据一致） */
const SUBMIT_GAIN_KEYS = ['vocal_gain', 'accompaniment_gain'] as const

function mockSubmitFailure(draftId: string, message: string): CommandResult {
  return {
    success: false,
    draft_id: draftId,
    error: { code: 'SUBMIT_FAILED', message },
  }
}

function mockCommandResult(draftId: string, command: string, args: Record<string, unknown>): CommandResult {
  const record = mockDrafts[draftId]
  if (!record) {
    throw new MockHttpError(404, `Mock 草稿不存在: ${draftId}`)
  }

  // rename_track 的幂等/错误语义与后端对齐：不存在=TRACK_NOT_FOUND、空名=COMMAND_ARGS_INVALID、
  // 同名=空操作成功（version 不增、changed_paths=[]）
  let noop = false
  if (command === 'rename_track') {
    const trackId = String(args.track_id ?? '')
    const name = typeof args.name === 'string' ? args.name : ''
    if (!name) {
      return {
        success: false,
        draft_id: draftId,
        error: { code: 'COMMAND_ARGS_INVALID', message: '轨道名称不能为空' },
      }
    }
    if (trackId === 'melody') {
      noop = (record.score.melody_name || '主旋律') === name
    } else {
      const target = record.score.accompaniment_tracks?.find((item) => item.id === trackId)
      if (!target) {
        return {
          success: false,
          draft_id: draftId,
          error: { code: 'TRACK_NOT_FOUND', message: `轨道不存在: ${trackId}` },
        }
      }
      noop = target.name === name
    }
  }

  // set_bpm 与后端一致：同值提交=空操作成功（version 不增）；越界报参数错误
  if (command === 'set_bpm') {
    const bpm = Number(args.bpm)
    if (!Number.isFinite(bpm) || bpm <= 0 || bpm > 400) {
      return {
        success: false,
        draft_id: draftId,
        error: { code: 'COMMAND_ARGS_INVALID', message: `BPM 需在 (0, 400] 内: ${String(args.bpm)}` },
      }
    }
    noop = bpm === record.score.bpm
  }

  // 与后端整谱校验对齐：主旋律至少保留一个音符（score-v2 的 melody.minItems=1）
  if (command === 'delete_note') {
    const trackId = String(args.track ?? 'melody')
    const noteId = Number(args.note_id ?? 0)
    if (trackId === 'melody' && noteId >= 0 && record.score.melody.length <= 1) {
      return {
        success: false,
        draft_id: draftId,
        error: {
          code: 'SCORE_VALIDATION_FAILED',
          message: '应用后整谱校验失败',
          details: { errors: ['melody: [] should be non-empty'] },
        },
      }
    }
  }

  // undo / redo 与后端 _cmd_undo/_cmd_redo + 契约 x-notes 逐条对齐：
  //   空栈 = success=true + 快照不变 + version 不增 + changed_paths=[]（连续撤销不产生错误风暴）
  //   命中栈 = 快照互换 + version+1 + changed_paths=['$']
  if (command === 'undo' || command === 'redo') {
    const stack = command === 'undo' ? record.undoStack : record.redoStack
    if (stack.length === 0) {
      return {
        success: true,
        draft_id: draftId,
        version: record.summary.version,
        snapshot: clone(record.score),
        changed_paths: [],
      }
    }
    if (command === 'undo') {
      const previous = record.undoStack.pop() as Score
      record.redoStack.push(clone(record.score))
      record.score = previous
    } else {
      const next = record.redoStack.pop() as Score
      record.undoStack.push(clone(record.score))
      record.score = next
    }
    record.summary.version += 1
    record.summary.updated_at = NOW
    return {
      success: true,
      draft_id: draftId,
      version: record.summary.version,
      snapshot: clone(record.score),
      changed_paths: ['$'],
    }
  }

  // submit_draft：非编辑类命令 → version 不增（后端 submit_draft 文档口径），
  // result.status 固定 "pending"（受理即返回，流水线后台执行）；
  // 流水线参数非法（负增益/非有限值）→ SUBMIT_FAILED（submit() 抛 ValueError 后收敛）
  if (command === 'submit_draft') {
    for (const key of SUBMIT_GAIN_KEYS) {
      const raw = args[key]
      if (raw === undefined || raw === null || raw === '') continue
      const gain = Number(raw)
      if (!Number.isFinite(gain) || gain < 0) {
        return mockSubmitFailure(
          draftId,
          `流水线提交失败: ${key} 非法: ${String(raw)}（必须为 ≥0 的有限数值）`,
        )
      }
    }
    const songId = `mock-song-${mockSongs.length + 1}`
    seedTask(songId, record.score.title, 'pending')
    mockSongs.unshift({
      song_id: songId,
      title: record.score.title,
      status: 'pending',
      stage: 'validate',
      progress: 0.2,
      error: null,
      created_at: NOW,
      finished_at: null,
      audio_url: null,
    })
    return {
      success: true,
      draft_id: draftId,
      version: record.summary.version,
      snapshot: clone(record.score),
      changed_paths: ['$'],
      result: { task_id: songId, song_id: songId, status: 'pending' },
    }
  }

  // 只读命令：version 不增、changed_paths=[]
  if (READ_COMMANDS.has(command)) {
    const readResult: CommandResult = {
      success: true,
      draft_id: draftId,
      version: record.summary.version,
      snapshot: clone(record.score),
      changed_paths: [],
    }
    if (command === 'validate_draft') {
      readResult.result = { valid: true, errors: [] }
    }
    return readResult
  }

  // 未知命令按契约报 COMMAND_UNKNOWN，禁止 Mock 静默成功
  if (!EDIT_COMMANDS.has(command)) {
    return {
      success: false,
      draft_id: draftId,
      error: {
        code: 'COMMAND_UNKNOWN',
        message: `未知命令: ${command}`,
        details: {
          available: [...EDIT_COMMANDS, ...READ_COMMANDS, 'undo', 'redo', 'submit_draft'],
        },
      },
    }
  }

  // 编辑类命令：任何新编辑都清空 redo 栈（契约 x-notes），version+1
  if (!noop) {
    record.undoStack.push(clone(record.score))
    record.redoStack = []
    applyEdit(record, command, args)
    record.summary.version += 1
    record.summary.updated_at = NOW
  }
  const result: CommandResult = {
    success: true,
    draft_id: draftId,
    version: record.summary.version,
    snapshot: clone(record.score),
    changed_paths: noop ? [] : ['$'],
  }
  if (command === 'add_track') {
    const tracks = record.score.accompaniment_tracks ?? []
    result.result = { track_id: tracks[tracks.length - 1]?.id ?? `trk_${tracks.length}` }
  }
  return result
}

async function routeGet(pathname: string, query: URLSearchParams): Promise<unknown> {
  if (pathname === '/health') {
    const health: HealthResponse = {
      status: 'healthy',
      service: 'CX-O-VoiceWorkStation 作曲/翻唱CXFC',
      name: 'cxfc-voice-workstation',
      version: '1.0.0',
    }
    return health
  }
  if (pathname === '/tools') return { tools: mockTools }
  if (pathname === '/skills') return { skills: mockSkills }
  if (pathname === '/mcp') return mockMcp

  if (pathname === '/api/music/drafts') {
    // 后端 list_drafts 原样返回数组（非包裹对象）
    return Object.values(mockDrafts)
      .map((item) => item.summary)
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
  }
  const draftMatch = pathname.match(/^\/api\/music\/drafts\/([^/]+)$/)
  if (draftMatch) {
    const record = mockDrafts[draftMatch[1]]
    if (!record) throw new MockHttpError(404, '草稿不存在')
    return {
      success: true,
      draft_id: record.summary.draft_id,
      version: record.summary.version,
      snapshot: clone(record.score),
      changed_paths: [],
    } satisfies CommandResult
  }

  const taskMatch = pathname.match(/^\/api\/music\/tasks\/([^/]+)$/)
  if (taskMatch) {
    const record = mockTasks[taskMatch[1]]
    if (!record) throw new MockHttpError(404, '任务不存在')
    record.info = applyProgress(record.info)
    syncSongFromTask(record.info)
    return clone(record.info)
  }

  if (pathname === '/api/music/songs') {
    const songs: SongListResponse = { songs: clone(mockSongs) }
    return songs
  }
  const songMatch = pathname.match(/^\/api\/music\/songs\/([^/]+)$/)
  if (songMatch) {
    const record = mockTasks[songMatch[1]]
    if (record) return clone(record.info)
    const summary = mockSongs.find((song) => song.song_id === songMatch[1])
    if (!summary) throw new MockHttpError(404, '歌曲不存在')
    return { ...summary, score: clone(MOCK_SCORE), params: {}, steps: [], files: {} } satisfies TaskInfo
  }

  if (pathname === '/api/cover/status') {
    const status: CoverStatusResponse = {
      status: 'success',
      separation_ready: false,
      separation: {
        enabled: true,
        demucs_engine_dir: 'engines/demucs',
        audiosep_engine_dir: 'engines/AudioSep',
        demucs_model: 'htdemucs',
      },
      cover_analysis: {
        training_data_dir: 'data/training/sovits_svc',
        voice_profiles_dir: 'data/voice_profiles',
        f0_confidence: 0.6,
      },
    }
    return status
  }
  if (pathname === '/api/cover/model-profiles') {
    const response: ModelProfilesResponse = { status: 'success', profiles: clone(mockProfiles) }
    return response
  }
  if (pathname === '/api/cover/duet') {
    const capability: DuetCapabilityResponse = {
      status: 'success',
      enabled: true,
      separation_ready: false,
      note: 'Mock 模式：分离引擎状态为模拟值',
      hint: '请执行 python tools/setup_separation.py --clone 克隆引擎（Mock 提示）',
    }
    return capability
  }
  const duetMatch = pathname.match(/^\/api\/cover\/duet\/([^/]+)$/)
  if (duetMatch) {
    const task = mockDuetTasks[duetMatch[1]]
    if (!task) throw new MockHttpError(404, '合唱任务不存在')
    return clone(task)
  }

  if (pathname === '/api/svc/engines') {
    return {
      status: 'success',
      default_engine: 'sovits_svc',
      engines: clone(mockEngines),
    }
  }
  const engineInstallMatch = pathname.match(/^\/api\/svc\/engines\/([^/]+)\/install$/)
  if (engineInstallMatch) {
    return getMockInstallStatus(decodeURIComponent(engineInstallMatch[1]))
  }
  const engineModelsMatch = pathname.match(/^\/api\/svc\/engines\/([^/]+)\/models$/)
  if (engineModelsMatch) {
    const engineId = decodeURIComponent(engineModelsMatch[1])
    if (!mockEngineModels[engineId]) {
      throw new MockHttpError(400, `未知 SVC 引擎: ${engineId}`)
    }
    return { status: 'success', engine: engineId, models: clone(mockEngineModels[engineId]) }
  }
  if (pathname === '/api/svc/diagnostics') {
    return {
      status: 'success',
      capacity: 20,
      count: mockDiagnostics.length,
      items: clone(mockDiagnostics),
    }
  }

  if (pathname === '/api/sovits-svc/models') {
    return {
      status: 'success',
      models: [
        {
          name: 'mock-svc-model',
          path: 'data/models/sovits_svc/mock-svc-model',
          created: 1761000000,
          g_model: 'G_mock.pth',
          d_model: 'D_mock.pth',
        },
      ],
    }
  }

  if (pathname === '/api/voice-refs') {
    return { status: 'success', items: clone(mockVoiceRefs) }
  }
  const voiceRefMatch = pathname.match(/^\/api\/voice-refs\/([^/]+)$/)
  if (voiceRefMatch) {
    const card = mockVoiceRefCards[decodeURIComponent(voiceRefMatch[1])]
    if (!card) throw new MockHttpError(404, '音色卡不存在')
    return { status: 'success', card: clone(card) }
  }

  if (pathname === '/api/protocols/status') {
    return {
      status: 'success',
      cxfc: {
        enabled: true,
        plugin_id: 'cxfc-voice-workstation',
        plugin_name: '作曲翻唱CXFC',
        running: true,
        server_url: 'http://127.0.0.1:8000',
        tool_scope: 'core',
      },
      mcp: {
        enabled: false,
        endpoint: '/mcp',
        protocol_version: '2025-06-18',
        tool_scope: 'full',
        tools_count: mockTools.length,
        stdio_command: 'python -m workstation.mcp.stdio_server',
        transports: ['stdio', 'http'],
      },
      events: { sse: false, heartbeat_seconds: 15 },
    }
  }
  if (pathname === '/api/settings/status') {
    const settings: SettingsStatus = {
      status: 'success',
      server: {
        host: '127.0.0.1',
        port: 8200,
        workers: 1,
        debug: true,
        cors_origins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
      },
      external_paths: [
        { name: 'models_dir', path: 'C:/CX-O/CXO-ModelStation/data/models/sovits_svc', reachable: true },
        { name: 'so_vits_svc_dir', path: 'C:/CX-O/CXO-ModelStation/engines/so-vits-svc-4.1-Stable', reachable: false, hint: '执行 ModelStation 部署脚本' },
        { name: 'ffmpeg_path', path: 'tools/ffmpeg/bin/ffmpeg.exe', reachable: true },
        { name: 'demucs_engine_dir', path: 'engines/demucs', reachable: false, hint: '执行 python tools/setup_separation.py --clone' },
      ],
      offline: { npm_cache: true, wheelhouse: false, soundfonts: true },
      features: {
        singing_engine: 'diffsinger',
        separation_enabled: true,
        cxfc_enabled: true,
        mcp_enabled: false,
        projects_enabled: true,
        audio_edit_enabled: true,
      },
      safety: {
        single_worker: true,
        api_key_in_logs: false,
        notes: ['服务以单 worker 运行', 'API Key 仅存本地 config.json'],
      },
    }
    return settings
  }

  if (pathname === '/api/audio-files') {
    const category = query.get('category') ?? 'songs'
    const response: AudioFileListResponse = {
      category: category as AudioFileListResponse['category'],
      files: mockAudioFiles(category),
    }
    return response
  }
  const categoryMatch = pathname.match(/^\/api\/audio-files\/([^/]+)$/)
  if (categoryMatch) {
    const category = categoryMatch[1]
    if (!(AUDIO_CATEGORY_NAMES as readonly string[]).includes(category)) {
      throw new MockHttpError(404, `未知音频类别: ${category}`)
    }
    return { status: 'success', category, files: mockAudioFiles(category) }
  }
  const peaksMatch = pathname.match(/^\/api\/audio-files\/([^/]+)\/(.*)\/peaks$/)
  if (peaksMatch) {
    return { peaks: Array.from({ length: 200 }, (_, i) => Math.abs(Math.sin(i / 7)) * 0.8), duration: 12.4, cached: false }
  }

  if (pathname === '/api/projects') return { projects: [] }
  if (pathname.startsWith('/api/projects/')) {
    throw new MockHttpError(404, '工程不存在（Mock 无工程数据）')
  }

  if (pathname === '/api/events') return { events: [] }

  throw new MockHttpError(404, `Mock 未覆盖的端点: GET ${pathname}`)
}

async function routePost(pathname: string, body: unknown): Promise<unknown> {
  const payload = (body ?? {}) as Record<string, unknown>

  const engineInstallMatch = pathname.match(/^\/api\/svc\/engines\/([^/]+)\/install$/)
  if (engineInstallMatch) {
    const engineId = decodeURIComponent(engineInstallMatch[1])
    if (engineId === 'sovits_svc' || !mockEngineModels[engineId]) {
      throw new MockHttpError(400, `${engineId} 为内置引擎或未知引擎，不提供在线安装`)
    }
    return startMockInstall(engineId)
  }

  if (pathname === '/api/music/score/validate') {
    const valid = Boolean(payload.title && payload.melody)
    return { valid, errors: valid ? [] : ['缺少 title 或 melody'], score: valid ? clone(payload) : undefined }
  }
  if (pathname === '/api/music/import-musicxml') {
    return clone(MOCK_SCORE)
  }
  if (pathname === '/api/music/synthesize') {
    const songId = `mock-song-${mockSongs.length + 1}`
    const score = payload.score as Score | undefined
    const title = score?.title ?? '未命名歌曲'
    seedTask(songId, title, 'running')
    mockSongs.unshift({
      song_id: songId,
      title,
      status: 'pending',
      stage: 'validate',
      progress: 0.2,
      error: null,
      created_at: NOW,
      finished_at: null,
      audio_url: null,
    })
    return { song_id: songId, status: 'pending' }
  }
  if (pathname === '/api/music/drafts') {
    const score = (payload.score as Score | undefined) ?? clone(MOCK_SCORE)
    const draftId = `mock-draft-${Object.keys(mockDrafts).length + 1}`
    mockDrafts[draftId] = {
      summary: { draft_id: draftId, title: score.title ?? '未命名', version: 1, updated_at: NOW },
      score: { ...score, title: score.title ?? '未命名' },
      undoStack: [],
      redoStack: [],
    }
    return {
      success: true,
      draft_id: draftId,
      version: 1,
      snapshot: clone(mockDrafts[draftId].score),
      changed_paths: ['$'],
    } satisfies CommandResult
  }
  const commandMatch = pathname.match(/^\/api\/music\/drafts\/([^/]+)\/commands$/)
  if (commandMatch) {
    return mockCommandResult(
      commandMatch[1],
      String(payload.command ?? ''),
      (payload.args as Record<string, unknown>) ?? {},
    )
  }

  if (pathname === '/api/cover/analyze') {
    const profile = mockProfiles[0]
    const result: CoverAnalysisResult = {
      status: 'success',
      audio_path: String(payload.audio_path ?? MOCK_DEVICE_PATH),
      separation_used: true,
      profile: {
        f0_median_hz: profile.f0_median_hz ?? 210,
        f0_median_midi: profile.f0_median_midi ?? 62.8,
        range_low_midi: profile.range_low_midi ?? 50,
        range_high_midi: profile.range_high_midi ?? 74,
        range_span_semitones: profile.range_span_semitones ?? 24,
        voiced_ratio: profile.voiced_ratio ?? 0.7,
      },
    }
    const modelName = String(payload.model_name ?? '')
    if (modelName) {
      result.model_name = modelName
      result.recommended_transpose = 2
      result.target_profile = clone(mockProfiles[0])
      result.range_warning = 'Mock 演示：源音频音域跨度略高于目标模型'
    }
    return result
  }
  if (pathname === '/api/cover/duet') {
    throw new MockHttpError(
      503,
      '分离引擎未就绪（Mock 模拟）：请执行 python tools/setup_separation.py --clone 并安装权重',
    )
  }
  if (pathname === '/api/svc/infer') {
    return {
      status: 'success',
      output_filename: 'converted_mock.wav',
      audio_url: '/api/audio-files/svc-results/converted_mock.wav',
      engine: String(payload.engine ?? 'sovits_svc'),
    }
  }
  if (pathname === '/api/sovits-svc/infer') {
    return {
      status: 'success',
      output_filename: 'converted_mock.wav',
      audio_url: '/api/audio-files/svc-results/converted_mock.wav',
    }
  }

  if (pathname === '/api/voice-refs/import') {
    if (!(body instanceof FormData)) throw new MockHttpError(400, '导入需要 multipart 文件')
    const file = body.get('file')
    if (!(file instanceof File)) throw new MockHttpError(400, '缺少导入包文件')
    const origin = mockVoiceRefCards[mockVoiceRefs[0]?.id ?? 'vr_mock_a']
    const id = `vr_mock_imported_${mockVoiceRefs.length + 1}`
    const card: VoiceRefCard = {
      ...origin,
      id,
      name: `${origin.name}（导入）`,
      source: { kind: 'import', origin_id: origin.id },
      created_at: NOW,
    }
    mockVoiceRefCards[id] = card
    mockVoiceRefs.push({
      id: card.id,
      name: card.name,
      tags: card.tags,
      quality: card.quality,
      pitch: card.pitch,
      engines: card.compatible_engines,
      created_at: card.created_at,
    })
    return { status: 'success', imported: [clone(card)] }
  }
  if (pathname === '/api/voice-refs') {
    if (!(body instanceof FormData)) throw new MockHttpError(400, '建卡需要 multipart 文件')
    const file = body.get('file')
    if (!(file instanceof File)) throw new MockHttpError(400, '缺少参考音频文件')
    const name = String(body.get('name') ?? '').trim() || '未命名音色'
    const tags = String(body.get('tags') ?? '')
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
    const id = `vr_mock_${mockVoiceRefs.length + 1}`
    const card: VoiceRefCard = {
      id,
      name,
      tags,
      quality: { score: 78, issues: [] },
      pitch: { median_hz: 196.2, p10_hz: 165.4, p90_hz: 240.1, voiced_ratio: 0.68 },
      engines: ['sovits_svc', 'seedvc', 'yingmusic'],
      created_at: NOW,
      source: { kind: 'upload', filename: file.name },
      audio: {
        path: 'ref.wav',
        preview_path: 'preview.wav',
        duration_seconds: 10.2,
        sample_rate: 44100,
        channels: 1,
        bit_depth: 16,
      },
      rating: 0,
      compatible_engines: ['sovits_svc', 'seedvc', 'yingmusic'],
      schema_version: '1.0.0',
    }
    mockVoiceRefCards[id] = card
    mockVoiceRefs.push({
      id: card.id,
      name: card.name,
      tags: card.tags,
      quality: card.quality,
      pitch: card.pitch,
      engines: card.compatible_engines,
      created_at: card.created_at,
    })
    return { status: 'success', card: clone(card) }
  }
  const abMatch = pathname.match(/^\/api\/voice-refs\/([^/]+)\/ab$/)
  if (abMatch) {
    const id = decodeURIComponent(abMatch[1])
    if (!mockVoiceRefCards[id]) throw new MockHttpError(404, '音色卡不存在')
    return {
      status: 'success',
      ab: {
        id: `ab_mock_${Date.now()}`,
        status: 'completed',
        voice_ref_id: id,
        audio_path: String(payload.audio_path ?? ''),
        engines: {
          A: String(payload.engine_a ?? 'sovits_svc'),
          B: String(payload.engine_b ?? 'seedvc'),
        },
        files: {
          A: `/api/voice-refs/${id}/preview`,
          B: `/api/voice-refs/${id}/preview`,
        },
        ratings: (payload.ratings as Record<string, number> | undefined) ?? null,
        created_at: NOW,
      },
    }
  }
  if (pathname === '/api/audio-uploads') {
    return { status: 'success', filename: 'mock-upload.wav', audio_path: MOCK_DEVICE_PATH }
  }
  if (pathname === '/api/projects') {
    return { id: 'mock-project-1', name: 'Mock 工程', created_at: NOW, updated_at: NOW, tracks: [] }
  }
  if (pathname === '/api/exports') {
    return {
      status: 'success',
      format: payload.format ?? 'wav',
      download_url: '/api/audio-files/songs/mock-song-1/final.wav',
    }
  }
  if (pathname === '/call') {
    const tool = String(payload.tool ?? '')
    const known = mockTools.some((item) => item.name === tool)
    const response: CxfcCallResponse = known
      ? { success: true, result: { mock: true, tool } }
      : { success: false, error: `未知工具: ${tool}` }
    return response
  }

  if (pathname === '/mcp') {
    const method = String(payload.method ?? '')
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: payload.id ?? 1,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'cx-voiceworkstation', version: '1.0.0' },
        },
      }
    }
    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: payload.id ?? 2,
        result: {
          tools: mockTools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.parameters ?? { type: 'object', properties: {} },
          })),
        },
      }
    }
    throw new MockHttpError(404, `Mock 未覆盖的 MCP 方法: ${method}`)
  }

  // 导出的响应是二进制附件流：走 JSON 通道拿不到文件，这里给出可读指引（真分支见 handleMockBinaryRequest）
  if (/^\/api\/music\/drafts\/[^/]+\/export$/.test(pathname)) {
    throw new MockHttpError(
      400,
      '导出响应为二进制附件流，请经 api/exports.ts 的 downloadAttachment 获取',
    )
  }

  throw new MockHttpError(404, `Mock 未覆盖的端点: POST ${pathname}`)
}

async function routeDelete(pathname: string): Promise<unknown> {
  const draftMatch = pathname.match(/^\/api\/music\/drafts\/([^/]+)$/)
  if (draftMatch) {
    const existed = Boolean(mockDrafts[draftMatch[1]])
    delete mockDrafts[draftMatch[1]]
    return { success: existed }
  }
  const voiceRefDeleteMatch = pathname.match(/^\/api\/voice-refs\/([^/]+)$/)
  if (voiceRefDeleteMatch) {
    const id = decodeURIComponent(voiceRefDeleteMatch[1])
    const index = mockVoiceRefs.findIndex((card) => card.id === id)
    if (index === -1) throw new MockHttpError(404, '音色卡不存在')
    mockVoiceRefs.splice(index, 1)
    delete mockVoiceRefCards[id]
    return { status: 'success', id }
  }

  const songMatch = pathname.match(/^\/api\/music\/songs\/([^/]+)$/)
  if (songMatch) {
    const index = mockSongs.findIndex((song) => song.song_id === songMatch[1])
    if (index === -1) throw new MockHttpError(404, '歌曲不存在')
    if (mockSongs[index].status === 'running' || mockSongs[index].status === 'pending') {
      throw new MockHttpError(409, '歌曲任务进行中，不可删除')
    }
    mockSongs.splice(index, 1)
    delete mockTasks[songMatch[1]]
    return { status: 'success', song_id: songMatch[1] }
  }
  throw new MockHttpError(404, `Mock 未覆盖的端点: DELETE ${pathname}`)
}

export async function handleMockRequest<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  await delay()
  const { pathname, query } = splitPath(path)
  const verb = method.toUpperCase()

  if (verb === 'GET') return (await routeGet(pathname, query)) as T
  if (verb === 'POST') return (await routePost(pathname, body)) as T
  if (verb === 'DELETE') return (await routeDelete(pathname)) as T
  if (verb === 'PUT' || verb === 'PATCH') {
    throw new MockHttpError(404, `Mock 未覆盖的端点: ${verb} ${pathname}`)
  }
  throw new MockHttpError(405, `Mock 不支持的方法: ${verb}`)
}

/**
 * 二进制端点（附件流）的 Mock 分支。
 *
 * 与 `handleMockRequest` 分开：后者的调用方（`api/http.ts`）按 JSON 反序列化，
 * 二进制响应必须由 `api/exports.ts` 的 `downloadAttachment` 直接消费 Blob。
 *
 * @throws MockHttpError 草稿不存在（404）、格式不可导出（400）、端点未覆盖（404）
 */
export async function handleMockBinaryRequest(
  method: string,
  path: string,
  body?: unknown,
): Promise<MockBinaryFile> {
  await delay()
  const { pathname } = splitPath(path)
  const verb = method.toUpperCase()

  const draftExportMatch = pathname.match(/^\/api\/music\/drafts\/([^/]+)\/export$/)
  if (draftExportMatch && verb === 'POST') {
    const draftId = decodeURIComponent(draftExportMatch[1])
    const record = mockDrafts[draftId]
    if (!record) throw new MockHttpError(404, `草稿不存在: ${draftId}`)
    const format = String((body as Record<string, unknown> | undefined)?.format ?? '')
    const contentType = MOCK_EXPORT_CONTENT_TYPE[format]
    if (!contentType) {
      // 与后端一致：草稿不含音频，wav/mp3 需要已完成的合成任务
      throw new MockHttpError(
        400,
        '草稿不含音频，请先在任务中心完成合成后导出音频（需要提供合成任务 song_id）',
      )
    }
    const blob =
      format === 'midi'
        ? buildMockMidiBlob()
        : new Blob([buildMockMusicXml(record.score)], { type: contentType })
    return {
      blob,
      filename: `draft-${draftId}${MOCK_EXPORT_SUFFIX[format] ?? ''}`,
      contentType,
    }
  }

  throw new MockHttpError(404, `Mock 未覆盖的二进制端点: ${verb} ${pathname}`)
}

export { MockHttpError }
