import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { EngineSelect } from '@/components/svc/EngineSelect'
import type { SvcEngine } from '@/api/types'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

const svcMocks = vi.hoisted(() => ({ engines: vi.fn() }))

vi.mock('@/api/svc', () => ({ svcApi: { engines: svcMocks.engines } }))

const READY_ENGINE: SvcEngine = {
  id: 'sovits_svc',
  name: 'So-VITS-SVC',
  kind: 'trained',
  ready: true,
  reasons: [],
  models_count: 2,
  install_hint: '',
  sdk_version: '4.1',
}

const UNREADY_ENGINE: SvcEngine = {
  id: 'yingmusic',
  name: 'YingMusic-SVC',
  kind: 'zero_shot',
  ready: false,
  reasons: ['引擎目录缺失', '清单缺少权重文件'],
  models_count: 0,
  install_hint: 'python tools/install_svc_engine.py --engine yingmusic',
  sdk_version: '2.0.0',
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
  svcMocks.engines.mockReset()
})

describe('EngineSelect 状态机', () => {
  it('加载中显示 Loading', async () => {
    svcMocks.engines.mockReturnValue(new Promise(() => undefined))
    renderWithQueryClient(<EngineSelect value="sovits_svc" onChange={vi.fn()} />)
    expect(await screen.findByText('加载中…')).toBeInTheDocument()
  })

  it('加载失败显示错误与重试', async () => {
    svcMocks.engines.mockRejectedValue(new Error('引擎探测失败'))
    renderWithQueryClient(<EngineSelect value="sovits_svc" onChange={vi.fn()} />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('引擎探测失败')
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
  })

  it('就绪引擎可选、未就绪引擎禁用并展示原因/安装提示，可复制', async () => {
    svcMocks.engines.mockResolvedValue({
      status: 'success',
      default_engine: 'sovits_svc',
      engines: [READY_ENGINE, UNREADY_ENGINE],
    })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const onChange = vi.fn()
    renderWithQueryClient(<EngineSelect value="sovits_svc" onChange={onChange} />)

    const select = await screen.findByLabelText('SVC 引擎')
    expect(screen.getByTestId('engine-badge-sovits_svc')).toHaveTextContent('已就绪')
    expect(screen.getByTestId('engine-badge-yingmusic')).toHaveTextContent('未就绪')
    expect(screen.getByRole('option', { name: /YingMusic-SVC/ })).toBeDisabled()
    expect(screen.getByText('引擎目录缺失')).toBeInTheDocument()
    expect(
      screen.getByText('python tools/install_svc_engine.py --engine yingmusic'),
    ).toBeInTheDocument()

    fireEvent.change(select, { target: { value: 'sovits_svc' } })
    expect(onChange).toHaveBeenCalledWith('sovits_svc')

    fireEvent.click(
      screen.getByRole('button', { name: '复制 YingMusic-SVC 安装提示' }),
    )
    expect(writeText).toHaveBeenCalledWith('python tools/install_svc_engine.py --engine yingmusic')
    expect(await screen.findByText('已复制')).toBeInTheDocument()
  })

  it('外部注入 engines 时直接渲染，不触发查询', () => {
    renderWithQueryClient(
      <EngineSelect
        value="sovits_svc"
        onChange={vi.fn()}
        engines={[READY_ENGINE, UNREADY_ENGINE]}
      />,
    )
    expect(svcMocks.engines).not.toHaveBeenCalled()
    expect(screen.getByRole('option', { name: /So-VITS-SVC/ })).toBeEnabled()
  })
})
