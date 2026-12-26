import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { ArrowLeft } from 'lucide-react'
import { useTranslate } from '@/i18n'
import { settingsPaths } from '@/lib/settings-navigation'
import guide from '../../../../../docs/login-maintenance.md?guide'
import './maintenance-guide.css'

export default function MaintenanceGuide() {
  const t = useTranslate()
  const { state } = useLocation()
  const article = useRef<HTMLElement>(null)
  const [sections, setSections] = useState<HTMLElement[]>([])
  useLayoutEffect(() => {
    const node = article.current!
    setSections(Array.from(node.querySelectorAll('h2, h3')))
    node.focus({ preventScroll: true })
  }, [])

  return <div className="min-w-0">
    <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-(--color-background-surface) py-2 text-sm">
      <Link to={settingsPaths.maintenance} replace state={state}
        className="inline-flex items-center gap-1.5 rounded text-(--color-text-info) hover:underline">
        <ArrowLeft size={16} aria-hidden="true" />{t('maintenance.backToSettings')}
      </Link>
      <select aria-label={t('maintenance.contents')} value="" className="max-w-full rounded-md border bg-(--color-background-surface) px-2 py-1"
        onChange={event => sections[Number(event.currentTarget.value)]?.scrollIntoView({ block: 'start' })}>
        <option disabled value="">{t('maintenance.contents')}</option>
        {sections.map((section, index) => <option key={index} value={index}>{section.textContent}</option>)}
      </select>
    </div>
    <article ref={article} lang="zh-CN" tabIndex={-1} aria-label={t('maintenance.guide')}
      className="maintenance-guide select-text text-sm leading-6 outline-none" dangerouslySetInnerHTML={{ __html: guide }} />
  </div>
}
