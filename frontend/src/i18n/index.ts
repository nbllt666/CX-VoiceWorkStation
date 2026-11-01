import { useCallback } from 'react'
import { useUiStore } from '@/stores/uiStore'
import type { Language } from '@/stores/uiStore'
import { enUS } from './en-US'
import { zhCN } from './zh-CN'
import type { Messages, TranslationKey } from './zh-CN'

export type { TranslationKey, Messages }
export type TranslateVars = Record<string, string | number>

const MESSAGES: Record<Language, Messages> = {
  'zh-CN': zhCN,
  'en-US': enUS,
}

export function formatMessage(template: string, vars?: TranslateVars): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = vars[key]
    return value === undefined ? match : String(value)
  })
}

export function createTranslator(language: Language) {
  const messages = MESSAGES[language]
  return (key: TranslationKey, vars?: TranslateVars): string =>
    formatMessage(messages[key] ?? key, vars)
}

export function useI18n() {
  const language = useUiStore((state) => state.language)
  const t = useCallback(
    (key: TranslationKey, vars?: TranslateVars) => createTranslator(language)(key, vars),
    [language],
  )
  return { t, language, messages: MESSAGES[language] }
}
