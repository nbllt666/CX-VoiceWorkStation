import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { ProtocolPage } from '@/pages/ProtocolPage'
import { useProtocolStore } from '@/stores/protocolStore'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
  useProtocolStore.setState({ calls: [] })
  localStorage.removeItem('vws.protocol.calls.v1')
})

describe('协议控制台', () => {
  it('展示 CXFC 注册状态、工具/技能清单与 MCP 信息', async () => {
    renderWithQueryClient(<ProtocolPage />)

    await waitFor(() => {
      expect(screen.getByText('cxfc-voice-workstation')).toBeInTheDocument()
    })
    expect(screen.getByText('music_list_instruments')).toBeInTheDocument()
    expect(screen.getByText('virtual-singer-compose')).toBeInTheDocument()
    expect(screen.getByText('/mcp')).toBeInTheDocument()
    expect(screen.getByText('2025-06-18')).toBeInTheDocument()
    expect(screen.getByText('python -m workstation.mcp.stdio_server')).toBeInTheDocument()
    expect(screen.getByText('stdio / http')).toBeInTheDocument()
  })

  it('手动调用成功并写入最近 20 条记录（localStorage）', async () => {
    renderWithQueryClient(<ProtocolPage />)

    await screen.findByText('music_list_instruments')
    fireEvent.click(screen.getByRole('button', { name: '执行调用' }))

    await waitFor(() => {
      expect(useProtocolStore.getState().calls).toHaveLength(1)
    })
    const call = useProtocolStore.getState().calls[0]
    expect(call.tool).toBe('music_list_instruments')
    expect(call.success).toBe(true)
    expect(localStorage.getItem('vws.protocol.calls.v1')).toContain('music_list_instruments')
    expect(screen.getAllByText('调用成功').length).toBeGreaterThan(0)
    expect(screen.getByText(/"mock": true/)).toBeInTheDocument()
  })

  it('MCP initialize / tools/list 联调写入响应与记录', async () => {
    renderWithQueryClient(<ProtocolPage />)

    await screen.findByText('/mcp')
    fireEvent.click(screen.getByRole('button', { name: 'initialize' }))
    expect(await screen.findByText(/"protocolVersion": "2025-06-18"/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'tools/list' }))
    await waitFor(() => {
      expect(useProtocolStore.getState().calls).toHaveLength(2)
    })
    expect(useProtocolStore.getState().calls[0].channel).toBe('mcp')
    expect(useProtocolStore.getState().calls[0].tool).toBe('tools/list')
  })

  it('清空调用记录', async () => {
    renderWithQueryClient(<ProtocolPage />)

    await screen.findByText('music_list_instruments')
    fireEvent.click(screen.getByRole('button', { name: '执行调用' }))
    await waitFor(() => {
      expect(useProtocolStore.getState().calls).toHaveLength(1)
    })

    fireEvent.click(screen.getByRole('button', { name: '清空记录' }))
    expect(useProtocolStore.getState().calls).toHaveLength(0)
  })
})
