import { useI18n } from '@/i18n'
import { InspectorPanel, ScorePanel, TaskPanel, TracksPanel } from '@/app/panels'
import { AudioTimelinePanel } from '@/features/timeline'

/**
 * Compose 页的固定逃生布局（小屏 / 无 dockview 环境）：
 * 谱面 + 轨道面板 + 检查器 + 任务区，四段齐全。
 */
export function ComposePage() {
  const { t } = useI18n()

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-2 overflow-auto p-2"
      aria-label={t('compose.title')}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2/40 px-3 py-2">
        <div>
          <h1 className="text-sm font-semibold text-fg">{t('compose.title')}</h1>
          <p className="mt-0.5 text-[11px] leading-4 text-muted">{t('compose.subtitle')}</p>
        </div>
        <p className="text-[10px] text-muted/80">{t('workspace.compact')}</p>
      </div>

      <div className="min-h-[420px] shrink-0 overflow-hidden rounded-lg border border-border">
        <ScorePanel />
      </div>

      <div className="min-h-[420px] shrink-0 overflow-hidden rounded-lg border border-border">
        <AudioTimelinePanel />
      </div>

      <div className="grid shrink-0 gap-2 md:grid-cols-2">
        <div className="min-h-[300px] overflow-hidden rounded-lg border border-border">
          <TracksPanel />
        </div>
        <div className="min-h-[300px] overflow-hidden rounded-lg border border-border">
          <InspectorPanel />
        </div>
      </div>

      <div className="min-h-[220px] shrink-0 overflow-hidden rounded-lg border border-border">
        <TaskPanel />
      </div>
    </div>
  )
}
