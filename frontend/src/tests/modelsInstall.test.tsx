import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ModelsPage } from '@/pages/ModelsPage'
import type { SvcInstallTask } from '@/api/types'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

const svcMocks = vi.hoisted(() => ({
  engines: vi.fn(),
  engineModels: vi.fn(),
  diagnostics: vi.fn(),
  models: vi.fn(),
  installEngine: vi.fn(),
  getInstallStatus: vi.fn(),
}))

vi.mock('@/api/svc', () => ({ svcApi: svcMocks }))

const ENGINES = {
  status: 'success',
  default_engine: 'sovits_svc',
  engines: [
    {
      id: 'sovits_svc',
      name: 'So-VITS-SVC',
      kind: 'trained',
      ready: true,
      reasons: [],
      models_count: 1,
      install_hint: '',
      sdk_version: '4.1',
    },
    {
      id: 'seedvc',
      name: 'Seed-VC',
      kind: 'zero_shot',
      ready: true,
      reasons: [],
      models_count: 1,
      install_hint: '',
      sdk_version: '1.0.0',
    },
    {
      id: 'yingmusic',
      name: 'YingMusic-SVC',
      kind: 'zero_shot',
      ready: false,
      reasons: ['引擎目录缺失'],
      models_count: 0,
      install_hint: 'python tools/install_svc_engine.py --engine yingmusic',
      sdk_version: '2.0.0',
    },
  ],
}

function idleTask(engine: string): SvcInstallTask {
  return {
    engine,
    task_id: null,
    status: 'idle',
    events: [],
    log_tail: [],
    exit_code: null,
    error: null,
    started_at: null,
    finished_at: null,
  }
}

function runningTask(engine: string, taskId = 'mock-task-1'): SvcInstallTask {
  return {
    engine,
    task_id: taskId,
    status: 'running',
    events: [
      { event: 'plan', plan: { engine } },
      { event: 'step', step: 'clone', status: 'ok' },
      { event: 'step', step: 'venv', status: 'running' },
    ],
    log_tail: ['[INFO] installing'],
    exit_code: null,
    error: null,
    started_at: '2026-11-08T12:00:00+08:00',
    finished_at: null,
  }
}

function succeededTask(engine: string, taskId = 'mock-task-1'): SvcInstallTask {
  return {
    engine,
    task_id: taskId,
    status: 'succeeded',
    events: [
      { event: 'step', step: 'clone', status: 'ok' },
      { event: 'step', step: 'venv', status: 'ok' },
      { event: 'step', step: 'pip', status: 'ok' },
      { event: 'step', step: 'weights', status: 'ok' },
      { event: 'step', step: 'manifest', status: 'ok' },
    ],
    log_tail: ['[INFO] done'],
    exit_code: 0,
    error: null,
    started_at: '2026-11-08T12:00:00+08:00',
    finished_at: '2026-11-08T12:05:00+08:00',
  }
}

function failedTask(engine: string): SvcInstallTask {
  return {
    engine,
    task_id: 'mock-task-failed',
    status: 'failed',
    events: [
      { event: 'step', step: 'pip', status: 'failed' },
      { event: 'error', message: 'pip 安装失败：网络不可达' },
    ],
    log_tail: ['ERROR: pip install failed'],
    exit_code: 2,
    error: 'pip 安装失败：网络不可达',
    started_at: '2026-11-08T12:00:00+08:00',
    finished_at: '2026-11-08T12:01:00+08:00',
  }
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
  svcMocks.engines.mockResolvedValue(ENGINES)
  svcMocks.engineModels.mockResolvedValue({ status: 'success', engine: 'seedvc', models: [] })
  svcMocks.diagnostics.mockResolvedValue({ status: 'success', capacity: 20, count: 0, items: [] })
  svcMocks.models.mockResolvedValue({ status: 'success', models: [] })
  svcMocks.getInstallStatus.mockImplementation((engineId: string) =>
    Promise.resolve(idleTask(engineId)),
  )
  svcMocks.installEngine.mockReset()
})

