import { Chat } from '@ai-sdk/react'
import type { UIMessage, UIMessageChunk } from 'ai'
import { translate as t } from '../i18n/index.ts'
import { turnEvents, type TurnEvent } from './assistant-conversation.ts'

type TurnMessage = UIMessage<unknown, { turn: TurnEvent }>

// The desktop endpoint streams incremental events and approval receipts as NDJSON.
// Use transient AI SDK parts because the desktop snapshot already owns the transcript.
export async function streamAssistantTurn(
  id: string,
  request: (signal?: AbortSignal) => Promise<Response>,
  apply: (event: TurnEvent) => Promise<void>,
) {
  let applied = Promise.resolve()
  let failure: unknown
  let finished = false
  const chat = new Chat<TurnMessage>({
    id,
    transport: {
      async sendMessages({ abortSignal }) {
        const events = turnEvents(await request(abortSignal))
        return new ReadableStream<UIMessageChunk<unknown, { turn: TurnEvent }>>({
          async pull(controller) {
            await applied
            const next = await events.next()
            if (next.done) controller.close()
            else controller.enqueue({ type: 'data-turn', data: next.value, transient: true })
          },
          async cancel() { await events.return(undefined) },
        })
      },
      // Retries go through the persisted desktop request ID.
      reconnectToStream: async () => null,
    },
    onData(part) {
      // A receipt can require an asynchronous save before applying the next event.
      applied = applied.then(async () => {
        if (failure) return
        await apply(part.data)
        if (part.data.type === 'done') finished = true
      }).catch(error => {
        failure = error
        void chat.stop()
      })
    },
  })
  await chat.sendMessage()
  await applied
  if (failure) throw failure
  if (chat.error) throw chat.error
  if (!finished) throw new Error(t('assistant.streamInterrupted'))
}
