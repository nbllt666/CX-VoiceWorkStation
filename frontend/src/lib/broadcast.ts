/**
 * 多标签 UI 同步（BroadcastChannel，失败静默降级为 no-op）。
 * 仅同步 UI 会话状态（主题/语言/选择/布局重置），不同步谱面真源。
 */
export type UiBroadcastMessage =
  | { type: 'theme'; value: 'dark' | 'light' }
  | { type: 'language'; value: 'zh-CN' | 'en-US' }
  | { type: 'selection'; value: unknown }
  | { type: 'layout'; value: number }

const CHANNEL_NAME = 'vws-ui-sync'

let channel: BroadcastChannel | null | undefined

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel
  try {
    channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null
  } catch {
    channel = null
  }
  return channel
}

export function broadcastUi(message: UiBroadcastMessage): void {
  getChannel()?.postMessage(message)
}

export function onUiBroadcast(handler: (message: UiBroadcastMessage) => void): () => void {
  const ch = getChannel()
  if (!ch) return () => {}
  const listener = (event: MessageEvent<UiBroadcastMessage>) => {
    if (event.data && typeof event.data.type === 'string') handler(event.data)
  }
  ch.addEventListener('message', listener)
  return () => ch.removeEventListener('message', listener)
}
