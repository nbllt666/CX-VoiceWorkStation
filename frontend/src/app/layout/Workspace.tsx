import { useEffect, useMemo, useRef, useState } from 'react'
import type { FunctionComponent } from 'react'
import { DockviewReact, themeDark, themeLight } from 'dockview'
import type { DockviewApi, DockviewReadyEvent, IDockviewPanelProps } from 'dockview'
import { PanelTop } from 'lucide-react'
import { useI18n } from '@/i18n'
import { useUiStore } from '@/stores/uiStore'
import { useToastStore } from '@/stores/toastStore'
import { cn } from '@/lib/cn'
import { InspectorPanel, ScorePanel, TaskPanel, TracksPanel } from '../panels'
import { AudioTimelinePanel } from '@/features/timeline'
import { isTimelineRecording } from '@/features/timeline/recordingRegistry'
import { ComposeToolbar } from '@/features/compose/ComposeToolbar'
import { applyDefaultPreset, hasAllPanels, PANEL_IDS, PANEL_KEYS, resolvePlacement, shouldRebuildLayout } from './preset'
import type { PanelKey } from './preset'
import { loadLayoutWithStatus, saveLayout } from './layoutStorage'

const TimelinePanelAdapter: FunctionComponent<IDockviewPanelProps> = () => <AudioTimelinePanel />

const COMPONENTS: Record<string, FunctionComponent<IDockviewPanelProps>> = {
  tracks: TracksPanel,
  score: ScorePanel,
  inspector: InspectorPanel,
  timeline: TimelinePanelAdapter,
  tasks: TaskPanel,
}

const SAVE_DEBOUNCE_MS = 600

const PANEL_COMPONENTS: Record<PanelKey, string> = {
  tracks: 'tracks',
  score: 'score',
  inspector: 'inspector',
  timeline: 'timeline',
  tasks: 'tasks',
}

const EMPTY_HIDDEN: Record<PanelKey, boolean> = {
  tracks: false,
  score: false,
  inspector: false,
  timeline: false,
  tasks: false,
}

