import type { ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: 0 },
      mutations: { retry: false },
    },
  })
}

export function renderWithQueryClient(ui: ReactElement) {
  const client = createTestQueryClient()
  const result = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
  return { ...result, client }
}

export function makeAudioFile(
  name: string,
  size: number,
  type = 'audio/wav',
): File {
  const file = new File(['audio'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}
