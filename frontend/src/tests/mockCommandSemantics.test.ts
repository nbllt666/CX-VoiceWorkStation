/**
 * Mock 命令语义与后端 draft_registry / 契约 x-notes 的对齐用例（审查报告 #56）。
 *
 * 三条被钉住的语义：
 *   1. undo/redo 空栈 = success=true + 快照不变 + version 不增 + changed_paths=[]
 *   2. 命中栈的 undo/redo = version+1；任何新编辑命令清空 redo 栈
 *   3. submit_draft = 非编辑类（version 不增、status 固定 pending）；参数非法 → SUBMIT_FAILED
 */
import { describe, expect, it } from 'vitest'
import { handleMockRequest } from '@/api/mock/handler'
import { mockSongs } from '@/api/mock/data'
import type { CommandResult } from '@/api/types'

const SEED_SCORE = {
  title: 'Mock 语义用例',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 4, lyric: '' }],
  chords: [],
  accompaniment_tracks: [],
}

async function createDraft(title: string): Promise<CommandResult> {
  return handleMockRequest<CommandResult>('POST', '/api/music/drafts', {
    score: { ...SEED_SCORE, title },
  })
}

async function command(
  draftId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<CommandResult> {
  return handleMockRequest<CommandResult>('POST', `/api/music/drafts/${draftId}/commands`, {
    command: name,
    args: { draft_id: draftId, ...args },
  })
}

describe('Mock 命令语义（#56）', () => {
  it('空栈 undo/redo：success=true、version 不增、changed_paths=[]', async () => {
    const created = await createDraft('Mock 空栈撤销')
    const draftId = String(created.draft_id)
    const version = Number(created.version)

    const undo = await command(draftId, 'undo')
    expect(undo.success).toBe(true)
    expect(undo.version).toBe(version)
    expect(undo.changed_paths).toEqual([])
    expect(undo.snapshot?.melody).toHaveLength(1)

    const redo = await command(draftId, 'redo')
    expect(redo.success).toBe(true)
    expect(redo.version).toBe(version)
    expect(redo.changed_paths).toEqual([])
    expect(redo.snapshot?.melody).toHaveLength(1)
  })

  it('命中栈 version+1；新编辑命令清空 redo 栈', async () => {
    const created = await createDraft('Mock 撤销重做')
    const draftId = String(created.draft_id)
    const base = Number(created.version)

    const added = await command(draftId, 'add_note', { track: 'melody', pitch: 'D4', beats: 1 })
    expect(added.success).toBe(true)
    expect(added.version).toBe(base + 1)
    expect(added.snapshot?.melody).toHaveLength(2)

    const undone = await command(draftId, 'undo')
    expect(undone.version).toBe(base + 2)
    expect(undone.changed_paths).toEqual(['$'])
    expect(undone.snapshot?.melody).toHaveLength(1)

    const redone = await command(draftId, 'redo')
    expect(redone.version).toBe(base + 3)
    expect(redone.snapshot?.melody).toHaveLength(2)

    // 撤销一次 → redo 栈非空；此时新编辑必须清空 redo 栈
    const undoneAgain = await command(draftId, 'undo')
    expect(undoneAgain.version).toBe(base + 4)
    const edited = await command(draftId, 'add_note', { track: 'melody', pitch: 'E4', beats: 1 })
    expect(edited.version).toBe(base + 5)
    const melodyAfterEdit = edited.snapshot?.melody ?? []
    expect(melodyAfterEdit).toHaveLength(2)
    expect(melodyAfterEdit[1].pitch).toBe('E4')

    const staleRedo = await command(draftId, 'redo')
    expect(staleRedo.success).toBe(true)
    expect(staleRedo.version).toBe(edited.version)
    expect(staleRedo.changed_paths).toEqual([])
    expect(staleRedo.snapshot?.melody).toHaveLength(2)
    expect(staleRedo.snapshot?.melody?.[1].pitch).toBe('E4')
  })

  it('submit_draft：参数非法返回 SUBMIT_FAILED 且不产生任务', async () => {
    const created = await createDraft('Mock 提交失败')
    const draftId = String(created.draft_id)
    const songsBefore = mockSongs.length

    const failed = await command(draftId, 'submit_draft', { vocal_gain: -1 })
    expect(failed.success).toBe(false)
    expect(failed.error?.code).toBe('SUBMIT_FAILED')
    expect(failed.error?.message).toContain('vocal_gain')
    expect(mockSongs.length).toBe(songsBefore)
    expect(failed.version).toBeUndefined()
  })

  it('submit_draft 成功：version 不增、changed_paths=["$"]、status 固定 pending', async () => {
    const created = await createDraft('Mock 提交成功')
    const draftId = String(created.draft_id)
    const version = Number(created.version)

    const submitted = await command(draftId, 'submit_draft', {
      vocal_gain: 1,
      accompaniment_gain: 0.8,
    })
    expect(submitted.success).toBe(true)
    expect(submitted.version).toBe(version)
    expect(submitted.changed_paths).toEqual(['$'])
    expect(submitted.result?.status).toBe('pending')

    const songId = submitted.result?.song_id ?? ''
    expect(songId).not.toBe('')
    expect(mockSongs.find((song) => song.song_id === songId)?.status).toBe('pending')
  })

  it('未知命令返回 COMMAND_UNKNOWN，不静默成功', async () => {
    const created = await createDraft('Mock 未知命令')
    const draftId = String(created.draft_id)

    const unknown = await command(draftId, 'not_a_real_command')
    expect(unknown.success).toBe(false)
    expect(unknown.error?.code).toBe('COMMAND_UNKNOWN')
  })
})
