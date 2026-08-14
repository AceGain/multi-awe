import * as v from 'valibot'

const path = v.pipe(v.string(), v.nonEmpty())
const encoding = v.optional(v.literal('base64'))

export const localComputerInputSchema = v.variant('action', [
  v.strictObject({ action: v.literal('readFile'), path, encoding }),
  v.strictObject({ action: v.literal('writeFile'), path, encoding, content: v.string() }),
  v.strictObject({
    action: v.literal('runCommand'),
    shell: v.picklist(['cmd', 'powershell']),
    command: v.pipe(v.string(), v.nonEmpty()),
    cwd: v.optional(path),
  }),
])

export type LocalComputerInput = v.InferOutput<typeof localComputerInputSchema>

export function isLocalComputerInput(input: unknown): input is LocalComputerInput {
  return v.is(localComputerInputSchema, input)
}
