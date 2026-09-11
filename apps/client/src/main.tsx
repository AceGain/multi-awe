import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router'
import { InternationalizationProvider } from '@astryxdesign/core/i18n'
import zhCN from '@astryxdesign/core/locales/zh-CN.generated.js'
import { Theme } from '@astryxdesign/core/theme'
import { LayerProvider } from '@astryxdesign/core/Layer'
import './assets/index.css'
import { defaultThemeSlug, themes } from './astryx-themes'
import { usePreferencesStore } from './stores/preferences'
import App from './App'

const messages = { 'zh-CN': zhCN }
function Workspace() {
  const { theme } = usePreferencesStore()
  return <InternationalizationProvider locale="zh-CN" messages={messages}>
    <Theme theme={themes[defaultThemeSlug]} mode={theme === 'auto' ? 'system' : theme}>
      <LayerProvider toast={{ position: 'bottomEnd' }}><HashRouter><App /></HashRouter></LayerProvider>
    </Theme>
  </InternationalizationProvider>
}
createRoot(document.getElementById('app')!).render(<Workspace />)
