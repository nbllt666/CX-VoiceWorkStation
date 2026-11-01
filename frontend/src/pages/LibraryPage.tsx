import { useI18n } from '@/i18n'
import { PageShell } from './PageShell'
import { SongLibraryPanel } from '@/features/library/SongLibrary'
import { AudioLibraryPanel } from '@/components/audio/AudioLibraryPanel'

/**
 * 歌曲库页：列表 / 详情 / 试听 / 下载 / 删除 / 导出。
 */
export function LibraryPage() {
  const { t } = useI18n()

  return (
    <PageShell title={t('library.title')} description={t('library.subtitle')}>
      <section className="rounded-lg border border-border bg-surface p-3" aria-label={t('library.title')}>
        <SongLibraryPanel />
      </section>
      <AudioLibraryPanel />
    </PageShell>
  )
}
