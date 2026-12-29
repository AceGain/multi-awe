import { useState } from 'react'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Selector } from '@astryxdesign/core/Selector'
import { useTranslate } from '@/i18n'
import multiAwe from '../../../../../LICENSE?raw'
import astryx from '/licenses/astryx.txt?raw'
import figtree from '/licenses/figtree.txt?raw'
import lobeIcons from '/licenses/lobe-icons.txt?raw'
import tauri from '../../../../desktop/src-tauri/nsis/TAURI-LICENSE-MIT?raw'

const notices = [
  { value: 'multiawe', label: 'MultiAWE · MIT', text: multiAwe },
  { value: 'astryx', label: 'Astryx · MIT', text: astryx },
  { value: 'figtree', label: 'Figtree · SIL OFL 1.1', text: figtree },
  { value: 'lobe-icons', label: 'Lobe Icons · MIT', text: lobeIcons },
  { value: 'tauri', label: 'Tauri NSIS · MIT', text: tauri },
]

export default function LicenseDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const t = useTranslate()
  const [notice, setNotice] = useState(notices[0])
  return <Dialog isOpen width={640} aria-label={t('about.licenses')} onOpenChange={onOpenChange}>
    <DialogHeader title={t('about.licenses')} onOpenChange={onOpenChange} />
    <div className="grid min-h-0 gap-4 p-4">
      <Selector label={t('about.component')} value={notice.value} options={notices}
        onChange={value => setNotice(notices.find(item => item.value === value) ?? notices[0])} />
      <article key={notice.value} lang="en" aria-label={notice.label} tabIndex={0}
        className="max-h-[48dvh] overflow-y-auto pe-2 select-text text-sm leading-6 whitespace-pre-wrap wrap-anywhere">{notice.text}</article>
    </div>
  </Dialog>
}
