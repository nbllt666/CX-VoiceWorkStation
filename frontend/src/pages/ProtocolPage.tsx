import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Radio, Trash2, Wrench } from 'lucide-react'
import { cxfcApi } from '@/api/cxfc'
import { mcpApi } from '@/api/mcp'
import { useCxfcSkillsQuery, useCxfcToolsQuery, useProtocolStatusQuery } from '@/api/queries'
import type { CxfcCallResponse } from '@/api/types'
import { Button, Empty, Input, Loading, Panel } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import { normalizeProtocolStatus } from '@/components/protocol/protocolModel'
import { useI18n } from '@/i18n'
import { useProtocolStore } from '@/stores/protocolStore'
import { cn } from '@/lib/cn'
import { PageShell } from './PageShell'

const DEFAULT_TOOL = 'music_list_instruments'
const ARGS_SUMMARY_LIMIT = 120

function truncate(text: string): string {
  const compact = text.replace(/\s+/g, ' ')
  return compact.length > ARGS_SUMMARY_LIMIT
    ? `${compact.slice(0, ARGS_SUMMARY_LIMIT)}…`
    : compact
}

function responseErrorText(response: CxfcCallResponse): string | undefined {
  if (response.success) return undefined
  if (typeof response.error === 'string') return response.error
  if (response.error && typeof response.error === 'object') return response.error.message
  return undefined
}

type McpMethod = 'initialize' | 'tools/list'

/**
 * 协议控制台（T9）：CXFC 注册状态 + /tools /skills 清单 + 手动调用；
 * MCP 端点/stdio/版本/工具数 + initialize / tools/list 联调；
 * 最近 20 次调用记录（localStorage，由 protocolStore 持久化）。
 */
