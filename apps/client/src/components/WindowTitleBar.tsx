import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import appIcon from '../../../desktop/src-tauri/icons/32x32.png'
import { useTranslate } from '@/i18n'
import { desktop } from '@/services/native'
import { usePreferencesStore } from '@/stores/preferences'

type WindowButton = 'menu' | 'minimize' | 'maximize' | 'close'
type Interaction = { button: WindowButton; state: 'hovered' | 'pressed' } | null

const captionPaths = {
  minimize: 'M2 7.5h10',
  maximize: 'M2.5 2.5h9v9h-9z',
  restore: 'M5.5 5.5v-3h6v6h-3M2.5 5.5h6v6h-6z',
  close: 'M2.5 2.5l9 9M11.5 2.5L2.5 11.5',
}

function CaptionGlyph({ name }: { name: keyof typeof captionPaths }) {
  return <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" aria-hidden="true">
    <path d={captionPaths[name]} />
  </svg>
}

function report(error: unknown) {
  console.warn('Window title bar:', error)
}

export default function WindowTitleBar({ children }: { children: ReactNode }) {
  const content = <>
    <strong className="window-titlebar-brand" data-tauri-drag-region>MultiAWE</strong>
    {children}
  </>
  return desktop ? <DesktopTitleBar>{content}</DesktopTitleBar> :
    <header className="window-titlebar ps-3">{content}</header>
}

function DesktopTitleBar({ children }: { children: ReactNode }) {
  const t = useTranslate()
  const { theme } = usePreferencesStore()
  const [appWindow] = useState(getCurrentWindow)
  const [maximized, setMaximized] = useState(false)
  const [focused, setFocused] = useState(true)
  const [mica, setMica] = useState(false)
  const [interaction, setInteraction] = useState<Interaction>(null)
  const titleBar = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let disposed = false
    void invoke<boolean>('enable_window_mica', { theme: theme === 'auto' ? null : theme })
      .catch(report).then(enabled => {
        if (!disposed) setMica(enabled === true)
      })
    return () => { disposed = true }
  }, [theme])

  useEffect(() => {
    let disposed = false
    const unlisten: UnlistenFn[] = []
    function subscribe(register: Promise<UnlistenFn>) {
      return register.then(stop => {
        if (disposed) stop()
        else unlisten.push(stop)
      })
    }
    async function syncMaximized() {
      const value = await appWindow.isMaximized()
      if (!disposed) setMaximized(value)
    }
    void subscribe(appWindow.onResized(() => void syncMaximized().catch(report)))
      .then(syncMaximized).catch(report)
    void subscribe(appWindow.onFocusChanged(({ payload }) => {
      if (!disposed) setFocused(payload)
    })).then(async () => {
      const value = await appWindow.isFocused()
      if (!disposed) setFocused(value)
    }).catch(report)
    void subscribe(appWindow.listen<Interaction>('titlebar-interaction', ({ payload }) => {
      if (!disposed) setInteraction(payload)
    })).catch(report)
    return () => {
      disposed = true
      unlisten.forEach(stop => stop())
    }
  }, [appWindow])

  useEffect(() => {
    const bar = titleBar.current
    if (!bar) return
    const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('[data-window-button]'))
    const toggle = bar.querySelector<HTMLElement>('.window-titlebar-toggle')!
    const brand = bar.querySelector<HTMLElement>('.window-titlebar-brand')!
    let previous = ''
    const updateBounds = () => {
      // The native hit areas use physical pixels, including on scaled displays.
      const scale = window.devicePixelRatio
      const height = Math.round(bar.getBoundingClientRect().height * scale)
      const widths = Object.fromEntries(buttons.map(button => {
        const { left, right } = button.getBoundingClientRect()
        return [button.dataset.windowButton + 'Width', Math.round(right * scale) - Math.round(left * scale)]
      }))
      const { left, right } = toggle.getBoundingClientRect()
      const bounds = { height, ...widths, sidebar: [Math.round(left * scale), Math.round(right * scale)] }
      const key = JSON.stringify(bounds)
      if (key === previous) return
      previous = key
      void invoke('set_titlebar_bounds', bounds).catch(report)
    }
    const observer = new ResizeObserver(updateBounds)
    observer.observe(bar)
    observer.observe(brand)
    observer.observe(toggle)
    buttons.forEach(button => observer.observe(button))
    window.addEventListener('resize', updateBounds)
    updateBounds()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateBounds)
      void invoke('set_titlebar_bounds', {
        height: 0, menuWidth: 0, minimizeWidth: 0, maximizeWidth: 0, closeWidth: 0, sidebar: [0, 0],
      }).catch(report)
    }
  }, [])

  function openSystemMenu(event?: MouseEvent) {
    event?.preventDefault()
    const coords = event && {
      x: Math.round(event.clientX * window.devicePixelRatio),
      y: Math.round(event.clientY * window.devicePixelRatio),
    }
    void invoke('show_window_system_menu', coords).catch(report)
  }

  function buttonState(button: WindowButton) {
    return { 'data-window-button': button, 'data-interaction': interaction?.button === button ? interaction.state : undefined }
  }

  const maximizeLabel = t(maximized ? 'window.restore' : 'window.maximize')
  return <div ref={titleBar} className="window-titlebar" data-focused={focused} data-mica={mica || undefined}
    data-tauri-drag-region onContextMenu={event => {
      if (event.target instanceof Element && event.target.hasAttribute('data-tauri-drag-region')) openSystemMenu(event)
    }}>
    <button type="button" className="window-titlebar-menu" {...buttonState('menu')} aria-label={t('window.systemMenu')}
      aria-keyshortcuts="Alt+Space" title={t('window.systemMenu')} onClick={() => openSystemMenu()} onContextMenu={openSystemMenu}>
      <img src={appIcon} alt="" width={20} height={20} draggable={false} />
    </button>
    {children}
    <div className="window-titlebar-controls">
      <button type="button" {...buttonState('minimize')} aria-label={t('window.minimize')} title={t('window.minimize')}
        onClick={() => void appWindow.minimize().catch(report)}>
        <CaptionGlyph name="minimize" />
      </button>
      <button type="button" {...buttonState('maximize')} aria-label={maximizeLabel} title={maximizeLabel}
        onClick={() => void appWindow.toggleMaximize().catch(report)}>
        <CaptionGlyph name={maximized ? 'restore' : 'maximize'} />
      </button>
      <button type="button" className="window-titlebar-close" {...buttonState('close')} aria-label={t('window.close')} title={t('window.close')}
        aria-keyshortcuts="Alt+F4" onClick={() => void appWindow.close().catch(report)}>
        <CaptionGlyph name="close" />
      </button>
    </div>
  </div>
}
