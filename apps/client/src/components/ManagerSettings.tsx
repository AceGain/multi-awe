import { useState } from 'react'
import { SettingsSchema, type Settings, type ProxyConfig } from '@multi-awe/shared'
import * as v from 'valibot'
import { VStack } from '@astryxdesign/core/Stack'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { chooseDirectory } from '@/services/native'
import { PathField } from './FormFields'
import ProxyFields from './ProxyFields'
import { SettingsGroup } from './SettingsRow'
import { useTranslate } from '@/i18n'

export default function ManagerSettings({ settings }: { settings: Settings }) {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const manager = useManagerStore()
  const [rootDraft, setRootDraft] = useState<string>()
  const [rootError, setRootError] = useState('')
  const revision = manager.config?.revision
  const busy = !!manager.busy.settings

  // Commit only the edited field. An incomplete proxy must never block a folder change.
  async function saveRoot(value: string) {
    const defaultRoot = value.trim()
    const checked = v.safeParse(SettingsSchema.entries.defaultRoot, defaultRoot, { lang: locale })
    if (!checked.success) return setRootError(checked.issues[0].message)
    setRootError('')
    if (defaultRoot === settings.defaultRoot || await manager.saveSettings({ ...settings, defaultRoot }, 'manager', revision)) {
      setRootDraft(undefined)
    } else setRootDraft(defaultRoot)
  }

  async function browse() {
    try {
      const directory = await chooseDirectory()
      if (directory) await saveRoot(directory)
    } catch (reason) { setRootError(reason instanceof Error ? reason.message : String(reason)) }
  }

  async function saveProxy(defaultProxy: ProxyConfig) {
    const saved = settings.defaultProxy
    if (saved.mode === defaultProxy.mode && saved.url === defaultProxy.url) return true
    return !!await manager.saveSettings({ ...settings, defaultProxy }, 'manager', revision)
  }

  return <SettingsGroup title={t('settings.newDefaults')} description={t('settings.defaultsHelp')}>
    <VStack data-setting="root" as="section" aria-label={t('settings.data')}>
      <PathField id="default-root" label={t('settings.defaultRoot')} value={rootDraft ?? settings.defaultRoot}
        isDisabled={busy}
        status={rootError ? { type: 'error', message: rootError } : undefined}
        onChange={value => { setRootDraft(value); setRootError('') }}
        onBlur={event => {
          if (rootDraft !== undefined && !event.relatedTarget?.closest('button[data-browse]')) void saveRoot(rootDraft)
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
          if (event.key === 'Escape') { setRootDraft(undefined); setRootError('') }
        }}
        browseLabel={t('settings.browseDefaultRoot')} onBrowse={browse} />
    </VStack>
    <VStack data-setting="proxy" as="section" aria-label={t('settings.proxy')}>
      <ProxyFields value={settings.defaultProxy} disabled={busy} onSave={saveProxy} />
    </VStack>
  </SettingsGroup>
}
