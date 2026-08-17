import { serve } from '@hono/node-server'
import { createAssistantApp } from './app.ts'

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
