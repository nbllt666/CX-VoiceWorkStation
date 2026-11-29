/**
 * 13#4 守卫：前端音频扩展名只允许一份真源（`components/audio/AudioUploader.tsx`）。
 *
 * 背景：`TimelineEditor.tsx` 与 `AudioUploader.tsx` 曾各自硬编码扩展名列表，与后端
 * `workstation/services/uploads.py` 的唯一真相源形成三处副本。本用例同时做两件事：
 * ① 结构断言——两处导出指向同一常量、两个 accept 由各自数组派生；
 * ② 源码断言——时间线源码不得再出现扩展名字面量（改回旧写法立即失败）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  AUDIO_ACCEPT,
  AUDIO_EXTENSIONS,
  DECODABLE_AUDIO_EXTENSIONS,
  SUPPORTED_AUDIO_ACCEPT,
  SUPPORTED_AUDIO_EXTENSIONS,
  validateAudioFile,
} from '@/components/audio/AudioUploader'
import { AUDIO_ACCEPT as TIMELINE_AUDIO_ACCEPT } from '@/features/timeline'

const here = dirname(fileURLToPath(import.meta.url))
const timelineSource = readFileSync(resolve(here, '../features/timeline/TimelineEditor.tsx'), 'utf-8')
const uploaderSource = readFileSync(resolve(here, '../components/audio/AudioUploader.tsx'), 'utf-8')

describe('前端音频扩展名单一真相源（13#4）', () => {
  it('时间线导入引用同一常量，而非自带第二份 accept', () => {
    expect(TIMELINE_AUDIO_ACCEPT).toBe(SUPPORTED_AUDIO_ACCEPT)
  })

  it('accept 常量由各自扩展名数组派生', () => {
    expect(AUDIO_EXTENSIONS).toBe(DECODABLE_AUDIO_EXTENSIONS)
    expect(AUDIO_ACCEPT).toBe(DECODABLE_AUDIO_EXTENSIONS.join(','))
    expect(SUPPORTED_AUDIO_ACCEPT).toBe(SUPPORTED_AUDIO_EXTENSIONS.join(','))
  })

  it('可解码子集是全集子集：webm 仅在全集（后端需 ffmpeg 转码）', () => {
    const decodable: readonly string[] = DECODABLE_AUDIO_EXTENSIONS
    const supported: readonly string[] = SUPPORTED_AUDIO_EXTENSIONS
    for (const extension of decodable) {
      expect(supported).toContain(extension)
    }
    expect(supported).toContain('.webm')
    expect(decodable).not.toContain('.webm')
    expect(decodable).toHaveLength(5)
    expect(supported).toHaveLength(9)
  })

  it('上传预校验按共享子集拒绝不可解码格式', () => {
    const webm = new File(['audio'], 'a.webm', { type: 'audio/webm' })
    expect(validateAudioFile(webm)).toMatchObject({ ok: false, reason: 'extension' })
    const wav = new File(['audio'], 'a.wav', { type: 'audio/wav' })
    expect(validateAudioFile(wav)).toMatchObject({ ok: true })
  })

  it('源码守卫：时间线不再包含扩展名字面量', () => {
    expect(timelineSource).toContain('SUPPORTED_AUDIO_ACCEPT')
    expect(timelineSource).not.toMatch(/['"]\.wav,/)
  })

  it('源码守卫：扩展名清单只出现在上传组件', () => {
    expect(uploaderSource).toContain('DECODABLE_AUDIO_EXTENSIONS')
    expect(uploaderSource).toContain('SUPPORTED_AUDIO_EXTENSIONS')
  })
})
