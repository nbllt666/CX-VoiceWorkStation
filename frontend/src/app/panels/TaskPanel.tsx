import { Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useTaskStore } from '@/stores/taskStore'
import { TaskCenterPanel } from '@/features/library/TaskCenter'

export function TaskPanel() {
  const { t } = useI18n()
  const tasks = useTaskStore((state) => state.tasks)
  const count = Object.keys(tasks).length

  return (
    <Panel
      title={t('workspace.tasks')}
      subtitle={count > 0 ? t('compose.taskCount', { count }) : t('compose.taskHint')}
      contentClassName="p-2"
    >
      <TaskCenterPanel />
    </Panel>
  )
}
