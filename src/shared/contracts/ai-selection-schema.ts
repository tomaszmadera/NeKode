import { z } from 'zod'
import { agentIdSchema } from './agent-profiles-schema'
import { exactObject, objectInput } from './schema-rules'

/** Consumer ids follow the profile id rule: non-empty, without NUL characters. */
export const aiConsumerIdSchema = agentIdSchema

/** `ai:selectionSet` and `ai:projectSelectionSet` body; exact key set. */
export const aiSelectionInputSchema = exactObject({
  defaultProfileId: agentIdSchema.nullable(),
  consumers: objectInput('must be an object').pipe(z.record(aiConsumerIdSchema, agentIdSchema)),
})

/** A headless prompt: one argv element, so no NUL characters; empty is refused. */
export const aiPromptSchema = z
  .string({ error: 'must be a string' })
  .refine((prompt) => prompt.length > 0 && !prompt.includes('\u0000'), {
    error: 'must be non-empty without NUL characters',
  })

/** Renderer-chosen id of one headless request, used only to cancel it. */
export const aiRequestIdSchema = z
  .string({ error: 'must be a string' })
  .refine((id) => id.length > 0 && id.length <= 128 && !id.includes('\u0000'), {
    error: 'must be a non-empty id of at most 128 characters',
  })
