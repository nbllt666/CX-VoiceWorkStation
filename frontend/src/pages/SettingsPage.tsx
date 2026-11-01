import { useEffect, useState } from 'react'
import {
  Activity,
  HardDrive,
  Keyboard,
  Languages,
  Moon,
  PackageOpen,
  RotateCcw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
} from 'lucide-react'
import { Button, Empty, Loading, Panel } from '@/components/ui'
import { isMockEnabled } from '@/api/http'
import { useHealthQuery, useSettingsStatusQuery } from '@/api/queries'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { SHORTCUT_DEFINITIONS, comboFromKeyboardEvent, resolveBindings } from '@/app/shortcuts/registry'
import type { ShortcutId } from '@/app/shortcuts/registry'
import { normalizeSettingsStatus } from '@/components/settings/settingsModel'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import { PageShell } from './PageShell'
import { cn } from '@/lib/cn'

const FEATURE_LABEL: Record<string, TranslationKey> = {
  singing_engine: 'settings.feature.singing_engine',
  separation_enabled: 'settings.feature.separation_enabled',
  cxfc_enabled: 'settings.feature.cxfc_enabled',
  mcp_enabled: 'settings.feature.mcp_enabled',
  projects_enabled: 'settings.feature.projects_enabled',
  audio_edit_enabled: 'settings.feature.audio_edit_enabled',
}

const PATH_LABEL: Record<string, TranslationKey> = {
  models_dir: 'settings.path.models_dir',
  so_vits_svc_dir: 'settings.path.so_vits_svc_dir',
  diffsinger_dir: 'settings.path.diffsinger_dir',
  training_data_dir: 'settings.path.training_data_dir',
  ffmpeg_path: 'settings.path.ffmpeg_path',
  demucs_engine_dir: 'settings.path.demucs_engine_dir',
  audiosep_engine_dir: 'settings.path.audiosep_engine_dir',
}

