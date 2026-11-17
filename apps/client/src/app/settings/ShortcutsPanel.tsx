import { useState, type KeyboardEvent } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useTranslate, type MessageKey } from '@/i18n'
import { defaultNavigationShortcuts, isReservedShortcut, navigationActions, navigationLabels, shortcutFromEvent, shortcutLabel, type NavigationAction } from '@/lib/navigation-shortcuts'
import { usePreferencesStore } from '@/stores/preferences'

export default function ShortcutsPanel() {
  const t = useTranslate()
  const { shortcuts, setShortcuts } = usePreferencesStore()
  const [error, setError] = useState<MessageKey>()

  function record(action: NavigationAction, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Tab' || event.key === 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || event.nativeEvent.isComposing || ['Alt', 'Shift', 'Meta', 'Control'].includes(event.key)) return
    const combo = shortcutFromEvent(event.nativeEvent)
    if (!combo) return setError('shortcuts.invalid')
    if (isReservedShortcut(combo) || navigationActions.some(id => id !== action && shortcuts[id] === combo)) {
      return setError('shortcuts.conflict')
    }
    setShortcuts({ ...shortcuts, [action]: combo })
    setError(undefined)
  }

  return <div className="grid gap-3">
    {navigationActions.map(action => <TextInput key={action} label={t(navigationLabels[action])} size="sm"
      isReadOnly value={shortcutLabel(shortcuts[action])} onFocus={() => setError(undefined)}
      onKeyDown={event => record(action, event)} />)}
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    <div><Button size="sm" label={t('shortcuts.reset')} onClick={() => {
      setShortcuts(defaultNavigationShortcuts)
      setError(undefined)
    }} /></div>
  </div>
}
