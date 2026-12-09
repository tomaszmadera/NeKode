import { z } from 'zod'
import { exactObject, nonBlankSchema } from './schema-rules'

/**
 * Working directory of an action input: no NUL, no URL and no `..` segment. The
 * target decides the rest in main (project-actions-file spec Business
 * rules): a database action needs an absolute path, a file action also
 * accepts a relative path inside the project.
 */
const actionCwdSchema = z
  .string({ error: 'must be a string' })
  .refine((path) => path.length > 0, { error: 'must not be empty' })
  .refine((path) => !path.includes('\u0000'), { error: 'must not contain NUL characters' })
  // An SSH or other URL location is never a local working directory.
  .refine((path) => !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path), {
    error: 'must be an absolute path or a path relative to the project',
  })
  .refine((path) => !path.split(/[\\/]+/).includes('..'), {
    error: 'must not contain ".." segments',
  })

/** `actions:create` / `actions:update` body; exact key set. */
export const actionInputSchema = exactObject(
  {
    scope: z.enum(['global', 'project'], { error: 'is invalid' }),
    projectId: z.string({ error: 'must be a string' }).nullable(),
    title: nonBlankSchema,
    icon: z.string({ error: 'must be a string' }).nullable(),
    /**
     * Group name for the action row (action-groups spec Behaviour 1-3); `null`
     * keeps the action as its own button. Trimmed by the service, and an empty
     * result is stored as `null`.
     */
    group: z
      .string({ error: 'must be a string' })
      .refine((value) => value.trim().length <= 60, { error: 'must be at most 60 characters' })
      .nullable(),
    command: nonBlankSchema,
    cwd: actionCwdSchema.nullable(),
    runMode: z.enum(
      ['background', 'new-terminal', 'bottom-terminal', 'current-terminal', 'modal'],
      { error: 'is invalid' },
    ),
    confirm: z.boolean({ error: 'must be a boolean' }),
    sortOrder: z
      .number({ error: 'must be an integer' })
      .refine(Number.isSafeInteger, { error: 'must be an integer' }),
  },
  'must be an action object',
).refine((input) => (input.scope === 'project') === (input.projectId !== null), {
  error: 'has inconsistent scope and projectId',
})

export type ActionInput = z.output<typeof actionInputSchema>
