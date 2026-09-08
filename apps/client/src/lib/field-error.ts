export function fieldError(errors: readonly (string | { message?: string } | undefined)[]) {
  const messages = errors.map(error => typeof error === 'string' ? error : error?.message).filter(Boolean)
  return messages.length ? { type: 'error' as const, message: [...new Set(messages)].join('；') } : undefined
}
