import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import {
  AudioUploader,
  MAX_AUDIO_BYTES,
  validateAudioFile,
} from '@/components/audio/AudioUploader'
import { useUiStore } from '@/stores/uiStore'
import { makeAudioFile, renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

describe('上传预校验', () => {
  it('扩展名白名单与大小上限', () => {
    expect(validateAudioFile(makeAudioFile('a.wav', 100))).toMatchObject({ ok: true })
    expect(validateAudioFile(makeAudioFile('a.MP3', 100))).toMatchObject({ ok: true })
    expect(validateAudioFile(makeAudioFile('a.txt', 100))).toMatchObject({
      ok: false,
      reason: 'extension',
    })
    expect(validateAudioFile(makeAudioFile('a.wav', MAX_AUDIO_BYTES + 1))).toMatchObject({
      ok: false,
      reason: 'size',
    })
    expect(validateAudioFile(makeAudioFile('a.wav', 0))).toMatchObject({
      ok: false,
      reason: 'empty',
    })
  })
})

describe('AudioUploader', () => {
  it('非法扩展名不发起上传并提示', async () => {
    renderWithQueryClient(<AudioUploader />)
    fireEvent.change(screen.getByLabelText('选择音频文件'), {
      target: { files: [makeAudioFile('bad.txt', 100, 'text/plain')] },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('不支持的音频格式')
    await waitFor(() => {
      expect(screen.queryByText('上传成功')).not.toBeInTheDocument()
    })
  })

  it('超限文件提示大小错误', async () => {
    renderWithQueryClient(<AudioUploader />)
    fireEvent.change(screen.getByLabelText('选择音频文件'), {
      target: { files: [makeAudioFile('big.wav', MAX_AUDIO_BYTES + 1)] },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('文件过大')
  })

  it('合法文件上传成功并展示 audio_path', async () => {
    const onUploaded = vi.fn()
    renderWithQueryClient(<AudioUploader onUploaded={onUploaded} />)

    fireEvent.change(screen.getByLabelText('选择音频文件'), {
      target: { files: [makeAudioFile('voice.wav', 2_000)] },
    })

    await waitFor(() => {
      expect(screen.getByText('data/input/mock_audio.wav')).toBeInTheDocument()
    })
    expect(screen.getByText('上传成功')).toBeInTheDocument()
    expect(onUploaded).toHaveBeenCalledWith(
      expect.objectContaining({ audio_path: 'data/input/mock_audio.wav' }),
    )
  })
})
