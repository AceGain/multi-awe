import type { Config, ProfileInput, Settings } from '../generated/native'
import * as v from 'valibot'

export const ThemeSchema = v.picklist(['auto', 'light', 'dark'])
export const ProfileAppSchema = v.picklist(['chatgpt', 'antigravity', 'claude'])

export const PreferencesSchema = v.object({
  theme: v.optional(ThemeSchema, 'auto'),
})

export type Theme = v.InferOutput<typeof ThemeSchema>
export type Preferences = v.InferOutput<typeof PreferencesSchema>

export function parsePreferences(input: unknown): Preferences {
  return v.parse(PreferencesSchema, input)
}

export const ProxySchema = v.pipe(
  v.object({ mode: v.picklist(['system', 'manual', 'direct']), url: v.string() }),
  v.check((value) => {
    if (value.mode !== 'manual') return true
    try {
      const url = new URL(value.url)
      return (
        url.protocol === 'http:' &&
        !!url.hostname &&
        !url.username &&
        !url.password &&
        url.pathname === '/' &&
        !url.search &&
        !url.hash
      )
    } catch {
      return false
    }
  }, '手动代理须为无认证的 HTTP 地址，例如 http://127.0.0.1:7890'),
)

export const ProfileInputSchema = v.object({
  app: ProfileAppSchema,
  name: v.pipe(v.string(), v.trim(), v.minLength(1, '请输入实例名称'), v.maxLength(40, '名称最多 40 字')),
  note: v.pipe(v.string(), v.maxLength(200, '备注最多 200 字')),
  color: v.pipe(v.string(), v.regex(/^#[\da-f]{6}$/i, '请输入六位 HEX 颜色')),
  source: v.picklist(['default', 'managed', 'imported']),
  root: v.string(),
  proxy: ProxySchema,
})
export const ProfileSchema = v.object({
  ...ProfileInputSchema.entries,
  app: v.optional(ProfileInputSchema.entries.app, 'chatgpt'),
  id: v.pipe(v.string(), v.uuid()),
  createdAt: v.string(),
})
export const SettingsSchema = v.object({
  defaultRoot: v.pipe(v.string(), v.minLength(1, '请选择默认资料位置')),
  defaultProxy: ProxySchema,
  closeBehavior: v.picklist(['tray', 'exit']),
  theme: ThemeSchema,
})
export const ConfigSchema = v.pipe(
  v.object({
    version: v.literal(1),
    revision: v.number(),
    profiles: v.array(ProfileSchema),
    settings: SettingsSchema,
  }),
  v.check(
    (config) => new Set(config.profiles.map((p) => p.id)).size === config.profiles.length,
    '实例 ID 重复',
  ),
)

export const parseConfig = (input: unknown): Config => v.parse(ConfigSchema, input)
export const parseProfileInput = (input: unknown): ProfileInput => v.parse(ProfileInputSchema, input)
export const parseSettings = (input: unknown): Settings => v.parse(SettingsSchema, input)