describe('模型页在线安装', () => {
  it('零样本引擎显示安装按钮，点击只出二次确认；确认后才触发安装；内置引擎不显示', async () => {
    svcMocks.installEngine.mockResolvedValue(runningTask('seedvc'))
    svcMocks.getInstallStatus.mockImplementation((engineId: string) =>
      Promise.resolve(engineId === 'seedvc' ? runningTask(engineId) : idleTask(engineId)),
    )
    renderWithQueryClient(<ModelsPage />)

    const installButton = await screen.findByTestId('install-button-seedvc')
    expect(screen.getByTestId('install-button-yingmusic')).toBeInTheDocument()
    expect(screen.queryByTestId('install-button-sovits_svc')).not.toBeInTheDocument()

    fireEvent.click(installButton)

    // 09#P1-2：首次点击只进入确认态，不得直接联网安装
    const dialog = await screen.findByTestId('install-confirm-seedvc')
    expect(within(dialog).getByTestId('install-confirm-text-seedvc')).toHaveTextContent(
      '联网下载依赖与权重',
    )
    expect(dialog).toHaveTextContent('下载权重')
    expect(dialog).toHaveTextContent('安装依赖')
    expect(svcMocks.installEngine).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('install-confirm-button-seedvc'))

    await waitFor(() => {
      expect(svcMocks.installEngine).toHaveBeenCalledWith('seedvc', undefined)
    })
    await waitFor(() => {
      expect(screen.getByTestId('install-button-seedvc')).toBeDisabled()
    })
    expect(screen.getByTestId('install-button-seedvc')).toHaveTextContent('安装中…')
    expect(screen.getByTestId('install-steps-seedvc')).toHaveTextContent('创建虚拟环境')
  })

  it('确认框可取消：取消后不发起安装（09#P1-2）', async () => {
    renderWithQueryClient(<ModelsPage />)

    const installButton = await screen.findByTestId('install-button-yingmusic')
    fireEvent.click(installButton)

    const dialog = await screen.findByTestId('install-confirm-yingmusic')
    expect(within(dialog).getByTestId('install-confirm-text-yingmusic')).toHaveTextContent(
      '联网下载依赖与权重',
    )

    fireEvent.click(within(dialog).getByText('取消'))

    await waitFor(() => {
      expect(screen.queryByTestId('install-confirm-yingmusic')).toBeNull()
    })
    expect(svcMocks.installEngine).not.toHaveBeenCalled()
  })

  it('running 状态 1s 轮询，成功后刷新 engines/models 查询', async () => {
    let seedvcCalls = 0
    svcMocks.getInstallStatus.mockImplementation((engineId: string) => {
      if (engineId !== 'seedvc') return Promise.resolve(idleTask(engineId))
      seedvcCalls += 1
      return Promise.resolve(seedvcCalls === 1 ? idleTask(engineId) : succeededTask(engineId))
    })
    svcMocks.installEngine.mockResolvedValue(runningTask('seedvc'))

    renderWithQueryClient(<ModelsPage />)

    const installButton = await screen.findByTestId('install-button-seedvc')
    fireEvent.click(installButton)
    fireEvent.click(await screen.findByTestId('install-confirm-button-seedvc'))

    await waitFor(
      () => {
        expect(svcMocks.engines.mock.calls.length).toBeGreaterThanOrEqual(2)
      },
      { timeout: 5_000 },
    )
    expect(await screen.findByTestId('install-status-seedvc')).toHaveTextContent('安装完成')
    expect(svcMocks.engineModels.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('失败显示可读原因与退出码，重试同样需要确认', async () => {
    svcMocks.getInstallStatus.mockImplementation((engineId: string) =>
      Promise.resolve(engineId === 'yingmusic' ? failedTask(engineId) : idleTask(engineId)),
    )
    svcMocks.installEngine.mockResolvedValue(runningTask('yingmusic', 'mock-task-2'))

    renderWithQueryClient(<ModelsPage />)

    const errorBox = await screen.findByTestId('install-error-yingmusic')
    expect(errorBox).toHaveTextContent('pip 安装失败：网络不可达')
    expect(errorBox).toHaveTextContent('退出码 2')

    fireEvent.click(screen.getByTestId('install-button-yingmusic'))
    expect(svcMocks.installEngine).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByTestId('install-confirm-button-yingmusic'))

    await waitFor(() => {
      expect(svcMocks.installEngine).toHaveBeenCalledWith('yingmusic', undefined)
    })
    await waitFor(() => {
      expect(screen.getByTestId('install-button-yingmusic')).toBeDisabled()
    })
  })

  it('运行中禁用按钮，重复点击不产生第二个任务', async () => {
    svcMocks.getInstallStatus.mockImplementation((engineId: string) =>
      Promise.resolve(engineId === 'seedvc' ? runningTask(engineId) : idleTask(engineId)),
    )

    renderWithQueryClient(<ModelsPage />)

    const installButton = await screen.findByTestId('install-button-seedvc')
    await waitFor(() => {
      expect(installButton).toBeDisabled()
    })

    fireEvent.click(installButton)
    fireEvent.click(installButton)

    expect(svcMocks.installEngine).not.toHaveBeenCalled()
    expect(screen.queryByTestId('install-confirm-seedvc')).toBeNull()
  })
})
