import { useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { useForm } from '@tanstack/react-form'
import { invoke } from '@tauri-apps/api/core'
import { RefreshCw } from 'lucide-react'
import { appLabels, ProfileAppSchema, SettingsSchema, type Settings } from '@multi-awe/shared'
import * as v from 'valibot'
import { Button } from '@astryxdesign/core/Button'
import { Field } from '@astryxdesign/core/Field'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { fieldError } from '@/lib/field-error'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { chooseDirectory } from '@/services/native'
import { FieldHelp, PathField } from './FormFields'
import ProxyFields from './ProxyFields'
import { SourceOptions } from './SourceDiscovery'
import SettingsRow from './SettingsRow'
import { useTranslate } from '@/i18n'

export default function ManagerSettings({ settings }: { settings: Settings }) {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const manager = useManagerStore()
  const [error, setError] = useState('')
  const form = useForm({
    defaultValues: settings,
    validators: { onSubmit: v.config(SettingsSchema, { lang: locale }) },
    onSubmit: async ({ value }) => {
      setError('')
      try { await manager.saveSettings(value, 'caller') }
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

  return (
    <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}>
      <SettingsRow title={t('settings.windowBehavior')}>
        <form.Field name="closeBehavior">{field => (
          <Field label={t('settings.onClose')} isGroupLabel inputID="close-behavior" statusVariant="detached">
            <SegmentedControl id="close-behavior" aria-describedby="close-behavior-help" label={t('settings.onClose')} value={field.state.value}
              onChange={value => { if (value === 'tray' || value === 'exit') field.handleChange(value) }}>
              <SegmentedControlItem value="tray" label={t('settings.hideToTray')} />
              <SegmentedControlItem value="exit" label={t('settings.quit')} />
            </SegmentedControl>
            <FieldHelp id="close-behavior-help">{t('settings.onCloseHelp')}</FieldHelp>
          </Field>
        )}</form.Field>
      </SettingsRow>
      <SettingsRow title={t('settings.data')}>
        <form.Field name="defaultRoot">{field => (
          <PathField id="default-root" label={t('settings.defaultRoot')} value={field.state.value}
            description={t('settings.defaultRootHelp')}
            status={fieldError(field.state.meta.errors)} onChange={field.handleChange}
            browseLabel={t('settings.browseDefaultRoot')} onBrowse={browse} />
        )}</form.Field>
      </SettingsRow>
      <SettingsRow title={t('settings.proxy')}>
        <form.Field name="defaultProxy">{field => (
          <ProxyFields id="default-proxy" label={t('settings.defaultProxy')} value={field.state.value} status={fieldError(field.state.meta.errors)}
            onChange={field.handleChange} />
        )}</form.Field>
      </SettingsRow>
      <SettingsRow title={t('settings.environment')}>
        <div className="grid gap-3">
          <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 text-sm @lg/settings:grid-cols-[6rem_minmax(0,1fr)]">
            {ProfileAppSchema.options.map(app => {
              const installation = manager.installations[app]
              return <div key={app} className="contents">
                <dt>{appLabels[app]}</dt>
                <dd className="min-w-0">
                  {installation ? (installation.version === 'unknown' ? t('settings.unknownVersion') : installation.version) : t('settings.notDetected')}
                  {installation && <span className="text-xs text-muted-foreground"> · {t(installation.family ? 'sources.package' : 'sources.standalone')}</span>}
                  {installation && <p className="select-text break-all text-xs text-muted-foreground">{installation.path}</p>}
                  <div className="mt-1"><SourceOptions app={app} /></div>
                </dd>
              </div>
            })}
            <dt>{t('settings.managerData')}</dt><dd className="select-text break-all">{manager.dataDir}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" label={t('settings.redetect')} icon={<RefreshCw size={14} />} isDisabled={manager.loading} onClick={() => manager.load()} />
            <Button size="sm" label={t('settings.openConfig')} onClick={() => manager.openFolder('data')} />
            <Button size="sm" label={t('settings.openLogs')} onClick={() => manager.openFolder('logs')} />
            <Button size="sm" variant="ghost" label={t('settings.quit')} onClick={() => invoke('exit_manager')} />
          </div>
        </div>
      </SettingsRow>
      {error && <Banner role="alert" status="error" title={t('common.operationFailed')} description={error} />}
      <div className="flex justify-end">
        <Button size="sm" type="submit" variant="primary" label={manager.busy.settings ? t('common.saving') : t('settings.save')} isDisabled={!!manager.busy.settings} />
      </div>
    </form>
  )
}
