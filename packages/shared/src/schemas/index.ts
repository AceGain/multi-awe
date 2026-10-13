import type { Config, Locale, ProfileInput, Settings } from '../generated/native'
import * as v from 'valibot'

export const ThemeSchema = v.picklist(['auto', 'light', 'dark'])
export const ProfileAppSchema = v.picklist(['chatgpt', 'antigravity', 'claude'])
export const defaultLocale = 'zh-CN' satisfies Locale
export const LocaleSchema = v.picklist(['zh-CN', 'zh-TW', 'en-US'] as const satisfies readonly Locale[])

export const PreferencesSchema = v.object({
  theme: v.optional(ThemeSchema, 'auto'),
  locale: v.optional(LocaleSchema, defaultLocale),
})

export type Theme = v.InferOutput<typeof ThemeSchema>
export type Preferences = v.InferOutput<typeof PreferencesSchema>

export function parsePreferences(input: unknown): Preferences {
  return v.parse(PreferencesSchema, input)
}

const validationMessages = {
  'zh-CN': {
    proxy: '手动代理须为无认证的 HTTP 地址，例如 http://127.0.0.1:7890',
    nameRequired: '请输入实例名称',
    nameLength: '名称最多 40 字',
    noteLength: '备注最多 200 字',
    color: '请输入六位 HEX 颜色',
    root: '请选择默认资料位置',
    duplicateId: '实例 ID 重复',
  },
  'zh-TW': {
    proxy: '手動 Proxy 必須是無需驗證的 HTTP 位址，例如 http://127.0.0.1:7890',
    nameRequired: '請輸入實例名稱',
    nameLength: '名稱最多 40 個字元',
    noteLength: '備註最多 200 個字元',
    color: '請輸入六位 HEX 色碼',
    root: '請選擇預設資料位置',
    duplicateId: '實例 ID 重複',
  },
  'en-US': {
    proxy: 'Enter an HTTP proxy address without credentials, such as http://127.0.0.1:7890',
    nameRequired: 'Enter an instance name',
    nameLength: 'Use up to 40 characters for the name',
    noteLength: 'Use up to 200 characters for the note',
    color: 'Enter a six-digit hex color',
    root: 'Choose a default data location',
    duplicateId: 'Duplicate instance ID',
  },
} satisfies Record<Locale, Record<string, string>>

function validationMessage(key: keyof (typeof validationMessages)['zh-CN']) {
  return ({ lang }: { lang?: string }) => validationMessages[v.is(LocaleSchema, lang) ? lang : defaultLocale][key]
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
  }, validationMessage('proxy')),
)

export const ProfileInputSchema = v.object({
  app: ProfileAppSchema,
  name: v.pipe(v.string(), v.trim(), v.minLength(1, validationMessage('nameRequired')), v.maxLength(40, validationMessage('nameLength'))),
  note: v.pipe(v.string(), v.maxLength(200, validationMessage('noteLength'))),
  color: v.pipe(v.string(), v.regex(/^#[\da-f]{6}$/i, validationMessage('color'))),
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
  defaultRoot: v.pipe(v.string(), v.minLength(1, validationMessage('root'))),
  defaultProxy: ProxySchema,
  closeBehavior: v.picklist(['tray', 'exit']),
  theme: ThemeSchema,
  locale: LocaleSchema,
})
const StoredSettingsSchema = v.object({
  ...SettingsSchema.entries,
  locale: v.optional(LocaleSchema, defaultLocale),
})
export const ConfigSchema = v.pipe(
  v.object({
    version: v.literal(1),
    revision: v.number(),
    profiles: v.array(ProfileSchema),
    settings: StoredSettingsSchema,
  }),
  v.check(
    (config) => new Set(config.profiles.map((p) => p.id)).size === config.profiles.length,
    validationMessage('duplicateId'),
  ),
)

export const parseConfig = (input: unknown, lang?: Locale): Config => v.parse(ConfigSchema, input, { lang })
export const parseProfileInput = (input: unknown, lang?: Locale): ProfileInput => v.parse(ProfileInputSchema, input, { lang })
export const parseSettings = (input: unknown, lang?: Locale): Settings => v.parse(StoredSettingsSchema, input, { lang })
