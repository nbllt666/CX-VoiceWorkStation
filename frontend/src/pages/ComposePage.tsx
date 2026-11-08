import { useState } from 'react'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import { InspectorPanel, ScorePanel, TaskPanel, TracksPanel } from '@/app/panels'
import { AudioTimelinePanel } from '@/features/timeline'
import { ComposeToolbar } from '@/features/compose/ComposeToolbar'
import { PANEL_KEYS } from '@/app/layout/preset'
import type { PanelKey } from '@/app/layout/preset'

/**
 * Compose 页的紧凑布局（小屏 / 无 dockview 环境）：
 * 顶部常驻 ComposeToolbar（含走带），下方 Tab 在轨道/谱面/时间线/检查器/任务间切换。
 */
export function ComposePage() {
  const { t } = useI18n()
  const [tab, setTab] = useState<PanelKey>('score')

  const labels: Record<PanelKey, string> = {
    tracks: t('workspace.tracks'),
    score: t('workspace.score'),
    timeline: t('workspace.timeline'),
    inspector: t('workspace.inspector'),
    tasks: t('workspace.tasks'),
  }

  const panel = (() => {
    switch (tab) {
      case 'tracks':
        return <TracksPanel />
      case 'timeline':
        return <AudioTimelinePanel />
      case 'inspector':
        return <InspectorPanel />
      case 'tasks':
        return <TaskPanel />
      case 'score':
      default:
        return <ScorePanel />
    }
  })()

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      aria-label={t('compose.title')}
      data-testid="compose-compact"
    >
      <ComposeToolbar />

      <div
        role="tablist"
        aria-label={t('compose.compactTabs')}
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface px-2 py-1"
      >
        {PANEL_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            data-testid={`compact-tab-${key}`}
            onClick={() => setTab(key)}
            className={cn(
              'shrink-0 rounded px-2 py-1 text-[11px] transition-colors',
              tab === key
                ? 'bg-accent/15 font-medium text-accent'
                : 'text-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {labels[key]}
          </button>
        ))}
        <span className="ml-auto hidden text-[10px] text-muted/80 sm:inline">
          {t('workspace.compact')}
        </span>
      </div>

      <div role="tabpanel" aria-label={labels[tab]} className="min-h-0 flex-1 overflow-auto p-2">
        <div className="h-full min-h-[420px] overflow-hidden rounded-lg border border-border">
          {panel}
        </div>
      </div>
    </div>
  )
}
