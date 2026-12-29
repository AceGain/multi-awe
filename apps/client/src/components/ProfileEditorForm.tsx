import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { Button } from '@astryxdesign/core/Button'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Field } from '@astryxdesign/core/Field'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextInput } from '@astryxdesign/core/TextInput'
import { FieldHelp, FormTextField, PathField } from './FormFields'
import { appLabels, inputLimits, ProfileAppSchema, ProfileInputSchema, type ProfileInput, type Request } from '@multi-awe/shared'
import * as v from 'valibot'
import { usePreferencesStore } from '@/stores/preferences'
import { is } from 'valibot'
import { fieldError } from '@/lib/field-error'
import { SourceOptions } from './SourceDiscovery'
import { useManagerStore } from '@/stores/manager'
import ProxyFields from './ProxyFields'
import { native } from '@/services/native'
import { useTranslate } from '@/i18n'

type EditorSource = ProfileInput['source'] | 'migration'
type ImportRequest = Extract<Request, { action: 'importInstance' }>
export type ProfileEditorProps = {
  migration?: boolean
  defaults: ProfileInput
  editing: boolean
  lockApp: boolean
  suggestName: (app: ProfileInput['app'], source: ProfileInput['source']) => string
  saving: boolean
  defaultRoot: string
  close: () => void
  save: (value: ProfileInput, launch: boolean) => Promise<void>
  importProfile: (request: ImportRequest, launch: boolean) => Promise<void>
  browseRoot: () => Promise<string | null>
}

