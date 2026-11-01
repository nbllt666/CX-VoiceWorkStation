import { Boxes, RefreshCw } from 'lucide-react'
import { Button, Empty, Loading, Panel } from '@/components/ui'
import { useSvcModelsQuery } from '@/api/queries'
import { useI18n } from '@/i18n'
import { PageShell } from './PageShell'

function fileName(path: string | null): string {
  if (!path) return '—'
  const [name] = path.split(/[\\/]/).reverse()
  return name || path
}

/**
 * 模型页（T8）：只读列表（name / created / g_model / d_model），数据来源于
 * GET /api/sovits-svc/models，不提供训练、删除或写入操作。
 */
export function ModelsPage() {
  const { t, language } = useI18n()
  const modelsQuery = useSvcModelsQuery()
  const models = modelsQuery.data?.models ?? []

  return (
    <PageShell
      title={t('models.title')}
      description={t('models.subtitle')}
      actions={
        <Button
          size="sm"
          variant="secondary"
          iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          loading={modelsQuery.isFetching}
          onClick={() => void modelsQuery.refetch()}
        >
          {t('common.refresh')}
        </Button>
      }
    >
      <Panel
        title={t('models.title')}
        subtitle={models.length > 0 ? t('models.count', { count: models.length }) : undefined}
        padded={false}
        contentClassName="p-0"
      >
        {modelsQuery.isPending ? (
          <div className="p-6">
            <Loading label={t('common.loading')} />
          </div>
        ) : modelsQuery.isError ? (
          <div className="p-3">
            <Empty
              title={t('common.error')}
              action={
                <Button size="sm" onClick={() => void modelsQuery.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            />
          </div>
        ) : models.length === 0 ? (
          <div className="p-3">
            <Empty
              icon={<Boxes className="h-8 w-8" aria-hidden="true" />}
              title={t('models.empty')}
              description={t('models.emptyDesc')}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[10px] uppercase tracking-wide text-muted">
                  <th className="px-3 py-2 font-medium">{t('models.name')}</th>
                  <th className="px-3 py-2 font-medium">{t('models.path')}</th>
                  <th className="px-3 py-2 font-medium">{t('models.created')}</th>
                  <th className="px-3 py-2 font-medium">{t('models.type')}</th>
                </tr>
              </thead>
              <tbody>
                {models.map((model) => (
                  <tr key={model.path} className="border-b border-border/70 last:border-0">
                    <td className="px-3 py-2 font-medium text-fg">{model.name}</td>
                    <td className="max-w-[360px] truncate px-3 py-2 font-mono text-[10px] text-muted">
                      {model.path}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-muted">
                      {new Date(model.created * 1000).toLocaleString(language)}
                    </td>
                    <td className="px-3 py-2 text-[10px] text-muted">
                      <div title={model.g_model ?? undefined}>G: {fileName(model.g_model)}</div>
                      <div title={model.d_model ?? undefined}>D: {fileName(model.d_model)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </PageShell>
  )
}
