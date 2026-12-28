import { useState, type KeyboardEvent } from 'react'
import { ExclamationCircleIcon, PencilIcon } from '@heroicons/react/24/outline'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Kbd } from '@astryxdesign/core/Kbd'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Tooltip } from '@astryxdesign/core/Tooltip'
import { useTranslate } from '@/i18n'
import {
  defaultNavigationShortcuts, shortcutLabels, isReservedShortcut, navigationActions, shortcutFromEvent, shortcutLabel,
  type NavigationAction,
} from '@/lib/navigation-shortcuts'
import { usePreferencesStore } from '@/stores/preferences'

function ShortcutEditor({ action, close }: { action: NavigationAction; close: () => void }) {
  const t = useTranslate()
  const { shortcuts, setShortcuts } = usePreferencesStore()
  const [draft, setDraft] = useState(shortcuts[action])
  const conflict = isReservedShortcut(draft) || navigationActions.some(other => other !== action && shortcuts[other] === draft)
  const error = !draft ? 'shortcuts.invalid' : conflict ? 'shortcuts.conflict' : undefined
  const canSave = !error && draft !== shortcuts[action]
  const reset = defaultNavigationShortcuts[action]
  function save() {
    if (!canSave) return
    setShortcuts({ ...shortcuts, [action]: draft })
    close()
  }
  function record(event: KeyboardEvent) {
    if (event.key === 'Tab' || event.key === 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && ['Enter', ' '].includes(event.key)) {
      if (event.target instanceof Element && event.target.closest('button')) return
      event.preventDefault()
      if (event.key === 'Enter' && !event.repeat) save()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || ['Control', 'Alt', 'AltGraph', 'Meta', 'Shift'].includes(event.key)) return
    setDraft(shortcutFromEvent(event.nativeEvent))
  }
  const onOpenChange = (open: boolean) => { if (!open) close() }
  return <Dialog isOpen onOpenChange={onOpenChange} onKeyDownCapture={record}>
    <DialogHeader title={t('shortcuts.edit', { command: t(shortcutLabels[action]) })} onOpenChange={onOpenChange} />
    <VStack padding={4} gap={4}>
      <VStack gap={3} align="center" paddingBlock={2} aria-live="polite">
        {draft && <Kbd keys={shortcutLabel(draft)} />}
        <HStack align="center" gap={1.5} role={error ? 'alert' : undefined}>
          {error && <Icon icon={ExclamationCircleIcon} size="sm" color="error" />}
          <Text type="supporting" color={error ? 'primary' : 'secondary'}>{t(error ?? 'shortcuts.record')}</Text>
        </HStack>
      </VStack>
      <HStack justify="between" align="center" wrap="wrap" gap={2}>
        <Button size="sm" variant="ghost" label={t('shortcuts.restoreOne')} isDisabled={draft === reset}
          onClick={() => setDraft(reset)} />
        <HStack gap={2}>
          <Button size="sm" label={t('common.cancel')} onClick={close} />
          <Button size="sm" variant="primary" label={t('shortcuts.save')} isDisabled={!canSave} onClick={save} />
        </HStack>
      </HStack>
    </VStack>
  </Dialog>
}

export default function ShortcutsPanel() {
  const t = useTranslate()
  const { shortcuts, setShortcuts } = usePreferencesStore()
  const [editing, setEditing] = useState<NavigationAction>()
  const [confirm, setConfirm] = useState(false)
  const changed = navigationActions.some(action => shortcuts[action] !== defaultNavigationShortcuts[action])
  return <>
    <HStack align="center" justify="between" wrap="wrap" gap={2}>
      <Heading level={2} data-setting="shortcuts">{t('shortcuts.title')}</Heading>
      <Button size="sm" variant="ghost" label={t('shortcuts.reset')} isDisabled={!changed} onClick={() => setConfirm(true)} />
    </HStack>
    <VStack gap={0} className="divide-y divide-(--color-border)">
      {navigationActions.map(action => <HStack key={action} data-setting={'key-' + action} paddingBlock={3} align="center" justify="between" gap={2} wrap="wrap">
        <Text type="body">{t(shortcutLabels[action])}</Text>
        <HStack gap={2} align="center" className="ms-auto">
          <Kbd keys={shortcutLabel(shortcuts[action])} />
          <Tooltip content={t('shortcuts.editLabel')} placement="start">
            <IconButton label={t('shortcuts.edit', { command: t(shortcutLabels[action]) })}
              icon={<Icon icon={PencilIcon} size="sm" />} size="sm" variant="ghost" onClick={() => setEditing(action)} />
          </Tooltip>
        </HStack>
      </HStack>)}
    </VStack>
    {editing && <ShortcutEditor action={editing} close={() => setEditing(undefined)} />}
    <AlertDialog isOpen={confirm} onOpenChange={setConfirm} title={t('shortcuts.resetConfirm')}
      description={t('shortcuts.resetHelp')} actionLabel={t('settings.resetAction')} cancelLabel={t('common.cancel')}
      actionVariant="primary" onAction={() => { setShortcuts(defaultNavigationShortcuts); setConfirm(false) }} />
  </>
}