export default function ProfileEditorForm({ migration, defaults, editing, lockApp, suggestName, saving, defaultRoot, close, save, importProfile, browseRoot }: ProfileEditorProps) {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const [app, setApp] = useState(defaults.app)
  const [source, setSource] = useState<EditorSource>(migration ? 'migration' : defaults.source)
  const manager = useManagerStore()
  const report = manager.sources.find(item => item.app === app)
  const sourceOptions = !editing && source === 'default' && !!report && (report.hidden || !!report.issue
    || manager.profiles.some(item => item.app === app && item.source === 'default'))
  const [launchAfter, setLaunchAfter] = useState(!editing)
  const [importLogin, setImportLogin] = useState(false)
  const [importInstance, setImportInstance] = useState(false)
  const [path, setPath] = useState('')
  const [password, setPassword] = useState('')
  const [showImportErrors, setShowImportErrors] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  const generatedName = useRef(defaults.name)
  const busy = saving || pending
  const importing = source === 'migration'
  const importSelectionValid = importLogin || importInstance
  const passwordLength = Array.from(password).length
  const passwordInvalid = passwordLength < inputLimits.importPasswordMin || passwordLength > inputLimits.migrationPasswordMax
  const selectionInvalid = showImportErrors && !importSelectionValid

  const form = useForm({
    defaultValues: defaults,
    validators: { onSubmit: v.config(ProfileInputSchema, { lang: locale }) },
    onSubmit: async ({ value }) => {
      if (sourceOptions || submitting.current || saving) return
      setError('')
      if (importing && (!importSelectionValid || !path.trim() || passwordInvalid)) {
        setShowImportErrors(true)
        const target = !importSelectionValid ? 'migration-parts' : !path.trim() ? 'migration-path' : 'migration-password'
        document.getElementById(target)?.focus()
        return
      }
      setShowImportErrors(false)
      submitting.current = true
      setPending(true)
      try {
        if (importing) {
          await importProfile({
            action: 'importInstance', app: value.app, path: path.trim(), root: value.root, name: value.name,
            note: value.note || undefined, color: value.color !== defaults.color ? value.color : undefined,
            proxy: value.proxy, password, scope: importInstance ? 'package' : 'login',
          }, launchAfter)
        } else {
          await save(value, launchAfter)
        }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : (importing ? t('migration.importFailed') : t('profile.saveFailed')))
      } finally {
        if (importing) setPassword('')
        submitting.current = false
        setPending(false)
      }
    },
  })

  function updateSelection(app: ProfileInput['app'], selected: EditorSource) {
    setError('')
    setShowImportErrors(false)
    setApp(app)
    setSource(selected)
    const inputSource = selected === 'migration' ? 'managed' : selected
    if (form.getFieldValue('name') === generatedName.current && !lockApp) {
      generatedName.current = suggestName(app, inputSource)
      form.setFieldValue('name', generatedName.current)
    }
    form.setFieldValue('app', app)
    form.setFieldValue('source', inputSource)
  }

  async function choosePackage() {
    setError('')
    try {
      const file = await native<string | null>({ action: 'chooseMigrationFile', save: false })
      if (file) setPath(file)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  async function chooseRoot() {
    setError('')
    try {
      const root = await browseRoot()
      if (root) form.setFieldValue('root', root)
    } catch (reason) {
      setError(t('profile.chooseRootFailed', { error: reason instanceof Error ? reason.message : String(reason) }))
    }
  }

  function requestClose() {
    if (!submitting.current && !saving) close()
  }

  const rootHelp = editing ? t('profile.unchangedRoot')
    : importing ? t('migration.importRootHelp')
    : source === 'managed' ? t('profile.newRootHelp')
    : t('profile.existingRootHelp')
  const rootPlaceholder = importing ? t('profile.rootPlaceholder')
    : source === 'managed' ? t('profile.defaultFolderPlaceholder', { folder: defaultRoot || t('profile.autoFolder') })
    : {
      chatgpt: t('profile.chatgptRoot'),
      antigravity: t('profile.antigravityRoot'),
      claude: t('profile.claudeRoot'),
    }[app]
  const submitLabel = importing ? (busy ? t('migration.importing') : t('migration.importAndCreate')) : (busy ? t('common.saving') : t('profile.save'))

  return (
    <Dialog isOpen purpose={busy ? 'required' : 'info'} onOpenChange={open => { if (!open) requestClose() }}
      width={576} maxHeight="90dvh" padding={0}>
      <div className="flex max-h-[90dvh] flex-col overflow-hidden">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title={editing ? t('profile.edit') : t('profile.add')}
            onOpenChange={busy ? undefined : requestClose} />
        </div>
        <form id="profile-form" className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4"
          onSubmit={event => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit() }}>
          {lockApp ? <p className="text-sm">{t('instances.appType')} · {appLabels[app]}</p> : (
            <Field label={t('instances.appType')} isGroupLabel inputID="profile-app">
              <SegmentedControl id="profile-app" label={t('instances.appType')} value={app} isDisabled={busy}
                onChange={next => {
                  if (is(ProfileAppSchema, next)) {
                    updateSelection(next, source)
                    setPath('')
                    setPassword('')
                  }
                }}>
                {ProfileAppSchema.options.map(app => <SegmentedControlItem key={app} value={app} label={appLabels[app]} />)}
              </SegmentedControl>
            </Field>
          )}
          {!editing && (
            <Field label={t('profile.source')} isGroupLabel inputID="profile-source"
              labelTooltip={t('profile.sourceHelp', { importHelp: t('migration.importSourceHelp') })}>
              <SegmentedControl id="profile-source" label={t('profile.source')} value={source} onChange={next => updateSelection(app, next as EditorSource)} isDisabled={busy}>
                <SegmentedControlItem value="managed" label={t('instances.create')} />
                <SegmentedControlItem value="imported" label={t('profile.existing')} />
                <SegmentedControlItem value="migration" label={t('migration.import')} />
                <SegmentedControlItem value="default" label={t('profile.original')} />
              </SegmentedControl>
            </Field>
          )}
          {sourceOptions ? <SourceOptions key={app} app={app} close={requestClose} /> : <>
            <form.Field name="name">{field => (
              <TextInput id="profile-name" label={t('profile.name')} value={field.state.value} {...{ maxLength: inputLimits.profileName }}
                status={fieldError(field.state.meta.errors)} onBlur={field.handleBlur} onChange={field.handleChange} />
            )}</form.Field>
            <form.Field name="note">{field => (
              <TextInput id="profile-note" label={t('profile.accountNote')} placeholder={t('profile.notePlaceholder')} {...{ maxLength: inputLimits.profileNote }}
                value={field.state.value} status={fieldError(field.state.meta.errors)} onChange={field.handleChange} />
            )}</form.Field>
            {source !== 'default' && (
              <form.Field name="color">{field => (
                <FormTextField id="profile-color" label={t('profile.iconColor')} value={field.state.value}
                  status={fieldError(field.state.meta.errors)} onChange={field.handleChange}
                  action={<input type="color" aria-label={t('profile.chooseIconColor')} className="size-8 shrink-0 cursor-pointer"
                    value={/^#[0-9a-f]{6}$/i.test(field.state.value) ? field.state.value : '#000000'}
                    onChange={event => field.handleChange(event.currentTarget.value)} />} />
              )}</form.Field>
            )}
            {importing && (
              <>
                <Field label={t('migration.importContents')} isGroupLabel inputID="migration-parts" statusVariant="detached"
                  status={selectionInvalid ? { type: 'error', message: t('migration.selectImportContents') } : undefined}>
                  <div id="migration-parts" role="group" tabIndex={-1} aria-label={t('migration.importContents')} className="flex flex-wrap gap-3"
                    aria-invalid={selectionInvalid} aria-describedby={selectionInvalid ? 'migration-parts-help migration-parts-status' : 'migration-parts-help'}>
                    <CheckboxInput label={t('migration.signInData')} value={importLogin} onChange={setImportLogin} isDisabled={busy} />
                    <CheckboxInput label={t('migration.instanceData')} value={importInstance} onChange={setImportInstance} isDisabled={busy} />
                  </div>
                  <FieldHelp id="migration-parts-help">
                    {t(app === 'chatgpt' ? 'migration.importContentsHelp' : 'migration.desktopImportContentsHelp')}
                  </FieldHelp>
                </Field>
                <PathField id="migration-path" label={t('migration.package')} placeholder={t('migration.filePlaceholder')}
                  description={t('migration.supportedPackage', { app: appLabels[app] })}
                  value={path} onChange={setPath} isDisabled={busy}
                  status={showImportErrors && !path.trim() ? { type: 'error', message: t('migration.selectPackage') } : undefined}
                  browseLabel={t('migration.browseImport')} onBrowse={choosePackage} />
                <FormTextField id="migration-password" label={t('migration.importPassword')} type="password" autoComplete="off"
                  status={showImportErrors && passwordInvalid ? { type: 'error', message: t('migration.passwordLength') } : undefined}
                  value={password} onChange={setPassword} isDisabled={busy} description={t('migration.passwordLength')} />
              </>
            )}
            {source !== 'default' && (
              <form.Field name="root">{field => (
                <PathField id="profile-root" label={t('profile.root')} value={field.state.value}
                  title={editing ? field.state.value : rootPlaceholder} placeholder={rootPlaceholder} description={rootHelp}
                  status={fieldError(field.state.meta.errors)} isDisabled={editing} onChange={field.handleChange}
                  browseLabel={t('profile.browseRoot')} onBrowse={chooseRoot} />
              )}</form.Field>
            )}
            <form.Field name="proxy">{field => (
              <ProxyFields app={app} sourceInstance={source === 'default'} value={field.state.value}
                originalUrl={defaults.proxy.url} disabled={busy} onChange={field.handleChange} invalid={!!fieldError(field.state.meta.errors)} />
            )}</form.Field>
            {!editing && <CheckboxInput id="launch-after" label={t('profile.launchAfter')} value={launchAfter} onChange={setLaunchAfter} />}
          </>}
        </form>
        {error && <p role="alert" className="max-h-24 shrink-0 overflow-y-auto px-5 pb-2 text-destructive">{error}</p>}
        <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
          <Button label={t('common.cancel')} isDisabled={busy} onClick={requestClose} />
          {!sourceOptions && <Button label={submitLabel} variant="primary" form="profile-form" type="submit" isDisabled={busy} />}
        </div>
      </div>
    </Dialog>
  )
}
