import { lazy, Suspense } from 'react'
import { Bot, Monitor, Moon, Paintbrush, Settings, Sun, X } from 'lucide-react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { useSettingsDialogStore, type SettingsSection } from '@/stores/settings-dialog'
import ManagerSettings from './ManagerSettings'
import SettingsRow from './SettingsRow'

const AssistantSettings = lazy(() => import('./assistant/AssistantSettings'))
const sections = [
  { value: 'appearance', label: '外观', icon: Paintbrush },
  { value: 'general', label: '常规', icon: Settings },
  { value: 'agent', label: '助手', icon: Bot },
] as const satisfies readonly { value: SettingsSection; label: string; icon: typeof Bot }[]
const themes = [
  { value: 'auto', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
] as const

export default function SettingsDialog() {
  const settings = useSettingsDialogStore()
  const manager = useManagerStore()
  const preferences = usePreferencesStore()
  if (!settings.open) return null
  const { section } = settings
  const title = sections.find(item => item.value === section)!.label
  const configError = manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT')

  function updateTheme(value: string) {
    if (value !== 'auto' && value !== 'light' && value !== 'dark') return
    if (value === preferences.theme || manager.busy.settings) return
    if (manager.config) void manager.saveSettings({ ...manager.config.settings, theme: value })
    else preferences.setTheme(value)
  }
  return (
    <Dialog isOpen aria-label="设置" aria-description="管理外观、常规选项和助手配置。" onOpenChange={open => { settings.open = open }} purpose="info" width="min(54rem, calc(100vw - 2rem))" padding={0}>
      <div className="grid h-[min(40rem,calc(100dvh-2rem))] min-w-0 grid-rows-[auto_auto_minmax(0,1fr)] overflow-hidden sm:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-[auto_minmax(0,1fr)]">
        <div className="row-start-1 px-4 py-3 sm:col-start-2 sm:px-6">
          <DialogHeader title={title} endContent={<Button label="关闭设置" variant="ghost" isIconOnly icon={<X size={16} />} onClick={() => { settings.open = false }} />} />
        </div>
        <nav aria-label="设置分类" className="flex items-center gap-1 border-b bg-muted/40 px-3 pb-2 sm:col-start-1 sm:row-span-2 sm:row-start-1 sm:flex-col sm:items-stretch sm:border-r sm:border-b-0 sm:p-3">
          <h2 className="sr-only py-2 font-semibold sm:not-sr-only">设置</h2>
          {sections.map(({ value, label, icon: Icon }) => (
            <Button key={value} size="sm" variant={section === value ? 'secondary' : 'ghost'} label={label} icon={<Icon size={16} />}
              aria-current={section === value || undefined} onClick={() => { settings.section = value }} />
          ))}
        </nav>
        <section key={section} aria-label={title} className="@container/settings min-h-0 min-w-0 overflow-y-auto overscroll-contain px-4 pb-4 sm:col-start-2 sm:row-start-2 sm:px-6">
          {section === 'appearance' && <SettingsRow title="界面主题" actions={
            <SegmentedControl label="界面主题" value={preferences.theme} onChange={updateTheme}
              isDisabled={!!manager.busy.settings || (desktop && manager.loading && !manager.config)}>
              {themes.map(({ value, label, icon: Icon }) => <SegmentedControlItem key={value} value={value} label={label} icon={<Icon size={14} />} />)}
            </SegmentedControl>
          } />}
          {section === 'general' && (!desktop ? <p>请在桌面应用中管理本机设置。</p> : configError ?
            <Banner collapsible={false} status="error" title="配置读取失败" description={manager.error}>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" label="重新读取" isDisabled={manager.loading} onClick={() => manager.load()} />
                {manager.errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable &&
                  <Button size="sm" label="从备份恢复，保留原文件" isDisabled={manager.loading} onClick={() => manager.load('restore')} />}
              </div>
            </Banner> : manager.config ? <ManagerSettings key={manager.config.revision} settings={manager.config.settings} /> :
              manager.loading && <p role="status">正在读取本机配置与安装信息…</p>)}
          {section === 'agent' && <Suspense fallback={<p role="status">正在读取助手设置…</p>}><AssistantSettings /></Suspense>}
        </section>
      </div>
    </Dialog>
  )
}
