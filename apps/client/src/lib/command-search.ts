import type { CreateStaticSourceOptions, SearchableItem, SearchSource } from '@astryxdesign/core/Typeahead'

const collator = new Intl.Collator('en', { usage: 'search', sensitivity: 'base' })

function contains(text: string, term: string) {
  if (text.includes(term)) return true
  for (let offset = 0; offset + term.length <= text.length; offset++) {
    if (collator.compare(text.slice(offset, offset + term.length), term) === 0) return true
  }
  return false
}

export function createCommandSource<T extends SearchableItem>(items: T[], options?: CreateStaticSourceOptions<T>) {
  const entries = items.map(item => ({
    item,
    terms: [item.label, ...(options?.keywords?.(item) ?? [])].map(value => value.normalize('NFC')),
  }))
  return {
    bootstrap: () => items,
    search(query: string) {
      const term = query.trim().normalize('NFC')
      return term ? entries.filter(entry => entry.terms.some(text => contains(text, term))).map(entry => entry.item) : items
    },
  } satisfies SearchSource<T>
}
