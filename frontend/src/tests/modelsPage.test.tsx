import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { ModelsPage } from '@/pages/ModelsPage'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

describe('模型页（只读）', () => {
  it('展示 name / created / g_model / d_model', async () => {
    renderWithQueryClient(<ModelsPage />)

    await waitFor(() => {
      expect(screen.getByText('mock-svc-model')).toBeInTheDocument()
    })
    expect(screen.getByText('G: G_mock.pth')).toBeInTheDocument()
    expect(screen.getByText('D: D_mock.pth')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '训练' })).not.toBeInTheDocument()
  })
})