export function Workspace() {
  const { t } = useI18n()
  const theme = useUiStore((state) => state.theme)
  const layoutResetToken = useUiStore((state) => state.layoutResetToken)
  const notify = useToastStore((state) => state.notify)
  const apiRef = useRef<DockviewApi | null>(null)
  const disposableRef = useRef<{ dispose: () => void } | null>(null)
  const removePanelDisposableRef = useRef<{ dispose: () => void } | null>(null)
  const rebuildingRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveWarnedRef = useRef(false)

  const [hidden, setHidden] = useState<Record<PanelKey, boolean>>(EMPTY_HIDDEN)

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
    const loaded = loadLayoutWithStatus()
    let restored = false
    if (loaded.layout) {
      try {
        event.api.fromJSON(loaded.layout)
        restored = hasAllPanels(event.api)
      } catch {
        restored = false
      }
    }
    if (!restored) {
      rebuildingRef.current = true
      try {
        applyDefaultPreset(event.api, titlesRef.current)
      } finally {
        rebuildingRef.current = false
      }
      if (loaded.error === 'version') {
        // 布局预设升级：旧布局已丢弃并按新默认重建，立即持久化新几何
        saveLayout(event.api.toJSON())
        notify('success', t('compose.layoutMigrated'))
      } else if (loaded.error) {
        notify('warning', t('compose.layoutRestoreFailed'))
      } else if (loaded.layout) {
        notify('warning', t('compose.layoutMissingPanels'))
      }
    }

    removePanelDisposableRef.current = event.api.onDidRemovePanel((panel) => {
      // 重建预设时 clear() 会逐个移除面板，这里不干预
      if (rebuildingRef.current) return
      // 标签「×」/右键关闭等路径不受工具栏守卫约束，需要在最后一个面板被关掉时兜底恢复
      if (event.api.panels.length > 0) return
      const key = PANEL_KEYS.find((item) => PANEL_IDS[item] === panel.id)
      if (!key) return
      event.api.addPanel({
        id: PANEL_IDS[key],
        component: PANEL_COMPONENTS[key],
        title: titlesRef.current[key],
        ...resolvePlacement(event.api, key),
      })
      notify('warning', t('compose.keepOnePanel'))
    })

    disposableRef.current = event.api.onDidLayoutChange(() => {
      const apiNow = apiRef.current
      if (apiNow) {
        // 手动关闭/恢复标签后同步工具栏勾选状态
        setHidden(
          Object.fromEntries(
            PANEL_KEYS.map((key) => [key, !apiNow.getPanel(PANEL_IDS[key])]),
          ) as Record<PanelKey, boolean>,
        )
      }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      const api = apiRef.current
      if (!api) return
      saveTimerRef.current = setTimeout(() => {
        if (!apiRef.current) return
        const ok = saveLayout(apiRef.current.toJSON())
        if (!ok && !saveWarnedRef.current) {
          saveWarnedRef.current = true
          notify('warning', t('compose.layoutSaveFailed'))
        }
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
    rebuildingRef.current = true
    try {
      applyDefaultPreset(api, titlesRef.current)
    } finally {
      rebuildingRef.current = false
    }
    saveLayout(api.toJSON())
    setHidden(EMPTY_HIDDEN)
  }, [layoutResetToken])

  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      disposableRef.current?.dispose()
      removePanelDisposableRef.current?.dispose()
      apiRef.current = null
    },
    [],
  )

  const togglePanel = (key: PanelKey) => {
    const api = apiRef.current
    if (!api) return
    const panel = api.getPanel(PANEL_IDS[key])
    if (panel) {
      // 至少保留一个可见面板，避免空白工作区
      if (api.panels.length <= 1) {
        notify('warning', t('compose.keepOnePanel'))
        return
      }
      panel.api.close()
      setHidden((prev) => ({ ...prev, [key]: true }))
      return
    }
    const missing = PANEL_KEYS.filter((item) => !api.getPanel(PANEL_IDS[item]))
    // 布局已残缺（打开 ≤2 个）且没有录音时才重建预设；否则增量停靠，
    // 以保留用户手工拖拽的面板比例、避免中断进行中的时间线录音。
    if (
      shouldRebuildLayout({
        missingCount: missing.length,
        openCount: api.panels.length,
        recording: isTimelineRecording(),
      })
    ) {
      rebuildingRef.current = true
      try {
        applyDefaultPreset(api, titlesRef.current)
      } finally {
        rebuildingRef.current = false
      }
      notify('info', t('compose.layoutRebuilt'))
      missing.forEach((item) => {
        if (item === key) return
        api.getPanel(PANEL_IDS[item])?.api.close()
      })
    } else {
      api.addPanel({
        id: PANEL_IDS[key],
        component: PANEL_COMPONENTS[key],
        title: titlesRef.current[key],
        ...resolvePlacement(api, key),
      })
    }
    setHidden((prev) => ({ ...prev, [key]: false }))
  }

  const resetPreset = () => {
    const api = apiRef.current
    if (!api) return
    applyDefaultPreset(api, titlesRef.current)
    setHidden(EMPTY_HIDDEN)
  }

  const panelLabels: Record<PanelKey, string> = {
    tracks: t('workspace.tracks'),
    score: t('workspace.score'),
    inspector: t('workspace.inspector'),
    timeline: t('workspace.timeline'),
    tasks: t('workspace.tasks'),
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="compose-workspace">
      <ComposeToolbar />
      <div className="relative min-h-0 flex-1">
        <div
          className="absolute right-2 top-2 z-20 flex items-center gap-1 rounded-md border border-border bg-surface/90 px-1.5 py-1 shadow-sm backdrop-blur"
          aria-label={t('compose.panelVisibility')}
        >
          <PanelTop className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          {PANEL_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={!hidden[key]}
              data-testid={`toggle-panel-${key}`}
              onClick={() => togglePanel(key)}
              className={cn(
                'rounded px-1.5 py-0.5 text-[10px] transition-colors',
                hidden[key]
                  ? 'text-muted/60 line-through hover:bg-surface-3'
                  : 'bg-accent/15 text-accent hover:bg-accent/25',
              )}
            >
              {panelLabels[key]}
            </button>
          ))}
          <button
            type="button"
            data-testid="workspace-reset-layout"
            onClick={resetPreset}
            className="ml-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-3 hover:text-fg"
          >
            {t('workspace.reset')}
          </button>
        </div>

        <div
          className="vws-dockview h-full"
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
      </div>
    </div>
  )
}