export function ProtocolPage() {
  const { t, language } = useI18n()
  const toolsQuery = useCxfcToolsQuery()
  const skillsQuery = useCxfcSkillsQuery()
  const statusQuery = useProtocolStatusQuery()

  const calls = useProtocolStore((state) => state.calls)
  const addCall = useProtocolStore((state) => state.addCall)
  const clearCalls = useProtocolStore((state) => state.clearCalls)

  const [toolName, setToolName] = useState(DEFAULT_TOOL)
  const [argsText, setArgsText] = useState('{}')
  const [callResult, setCallResult] = useState<CxfcCallResponse | null>(null)
  const [callError, setCallError] = useState<string | null>(null)

  const [mcpResult, setMcpResult] = useState<Record<string, unknown> | null>(null)
  const [mcpError, setMcpError] = useState<string | null>(null)
  const startRef = useRef(0)

  const statusView = statusQuery.data ? normalizeProtocolStatus(statusQuery.data) : null

  const callMutation = useMutation({
    mutationFn: async () => {
      const trimmed = toolName.trim()
      if (!trimmed) throw new Error(t('protocol.manualTool'))
      let parsed: unknown
      try {
        parsed = JSON.parse(argsText)
      } catch {
        throw new Error(t('protocol.invalidJson'))
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(t('protocol.invalidJson'))
      }
      startRef.current = performance.now()
      return cxfcApi.call({ tool: trimmed, arguments: parsed as Record<string, unknown> })
    },
    onSuccess: (response) => {
      const durationMs = Math.round(performance.now() - startRef.current)
      setCallResult(response)
      setCallError(null)
      addCall({
        channel: 'cxfc',
        tool: toolName.trim(),
        argsSummary: truncate(argsText),
        success: response.success,
        durationMs,
        error: responseErrorText(response),
      })
    },
    onError: (error) => {
      const durationMs = Math.round(performance.now() - startRef.current)
      setCallResult(null)
      setCallError(describeApiError(error, t('protocol.resultFailure')))
      addCall({
        channel: 'cxfc',
        tool: toolName.trim(),
        argsSummary: truncate(argsText),
        success: false,
        durationMs,
        error: describeApiError(error, t('protocol.resultFailure')),
      })
    },
  })

  const mcpMutation = useMutation({
    mutationFn: async (method: McpMethod) => {
      const payload =
        method === 'initialize'
          ? {
              jsonrpc: '2.0',
              id: 1,
              method,
              params: {
                protocolVersion: statusView?.mcp.protocolVersion ?? '2025-06-18',
                capabilities: {},
                clientInfo: { name: 'cx-voiceworkstation-ui', version: '0.1.0' },
              },
            }
          : { jsonrpc: '2.0', id: 2, method, params: {} }
      startRef.current = performance.now()
      const result = await mcpApi.rpc(payload)
      return { method, result }
    },
    onSuccess: ({ method, result }) => {
      const durationMs = Math.round(performance.now() - startRef.current)
      setMcpResult(result)
      setMcpError(null)
      addCall({
        channel: 'mcp',
        tool: method,
        argsSummary: '{}',
        success: true,
        durationMs,
      })
    },
    onError: (error, method) => {
      const durationMs = Math.round(performance.now() - startRef.current)
      setMcpResult(null)
      setMcpError(describeApiError(error, t('protocol.mcpUnavailable')))
      addCall({
        channel: 'mcp',
        tool: method ?? 'mcp',
        argsSummary: '{}',
        success: false,
        durationMs,
        error: describeApiError(error, t('protocol.mcpUnavailable')),
      })
    },
  })

  const tools = toolsQuery.data?.tools ?? []

  return (
    <PageShell title={t('protocol.title')} description={t('protocol.subtitle')}>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <Panel
            title={t('protocol.cxfc')}
            subtitle={
              toolsQuery.data ? t('protocol.toolCount', { count: tools.length }) : undefined
            }
          >
            {toolsQuery.isPending ? (
              <Loading label={t('common.loading')} />
            ) : toolsQuery.isError ? (
              <Empty
                title={t('common.error')}
                description={describeApiError(toolsQuery.error, t('common.error'))}
                action={
                  <Button size="sm" onClick={() => void toolsQuery.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              />
            ) : tools.length > 0 ? (
              <div className="flex flex-col gap-2">
                <ul className="flex flex-col gap-1.5" aria-label={t('protocol.tools')}>
                  {tools.map((tool) => (
                    <li
                      key={tool.name}
                      className="rounded-md border border-border bg-surface-2/50 p-2.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <Wrench className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        <span className="font-mono text-[11px] font-medium text-fg">
                          {tool.name}
                        </span>
                        {tool.exposed_in ? (
                          <span className="rounded bg-surface-3 px-1 py-0.5 text-[10px] text-muted">
                            {tool.exposed_in}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] leading-4 text-muted">{tool.description}</p>
                    </li>
                  ))}
                </ul>

                <h3 className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  {t('protocol.skills')}
                </h3>
                {skillsQuery.isPending ? (
                  <Loading size="sm" />
                ) : skillsQuery.isError ? (
                  <Empty
                    title={t('common.error')}
                    action={
                      <Button size="sm" onClick={() => void skillsQuery.refetch()}>
                        {t('common.retry')}
                      </Button>
                    }
                  />
                ) : skillsQuery.data && skillsQuery.data.skills.length > 0 ? (
                  <ul className="flex flex-col gap-1.5">
                    {skillsQuery.data.skills.map((skill) => (
                      <li key={skill.name} className="rounded-md border border-border p-2.5">
                        <span className="text-[11px] font-medium">{skill.name}</span>
                        <p className="mt-0.5 text-[10px] leading-4 text-muted">
                          {skill.description}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {skill.trigger_keywords.map((keyword) => (
                            <span
                              key={keyword}
                              className="rounded bg-surface-3 px-1 py-0.5 text-[10px] text-muted"
                            >
                              {keyword}
                            </span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty title={t('common.empty')} />
                )}
              </div>
            ) : (
              <Empty title={t('common.empty')} />
            )}
          </Panel>

          <Panel title={t('protocol.manual')}>
            <div className="flex flex-col gap-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <Input
                  label={t('protocol.manualTool')}
                  value={toolName}
                  placeholder={t('protocol.toolNamePlaceholder')}
                  onChange={(event) => setToolName(event.target.value)}
                />
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label htmlFor="protocol-args" className="text-xs font-medium text-muted">
                    {t('protocol.manualArgs')}
                  </label>
                  <textarea
                    id="protocol-args"
                    value={argsText}
                    spellCheck={false}
                    rows={3}
                    onChange={(event) => setArgsText(event.target.value)}
                    className="w-full rounded-md border border-border bg-surface px-2.5 py-2 font-mono text-[11px] text-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  loading={callMutation.isPending}
                  onClick={() => callMutation.mutate()}
                >
                  {callMutation.isPending ? t('protocol.executing') : t('protocol.execute')}
                </Button>
                {callError ? <span className="text-[10px] text-danger">{callError}</span> : null}
                {callResult ? (
                  <span
                    className={cn(
                      'text-[10px]',
                      callResult.success ? 'text-success' : 'text-danger',
                    )}
                  >
                    {callResult.success ? t('protocol.resultSuccess') : t('protocol.resultFailure')}
                  </span>
                ) : null}
              </div>

              <div>
                <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted">
                  {t('protocol.result')}
                </h3>
                {callResult ? (
                  <pre className="mt-1 max-h-56 overflow-auto rounded-md border border-border bg-surface-2/50 p-2 font-mono text-[10px] leading-4 text-fg">
                    {JSON.stringify(callResult, null, 2)}
                  </pre>
                ) : (
                  <p className="mt-1 text-[10px] text-muted">{t('protocol.resultEmpty')}</p>
                )}
              </div>
            </div>
          </Panel>

          <Panel
            title={t('protocol.calls')}
            subtitle={t('protocol.callsHint')}
            actions={
              calls.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={clearCalls}
                >
                  {t('protocol.clearCalls')}
                </Button>
              ) : undefined
            }
          >
            {calls.length === 0 ? (
              <Empty title={t('protocol.callsEmpty')} description={t('protocol.callsEmptyDesc')} />
            ) : (
              <ul className="flex flex-col gap-1.5">
                {calls.map((call) => (
                  <li
                    key={call.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          'rounded px-1 py-0.5 text-[10px] uppercase',
                          call.channel === 'mcp'
                            ? 'bg-accent/15 text-accent'
                            : 'bg-surface-3 text-muted',
                        )}
                      >
                        {t(call.channel === 'mcp' ? 'protocol.channel.mcp' : 'protocol.channel.cxfc')}
                      </span>
                      <span className="truncate font-mono">{call.tool}</span>
                      {call.argsSummary ? (
                        <span className="hidden max-w-[220px] truncate font-mono text-[10px] text-muted sm:inline">
                          {call.argsSummary}
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-[10px] text-muted">
                      <span>{call.durationMs} ms</span>
                      <span>{new Date(call.at).toLocaleTimeString(language)}</span>
                      <span className={call.success ? 'text-success' : 'text-danger'}>
                        {call.success ? t('protocol.callSuccess') : t('protocol.callFailed')}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="flex flex-col gap-3">
          <Panel title={t('protocol.registration')}>
            {statusQuery.isPending ? (
              <Loading label={t('common.loading')} />
            ) : statusQuery.isError ? (
              <Empty
                title={t('common.error')}
                description={describeApiError(statusQuery.error, t('common.error'))}
                action={
                  <Button size="sm" onClick={() => void statusQuery.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              />
            ) : statusView ? (
              <div className="flex flex-col gap-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5">
                  <span className="text-muted">{t('protocol.cxfc')}</span>
                  <span
                    className={cn(
                      'flex items-center gap-1.5 font-medium',
                      statusView.cxfc.enabled ? 'text-success' : 'text-warning',
                    )}
                  >
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        statusView.cxfc.enabled ? 'bg-success' : 'bg-warning',
                      )}
                      aria-hidden="true"
                    />
                    {statusView.cxfc.enabled ? t('protocol.enabled') : t('protocol.disabled')}
                  </span>
                </div>
                <InfoRow label={t('protocol.pluginId')} value={statusView.cxfc.pluginId} />
                <InfoRow label={t('protocol.pluginName')} value={statusView.cxfc.pluginName} />
                <InfoRow
                  label={t('protocol.running')}
                  value={statusView.cxfc.running ? t('protocol.running') : t('protocol.stopped')}
                />
                <InfoRow label={t('protocol.serverUrl')} value={statusView.cxfc.serverUrl} />
                <InfoRow label={t('protocol.toolScope')} value={statusView.cxfc.toolScope} />
              </div>
            ) : null}
          </Panel>

          <Panel title={t('protocol.mcp')}>
            {statusQuery.isPending ? (
              <Loading label={t('common.loading')} />
            ) : statusView ? (
              <div className="flex flex-col gap-1.5 text-[11px]">
                <InfoRow
                  label={t('protocol.endpoint')}
                  value={statusView.mcp.endpoint}
                  hint={t('protocol.endpointHint')}
                />
                <InfoRow
                  label={t('protocol.protocolVersion')}
                  value={statusView.mcp.protocolVersion}
                />
                <InfoRow
                  label={t('protocol.mcpTools')}
                  value={String(statusView.mcp.toolCount)}
                />
                <InfoRow
                  label={t('protocol.transports')}
                  value={statusView.mcp.transports.join(' / ')}
                />
                <InfoRow
                  label={t('protocol.stdio')}
                  value={statusView.mcp.stdioCommand}
                  hint={t('protocol.stdioHint')}
                />
                <div className="flex items-center gap-2 rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5">
                  <Radio className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span className="text-muted">{t('protocol.mcp')}</span>
                  <span
                    className={cn(
                      'ml-auto font-medium',
                      statusView.mcp.enabled ? 'text-success' : 'text-warning',
                    )}
                  >
                    {statusView.mcp.enabled ? t('protocol.enabled') : t('protocol.disabled')}
                  </span>
                </div>
              </div>
            ) : null}
          </Panel>

          <Panel title={t('protocol.mcpDebug')}>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={mcpMutation.isPending && mcpMutation.variables === 'initialize'}
                  onClick={() => mcpMutation.mutate('initialize')}
                >
                  {t('protocol.initialize')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={mcpMutation.isPending && mcpMutation.variables === 'tools/list'}
                  onClick={() => mcpMutation.mutate('tools/list')}
                >
                  {t('protocol.toolsList')}
                </Button>
              </div>

              {mcpError ? (
                <p
                  role="alert"
                  className="break-words rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
                >
                  {t('protocol.mcpUnavailable')}: {mcpError}
                </p>
              ) : null}

              <div>
                <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted">
                  {t('protocol.mcpResult')}
                </h3>
                {mcpResult ? (
                  <pre className="mt-1 max-h-56 overflow-auto rounded-md border border-border bg-surface-2/50 p-2 font-mono text-[10px] leading-4 text-fg">
                    {JSON.stringify(mcpResult, null, 2)}
                  </pre>
                ) : (
                  <p className="mt-1 text-[10px] text-muted">{t('protocol.mcpDebugEmpty')}</p>
                )}
              </div>
            </div>
          </Panel>
        </div>
      </div>
    </PageShell>
  )
}

function InfoRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="shrink-0 text-muted">{label}</span>
        <span className="min-w-0 break-all text-right font-mono text-[10px] text-fg">{value}</span>
      </div>
      {hint ? <p className="mt-0.5 text-[10px] text-muted/80">{hint}</p> : null}
    </div>
  )
}
