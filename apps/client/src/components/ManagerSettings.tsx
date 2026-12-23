import { useEffect, useRef, useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { useForm, useStore } from '@tanstack/react-form'
import { SettingsSchema, type Settings } from '@multi-awe/shared'
import * as v from 'valibot'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { fieldError } from '@/lib/field-error'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { chooseDirectory } from '@/services/native'
import { PathField } from './FormFields'
import ProxyFields from './ProxyFields'
import { useSettingsDraft } from '@/app/settings/SettingsDrafts'
import { SettingsGroup } from './SettingsRow'
import { useTranslate } from '@/i18n'

export default function ManagerSettings({ settings }: { settings: Settings }) {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const manager = useManagerStore()
  const [error, setError] = useState('')
  const persisted = useRef(false)
  const [original, setOriginal] = useState(settings)
  const revision = useRef(manager.config?.revision)
  const form = useForm({
    defaultValues: original,
    validators: { onSubmit: v.config(SettingsSchema, { lang: locale }) },
    onSubmit: async ({ value }) => {
      setError('')
      try {
        persisted.current = !!await manager.saveSettings(value, 'caller', revision.current)
        if (persisted.current) form.reset(value)
      }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    },
  })
  async function browse() {
    setError('')
    try {
      const directory = await chooseDirectory()
      if (directory) form.setFieldValue('defaultRoot', directory)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }

  const dirty = useStore(form.store, state => !state.isDefaultValue)
  useEffect(() => {
    if (dirty) return
    revision.current = manager.config?.revision
    if (JSON.stringify(original) !== JSON.stringify(settings)) {
      setOriginal(settings)
      form.reset(settings)
    }
  }, [dirty, manager.config?.revision, original, settings, form])
  const busy = !!manager.busy.settings
  async function save() {
    persisted.current = false
    await form.handleSubmit()
    return persisted.current
  }
  useSettingsDraft(dirty, busy, save)

  return <form id="manager-settings" className="grid min-w-0 gap-5" onSubmit={event => { event.preventDefault(); void save() }}>
    <SettingsGroup title={t('settings.newDefaults')}>
      <VStack data-setting="root" as="section" aria-label={t('settings.data')}>
        <form.Field name="defaultRoot">{field => (
          <PathField id="default-root" label={t('settings.defaultRoot')} value={field.state.value}
            description={t('settings.defaultRootHelp')} isDisabled={busy}
            status={fieldError(field.state.meta.errors)} onChange={field.handleChange}
            browseLabel={t('settings.browseDefaultRoot')} onBrowse={browse} />
        )}</form.Field>
      </VStack>
      <VStack data-setting="proxy" as="section" aria-label={t('settings.proxy')}>
        <form.Field name="defaultProxy">{field => (
          <ProxyFields id="default-proxy" label={t('settings.defaultProxy')} description={t('settings.proxyHelp')}
            value={field.state.value} disabled={busy}
            status={fieldError(field.state.meta.errors)} onChange={field.handleChange} />
        )}</form.Field>
      </VStack>
    </SettingsGroup>
    {error && <Banner role="alert" status="error" title={t('common.operationFailed')} description={error} />}
    {dirty && <HStack className="sticky bottom-2 z-10 rounded-lg border bg-card shadow-sm" padding={3} align="center" wrap="wrap" gap={2}>
      <Text className="me-auto">{t('settings.unsaved')}</Text>
      <Button size="sm" label={t('settings.undo')} isDisabled={busy} onClick={() => { form.reset(); setError('') }} />
      <Button size="sm" type="submit" variant="primary" label={busy ? t('common.saving') : t('settings.save')} isDisabled={busy} />
    </HStack>}
  </form>
}
