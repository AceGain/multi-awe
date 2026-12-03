import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, Square, X } from 'lucide-react'
import appIcon from '../../../desktop/src-tauri/icons/32x32.png'
import { useTranslate } from '@/i18n'

type WindowButton = 'menu' | 'minimize' | 'maximize' | 'close'
type Interaction = { button: WindowButton; state: 'hovered' | 'pressed' } | null

function report(error: unknown) {
  console.warn('Window title bar:', error)
}

export default function WindowTitleBar() {
  const t = useTranslate()
  const [appWindow] = useState(getCurrentWindow)
  const [maximized, setMaximized] = useState(false)
  const [focused, setFocused] = useState(true)
  const [interaction, setInteraction] = useState<Interaction>(null)
  const titleBar = useRef<HTMLDivElement>(null)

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
    let previous = ''
    const updateBounds = () => {
      // The native hit areas use physical pixels, including on scaled displays.
      const scale = window.devicePixelRatio
      const height = Math.round(bar.getBoundingClientRect().height * scale)
      const widths = Object.fromEntries(buttons.map(button => {
        const { left, right } = button.getBoundingClientRect()
        return [button.dataset.windowButton + 'Width', Math.round(right * scale) - Math.round(left * scale)]
      }))
      const bounds = { height, ...widths }
      const key = JSON.stringify(bounds)
      if (key === previous) return
      previous = key
      void invoke('set_titlebar_bounds', bounds).catch(report)
    }
    const observer = new ResizeObserver(updateBounds)
    observer.observe(bar)
    buttons.forEach(button => observer.observe(button))
    window.addEventListener('resize', updateBounds)
    updateBounds()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateBounds)
      void invoke('set_titlebar_bounds', {
        height: 0, menuWidth: 0, minimizeWidth: 0, maximizeWidth: 0, closeWidth: 0,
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
  return <div ref={titleBar} className="window-titlebar" data-focused={focused}>
    <button type="button" className="window-titlebar-menu" {...buttonState('menu')} aria-label={t('window.systemMenu')}
      aria-keyshortcuts="Alt+Space" title={t('window.systemMenu')} onClick={() => openSystemMenu()} onContextMenu={openSystemMenu}>
      <img src={appIcon} alt="" width={16} height={16} draggable={false} />
    </button>
    <div className="window-titlebar-drag" data-tauri-drag-region="deep" onContextMenu={openSystemMenu}>MultiAWE</div>
    <div className="window-titlebar-controls">
      <button type="button" {...buttonState('minimize')} aria-label={t('window.minimize')} title={t('window.minimize')}
        onClick={() => void appWindow.minimize().catch(report)}>
        <Minus size={13} strokeWidth={1.5} aria-hidden="true" />
      </button>
      <button type="button" {...buttonState('maximize')} aria-label={maximizeLabel} title={maximizeLabel}
        onClick={() => void appWindow.toggleMaximize().catch(report)}>
        {maximized ? <Copy size={12} strokeWidth={1.5} aria-hidden="true" /> :
          <Square size={12} strokeWidth={1.5} aria-hidden="true" />}
      </button>
      <button type="button" className="window-titlebar-close" {...buttonState('close')} aria-label={t('window.close')} title={t('window.close')}
        aria-keyshortcuts="Alt+F4" onClick={() => void appWindow.close().catch(report)}>
        <X size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  </div>
}
