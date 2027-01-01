import {
  type AppApi,
  formatResumePrompt,
  HARNESS_RESUME_SOURCE,
  isAllowedResumeDirectory,
  isLocalProgressResumeSource,
  LOCAL_PROGRESS_RESUME_NAME,
  LOCAL_PROGRESS_RESUME_SOURCE,
  type ProjectInfo,
  type ResumeSourceLibrary,
  type ResumeSourcePreview,
  type ResumeSourcePut,
  type ResumeSourceTemplate,
  type ResumeSourceUsage,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { cn } from '../../lib/cn'
import { TEST_ID } from '../../lib/test-ids'
import {
  PageIntro,
  primaryClass,
  quietClass,
  SettingsSelect,
  secondaryClass,
  selectClass,
  textClass,
} from './settings-ui'

const newTemplate = (): ResumeSourcePut => ({
  id: null,
  revision: null,
  name: '',
  source: { kind: 'files', directory: '.', pattern: '*.md', recursive: false, identity: 'stem' },
})
const errorMessage = (cause: unknown) =>
  parseAppErrorPayload(cause)?.message ??
  'Work record sources could not be updated. Retry the operation.'

function sourceKindValue(source: ResumeSourcePut['source']): string {
  if (source.kind === 'files')
    return isLocalProgressResumeSource(source) ? 'local-progress' : 'files'
  return source.protocol
}

/** The edited values only, in a fixed order: equal text means nothing to save. */
function formShape({ name, source }: ResumeSourcePut): string {
  return JSON.stringify(
    source.kind === 'files'
      ? [name, source.directory, source.pattern, source.recursive, source.identity]
      : [name, source.protocol, source.executable, source.args],
  )
}

const FIELDS = ['name', 'directory', 'pattern', 'executable'] as const
type Field = (typeof FIELDS)[number]
type FieldErrors = Partial<Record<Field, string>>

function checkForm({ name, source }: ResumeSourcePut): FieldErrors {
  const errors: FieldErrors = {}
  if (!name.trim()) errors.name = 'Enter a name for this source.'
  if (source.kind === 'files') {
    if (!source.directory.trim())
      errors.directory = 'Enter a directory. Use . for the project folder.'
    else if (!isAllowedResumeDirectory(source.directory))
      errors.directory = 'A relative directory must stay within the project.'
    if (!source.pattern.trim()) errors.pattern = 'Enter a file name filter, for example *.md.'
    else if (/[\\/]/.test(source.pattern)) errors.pattern = 'Do not include directory separators.'
  } else if (source.protocol === 'generic' && !source.executable.trim())
    errors.executable = 'Enter an executable, for example node.'
  return errors
}

function RequiredField({
  id,
  label,
  value,
  error,
  help,
  maxLength,
  onChange,
}: {
  id: string
  label: string
  value: string
  error: string | undefined
  help?: string
  maxLength?: number
  onChange: (value: string) => void
}): React.JSX.Element {
  const helpId = `${id}-help`
  const errorId = `${id}-error`
  const describedBy = [error !== undefined && errorId, help !== undefined && helpId]
    .filter(Boolean)
    .join(' ')
  return (
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className={cn(textClass, error !== undefined && 'border-error!')}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required
        maxLength={maxLength}
        aria-invalid={error !== undefined}
        aria-describedby={describedBy || undefined}
      />
      {error !== undefined ? (
        <p id={errorId} role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
      {help !== undefined ? (
        <p id={helpId} className="text-xs text-ink-secondary">
          {help}
        </p>
      ) : null}
    </div>
  )
}

export interface ResumeTemplatesSettingsProps {
  app: AppApi
  /** Effective application Resume instruction used by the Test preview (NEKODE-187). */
  resumeInstruction: string
}

export function ResumeTemplatesSettings({
  app,
  resumeInstruction,
}: ResumeTemplatesSettingsProps): React.JSX.Element {
  const [library, setLibrary] = useState<ResumeSourceLibrary | null>(null)
  const [projects, setProjects] = useState<ProjectInfo[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [form, setForm] = useState<ResumeSourcePut | null>(null)
  const [argumentKeys, setArgumentKeys] = useState<string[]>([])
  const [preview, setPreview] = useState<ResumeSourcePreview | null>(null)
  const [usage, setUsage] = useState<ResumeSourceUsage | null>(null)
  const [usageError, setUsageError] = useState<string | null>(null)
  const [usageRead, setUsageRead] = useState(0)
  const [openedShape, setOpenedShape] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [failure, setFailure] = useState<{ message: string; place: 'page' | 'delete' } | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const alive = useRef(false)
  const mutating = useRef(false)
  const request = useRef<string | null>(null)
  const current = library?.templates.find((row) => row.id === selectedId)
  const currentId = current?.id ?? ''
  const restorable = library?.restorable
  const locked = form !== null && formShape(form) !== openedShape
  const error = failure?.place === 'page' ? failure.message : null
  const deleteError = failure?.place === 'delete' ? failure.message : null
  const fieldId = useId()
  const lockId = `${fieldId}-locked`
  const savedSelect = useRef<HTMLSelectElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const focusAfterSaving = useRef<'saved' | 'delete' | null>(null)

  const setError = useCallback((message: string | null): void => {
    setFailure(message === null ? null : { message, place: 'page' })
  }, [])

  // The controls are disabled while saving, so focus returns once it ends.
  useEffect(() => {
    if (saving) return
    const target = focusAfterSaving.current
    focusAfterSaving.current = null
    if (target === 'saved') savedSelect.current?.focus()
    if (target === 'delete') deleteButton.current?.focus()
  }, [saving])

  const accept = useCallback((next: ResumeSourceLibrary): void => {
    setLibrary((previous) =>
      previous === null || previous.revision <= next.revision ? next : previous,
    )
  }, [])

  function discardPreview(): void {
    const id = request.current
    request.current = null
    if (id !== null)
      void app.resumeSources.cancel(id).catch((cause) => {
        if (alive.current) setError(errorMessage(cause))
      })
    setTesting(false)
    setPreview(null)
  }

  useEffect(() => {
    let active = true
    alive.current = true
    Promise.all([app.resumeSources.list(), app.projects.list()])
      .then(([next, registered]) => {
        if (!active) return
        accept(next)
        setProjects(registered)
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause))
      })
    const unsubscribe = app.resumeSources.onChanged(() => {
      const id = request.current
      request.current = null
      if (id !== null)
        void app.resumeSources.cancel(id).catch((cause) => {
          if (alive.current) setError(errorMessage(cause))
        })
      setTesting(false)
      setPreview(null)
      void app.resumeSources
        .list()
        .then((next) => {
          if (active) accept(next)
        })
        .catch((cause) => {
          if (active) setError(errorMessage(cause))
        })
    })
    return () => {
      active = false
      alive.current = false
      unsubscribe()
      const id = request.current
      request.current = null
      if (id !== null) void app.resumeSources.cancel(id).catch(() => undefined)
    }
  }, [app, accept, setError])

  // biome-ignore lint/correctness/useExhaustiveDependencies: usageRead repeats the read after a refused delete
  useEffect(() => {
    let alive = true
    if (currentId === '') {
      setUsage(null)
      setUsageError(null)
      return
    }
    void app.resumeSources
      .usage(currentId)
      .then((next) => {
        if (!alive) return
        setUsage(next)
        setUsageError(null)
      })
      .catch((cause) => {
        if (!alive) return
        setUsage(null)
        setUsageError(errorMessage(cause))
      })
    return () => {
      alive = false
    }
  }, [app, currentId, usageRead])

  /** `select` names the source to select after success. */
  async function mutate(
    operation: () => Promise<ResumeSourceLibrary>,
    select: (next: ResumeSourceLibrary) => string,
    onFailure: (cause: unknown) => void = (cause) => setError(errorMessage(cause)),
  ): Promise<void> {
    if (mutating.current) return
    mutating.current = true
    setSaving(true)
    setError(null)
    discardPreview()
    try {
      const next = await operation()
      if (!alive.current) return
      accept(next)
      setForm(null)
      setSelectedId(select(next))
    } catch (cause) {
      if (alive.current) onFailure(cause)
    } finally {
      mutating.current = false
      if (alive.current) setSaving(false)
    }
  }
  const lastSource = (next: ResumeSourceLibrary): string => next.templates.at(-1)?.id ?? ''

  function save(put: ResumeSourcePut): void {
    const errors = checkForm(put)
    const first = FIELDS.find((field) => errors[field] !== undefined)
    if (first === undefined) {
      void mutate(() => app.resumeSources.put(put), lastSource)
      return
    }
    // The message is in place before focus, so a screen reader reads it with the field.
    flushSync(() => {
      setError(null)
      setFieldErrors(errors)
    })
    document.getElementById(`${fieldId}-${first}`)?.focus()
  }

  function remove(source: ResumeSourceTemplate): void {
    focusAfterSaving.current = 'saved'
    void mutate(
      () => app.resumeSources.delete(source.id, source.revision),
      () => '',
      (cause) => {
        focusAfterSaving.current = 'delete'
        setFailure({ message: errorMessage(cause), place: 'delete' })
        setUsageRead((count) => count + 1)
      },
    )
  }

  function restore(id: string): void {
    focusAfterSaving.current = 'saved'
    void mutate(
      () => app.resumeSources.restore(id),
      () => id,
    )
  }

  function changeField(field: Field, next: ResumeSourcePut): void {
    setForm(next)
    setFieldErrors((errors) => ({ ...errors, [field]: undefined }))
  }

  function open(next: ResumeSourcePut): void {
    discardPreview()
    setError(null)
    setFieldErrors({})
    setForm(next)
    setOpenedShape(formShape(next))
    setArgumentKeys(
      next.source.kind === 'command' ? next.source.args.map(() => crypto.randomUUID()) : [],
    )
  }

  async function test(): Promise<void> {
    if (current === undefined || !projectId || request.current !== null || form !== null) return
    const id = crypto.randomUUID()
    request.current = id
    setTesting(true)
    setPreview(null)
    setError(null)
    try {
      const result = await app.resumeSources.test(current.id, projectId, current.revision, id)
      if (alive.current && request.current === id) setPreview(result)
    } catch (cause) {
      if (alive.current && request.current === id) setError(errorMessage(cause))
    } finally {
      if (request.current === id) {
        request.current = null
        if (alive.current) setTesting(false)
      }
    }
  }

  return (
    <div className="nk-record-sources flex max-w-[760px] flex-col gap-5">
      <PageIntro
        title="Work record sources"
        description="Configure where Resume finds the record of work on a work item. Each project selects one source; the Resume instruction is set in Instructions. Test previews saved settings without changing the project's Resume action."
      />
      {error !== null && form === null && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {library === null ? (
        <p role="status">Loading work record sources...</p>
      ) : (
        <>
          <div className="nk-source-line flex items-end gap-3">
            <label htmlFor="source-saved" className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
              Saved source
              <SettingsSelect
                id="source-saved"
                midnightChevronOnly
                selectRef={savedSelect}
                value={selectedId}
                disabled={saving || locked}
                describedBy={locked ? lockId : undefined}
                onChange={(value) => {
                  discardPreview()
                  setSelectedId(value)
                  setForm(null)
                  setError(null)
                }}
              >
                <option value="">Choose a source</option>
                {library.templates.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </SettingsSelect>
            </label>
            <button
              type="button"
              className={secondaryClass}
              disabled={saving || locked}
              aria-describedby={locked ? lockId : undefined}
              onClick={() => open(newTemplate())}
            >
              New source
            </button>
          </div>
          {locked ? (
            <p id={lockId} role="status" className="text-xs text-ink-secondary">
              Save or cancel your changes to open another source.
            </p>
          ) : null}
          {restorable !== undefined && current === undefined && form === null ? (
            <button
              type="button"
              className={cn(
                secondaryClass,
                'h-auto! min-h-9 max-w-full self-start py-1.5 [overflow-wrap:anywhere]',
              )}
              disabled={saving}
              onClick={() => restore(restorable.id)}
            >
              Restore {restorable.name}
            </button>
          ) : null}
          {current !== undefined && form === null && (
            <>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryClass}
                  disabled={saving}
                  onClick={() => open(structuredClone(current))}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={secondaryClass}
                  disabled={saving}
                  onClick={() =>
                    void mutate(
                      () => app.resumeSources.duplicate(current.id, current.revision),
                      lastSource,
                    )
                  }
                >
                  Duplicate
                </button>
                <button
                  ref={deleteButton}
                  type="button"
                  className={quietClass}
                  disabled={saving}
                  onClick={() => remove(current)}
                >
                  Delete
                </button>
              </div>
              {usageError !== null ? (
                <p role="alert" className="text-xs text-danger">
                  {usageError}
                </p>
              ) : usage !== null ? (
                <p data-testid={TEST_ID.resumeTemplateUsage} className="text-xs text-ink-secondary">
                  {usage.projects.length === 0
                    ? 'Not used by any project.'
                    : `Used by: ${usage.projects.map((project) => project.name).join(', ')}. Saving the source applies it to these projects.`}
                </p>
              ) : null}
              {deleteError !== null ? (
                <p role="alert" className="text-xs text-error">
                  {deleteError}
                </p>
              ) : null}
            </>
          )}
          {form !== null && (
            <form
              noValidate
              className="flex flex-col gap-4 rounded border border-edge p-4"
              onSubmit={(event) => {
                event.preventDefault()
                save(form)
              }}
            >
              <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
                <RequiredField
                  id={`${fieldId}-name`}
                  label="Name"
                  value={form.name}
                  error={fieldErrors.name}
                  maxLength={200}
                  onChange={(name) => changeField('name', { ...form, name })}
                />
                <label className="flex flex-col gap-1 text-sm">
                  Source
                  <select
                    className={selectClass}
                    value={sourceKindValue(form.source)}
                    onChange={(event) => {
                      setArgumentKeys([])
                      setFieldErrors(({ name }) => ({ name }))
                      setForm({
                        ...form,
                        source:
                          event.target.value === 'files'
                            ? newTemplate().source
                            : event.target.value === 'local-progress'
                              ? { ...LOCAL_PROGRESS_RESUME_SOURCE }
                              : event.target.value === 'agent-harness'
                                ? structuredClone(HARNESS_RESUME_SOURCE)
                                : {
                                    kind: 'command',
                                    protocol: 'generic',
                                    executable: '',
                                    args: [],
                                  },
                      })
                    }}
                  >
                    <option value="files">Files</option>
                    <option value="local-progress">{LOCAL_PROGRESS_RESUME_NAME}</option>
                    <option value="generic">Custom command</option>
                    <option value="agent-harness">Agent Harness</option>
                  </select>
                </label>
                {form.source.kind === 'files' ? (
                  <>
                    <p className="text-xs text-ink-secondary">
                      Files provide work records. Their work item state is not validated. Links and
                      directory junctions are excluded.
                    </p>
                    {isLocalProgressResumeSource(form.source) ? (
                      <p className="text-xs text-ink-secondary">
                        Local work record: one work record per work item at{' '}
                        <code className="font-mono">work/&lt;ref&gt;/progress.md</code>, matched by
                        the work item ref in the directory name. Selecting this preset creates no
                        files and binds no project; save the source and select it in a project.
                      </p>
                    ) : null}
                    <RequiredField
                      id={`${fieldId}-directory`}
                      label="Directory"
                      value={form.source.directory}
                      error={fieldErrors.directory}
                      help="Relative directories stay within each project. An absolute directory explicitly permits another root. Use Linux paths for WSL projects."
                      onChange={(directory) => {
                        if (form.source.kind === 'files')
                          changeField('directory', {
                            ...form,
                            source: { ...form.source, directory },
                          })
                      }}
                    />
                    <RequiredField
                      id={`${fieldId}-pattern`}
                      label="File name filter"
                      value={form.source.pattern}
                      error={fieldErrors.pattern}
                      help="Use a literal file name or wildcards * and ?. Do not include directory separators."
                      onChange={(pattern) => {
                        if (form.source.kind === 'files')
                          changeField('pattern', { ...form, source: { ...form.source, pattern } })
                      }}
                    />
                    <label className="flex gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={form.source.recursive}
                        onChange={(event) => {
                          if (form.source.kind === 'files')
                            setForm({
                              ...form,
                              source: { ...form.source, recursive: event.target.checked },
                            })
                        }}
                      />
                      Search subdirectories
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                      Candidate identity
                      <select
                        className={selectClass}
                        value={form.source.identity}
                        onChange={(event) => {
                          if (form.source.kind === 'files')
                            setForm({
                              ...form,
                              source: {
                                ...form.source,
                                identity: event.target.value as 'stem' | 'parent',
                              },
                            })
                        }}
                      >
                        <option value="stem">File name without extension</option>
                        <option value="parent">Immediate parent directory</option>
                      </select>
                    </label>
                  </>
                ) : form.source.protocol === 'agent-harness' ? (
                  <p className="text-sm text-ink-secondary">
                    Runs python .agents/scripts/taskctl list --json in the selected project.
                    Requires Agent Harness with task inventory support. Test reports install or
                    update errors.
                  </p>
                ) : (
                  <>
                    <p className="text-xs text-ink-secondary">
                      Test executes this local command in the selected project's runtime. Arguments
                      are passed separately without a shell. Output must be a JSON object with
                      success: true and tasks containing id, title and path.
                    </p>
                    <RequiredField
                      id={`${fieldId}-executable`}
                      label="Executable"
                      value={form.source.executable}
                      error={fieldErrors.executable}
                      onChange={(executable) => {
                        if (form.source.kind === 'command')
                          changeField('executable', {
                            ...form,
                            source: { ...form.source, executable },
                          })
                      }}
                    />
                    {form.source.args.map((argument, index) => (
                      <div className="flex gap-2" key={argumentKeys[index]}>
                        <label className="flex flex-1 flex-col gap-1 text-sm">
                          Argument {index + 1}
                          <input
                            className={textClass}
                            value={argument}
                            onChange={(event) => {
                              if (form.source.kind === 'command')
                                setForm({
                                  ...form,
                                  source: {
                                    ...form.source,
                                    args: form.source.args.map((value, position) =>
                                      position === index ? event.target.value : value,
                                    ),
                                  },
                                })
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          className={quietClass}
                          aria-label={`Remove argument ${index + 1}`}
                          onClick={() => {
                            if (form.source.kind === 'command') {
                              setArgumentKeys((keys) =>
                                keys.filter((_, position) => position !== index),
                              )
                              setForm({
                                ...form,
                                source: {
                                  ...form.source,
                                  args: form.source.args.filter(
                                    (_, position) => position !== index,
                                  ),
                                },
                              })
                            }
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      className={secondaryClass}
                      onClick={() => {
                        if (form.source.kind === 'command') {
                          setArgumentKeys((keys) => [...keys, crypto.randomUUID()])
                          setForm({
                            ...form,
                            source: { ...form.source, args: [...form.source.args, ''] },
                          })
                        }
                      }}
                    >
                      Add argument
                    </button>
                  </>
                )}
                <p className="text-xs text-ink-secondary">Save before testing.</p>
                {usage !== null && usage.projects.length > 0 ? (
                  <p className="text-xs text-ink-secondary">
                    Saving applies this source to:{' '}
                    {usage.projects.map((project) => project.name).join(', ')}.
                  </p>
                ) : null}
                {error !== null ? (
                  <p role="alert" className="text-xs text-error">
                    {error}
                  </p>
                ) : null}
                <div className="flex gap-2">
                  <button type="submit" className={primaryClass}>
                    Save source
                  </button>
                  <button
                    type="button"
                    className={secondaryClass}
                    onClick={() => {
                      setForm(null)
                      setError(null)
                    }}
                  >
                    Cancel editing
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          <section
            aria-label="Test saved source"
            className="nk-source-test flex flex-col gap-3 border-t border-edge pt-4"
          >
            <h3 className="nk-settings-help hidden text-xs font-semibold uppercase">Test</h3>
            <div className="nk-source-box contents">
              <label htmlFor="source-project" className="flex flex-col gap-1 text-sm">
                Test project
                <SettingsSelect
                  id="source-project"
                  midnightChevronOnly
                  value={projectId}
                  onChange={(value) => {
                    discardPreview()
                    setProjectId(value)
                    setError(null)
                  }}
                >
                  <option value="">Choose a registered project</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name} ({project.path})
                    </option>
                  ))}
                </SettingsSelect>
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryClass}
                  disabled={
                    current === undefined || !projectId || form !== null || testing || saving
                  }
                  onClick={() => void test()}
                >
                  {testing ? 'Testing...' : 'Test saved source'}
                </button>
                {testing && (
                  <button type="button" className={quietClass} onClick={discardPreview}>
                    Cancel Test
                  </button>
                )}
              </div>
              {projects.length === 0 && (
                <p className="text-sm text-ink-secondary">
                  Add a project before testing a work record source.
                </p>
              )}
              {preview !== null && (
                <section aria-label="Source preview" className="flex flex-col gap-2">
                  {preview.candidates.length === 0 ? (
                    <p>No candidates found.</p>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {preview.candidates.map((row) => (
                        <li
                          key={`${row.id}:${row.path}`}
                          className="rounded border border-edge p-3 text-sm"
                        >
                          <p>
                            {row.title} ({row.id})
                          </p>
                          {row.worktree && (
                            <p className="break-all">
                              {row.worktree.branch} {row.worktree.directory}
                            </p>
                          )}
                          <p className="break-all font-mono text-xs text-ink-secondary">
                            {row.displayPath}
                          </p>
                          <p className="text-xs text-ink-secondary">
                            {row.status ?? 'File'} - {new Date(row.modifiedAt).toLocaleString()}
                          </p>
                          {row.next_action !== undefined && <p>{row.next_action}</p>}
                          <p className="mt-1 text-xs text-ink-muted">
                            Resume instruction (Application settings):
                          </p>
                          <p
                            className="whitespace-pre-wrap rounded bg-field p-2 font-mono text-xs"
                            data-testid={`resume-preview-instruction-${row.id}`}
                          >
                            {formatResumePrompt(resumeInstruction, row.displayPath)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                  {preview.rejections.length > 0 && (
                    <ul aria-label="Rejected files">
                      {preview.rejections.map((row) => (
                        <li key={row.path} className="text-sm text-danger">
                          {row.path}: {row.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
