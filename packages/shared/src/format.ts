import type { Locale, ProfileInput, ProfileRuntime, ProxyConfig } from './generated/native'

export const appLabels = {
  chatgpt: 'ChatGPT',
  antigravity: 'Antigravity',
  claude: 'Claude',
} satisfies Record<ProfileInput['app'], string>

export type RuntimeState = ProfileRuntime['state']
export const stateLabels: Record<RuntimeState, string> = {
  stopped: '未运行',
  starting: '启动中',
  running: '运行中',
  stopping: '停止中',
  error: '启动失败',
  unknown: '状态待确认',
}
export const proxyLabels: Record<ProxyConfig['mode'], string> = {
  system: '跟随系统',
  manual: '手动指定',
  direct: '直连',
}
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return '—'
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
}

export function formatRate(bytesPerSecond: number | null | undefined): string {
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return '—'
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`
  if (bytesPerSecond < 1024 ** 2) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`
  if (bytesPerSecond < 1024 ** 3) return `${(bytesPerSecond / 1024 ** 2).toFixed(2)} MB/s`
  return `${(bytesPerSecond / 1024 ** 3).toFixed(2)} GB/s`
}

type TimeUnit = 'second' | 'minute' | 'hour' | 'day'
const uptimeFormatters = new Map<string, Intl.NumberFormat>()

function formatTimeUnit(value: number, unit: TimeUnit, locale: Locale): string {
  const key = locale + ':' + unit
  let formatter = uptimeFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' })
    uptimeFormatters.set(key, formatter)
  }
  return formatter.format(value)
}

export function formatUptime(startedAt: string | null | undefined, sampledAt?: string, locale: Locale = 'zh-CN'): string {
  if (!startedAt) return '—'
  const seconds = Math.max(
    0,
    Math.floor(((sampledAt ? Date.parse(sampledAt) : Date.now()) - Date.parse(startedAt)) / 1000),
  )
  if (!Number.isFinite(seconds)) return '—'
  if (seconds < 60) return formatTimeUnit(seconds, 'second', locale)
  if (seconds < 3600) return formatTimeUnit(Math.floor(seconds / 60), 'minute', locale)
  if (seconds < 86400) return [
    formatTimeUnit(Math.floor(seconds / 3600), 'hour', locale),
    formatTimeUnit(Math.floor((seconds % 3600) / 60), 'minute', locale),
  ].join(' ')
  return [
    formatTimeUnit(Math.floor(seconds / 86400), 'day', locale),
    formatTimeUnit(Math.floor((seconds % 86400) / 3600), 'hour', locale),
  ].join(' ')
}
