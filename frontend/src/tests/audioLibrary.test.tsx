import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { AudioLibraryPanel } from '@/components/audio/AudioLibraryPanel'
import { useProtocolStore } from '@/stores/protocolStore'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
  useToastStore.getState().clear()
  useProtocolStore.setState({ calls: [] })
})

describe('音频库', () => {
  it('浏览歌曲音频并加载波形/试听', async () => {
    renderWithQueryClient(<AudioLibraryPanel />)

    await waitFor(() => {
      expect(screen.getByText('mock-song-1/final.wav')).toBeInTheDocument()
    })

    fireEvent.click(screen.getAllByRole('button', { name: '选择' })[0])

    expect(await screen.findByRole('img', { name: '波形' })).toBeInTheDocument()
    expect(screen.getByLabelText('mock-song-1/final.wav')).toHaveAttribute(
      'src',
      expect.stringContaining('/api/audio-files/songs/'),
    )
  })

  it('切换 svc-results 类别且不显示删除', async () => {
    renderWithQueryClient(<AudioLibraryPanel />)

    fireEvent.click(screen.getByRole('button', { name: 'SVC 结果' }))

    await waitFor(() => {
      expect(screen.getByText('converted_mock.wav')).toBeInTheDocument()
    })
    expect(screen.getByText('仅“歌曲”类别支持删除')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
  })

  it('仅歌曲可删除（二次确认后经歌曲端点删除）', async () => {
    renderWithQueryClient(<AudioLibraryPanel />)

    await waitFor(() => {
      expect(screen.getByText('mock-song-1/final.wav')).toBeInTheDocument()
    })

    fireEvent.click(screen.getAllByRole('button', { name: '删除' })[0])
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))

    await waitFor(() => {
      expect(screen.queryByText('mock-song-1/final.wav')).not.toBeInTheDocument()
    })
    expect(useToastStore.getState().toasts.some((toast) => toast.title === '已删除音频')).toBe(
      true,
    )
  })
})
