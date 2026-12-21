import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useBlocker } from 'react-router'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { useTranslate } from '@/i18n'
import { settingsSectionForPath } from './panels'

type Save = () => Promise<boolean>
type Draft = { save?: Save; busy: boolean }
const Drafts = createContext<Set<Draft> | null>(null)

// Register only while a section has unsaved input. No form values leave the section.
export function useSettingsDraft(dirty: boolean, busy = false, save?: Save) {
  const drafts = useContext(Drafts)
  useLayoutEffect(() => {
    if (!drafts || !dirty) return
    const draft = { save, busy }
    drafts.add(draft)
    return () => { drafts.delete(draft) }
  }, [drafts, dirty, busy, save])
}

export default function SettingsDrafts({ children }: { children: ReactNode }) {
  const t = useTranslate()
  const drafts = useRef(new Set<Draft>()).current
  const [saving, setSaving] = useState(false)
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    drafts.size > 0 && (!nextLocation.pathname.startsWith('/settings') ||
      settingsSectionForPath(currentLocation.pathname) !== settingsSectionForPath(nextLocation.pathname)))
  const draft = drafts.size === 1 ? [...drafts][0] : undefined
  const blocked = blocker.state === 'blocked'
  async function saveAndContinue() {
    if (!blocked || !draft?.save || saving) return
    setSaving(true)
    try {
      if (await draft.save()) blocker.proceed()
      else blocker.reset()
    } finally { setSaving(false) }
  }
  return <Drafts value={drafts}>
    {children}
    {blocked && <Dialog isOpen role="alertdialog" aria-label={t('settings.unsaved')}
      onOpenChange={open => { if (!open && !saving) blocker.reset() }}>
      <DialogHeader title={t('settings.unsaved')} />
      <VStack padding={4} gap={4}>
        <Text>{t('settings.leaveHelp')}</Text>
        <HStack wrap="wrap" justify="end" gap={2}>
          <Button size="sm" label={t('common.cancel')} isDisabled={saving} onClick={() => blocker.reset()} />
          <Button size="sm" label={t('settings.discard')} isDisabled={saving} onClick={() => blocker.proceed()} />
          {draft?.save && <Button size="sm" variant="primary" label={t('settings.saveContinue')}
            isDisabled={saving || draft.busy} onClick={() => void saveAndContinue()} />}
        </HStack>
      </VStack>
    </Dialog>}
  </Drafts>
}
