/**
 * 音频时间线面板入口：工程选择/新建 + 时间线编辑器。
 *
 * 主线程挂载方式见同目录 README.md（本模块不直接修改 ComposePage/App/路由）。
 */
import { useEffect, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui'
import { cn } from '@/lib/cn'
import { useI18n } from '@/i18n'
import { useSharedTransportOptional } from '@/features/compose/music/TransportProvider'
import { useTransportBeat } from '@/features/compose/music/playback'
import type { TimelineApi } from './api'
import { TimelineEditor } from './TimelineEditor'
import { useProjectStore } from './useProjectStore'

export interface AudioTimelinePanelProps {
  api?: TimelineApi
  className?: string
}

export function AudioTimelinePanel({ api, className }: AudioTimelinePanelProps) {
  const { t } = useI18n()
  const project = useProjectStore((state) => state.project)
  const projects = useProjectStore((state) => state.projects)
  const loading = useProjectStore((state) => state.loading)
  const dirty = useProjectStore((state) => state.dirty)
  const pendingOpenId = useProjectStore((state) => state.pendingOpenId)
  const conflict = useProjectStore((state) => state.conflict)
  const loadProjects = useProjectStore((state) => state.loadProjects)
  const requestOpenProject = useProjectStore((state) => state.requestOpenProject)
  const resolvePendingOpen = useProjectStore((state) => state.resolvePendingOpen)
  const resolveConflict = useProjectStore((state) => state.resolveConflict)
  const createProject = useProjectStore((state) => state.createProject)
  const setPlayhead = useProjectStore((state) => state.setPlayhead)
  const transport = useSharedTransportOptional()
  // 走带拍位是高频值（10 Hz）：显式订阅，避免整个时间线面板随 tick 重渲染
  const beat = useTransportBeat(transport)
  const [title, setTitle] = useState('')
  // GN-004 B3：reload 会丢弃本地未保存修改，必须二次确认
  const [confirmReload, setConfirmReload] = useState(false)

  useEffect(() => {
    void loadProjects(api)
  }, [api, loadProjects])

  // 关页保护：有未保存修改时让浏览器弹出确认（切工程另有面板内确认框）
  useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const bpm = transport?.bpm ?? 120
  const scorePlayheadSeconds = transport ? (beat * 60) / Math.max(1, bpm) : null

  // 共享 transport 播放时，把谱面拍位换算为秒驱动时间线播放头（4.6 同步）
  useEffect(() => {
    if (!transport?.playing) return
    setPlayhead((beat * 60) / Math.max(1, bpm))
  }, [transport?.playing, beat, bpm, setPlayhead])

  const currentInList = project ? projects.some((item) => item.id === project.id) : true
  const pendingTitle = projects.find((item) => item.id === pendingOpenId)?.title ?? pendingOpenId

  return (
    <div
      className={cn('flex h-full min-h-0 flex-col gap-2 p-2', className)}
      aria-label="音频时间线面板"
      data-testid="audio-timeline-panel"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2/40 px-3 py-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg">音频时间线</h2>
          <p className="mt-0.5 text-[11px] leading-4 text-muted">
            多轨导入/录制 · 切割修剪 · 淡入淡出/增益 · 静音独奏 · 本地监听 · 服务端混音导出
          </p>
          {transport ? (
            <p
              className="mt-0.5 font-mono text-[10px] text-accent"
              data-testid="timeline-score-playhead"
            >
              {t('compose.timelineSync', { beat: Math.round(beat * 100) / 100 })}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="选择工程"
            value={project?.id ?? ''}
            className="h-8 max-w-[180px] rounded-md border border-border bg-surface px-2 text-xs text-fg"
            onChange={(event) => {
              const id = event.target.value
              // 切工程走确认流程：dirty 时先挂起，不静默丢弃未保存修改
              if (id) void requestOpenProject(id, api)
            }}
          >
            <option value="">选择工程…</option>
            {project && !currentInList ? <option value={project.id}>{project.title}</option> : null}
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title || item.id}
              </option>
            ))}
          </select>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="新工程名称"
            aria-label="新工程名称"
            className="h-8 w-32 rounded-md border border-border bg-surface px-2 text-xs text-fg placeholder:text-muted/70"
          />
          <Button
            size="sm"
            variant="secondary"
            loading={loading}
            iconLeft={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => {
              void createProject(title, api).then(() => setTitle(''))
            }}
          >
            新建工程
          </Button>
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void loadProjects(api)}
          >
            刷新
          </Button>
        </div>
      </div>

      {loading && !project ? (
        <p className="text-xs text-muted" role="status">
          工程加载中…
        </p>
      ) : null}

      <TimelineEditor
        api={api}
        className="min-h-0 flex-1 rounded-lg border border-border"
        scorePlayheadSeconds={scorePlayheadSeconds}
        onSeekSeconds={(seconds) => transport?.seek((seconds * Math.max(1, bpm)) / 60)}
      />

      {conflict ? (
        <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="工程版本冲突"
            data-testid="timeline-conflict-dialog"
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4 shadow-xl"
          >
            <h2 className="text-sm font-semibold text-fg">工程已被其他窗口修改</h2>
            <p className="mt-2 text-[11px] leading-5 text-muted">
              服务端版本为 {conflict.currentRevision}
              {conflict.updatedAt ? `（更新于 ${conflict.updatedAt}）` : ''}
              ，你的未保存修改仍保留在本地。请选择如何处理。
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setConfirmReload(false)
                  void resolveConflict('cancel', api)
                }}
              >
                保留本地改动
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-testid="timeline-conflict-reload"
                onClick={() => {
                  // GN-004 B3：第一次点击只切换为确认态，第二次才真正丢弃本地修改
                  if (!confirmReload) {
                    setConfirmReload(true)
                    return
                  }
                  setConfirmReload(false)
                  void resolveConflict('reload', api)
                }}
              >
                {confirmReload ? '确认丢弃本地修改并加载？' : '重新加载远端'}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  setConfirmReload(false)
                  void resolveConflict('overwrite', api)
                }}
              >
                强制覆盖
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {pendingOpenId ? (
        <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="切换工程确认"
            data-testid="timeline-switch-confirm"
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4 shadow-xl"
          >
            <h2 className="text-sm font-semibold text-fg">有未保存的修改</h2>
            <p className="mt-2 text-[11px] leading-5 text-muted">
              切换到「{pendingTitle}」前请选择如何处理当前工程的未保存修改。
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => void resolvePendingOpen('cancel', api)}>
                取消
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void resolvePendingOpen('discard', api)}>
                放弃修改并切换
              </Button>
              <Button size="sm" variant="primary" onClick={() => void resolvePendingOpen('save', api)}>
                保存并切换
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
