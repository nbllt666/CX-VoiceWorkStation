import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { SettingsPage } from '@/pages/SettingsPage'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

describe('设置页运行信息（只读）', () => {
  it('展示 host/port、单 worker、CORS、外部路径、能力开关与离线资源', async () => {
    renderWithQueryClient(<SettingsPage />)

    await waitFor(() => {
      expect(screen.getByText('127.0.0.1')).toBeInTheDocument()
    })
    expect(screen.getByText('8200')).toBeInTheDocument()
    expect(screen.getByText('单 worker')).toBeInTheDocument()
    expect(screen.getByText('http://localhost:5173')).toBeInTheDocument()
    expect(screen.getByText('模型目录')).toBeInTheDocument()
    expect(screen.getByText('Demucs 引擎')).toBeInTheDocument()
    expect(screen.getAllByText('存在').length).toBeGreaterThan(0)
    expect(screen.getAllByText('缺失').length).toBeGreaterThan(0)
    expect(screen.getByText('演唱引擎')).toBeInTheDocument()
    expect(screen.getByText('diffsinger')).toBeInTheDocument()
    expect(screen.getByText(/npm_cache/)).toBeInTheDocument()
    expect(screen.getAllByText(/本页只读展示运行状态/).length).toBeGreaterThan(0)
  })
})
