import { http } from './http'
import { protocolsApi } from './protocols'
import type { McpInfo, ProtocolStatus } from './types'

type McpStatus = NonNullable<ProtocolStatus['mcp']>

const DEFAULT_MCP: McpInfo = {
  enabled: false,
  endpoint: '/mcp',
  stdio_command: 'python -m modelstation.mcp.stdio_server',
  protocol_version: '2025-06-18',
  tool_count: 0,
  transports: ['stdio', 'http'],
}

export const mcpApi = {
  /** MCP 能力来自 /api/protocols/status（/mcp 本身是传输端点，不提供元信息） */
  async info(): Promise<McpInfo> {
    const status = await protocolsApi.status()
    const mcp: McpStatus | undefined = status.mcp
    if (!mcp) return DEFAULT_MCP
    return {
      enabled: mcp.enabled ?? false,
      endpoint: mcp.endpoint ?? DEFAULT_MCP.endpoint,
      stdio_command: DEFAULT_MCP.stdio_command,
      protocol_version: mcp.protocol_version ?? DEFAULT_MCP.protocol_version,
      tool_count: mcp.tool_count ?? 0,
      transports: mcp.transports ?? DEFAULT_MCP.transports,
    }
  },

  async rpc(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return http.post<Record<string, unknown>>('/mcp', payload, { timeoutMs: 60_000 })
  },
}
