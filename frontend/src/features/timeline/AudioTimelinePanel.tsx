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
  const loadProjects = useProjectStore((state) => state.loadProjects)
  const openProject = useProjectStore((state) => state.openProject)
  const createProject = useProjectStore((state) => state.createProject)
  const setPlayhead = useProjectStore((state) => state.setPlayhead)
  const transport = useSharedTransportOptional()
  const [title, setTitle] = useState('')

  useEffect(() => {
    void loadProjects(api)
  }, [api, loadProjects])

  const beat = transport?.beat ?? 0
  const bpm = transport?.bpm ?? 120
  const scorePlayheadSeconds = transport ? (beat * 60) / Math.max(1, bpm) : null

  // 共享 transport 播放时，把谱面拍位换算为秒驱动时间线播放头（4.6 同步）
  useEffect(() => {
    if (!transport?.playing) return
    setPlayhead((beat * 60) / Math.max(1, bpm))
  }, [transport?.playing, beat, bpm, setPlayhead])

  const currentInList = project ? projects.some((item) => item.id === project.id) : true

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
              if (id) void openProject(id, api)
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
    </div>
  )
}