export function SettingsPage() {
  const { t, language } = useI18n()
  const theme = useUiStore((state) => state.theme)
  const setTheme = useUiStore((state) => state.setTheme)
  const setLanguage = useUiStore((state) => state.setLanguage)
  const overrides = useUiStore((state) => state.shortcuts)
  const setShortcut = useUiStore((state) => state.setShortcut)
  const resetShortcuts = useUiStore((state) => state.resetShortcuts)
  const resetLayout = useUiStore((state) => state.resetLayout)
  const notify = useToastStore((state) => state.notify)
  const healthQuery = useHealthQuery()
  const settingsQuery = useSettingsStatusQuery()

  const [editingShortcut, setEditingShortcut] = useState<ShortcutId | null>(null)
  const bindings = resolveBindings(overrides)

  useEffect(() => {
    if (!editingShortcut) return
    const handler = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setEditingShortcut(null)
        return
      }
      const combo = comboFromKeyboardEvent(event)
      if (!combo) return
      setShortcut(editingShortcut, combo)
      notify('success', t('toast.shortcutSaved'), combo)
      setEditingShortcut(null)
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [editingShortcut, notify, setShortcut, t])

  const health = healthQuery.data
  const runtime = settingsQuery.data ? normalizeSettingsStatus(settingsQuery.data) : null

  return (
    <PageShell title={t('settings.title')} description={t('settings.subtitle')}>
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title={t('settings.appearance')}
          subtitle={isMockEnabled() ? t('settings.mockNotice') : undefined}
        >
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted">{t('settings.theme')}</span>
              <div className="flex gap-2" role="group" aria-label={t('settings.theme')}>
                <Button
                  size="sm"
                  variant={theme === 'dark' ? 'primary' : 'secondary'}
                  aria-pressed={theme === 'dark'}
                  iconLeft={<Moon className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => setTheme('dark')}
                >
                  {t('settings.themeDark')}
                </Button>
                <Button
                  size="sm"
                  variant={theme === 'light' ? 'primary' : 'secondary'}
                  aria-pressed={theme === 'light'}
                  iconLeft={<Sun className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => setTheme('light')}
                >
                  {t('settings.themeLight')}
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="settings-language" className="text-[11px] font-medium text-muted">
                {t('settings.language')}
              </label>
              <div className="flex items-center gap-2">
                <Languages className="h-4 w-4 text-muted" aria-hidden="true" />
                <select
                  id="settings-language"
                  value={language}
                  onChange={(event) => {
                    setLanguage(event.target.value === 'en-US' ? 'en-US' : 'zh-CN')
                    notify('success', t('toast.languageChanged'))
                  }}
                  className="h-9 w-full max-w-[220px] rounded-md border border-border bg-surface px-2 text-xs text-fg"
                >
                  <option value="zh-CN">简体中文</option>
                  <option value="en-US">English</option>
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-muted">{t('settings.layout')}</span>
              <Button
                size="sm"
                variant="secondary"
                iconLeft={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => {
                  resetLayout()
                  notify('success', t('toast.layoutReset'))
                }}
                className="self-start"
              >
                {t('settings.resetLayout')}
              </Button>
            </div>
          </div>
        </Panel>

        <Panel
          title={t('settings.shortcuts')}
          subtitle={editingShortcut ? t('settings.shortcutCapture') : t('settings.shortcutsHint')}
          actions={
            <Button
              size="sm"
              variant="ghost"
              iconLeft={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                resetShortcuts()
                notify('success', t('toast.shortcutsReset'))
              }}
            >
              {t('settings.resetShortcuts')}
            </Button>
          }
          contentClassName="max-h-[420px]"
        >
          <div className="flex flex-col gap-1">
            {SHORTCUT_DEFINITIONS.map((definition) => {
              const editing = editingShortcut === definition.id
              return (
                <div
                  key={definition.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2/40 px-2.5 py-1.5"
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-fg">
                    <Keyboard className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <span className="truncate">{t(definition.labelKey)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={cn(
                        'min-w-[92px] rounded border px-1.5 py-0.5 text-center font-mono text-[10px]',
                        editing
                          ? 'border-accent bg-accent/15 text-accent'
                          : 'border-border bg-surface text-muted',
                      )}
                      aria-live="polite"
                    >
                      {editing ? t('settings.shortcutCapture') : bindings[definition.id]}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-[10px]"
                      onClick={() => setEditingShortcut(editing ? null : definition.id)}
                      aria-label={`${t('settings.shortcutEdit')}: ${t(definition.labelKey)}`}
                    >
                      {t('settings.shortcutEdit')}
                    </Button>
                  </span>
                </div>
              )
            })}
          </div>
        </Panel>
      </div>

      <Panel title={t('settings.runtime')} subtitle={t('settings.readonlyHint')}>
        {settingsQuery.isPending ? (
          <Loading label={t('common.loading')} />
        ) : settingsQuery.isError ? (
          <Empty
            icon={<Activity className="h-7 w-7" aria-hidden="true" />}
            title={t('settings.loadError')}
            action={
              <Button size="sm" onClick={() => void settingsQuery.refetch()}>
                {t('common.retry')}
              </Button>
            }
          />
        ) : runtime ? (
          <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-4">
            <section className="flex flex-col gap-2" aria-label={t('settings.server')}>
              <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <Server className="h-3.5 w-3.5" aria-hidden="true" />
                {t('settings.server')}
              </h3>
              <div className="flex items-center gap-2 rounded-md border border-border bg-surface-2/50 px-2.5 py-2 text-[11px]">
                <span
                  className={cn('h-2 w-2 rounded-full', health ? 'bg-success' : 'bg-danger')}
                  aria-hidden="true"
                />
                <span className="text-muted">
                  {healthQuery.isPending
                    ? t('topbar.health.checking')
                    : health
                      ? t('topbar.health.online')
                      : t('topbar.health.offline')}
                </span>
                <span className="ml-auto font-mono text-[10px]">
                  {health?.version ?? '—'}
                </span>
              </div>
              <InfoLine label={t('settings.host')} value={runtime.server.host} />
              <InfoLine label={t('settings.port')} value={runtime.server.port} />
              <InfoLine
                label={t('settings.workers')}
                value={
                  runtime.server.workers <= 1
                    ? t('settings.singleWorker')
                    : String(runtime.server.workers)
                }
                hint={t('settings.workerHint')}
              />
              <InfoLine
                label={t('settings.debug')}
                value={runtime.server.debug ? t('settings.enabled') : t('settings.disabled')}
              />
              <div className="rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5">
                <span className="text-[10px] text-muted">{t('settings.cors')}</span>
                <div className="mt-1 flex flex-wrap gap-1">
                  {runtime.server.corsOrigins.length > 0 ? (
                    runtime.server.corsOrigins.map((origin) => (
                      <span
                        key={origin}
                        className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] text-muted"
                      >
                        {origin}
                      </span>
                    ))
                  ) : (
                    <span className="text-[10px] text-muted">—</span>
                  )}
                </div>
              </div>
            </section>

            <section className="flex flex-col gap-2" aria-label={t('settings.features')}>
              <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                {t('settings.features')}
              </h3>
              {runtime.features.length === 0 ? (
                <p className="text-[11px] text-muted">{t('common.empty')}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {runtime.features.map((feature) => (
                    <li
                      key={feature.key}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="truncate text-muted">
                        {FEATURE_LABEL[feature.key] ? t(FEATURE_LABEL[feature.key]) : feature.key}
                      </span>
                      {typeof feature.value === 'boolean' ? (
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 text-[10px] font-medium',
                            feature.value
                              ? 'bg-success/15 text-success'
                              : 'bg-surface-3 text-muted',
                          )}
                        >
                          {feature.value ? t('settings.enabled') : t('settings.disabled')}
                        </span>
                      ) : (
                        <span className="font-mono text-[10px] text-fg">{feature.value}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="flex flex-col gap-2" aria-label={t('settings.paths')}>
              <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                {t('settings.paths')}
              </h3>
              {runtime.externalPaths.length === 0 ? (
                <p className="text-[11px] text-muted">{t('common.empty')}</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {runtime.externalPaths.map((item) => (
                    <li
                      key={item.key}
                      className="rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-fg">
                          {PATH_LABEL[item.key] ? t(PATH_LABEL[item.key]) : item.key}
                        </span>
                        <span className={item.reachable ? 'text-success' : 'text-warning'}>
                          {item.reachable ? t('settings.pathExists') : t('settings.pathMissing')}
                        </span>
                      </div>
                      <p className="break-all font-mono text-[10px] text-muted">{item.path || '—'}</p>
                      {!item.reachable ? (
                        <p className="mt-0.5 break-words text-[10px] text-warning">
                          {item.hint ?? t('settings.pathHint')}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="flex flex-col gap-2" aria-label={t('settings.offlineAssets')}>
              <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <PackageOpen className="h-3.5 w-3.5" aria-hidden="true" />
                {t('settings.offlineAssets')}
              </h3>
              {runtime.offline.length === 0 ? (
                <p className="text-[11px] text-muted">{t('settings.offlineUnavailable')}</p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {runtime.offline.map((asset) => (
                    <li
                      key={asset.key}
                      className={cn(
                        'rounded border px-1.5 py-0.5 text-[10px]',
                        asset.value === true
                          ? 'border-success/40 bg-success/10 text-success'
                          : asset.value === false
                            ? 'border-warning/40 bg-warning/10 text-warning'
                            : 'border-border bg-surface-2 text-muted',
                      )}
                    >
                      {asset.key}:{' '}
                      {asset.value === true
                        ? t('settings.enabled')
                        : asset.value === false
                          ? t('settings.disabled')
                          : t('settings.unknown')}
                    </li>
                  ))}
                </ul>
              )}
              <p className="flex items-start gap-1.5 rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5 text-[10px] leading-4 text-muted">
                <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-success" aria-hidden="true" />
                {t('settings.readonlyHint')}
              </p>
              {runtime.safetyNotes.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {runtime.safetyNotes.map((note) => (
                    <li key={note} className="break-words text-[10px] text-muted">
                      • {note}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          </div>
        ) : null}
      </Panel>
    </PageShell>
  )
}

function InfoLine({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="shrink-0 text-muted">{label}</span>
        <span className="min-w-0 break-all text-right font-mono text-[10px] text-fg">{value}</span>
      </div>
      {hint ? <p className="mt-0.5 text-[10px] text-muted/80">{hint}</p> : null}
    </div>
  )
}
