import { createRoot } from 'react-dom/client'
import { createHashRouter, RouterProvider } from 'react-router'
import { InternationalizationProvider } from '@astryxdesign/core/i18n'
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js'
import zhTW from '@astryxdesign/core/locales/zh-TW.generated.js'
import { Theme } from '@astryxdesign/core/theme'
import { LayerProvider } from '@astryxdesign/core/Layer'
import './assets/index.css'
import { defaultThemeSlug, themes } from './astryx-themes'
import { usePreferencesStore } from './stores/preferences'
import App from './App'

const messages = { 'zh-CN': zhCN, 'zh-TW': zhTW }
const router = createHashRouter([{ path: '*', element: <App /> }])

function Workspace() {
  const { theme, locale } = usePreferencesStore()
  return <InternationalizationProvider locale={locale} messages={messages}>
    <Theme theme={themes[defaultThemeSlug]} mode={theme === 'auto' ? 'system' : theme}>
      <LayerProvider toast={{ position: 'bottomEnd' }}><RouterProvider router={router} /></LayerProvider>
    </Theme>
  </InternationalizationProvider>
}
createRoot(document.getElementById('app')!).render(<Workspace />)
