import { Languages, Monitor, Moon, Palette, PanelTopClose, Sun } from 'lucide-react'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { Selector } from '@astryxdesign/core/Selector'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { LocaleSchema, type Locale } from '@multi-awe/shared'
import * as v from 'valibot'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { useTranslate } from '@/i18n'
import { SettingsGroup } from '@/components/SettingsRow'

const themes = [
  { value: 'auto', label: 'appearance.system', icon: Monitor },
  { value: 'light', label: 'appearance.light', icon: Sun },
  { value: 'dark', label: 'appearance.dark', icon: Moon },
] as const

const languageNames = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  'en-US': 'English (US)',
} satisfies Record<Locale, string>

export default function AppearancePanel() {
  const t = useTranslate()
  const manager = useManagerStore()
  const preferences = usePreferencesStore()
  const settings = manager.config?.settings
  const disabled = !!manager.busy.settings || (desktop && !settings)
  const hint = preferences.theme === 'auto' ? t('appearance.themeHint') :
    t(preferences.theme === 'dark' ? 'appearance.darkHint' : 'appearance.lightHint')

  function updateTheme(id: string) {
    const value = themes.find(theme => theme.value === id)?.value
    if (disabled || !value || value === preferences.theme) return
    if (settings) void manager.saveSettings({ ...settings, theme: value })
    else preferences.setTheme(value)
  }

  function updateLocale(value: string | null) {
    if (disabled || value === preferences.locale || !v.is(LocaleSchema, value)) return
    if (settings) void manager.saveSettings({ ...settings, locale: value })
    else preferences.setLocale(value)
  }

  return <>
    {settings && <SettingsGroup title={t('settings.windowBehavior')} target="close">
      <HStack align="center" justify="between" wrap="wrap" gap={3}>
        <HStack align="center" gap={3} className="min-w-0 grow basis-64">
          <PanelTopClose size={18} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <VStack gap={0.5}>
            <Text weight="medium">{t('settings.onClose')}</Text>
            <Text type="supporting" color="secondary" id="close-help">{t(settings.closeBehavior === 'tray' ? 'settings.onCloseHelp' : 'settings.onExitHelp')}</Text>
          </VStack>
        </HStack>
        <SegmentedControl label={t('settings.onClose')} aria-describedby="close-help" value={settings.closeBehavior}
          isDisabled={disabled} onChange={value => {
            if ((value === 'tray' || value === 'exit') && value !== settings.closeBehavior) void manager.saveSettings({ ...settings, closeBehavior: value })
          }}>
          <SegmentedControlItem value="tray" label={t('settings.hideToTray')} />
          <SegmentedControlItem value="exit" label={t('settings.quit')} />
        </SegmentedControl>
      </HStack>
    </SettingsGroup>}
    <SettingsGroup title={t('settings.appearance')}>
      <HStack data-setting="theme" justify="between" align="center" wrap="wrap" gap={3}>
        <HStack gap={3} align="center">
          <Palette size={18} aria-hidden="true" className="text-muted-foreground" />
          <VStack gap={0.5}>
            <Text weight="medium">{t('appearance.theme')}</Text>
            <Text type="supporting" color="secondary">{hint}</Text>
          </VStack>
        </HStack>
        <VStack isScrollable className="scrollable-settings max-w-full">
          <SegmentedControl label={t('appearance.theme')} value={preferences.theme} isDisabled={disabled} onChange={updateTheme}>
            {themes.map(({ value, label, icon: Icon }) =>
              <SegmentedControlItem key={value} value={value} label={t(label)} icon={<Icon size={15} aria-hidden="true" />} />)}
          </SegmentedControl>
        </VStack>
      </HStack>
      <HStack data-setting="language" justify="between" align="center" wrap="wrap" gap={3}>
        <HStack gap={3} align="center"><Languages size={18} aria-hidden="true" className="text-muted-foreground" />
          <Text weight="medium">{t('appearance.language')}</Text>
        </HStack>
        <VStack className="w-40 max-w-full">
          <Selector label={t('appearance.language')} isLabelHidden value={preferences.locale} isDisabled={disabled}
            onChange={updateLocale} options={LocaleSchema.options.map(value => ({ value, label: languageNames[value] }))} />
        </VStack>
      </HStack>
    </SettingsGroup>
  </>
}
