import { useCallback } from 'react'
import { matchPath, useLocation, useNavigate } from 'react-router'

export const settingsPaths = {
  appearance: '/settings',
  general: '/settings/general',
  shortcuts: '/settings/shortcuts',
  maintenance: '/settings/maintenance',
  agent: '/settings/assistant',
} as const

export type SettingsSection = keyof typeof settingsPaths

export function useOpenSettings() {
  const { pathname, search, state } = useLocation()
  const navigate = useNavigate()
  const inSettings = !!matchPath('/settings/*', pathname)
  return useCallback((section: SettingsSection = 'appearance', focusProvider = false) => {
    const next = settingsPaths[section]
    const query = section === 'agent' && focusProvider ? '?focus=provider' : ''
    if (next === pathname && query === search) return
    void navigate({ pathname: next, search: query }, {
      replace: inSettings,
      state: inSettings ? state : { openedFromWorkspace: true },
    })
  }, [inSettings, navigate, pathname, search, state])
}

export function useLeaveSettings() {
  const { state } = useLocation()
  const navigate = useNavigate()
  return () => {
    if (state?.openedFromWorkspace === true) void navigate(-1)
    else void navigate('/instances', { replace: true })
  }
}
