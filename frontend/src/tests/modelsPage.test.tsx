import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { ModelsPage } from '@/pages/ModelsPage'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

describe('模型页（按引擎分区 + 诊断）', () => {
  it('展示三引擎分区、模型/权重、参考音色与最近诊断', async () => {
    renderWithQueryClient(<ModelsPage />)

    // 三个引擎的 models 查询各自异步完成，需一并等待，避免全量并行跑测时的时序竞争。
    await waitFor(() => {
      expect(screen.getByText('mock-svc-model')).toBeInTheDocument()
      expect(screen.getByText('seedvc.ckpt')).toBeInTheDocument()
      expect(screen.getByText('yingmusic.safetensors')).toBeInTheDocument()
    })

    // 引擎分区
    expect(screen.getByText('So-VITS-SVC')).toBeInTheDocument()
    expect(screen.getByText('Seed-VC')).toBeInTheDocument()
    expect(screen.getByText('YingMusic-SVC')).toBeInTheDocument()
    expect(screen.getByText('seedvc.ckpt')).toBeInTheDocument()
    expect(screen.getByText('yingmusic.safetensors')).toBeInTheDocument()

    // 就绪徽标与未就绪原因/安装提示
    expect(screen.getByTestId('models-ready-sovits_svc')).toHaveTextContent('已就绪')
    expect(screen.getByTestId('models-ready-yingmusic')).toHaveTextContent('未就绪')
    expect(screen.getByText(/引擎目录缺失/)).toBeInTheDocument()
    expect(
      screen.getByText('python tools/install_svc_engine.py --engine yingmusic'),
    ).toBeInTheDocument()

    // sovits 模型文件
    expect(screen.getByText(/G: G_mock.pth/)).toBeInTheDocument()
    expect(screen.getByText(/D: D_mock.pth/)).toBeInTheDocument()

    // 参考音色
    expect(screen.getByText('参考音色')).toBeInTheDocument()
    expect(screen.getByText('清亮女声')).toBeInTheDocument()

    // 最近诊断
    expect(screen.getByText('最近诊断')).toBeInTheDocument()
    expect(screen.getByText(/SVC_INFER_FAILED/)).toBeInTheDocument()
    expect(screen.getByText('1840 ms')).toBeInTheDocument()

    // 只读：无删除/训练入口
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '训练' })).not.toBeInTheDocument()
  })
})
