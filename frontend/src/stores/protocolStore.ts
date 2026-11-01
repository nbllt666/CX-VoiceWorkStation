import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { StateStorage } from 'zustand/middleware'

export type ProtocolChannel = 'cxfc' | 'mcp'

export interface ProtocolCallRecord {
  id: string
  at: string
  channel: ProtocolChannel
  tool: string
  argsSummary: string
  success: boolean
  durationMs: number
  error?: string
}

export interface ProtocolCallInput {
  channel: ProtocolChannel
  tool: string
  argsSummary: string
  success: boolean
  durationMs: number
  error?: string
}

interface ProtocolState {
  calls: ProtocolCallRecord[]
  addCall: (input: ProtocolCallInput) => ProtocolCallRecord
  clearCalls: () => void
}

export const MAX_PROTOCOL_CALLS = 20

const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name)
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value)
    } catch {
      /* 隐私模式/配额满：保持内存态，不阻断 UI */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name)
    } catch {
      /* ignore */
    }
  },
}

let sequence = 0

export const useProtocolStore = create<ProtocolState>()(
  persist(
    (set) => ({
      calls: [],
      addCall: (input) => {
        const record: ProtocolCallRecord = {
          ...input,
          id: `call-${Date.now()}-${sequence++}`,
          at: new Date().toISOString(),
        }
        set((state) => ({ calls: [record, ...state.calls].slice(0, MAX_PROTOCOL_CALLS) }))
        return record
      },
      clearCalls: () => set({ calls: [] }),
    }),
    {
      name: 'vws.protocol.calls.v1',
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      partialize: (state) => ({ calls: state.calls }),
    },
  ),
)
