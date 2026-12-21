import { useCallback } from 'react'
import { matchPath, useLocation, useNavigate } from 'react-router'

export const settingsPaths = {
  general: '/settings',
  instances: '/settings/instances',
  environment: '/settings/environment',
  maintenance: '/settings/maintenance',
  agent: '/settings/assistant',
  updates: '/settings/updates',
} as const

export type SettingsSection = keyof typeof settingsPaths

export function useOpenSettings() {
  const { pathname, search, state } = useLocation()
  const navigate = useNavigate()
  const inSettings = !!matchPath('/settings/*', pathname)
  return useCallback((section: SettingsSection = 'general', focus?: string) => {
    const next = settingsPaths[section]
    if (next === pathname && !search && !focus) return
    void navigate(next, {
      replace: inSettings,
      state: { openedFromWorkspace: !inSettings || state?.openedFromWorkspace === true, settingsFocus: focus },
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
