/**
 * SVC 引擎在线安装的纯函数（组件与测试共用）。
 *
 * - `isInstallableEngine`：只有零样本引擎可在线安装，内置 `sovits_svc` 不可；
 * - `extractInstallSteps`：从安装事件流去重取每个 step 的最新状态（保持首次出现顺序）；
 * - `installStepLabelKey` / `installStepStatusLabelKey`：步骤与状态 → i18n 文案键。
 */
import type { SvcEngine, SvcInstallTask } from '@/api/types'
import type { TranslationKey } from '@/i18n'

export interface InstallStepView {
  step: string
  status: string
  detail?: string
}

const INSTALLABLE_KINDS = new Set(['zero_shot'])
const BUILTIN_ENGINE_IDS = new Set(['sovits_svc'])

/** 零样本引擎（seedvc/yingmusic）可在线安装；内置引擎不提供安装入口。 */
export function isInstallableEngine(engine: SvcEngine): boolean {
  return INSTALLABLE_KINDS.has(engine.kind) && !BUILTIN_ENGINE_IDS.has(engine.id)
}

/** 读取安装任务中每个 step 的最新状态，按事件首次出现顺序返回。 */
export function extractInstallSteps(task?: SvcInstallTask | null): InstallStepView[] {
  if (!task?.events?.length) return []
  const latest = new Map<string, InstallStepView>()
  task.events.forEach((event) => {
    if (!event || event.event !== 'step' || typeof event.step !== 'string' || !event.step) return
    latest.set(event.step, {
      step: event.step,
      status: typeof event.status === 'string' && event.status ? event.status : 'running',
      detail: typeof event.detail === 'string' ? event.detail : undefined,
    })
  })
  return Array.from(latest.values())
}

const STEP_ALIASES: Record<string, string> = {
  'git-clone': 'clone',
  repo: 'clone',
  download: 'weights',
  weight: 'weights',
  'download-weights': 'weights',
}

const STEP_LABEL_KEYS: Record<string, TranslationKey> = {
  clone: 'models.installStep.clone',
  venv: 'models.installStep.venv',
  pip: 'models.installStep.pip',
  weights: 'models.installStep.weights',
  manifest: 'models.installStep.manifest',
}

/** 步骤名 → 可读标签键；`stepN` 计划项与未知步骤走回退键。 */
export function installStepLabelKey(step: string): TranslationKey {
  const normalized = step.trim().toLowerCase()
  const canonical = STEP_ALIASES[normalized] ?? normalized
  const known = STEP_LABEL_KEYS[canonical]
  if (known) return known
  if (normalized.startsWith('step')) return 'models.installStep.planned'
  return 'models.installStep.generic'
}

/** 步骤状态 → 可读状态键；未知状态走 generic（带 {status} 变量）。 */
export function installStepStatusLabelKey(status: string): TranslationKey {
  switch (status.trim().toLowerCase()) {
    case 'ok':
    case 'done':
    case 'ready':
      return 'models.installStepStatus.ok'
    case 'running':
      return 'models.installStepStatus.running'
    case 'skipped':
      return 'models.installStepStatus.skipped'
    case 'planned':
      return 'models.installStepStatus.planned'
    case 'warned':
    case 'warn':
      return 'models.installStepStatus.warned'
    case 'failed':
    case 'error':
      return 'models.installStepStatus.failed'
    default:
      return 'models.installStepStatus.generic'
  }
}
