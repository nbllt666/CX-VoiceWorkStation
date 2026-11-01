/**
 * 协议状态归一化（T9）。
 *
 * 后端 GET /api/protocols/status 返回：
 * `cxfc {enabled, plugin_id, running, server_url, plugin_name, tool_scope}`
 * `mcp  {enabled, endpoint, protocol_version, tool_scope, tools_count}`
 * 基座 DTO 早期使用 `tool_count` / `transports` / `stdio_command`；
 * 这里同时兼容两种命名，缺少 transports/stdio 时给出可读默认值。
 */
import type { ProtocolStatus } from '@/api/types'

export const DEFAULT_MCP_STDIO_COMMAND = 'python -m workstation.mcp.stdio_server'
export const DEFAULT_MCP_TRANSPORTS = ['stdio', 'http']

export interface CxfcStatusView {
  enabled: boolean
  running: boolean
  pluginId: string
  pluginName: string
  serverUrl: string
  toolScope: string
}

export interface McpStatusView {
  enabled: boolean
  endpoint: string
  protocolVersion: string
  toolCount: number
  transports: string[]
  stdioCommand: string
}

export interface ProtocolStatusView {
  cxfc: CxfcStatusView
  mcp: McpStatusView
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function normalizeProtocolStatus(payload: ProtocolStatus | unknown): ProtocolStatusView {
  const record = asRecord(payload)
  const cxfc = asRecord(record.cxfc)
  const mcp = asRecord(record.mcp)
  const transports =
    Array.isArray(mcp.transports) && mcp.transports.every((item) => typeof item === 'string')
      ? (mcp.transports as string[])
      : DEFAULT_MCP_TRANSPORTS

  return {
    cxfc: {
      enabled: Boolean(cxfc.enabled),
      running: Boolean(cxfc.running),
      pluginId: text(cxfc.plugin_id, '—'),
      pluginName: text(cxfc.plugin_name, '—'),
      serverUrl: text(cxfc.server_url, '—'),
      toolScope: text(cxfc.tool_scope, '—'),
    },
    mcp: {
      enabled: Boolean(mcp.enabled),
      endpoint: text(mcp.endpoint, '/mcp'),
      protocolVersion: text(mcp.protocol_version, '—'),
      toolCount: count(mcp.tools_count ?? mcp.tool_count),
      transports,
      stdioCommand: text(mcp.stdio_command, DEFAULT_MCP_STDIO_COMMAND),
    },
  }
}
