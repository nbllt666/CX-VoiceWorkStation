/**
 * 命令分派：所有谱面编辑的唯一出口。
 *
 * - 串行队列：同一草稿的连续交互按顺序执行，避免竞态
 * - version 守卫：携带 X-Draft-Version；响应 version 落后时整包丢弃并提示
 * - 错误口径：10 个命令错误码统一文案；HTTP 409 单独提示冲突
 */
import { useCallback, useRef, useState } from 'react'
import { isApiError } from '@/api/http'
import { draftsApi } from '@/api/drafts'
import type { CommandName, CommandResult } from '@/api/types'
import { useI18n } from '@/i18n'
import type { TranslateVars, TranslationKey } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useToastStore } from '@/stores/toastStore'
import { commandErrorText, isMusicErrorCode, shouldAcceptVersion } from './music/commands'
import type { CommandCall } from './music/commands'

type Translator = (key: TranslationKey, vars?: TranslateVars) => string

/** 模块级串行队列：同一页面内多个面板共享，保证命令按用户操作顺序发出 */
let commandQueue: Promise<void> = Promise.resolve()

export interface ComposerCommandApi {
  run: (calls: CommandCall[]) => Promise<CommandResult | null>
  dispatch: (command: CommandName, args?: Record<string, unknown>) => Promise<CommandResult | null>
  busy: boolean
  error: string | null
}

export function useComposerCommands(): ComposerCommandApi {
  const { t } = useI18n()
  const applyCommandResult = useComposerStore((state) => state.applyCommandResult)
  const setStoreError = useComposerStore((state) => state.setError)
  const setConflict = useComposerStore((state) => state.setConflict)
  const notify = useToastStore((state) => state.notify)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pendingRef = useRef(0)

  const run = useCallback(
    (calls: CommandCall[]): Promise<CommandResult | null> => {
      pendingRef.current += 1
      setBusy(true)

      const task = async (): Promise<CommandResult | null> => {
        const draftId = useComposerStore.getState().draftId
        if (!draftId) {
          const message = t('compose.noDraftForEdit')
          setError(message)
          setStoreError(message)
          notify('warning', t('compose.commandFailed'), message)
          return null
        }
        let last: CommandResult | null = null
        for (const call of calls) {
          const expectedVersion = useComposerStore.getState().version
          try {
            const result = await draftsApi.execute(draftId, call.command, call.args, {
              version: expectedVersion,
            })
            if (!result.success) {
              applyCommandResult(result)
              if (result.error?.code === 'CONFLICT') setConflict(true)
              const message = commandErrorText(
                t,
                result.error?.code,
                result.error?.message,
              )
              setError(message)
              setStoreError(message)
              notify('error', t('compose.commandFailed'), message)
              return result
            }
            if (!shouldAcceptVersion(expectedVersion, result.version)) {
              const message = t('compose.staleIgnored')
              setError(message)
              notify('warning', t('compose.staleIgnored'), `${expectedVersion} → ${result.version}`)
              return result
            }
            applyCommandResult(result)
            setError(null)
            last = result
          } catch (cause) {
            const message = resolveHttpError(t, cause)
            if (isApiError(cause) && cause.status === 409) setConflict(true)
            setError(message)
            setStoreError(message)
            notify(
              'error',
              isApiError(cause) && cause.status === 409 ? t('compose.conflict') : t('compose.commandFailed'),
              message,
            )
            return null
          }
        }
        return last
      }

      const chained = commandQueue.then(task, task)
      commandQueue = chained.then(
        () => undefined,
        () => undefined,
      )
      return chained.finally(() => {
        pendingRef.current = Math.max(0, pendingRef.current - 1)
        if (pendingRef.current === 0) setBusy(false)
      })
    },
    [applyCommandResult, notify, setStoreError, t],
  )

  const dispatch = useCallback(
    (command: CommandName, args: Record<string, unknown> = {}) =>
      run([{ command, args }]),
    [run],
  )

  return { run, dispatch, busy, error }
}

function resolveHttpError(t: Translator, cause: unknown): string {
  if (isApiError(cause)) {
    if (cause.status === 409) return t('compose.conflict')
    if (isMusicErrorCode(cause.code)) {
      return commandErrorText(t, cause.code, cause.message)
    }
    return cause.message
  }
  return cause instanceof Error ? cause.message : '命令执行失败'
}
