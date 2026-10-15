import IntlMessageFormat from 'intl-messageformat'
import type { Locale } from '@multi-awe/shared'
import { getPreferencesStore, usePreferencesStore } from '../stores/preferences.ts'
import enUS from './messages/en-US.json' with { type: 'json' }
import zhCN from './messages/zh-CN.json' with { type: 'json' }
import zhTW from './messages/zh-TW.json' with { type: 'json' }

export type MessageKey = keyof typeof zhCN
export type Translate = (
  key: MessageKey,
  values?: Record<string, string | number | boolean | null | undefined>,
) => string

const messages = { 'zh-CN': zhCN, 'zh-TW': zhTW, 'en-US': enUS } satisfies Record<Locale, Record<MessageKey, string>>

export function isMessageKey(value: unknown): value is MessageKey {
  return typeof value === 'string' && Object.hasOwn(zhCN, value)
}

function createTranslator(locale: Locale): Translate {
  const catalog = messages[locale]
  const formatters = new Map<MessageKey, IntlMessageFormat>()
  return (key, values) => {
    if (!values) return catalog[key]
    let formatter = formatters.get(key)
    if (!formatter) {
      formatter = new IntlMessageFormat(catalog[key], locale)
      formatters.set(key, formatter)
    }
    return formatter.format(values) as string
  }
}

const translators = {
  'zh-CN': createTranslator('zh-CN'),
  'zh-TW': createTranslator('zh-TW'),
  'en-US': createTranslator('en-US'),
} satisfies Record<Locale, Translate>

export const translate: Translate = (key, values) => translators[getPreferencesStore().locale](key, values)

export function useTranslate(): Translate {
  return translators[usePreferencesStore().locale]
}
