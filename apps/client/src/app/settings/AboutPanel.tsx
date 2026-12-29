import { useState } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { Heading } from '@astryxdesign/core/Text'
import appIcon from '../../../../desktop/src-tauri/icons/128x128.png'
import { version as buildVersion } from '../../../package.json'
import { useTranslate } from '@/i18n'
import { desktop } from '@/services/native'
import { getManagerStore } from '@/stores/manager'
import { useUpdateStore } from '@/stores/updates'
import { aboutGroups } from './panels'
import LicenseDialog from './LicenseDialog'
import UpdatePanel from './UpdatePanel'

export default function AboutPanel({ version }: { version: string }) {
  const t = useTranslate()
  const { status } = useUpdateStore()
  const currentVersion = status?.currentVersion || version || buildVersion
  const [licensesOpen, setLicensesOpen] = useState(false)

  function open(item: typeof aboutGroups[number]['items'][number]) {
    if (item.id === 'licenses') setLicensesOpen(true)
    else if (desktop) void invoke('open_project_page', { page: item.id }).catch(getManagerStore().report)
    else window.open('https://github.com/AceGain/multi-awe/' + item.path, '_blank', 'noopener,noreferrer')
  }

  return <>
    <header className="flex items-center gap-4 @xl/settings:gap-6">
      <img src={appIcon} alt="" draggable={false} width={80} height={80} className="size-14 shrink-0 @xl/settings:size-20" />
      <div className="grid gap-1.5">
        <h3 className="select-text text-2xl font-semibold">MultiAWE <span className="text-sm font-medium text-muted-foreground tabular-nums">{currentVersion}</span></h3>
        <p className="text-sm leading-6">{t('about.description')}</p>
      </div>
    </header>
    {aboutGroups.map(group => <section key={group.title} aria-label={t(group.title)}>
      <Heading level={3} className="pb-2">{t(group.title)}</Heading>
      {group.title === 'updates.title' && <UpdatePanel status={status} />}
      {group.items.map(item => <div key={item.id} data-setting={item.id} className="group -mx-2 not-last:border-b">
        <button type="button" aria-label={t(item.label)} aria-describedby={'about-' + item.id}
          aria-haspopup={item.id === 'licenses' ? 'dialog' : undefined} onClick={() => open(item)}
          className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-3 text-start hover:bg-muted focus-visible:outline-2 group-data-[located]:outline-none">
          <span className="grid min-w-0 grow gap-0.5">
            <span className="text-sm font-medium">{t(item.label)}</span>
            <span id={'about-' + item.id} className="text-xs leading-5 text-muted-foreground">{t(item.hint)}</span>
          </span>
          {item.id === 'licenses' ? <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
            : <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />}
        </button>
      </div>)}
    </section>)}
    <footer className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-4 text-xs leading-5 text-muted-foreground">
      <span>© 2026 AceGain</span><span>{t('about.independent')}</span>
    </footer>
    {licensesOpen && <LicenseDialog onOpenChange={setLicensesOpen} />}
  </>
}
