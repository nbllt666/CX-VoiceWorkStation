/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
  readonly VITE_MOCK?: string
  readonly VITE_SSE_ENABLED?: string
  readonly VITE_TASK_POLL_MS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
