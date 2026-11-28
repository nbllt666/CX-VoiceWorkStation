/**
 * 编辑合法性前置判定（纯函数，供快捷键与检查器共用）。
 */
import type { Score } from '@/api/types'

/**
 * 主旋律仅剩一个音符时禁止删除它。
 *
 * 契约 `score-v2` 的 `melody.minItems=1`：删到空谱会被整谱校验拒绝，
 * 前端应直接给出可读提示，而不是发送必然失败的 delete_note。
 */
export function isLastMelodyNote(
  score: Score | null | undefined,
  trackId: string,
  noteIndex: number | null,
): boolean {
  if (!score || trackId !== 'melody' || noteIndex === null) return false
  return (score.melody?.length ?? 0) <= 1
}
