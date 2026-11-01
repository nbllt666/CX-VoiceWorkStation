/**
 * 素材波形峰值加载（带模块级缓存与请求去重）。
 *
 * peaks 端点：GET /api/audio-files/projects/{projectId}/{asset.path}/peaks
 * 失败时静默降级为无波形占位，不阻塞时间线编辑。
 */
import { useEffect, useState } from 'react'
import { timelineApi } from './api'
import type { TimelineApi } from './api'
import type { TimelineAsset, WaveformPeaks } from './types'

const PEAKS_CACHE = new Map<string, WaveformPeaks>()
const PEAKS_PENDING = new Map<string, Promise<WaveformPeaks>>()

export interface PeaksState {
  peaks: number[] | null
  duration: number | null
  error: string | null
}

export function clearPeaksCache(): void {
  PEAKS_CACHE.clear()
  PEAKS_PENDING.clear()
}

export function assetPeaksKey(projectId: string, assetPath: string): string {
  return `${projectId}:${assetPath}`
}

async function loadPeaks(
  api: TimelineApi,
  projectId: string,
  assetPath: string,
): Promise<WaveformPeaks> {
  const key = assetPeaksKey(projectId, assetPath)
  const cached = PEAKS_CACHE.get(key)
  if (cached) return cached
  const pending = PEAKS_PENDING.get(key)
  if (pending) return pending
  const request = api
    .fetchPeaks(projectId, assetPath, 512)
    .then((result) => {
      PEAKS_CACHE.set(key, result)
      PEAKS_PENDING.delete(key)
      return result
    })
    .catch((error: unknown) => {
      PEAKS_PENDING.delete(key)
      throw error
    })
  PEAKS_PENDING.set(key, request)
  return request
}

export function useAssetPeaks(
  projectId: string | null,
  asset: TimelineAsset | null,
  api: TimelineApi = timelineApi,
): PeaksState {
  const [state, setState] = useState<PeaksState>({ peaks: null, duration: null, error: null })

  useEffect(() => {
    if (!projectId || !asset) {
      setState({ peaks: null, duration: null, error: null })
      return
    }
    let cancelled = false
    const key = assetPeaksKey(projectId, asset.path)
    const cached = PEAKS_CACHE.get(key)
    if (cached) {
      setState({ peaks: cached.peaks, duration: cached.duration ?? asset.duration, error: null })
      return
    }
    setState({ peaks: null, duration: asset.duration, error: null })
    void loadPeaks(api, projectId, asset.path)
      .then((result) => {
        if (cancelled) return
        setState({
          peaks: result.peaks,
          duration: result.duration ?? asset.duration,
          error: null,
        })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setState({
          peaks: null,
          duration: asset.duration,
          error: error instanceof Error ? error.message : '波形加载失败',
        })
      })
    return () => {
      cancelled = true
    }
  }, [api, asset, projectId])

  return state
}
