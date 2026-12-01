import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'

if (process.argv[2] === '--provider-request') {
  const operation = process.argv[3]
  if (operation !== 'models' && operation !== 'test') throw new Error('供应商请求无效。')
  const watchdog = setTimeout(() => process.exit(1), 35_000).unref()
  const { createProviderRoutes } = await import('./provider.ts')
  const response = await createProviderRoutes().request('/' + operation, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: readFileSync(0, 'utf8'),
  })
  const result = await response.json()
  clearTimeout(watchdog)
  process.stdout.write('MULTIAWE_PROVIDER_RESULT ' + JSON.stringify(result) + '\n', () => process.exit(0))
} else {
  const { createAssistantApp } = await import('./app.ts')
  const app = await createAssistantApp({
    token: process.env.MULTIAWE_ASSISTANT_TOKEN ?? '',
    initialModel: process.env.MULTIAWE_ASSISTANT_MODEL,
  })

  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch }, ({ port }) => {
    process.stdout.write(`MULTIAWE_ASSISTANT_READY http://127.0.0.1:${port}\n`)
  })

  if (process.env.MULTIAWE_ASSISTANT_MANAGED === '1') {
    process.stdin.once('end', async () => {
      server.close()
      try { await app.close() } finally { process.exit(0) }
    })
    process.stdin.resume()
  }
}
