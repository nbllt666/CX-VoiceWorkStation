import { useEffect, useMemo, useRef } from 'react'
import type { FunctionComponent } from 'react'
import { DockviewReact, themeDark, themeLight } from 'dockview'
import type { DockviewApi, DockviewReadyEvent, IDockviewPanelProps } from 'dockview'
import { useI18n } from '@/i18n'
import { useUiStore } from '@/stores/uiStore'
import { InspectorPanel, ScorePanel, TaskPanel, TracksPanel } from '../panels'
import { AudioTimelinePanel } from '@/features/timeline'
import { applyDefaultPreset, PANEL_IDS } from './preset'
import { loadLayout, saveLayout } from './layoutStorage'

const TimelinePanelAdapter: FunctionComponent<IDockviewPanelProps> = () => <AudioTimelinePanel />

const COMPONENTS: Record<string, FunctionComponent<IDockviewPanelProps>> = {
  tracks: TracksPanel,
  score: ScorePanel,
  inspector: InspectorPanel,
  timeline: TimelinePanelAdapter,
  tasks: TaskPanel,
}

const SAVE_DEBOUNCE_MS = 600

export function Workspace() {
  const { t } = useI18n()
  const theme = useUiStore((state) => state.theme)
  const layoutResetToken = useUiStore((state) => state.layoutResetToken)
  const apiRef = useRef<DockviewApi | null>(null)
  const disposableRef = useRef<{ dispose: () => void } | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const titles = useMemo(
    () => ({
      tracks: t('workspace.tracks'),
      score: t('workspace.score'),
      inspector: t('workspace.inspector'),
      timeline: t('workspace.timeline'),
      tasks: t('workspace.tasks'),
    }),
    [t],
  )
  const titlesRef = useRef(titles)
  titlesRef.current = titles

  const handleReady = (event: DockviewReadyEvent) => {
    apiRef.current = event.api
    const saved = loadLayout()
    let restored = false
    if (saved) {
      try {
        event.api.fromJSON(saved)
        restored = true
      } catch {
        restored = false
      }
    }
    if (!restored) {
      applyDefaultPreset(event.api, titlesRef.current)
    }

    disposableRef.current = event.api.onDidLayoutChange(() => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      const api = apiRef.current
      if (!api) return
      saveTimerRef.current = setTimeout(() => {
        if (apiRef.current) saveLayout(apiRef.current.toJSON())
      }, SAVE_DEBOUNCE_MS)
    })
  }

  // 语言切换时同步 dockview 标签页标题（布局结构不变）
  useEffect(() => {
    const api = apiRef.current
    if (!api) return
    const panels: Array<[string, string]> = [
      [PANEL_IDS.tracks, titles.tracks],
      [PANEL_IDS.score, titles.score],
      [PANEL_IDS.inspector, titles.inspector],
      [PANEL_IDS.timeline, titles.timeline],
      [PANEL_IDS.tasks, titles.tasks],
    ]
    panels.forEach(([id, title]) => api.getPanel(id)?.api.setTitle(title))
  }, [titles])

  // 用户主动重置布局
  useEffect(() => {
    if (layoutResetToken === 0) return
    const api = apiRef.current
    if (!api) return
    applyDefaultPreset(api, titlesRef.current)
  }, [layoutResetToken])

  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      disposableRef.current?.dispose()
      apiRef.current = null
    },
    [],
  )

  return (
    <div
      className="vws-dockview"
      aria-label={t('a11y.workspace')}
      data-testid="workspace-dockview"
    >
      <DockviewReact
        components={COMPONENTS}
        onReady={handleReady}
        theme={theme === 'dark' ? themeDark : themeLight}
        disableFloatingGroups
        singleTabMode="default"
      />
    </div>
  )
}
