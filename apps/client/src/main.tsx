import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { createApp, watch } from 'vue'
import { createPinia } from 'pinia'
import { InternationalizationProvider } from '@astryxdesign/core/i18n'
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js'
import { Theme } from '@astryxdesign/core/theme'
import './assets/index.css'
import 'vue-sonner/style.css'
import { defaultThemeSlug, themes } from './astryx-themes'
import { MigratedViews } from './migration/reactView'
import { usePreferencesStore } from './stores/preferences'
import App from './App.vue'
import { router } from './router'

const pinia = createPinia()
const preferences = usePreferencesStore(pinia)
const messages = { 'zh-CN': zhCN }
const observeTheme = (notify: () => void) => watch(() => preferences.theme, notify, { flush: 'sync' })

function Workspace() {
  const container = useRef<HTMLDivElement>(null)
  const theme = useSyncExternalStore(observeTheme, () => preferences.theme)
  useLayoutEffect(() => {
    const shell = createApp(App).use(pinia).use(router)
    shell.mount(container.current!)
    return () => shell.unmount()
  }, [])

  return (
    <InternationalizationProvider locale="zh-CN" messages={messages}>
      <Theme theme={themes[defaultThemeSlug]} mode={theme === 'auto' ? 'system' : theme}>
        <div ref={container} className="font-sans text-base text-foreground" />
        <MigratedViews />
      </Theme>
    </InternationalizationProvider>
  )
}

createRoot(document.getElementById('app')!).render(<Workspace />)
