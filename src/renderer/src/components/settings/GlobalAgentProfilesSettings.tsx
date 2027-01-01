import {
  AGENT_COMMAND_HELP,
  parseAgentArguments,
  parseAgentCommand,
  serializeAgentArguments,
  serializeAgentCommand,
} from '@shared/agent-command'
import type {
  AgentProfile,
  AgentProfilePut,
  AgentProfileRemoval,
  AgentProfilesLibrary,
  AgentProfileTemplate,
  AiSelection,
  AppApi,
} from '@shared/ipc-contract'
import {
  AGENT_PROMPT_PLACEHOLDER,
  agentHeadlessArgsError,
  agentInteractiveArgsError,
  agentProfileFieldError,
  applyAiSelectionChange,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { AiProfileSelect } from './AiProfileSelect'
import { SettingsIcon } from './SettingsIcon'
import {
  FieldRow,
  GroupBox,
  GroupFooter,
  monoClass,
  PageIntro,
  primaryClass,
  quietClass,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  SettingsSwitch,
  StackedRow,
  secondaryClass,
  textClass,
} from './settings-ui'

type ProfileForm = Omit<AgentProfilePut, 'interactiveArgs' | 'headlessArgs'> & {
  interactiveArguments?: string
  headlessArguments?: string
}

type OptionalField = 'interactiveArguments' | 'headlessArguments'

/** Form fields that Save checks, in form order, with the DOM id of their input. */
const FIELD_ID = {
  name: 'agent-name',
  command: 'agent-command',
  interactiveArguments: 'agent-interactive',
  headlessArguments: 'agent-headless-args',
} as const
type CheckedField = keyof typeof FIELD_ID
type FieldErrors = Partial<Record<CheckedField, string>>

const EMPTY_FORM: ProfileForm = { id: null, name: '', command: '' }

/** Form content as one comparable value; differs from the opened one while unsaved. */
function formShape(form: ProfileForm): string {
  return JSON.stringify([
    form.name,
    form.command,
    form.interactiveArguments ?? null,
    form.headlessArguments ?? null,
  ])
}

/** Message of a check that either throws or returns its error. */
function messageOf(check: () => string | null): string | null {
  try {
    return check()
  } catch (cause) {
    return (cause as Error).message
  }
}

/** Every wrong field with its own message, by the rules main applies on save. */
function checkForm(form: ProfileForm): FieldErrors {
  const { name, command, interactiveArguments, headlessArguments } = form
  const found: Record<CheckedField, string | null> = {
    name: agentProfileFieldError({ name, executable: 'x', args: [AGENT_PROMPT_PLACEHOLDER] }),
    command: messageOf(() => agentProfileFieldError({ name: 'x', ...parseAgentCommand(command) })),
    interactiveArguments:
      interactiveArguments === undefined
        ? null
        : messageOf(() => agentInteractiveArgsError(parseAgentArguments(interactiveArguments))),
    headlessArguments:
      headlessArguments === undefined
        ? null
        : messageOf(() => agentHeadlessArgsError(parseAgentArguments(headlessArguments))),
  }
  return Object.fromEntries(Object.entries(found).filter(([, message]) => message !== null))
}

function FieldError({
  field,
  errors,
}: {
  field: CheckedField
  errors: FieldErrors
}): React.JSX.Element | null {
  const message = errors[field]
  if (message === undefined) return null
  return (
    <p id={`${FIELD_ID[field]}-error`} role="alert" className="text-xs text-error">
      {message}
    </p>
  )
}

/** Outcome of one `Test headless` run, shown below the headless field. */
type HeadlessTest =
  | { state: 'running' }
  | { state: 'passed'; text: string }
  | { state: 'failed'; message: string; stderrTail: string | null }

/** Form text of a template; headless argv only when NeKode verified it. */
function templateForm(preset: AgentProfileTemplate): ProfileForm {
  return {
    id: null,
    name: preset.name,
    command: preset.command,
    ...(preset.interactiveArgs === undefined
      ? {}
      : { interactiveArguments: serializeAgentArguments(preset.interactiveArgs) }),
    ...(preset.headlessArgs === undefined
      ? {}
      : { headlessArguments: serializeAgentArguments(preset.headlessArgs) }),
  }
}

/**
 * Non-blocking advice for a command that starts `ssh` or `wsl` as a host
 * program (spec project-environment-clarity Behaviour 14). Base name only,
 * case-insensitive, without a `.exe` extension; an unparsable command shows
 * its own error elsewhere and no warning here.
 */
function hostProgramWarning(command: string): string | null {
  let executable: string
  try {
    executable = parseAgentCommand(command).executable
  } catch {
    return null
  }
  const separator = Math.max(executable.lastIndexOf('\\'), executable.lastIndexOf('/'))
  const name = executable
    .slice(separator + 1)
    .toLowerCase()
    .replace(/\.exe$/u, '')
  if (name === 'wsl') {
    return "This starts WSL as a host program, so NeKode does not choose the distribution or map the project directory. To run agents inside WSL, set the project's shell to WSL or add a WSL project."
  }
  if (name === 'ssh') {
    return 'This starts ssh as a host program, so NeKode does not change into the project directory on the remote host. To work on a remote host, add the project as an SSH project.'
  }
  return null
}

export function GlobalAgentProfilesSettings({ app }: { app: AppApi }): React.JSX.Element {
  const [library, setLibrary] = useState<AgentProfilesLibrary | null>(null)
  const [templates, setTemplates] = useState<AgentProfileTemplate[]>([])
  const [form, setForm] = useState<ProfileForm | null>(null)
  const [templateId, setTemplateId] = useState('custom')
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [headlessRefusal, setHeadlessRefusal] = useState<string | null>(null)
  const [checkingHeadless, setCheckingHeadless] = useState(false)
  const [openedShape, setOpenedShape] = useState('')
  const [discarding, setDiscarding] = useState(false)
  // Arguments from before their switch went off; back when it goes on again.
  const [switchedOff, setSwitchedOff] = useState<Partial<Record<OptionalField, string>>>({})
  /** Result shown beside one profile of the list, until the next action. */
  const [note, setNote] = useState<{ profileId: string; error: string | null } | null>(null)
  const formRef = useRef(form)
  formRef.current = form
  const savedEdit = useRef<HTMLButtonElement>(null)
  // The latest action on the page; a removal check that is no longer the latest is dropped.
  const action = useRef(0)
  const [profileToDelete, setProfileToDelete] = useState<AgentProfile | null>(null)
  const [headlessTest, setHeadlessTest] = useState<HeadlessTest | null>(null)
  const [aiSelection, setAiSelection] = useState<AiSelection | null>(null)
  const [selectionError, setSelectionError] = useState<string | null>(null)
  // The running `Test headless` request; a result of any other request is dropped.
  const testRequest = useRef<string | null>(null)
  const guard = useMutationGuard()

  useEffect(() => {
    let alive = true
    app.ai
      .selectionGet()
      .then((next) => {
        if (alive) setAiSelection(next)
      })
      .catch((cause: unknown) => {
        if (alive)
          setSelectionError(
            parseAppErrorPayload(cause)?.message ?? 'Failed to load the Default AI profile.',
          )
      })
    return () => {
      alive = false
    }
  }, [app])

  // Leaving the page stops a test still running; its process tree is killed in main.
  useEffect(
    () => () => {
      const running = testRequest.current
      testRequest.current = null
      if (running !== null) void app.ai.cancel(running).catch(() => undefined)
    },
    [app],
  )

  useEffect(() => {
    let alive = true
    Promise.all([app.agentProfiles.libraryGet(), app.agentProfiles.templatesGet()])
      .then(([next, presets]) => {
        if (!alive) return
        setLibrary(next)
        setTemplates(presets)
      })
      .catch((cause: unknown) => {
        if (alive)
          setError(parseAppErrorPayload(cause)?.message ?? 'Failed to load the AI profiles.')
      })
    return () => {
      alive = false
    }
  }, [app])

  // Save removes the form with the focused button, so focus goes to the saved profile.
  useEffect(() => {
    if (!guard.busy && note !== null && note.error === null) savedEdit.current?.focus()
  }, [note, guard.busy])

  /** Starts a page action: earlier results disappear and a pending check no longer applies. */
  function begin(): number {
    action.current += 1
    setCheckingHeadless(false)
    setError(null)
    setNote(null)
    return action.current
  }

  function openForm(next: ProfileForm): void {
    begin()
    setTemplateId('custom')
    setForm(next)
    setOpenedShape(formShape(next))
    setSwitchedOff({})
    setFieldErrors({})
    setHeadlessRefusal(null)
    setHeadlessTest(null)
  }

  /** One edited field: its message no longer describes the content. */
  function changeField(field: CheckedField, value: string): void {
    setForm((current) => (current === null ? null : { ...current, [field]: value }))
    setFieldErrors(({ [field]: _cleared, ...rest }) => rest)
    setError(null)
  }

  function switchField(field: OptionalField, on: boolean): void {
    // The headless switch waits for a check in main; the form may change meanwhile.
    const current = formRef.current
    if (current === null) return
    if (!on) setSwitchedOff((previous) => ({ ...previous, [field]: current[field] }))
    setForm({ ...current, [field]: on ? (switchedOff[field] ?? '') : undefined })
    setFieldErrors(({ [field]: _cleared, ...rest }) => rest)
    setError(null)
  }

  /** Null when the profile may lose `removal` now, otherwise the refusal to show. */
  async function removalRefusal(
    profileId: string,
    removal: AgentProfileRemoval,
  ): Promise<string | null> {
    try {
      await app.agentProfiles.assertRemovable(profileId, removal)
      return null
    } catch (cause) {
      return parseAppErrorPayload(cause)?.message ?? 'Failed to check where the profile is used.'
    }
  }

  /** `settings-profiles.in-use`: a selected profile keeps its headless mode, without a question. */
  async function switchHeadless(on: boolean): Promise<void> {
    const started = begin()
    setHeadlessRefusal(null)
    if (!on && savedProfile?.headlessArgs !== undefined) {
      setCheckingHeadless(true)
      const refusal = await removalRefusal(savedProfile.id, 'headless')
      if (action.current !== started) return
      setCheckingHeadless(false)
      if (refusal !== null) {
        setHeadlessRefusal(refusal)
        return
      }
    }
    switchField('headlessArguments', on)
  }

  async function askDelete(profile: AgentProfile): Promise<void> {
    const started = begin()
    const refusal = await removalRefusal(profile.id, 'delete')
    if (action.current !== started) return
    if (refusal === null) setProfileToDelete(profile)
    else setNote({ profileId: profile.id, error: refusal })
  }

  function edit(profile: AgentProfile, copy: boolean): void {
    openForm({
      id: copy ? null : profile.id,
      name: profile.name,
      command: serializeAgentCommand(profile),
      ...(profile.interactiveArgs === undefined
        ? {}
        : { interactiveArguments: serializeAgentArguments(profile.interactiveArgs) }),
      ...(profile.headlessArgs === undefined
        ? {}
        : { headlessArguments: serializeAgentArguments(profile.headlessArgs) }),
    })
  }

  function closeForm(): void {
    cancelTest()
    begin()
    setDiscarding(false)
    setForm(null)
    setHeadlessTest(null)
  }

  /** Back looks like moving around, so it asks before dropping changes; Cancel does not. */
  function goBack(): void {
    if (form !== null && formShape(form) !== openedShape) setDiscarding(true)
    else closeForm()
  }

  /** Runs the saved definition, never the unsaved form text (spec ai-profiles rule 4). */
  async function testHeadless(profileId: string): Promise<void> {
    if (testRequest.current !== null) return
    const requestId = crypto.randomUUID()
    testRequest.current = requestId
    setHeadlessTest({ state: 'running' })
    try {
      const result = await app.agentProfiles.testHeadless(profileId, requestId)
      if (testRequest.current !== requestId) return
      setHeadlessTest({ state: 'passed', text: result.text })
    } catch (cause) {
      if (testRequest.current !== requestId) return
      const payload = parseAppErrorPayload(cause)
      setHeadlessTest({
        state: 'failed',
        message: payload?.message ?? 'The headless test failed.',
        stderrTail: payload?.data?.stderrTail ?? null,
      })
    } finally {
      if (testRequest.current === requestId) testRequest.current = null
    }
  }

  /** Stops the running test in main (which kills its process tree) and drops its result. */
  function cancelTest(): void {
    const running = testRequest.current
    if (running === null) return
    testRequest.current = null
    setHeadlessTest(null)
    app.ai.cancel(running).catch((cause: unknown) => {
      setError(parseAppErrorPayload(cause)?.message ?? 'Failed to cancel the headless test.')
    })
  }

  async function saveDefault(profileId: string | null): Promise<void> {
    if (aiSelection === null) return
    begin()
    await guard.run(async () => {
      setSelectionError(null)
      try {
        // Read the stored document now: a copy from page load would overwrite
        // a consumer selection saved elsewhere in the meantime.
        const current = await app.ai.selectionGet()
        setAiSelection(
          await app.ai.selectionSet(
            applyAiSelectionChange(current, { kind: 'default', profileId }),
          ),
        )
      } catch (cause) {
        setSelectionError(
          parseAppErrorPayload(cause)?.message ?? 'Failed to save the Default AI profile.',
        )
      }
    })
  }

  async function save(): Promise<void> {
    if (form === null || checkingHeadless || guard.inFlight()) return
    begin()
    const wrong = checkForm(form)
    setFieldErrors(wrong)
    const first = (Object.keys(FIELD_ID) as CheckedField[]).find((key) => wrong[key] !== undefined)
    if (first !== undefined) {
      document.getElementById(FIELD_ID[first])?.focus()
      return
    }
    const input: AgentProfilePut = {
      id: form.id,
      name: form.name,
      command: form.command,
      ...(form.interactiveArguments === undefined
        ? {}
        : { interactiveArgs: parseAgentArguments(form.interactiveArguments) }),
      ...(form.headlessArguments === undefined
        ? {}
        : { headlessArgs: parseAgentArguments(form.headlessArguments) }),
    }
    await guard.run(async () => {
      try {
        const next = await app.agentProfiles.put(input)
        const known = new Set(library?.profiles.map((profile) => profile.id))
        const savedId = input.id ?? next.profiles.find((profile) => !known.has(profile.id))?.id
        setLibrary(next)
        setForm(null)
        setHeadlessTest(null)
        if (savedId !== undefined) setNote({ profileId: savedId, error: null })
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to save the AI profile.')
      }
    })
  }

  async function remove(id: string): Promise<void> {
    begin()
    await guard.run(async () => {
      try {
        setLibrary(await app.agentProfiles.delete(id))
      } catch (cause) {
        setNote({
          profileId: id,
          error: parseAppErrorPayload(cause)?.message ?? 'Failed to delete the AI profile.',
        })
      }
    })
  }

  const overrideOn = form?.interactiveArguments !== undefined
  const headlessOn = form?.headlessArguments !== undefined
  const commandWarning = form === null ? null : hostProgramWarning(form.command)
  const savedProfile =
    form?.id == null ? undefined : library?.profiles.find((entry) => entry.id === form.id)
  const chosenTemplate =
    form?.id === null ? templates.find((entry) => entry.id === templateId) : undefined
  const testing = headlessTest?.state === 'running'
  const busy = guard.busy || testing
  const fieldProps = (field: CheckedField, helpId?: string) => ({
    id: FIELD_ID[field],
    'aria-invalid': fieldErrors[field] !== undefined,
    'aria-describedby':
      [fieldErrors[field] !== undefined && `${FIELD_ID[field]}-error`, helpId]
        .filter(Boolean)
        .join(' ') || undefined,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      changeField(field, event.target.value),
  })
  return (
    <div className="flex max-w-[660px] flex-col gap-7">
      <PageIntro
        title="AI profiles"
        description="Configure each AI application's command for chats, tasks and headless runs. Choose which profiles a project uses in Project Settings > AI profiles."
      />
      {error !== null && form === null ? (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
      {library === null ? (
        error === null ? (
          <p className="text-xs text-ink-muted">Loading AI profiles...</p>
        ) : null
      ) : form !== null ? (
        <SettingsGroup label={form.id === null ? 'New AI profile' : `Edit ${form.name}`}>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Back to AI profiles"
              className={quietClass}
              disabled={guard.busy}
              onClick={goBack}
            >
              <SettingsIcon icon={Icon.back} size={14} />
              {form.id === null ? 'New AI profile' : `Edit ${form.name}`}
            </button>
          </div>
          <GroupBox>
            {form.id === null ? (
              <FieldRow label="Template" htmlFor="agent-template">
                <SettingsSelect
                  id="agent-template"
                  value={templateId}
                  disabled={guard.busy}
                  onChange={(value) => {
                    setTemplateId(value)
                    const preset = templates.find((entry) => entry.id === value)
                    setForm(preset ? templateForm(preset) : EMPTY_FORM)
                    setSwitchedOff({})
                    setFieldErrors({})
                    setError(null)
                  }}
                >
                  <option value="custom">Custom</option>
                  {templates.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                </SettingsSelect>
              </FieldRow>
            ) : null}
            <FieldRow label="Name" htmlFor="agent-name" divided={form.id === null}>
              <div className="flex flex-col gap-1">
                <input
                  {...fieldProps('name')}
                  className={cn(textClass, fieldErrors.name !== undefined && 'border-error!')}
                  value={form.name}
                  disabled={guard.busy}
                />
                <FieldError field="name" errors={fieldErrors} />
              </div>
            </FieldRow>
            <StackedRow label="Command" htmlFor="agent-command" divided>
              <input
                {...fieldProps('command', 'agent-command-help')}
                className={cn(monoClass, fieldErrors.command !== undefined && 'border-error!')}
                value={form.command}
                disabled={guard.busy}
              />
              <FieldError field="command" errors={fieldErrors} />
              <ul className="list-disc pl-4 text-xs text-ink-muted">
                <li>Task mode: Kanban Start and Resume run this command.</li>
                <li>Use single or double quotes to group arguments.</li>
                <li>Include {'{prompt}'} as one whole argument exactly once.</li>
                <li>Shell operators and multiple lines are not supported.</li>
              </ul>
              <span id="agent-command-help" className="sr-only">
                {AGENT_COMMAND_HELP}
              </span>
              {commandWarning !== null ? (
                <p
                  className="text-xs text-warning"
                  data-testid={TEST_ID.settingsAgentCommandWarning}
                >
                  {commandWarning}
                </p>
              ) : null}
            </StackedRow>
            <SettingsSwitch
              id="agent-override"
              label="Override arguments for New session"
              description="New session only. Kanban keeps using Command."
              checked={overrideOn}
              disabled={guard.busy}
              divided
              onChange={(next) => switchField('interactiveArguments', next)}
            />
            {form.interactiveArguments !== undefined ? (
              <StackedRow label="New session arguments" htmlFor="agent-interactive" divided>
                <input
                  {...fieldProps('interactiveArguments', 'agent-interactive-help')}
                  className={cn(
                    monoClass,
                    fieldErrors.interactiveArguments !== undefined && 'border-error!',
                  )}
                  value={form.interactiveArguments}
                  disabled={guard.busy}
                />
                <FieldError field="interactiveArguments" errors={fieldErrors} />
                <p id="agent-interactive-help">
                  For New session only. Replaces all arguments using the same quoting rules as
                  Command, without {'{prompt}'}. Leave empty to pass no arguments. Uses the
                  executable from Command; include any required CLI script path here. Kanban keeps
                  using Command.
                </p>
              </StackedRow>
            ) : null}
            <SettingsSwitch
              id="agent-headless"
              label="Headless mode"
              description="One prompt in, plain text out, without a terminal. For app features, projects and plugins that select this profile."
              checked={headlessOn}
              disabled={busy || checkingHeadless}
              divided
              onChange={(next) => void switchHeadless(next)}
            />
            {headlessRefusal !== null ? (
              <p role="alert" className="px-4 pb-3 text-xs text-error">
                {headlessRefusal}
              </p>
            ) : null}
            {chosenTemplate !== undefined && chosenTemplate.headlessArgs === undefined ? (
              <p
                className="px-4 pb-3 text-xs text-ink-muted"
                data-testid={TEST_ID.settingsAgentHeadlessManual}
              >
                NeKode has no verified headless arguments for {chosenTemplate.name}. Enter them
                manually from the CLI's documentation.
              </p>
            ) : null}
            {form.headlessArguments !== undefined ? (
              <StackedRow label="Headless arguments" htmlFor="agent-headless-args" divided>
                <input
                  {...fieldProps('headlessArguments', 'agent-headless-help')}
                  className={cn(
                    monoClass,
                    fieldErrors.headlessArguments !== undefined && 'border-error!',
                  )}
                  value={form.headlessArguments}
                  disabled={busy}
                />
                <FieldError field="headlessArguments" errors={fieldErrors} />
                <p id="agent-headless-help" className="text-xs text-ink-muted">
                  All arguments of a headless run, using the same quoting rules as Command. Include{' '}
                  {'{prompt}'} as one whole argument exactly once. Uses the executable from Command.
                  The run receives no input and must print only the answer on standard output.
                  Prefer the CLI's read-only or no-tools flags.
                </p>
              </StackedRow>
            ) : null}
            {savedProfile?.headlessArgs !== undefined ? (
              <div className="flex flex-col gap-2 border-t border-edge px-4 py-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    className={secondaryClass}
                    disabled={busy}
                    onClick={() => void testHeadless(savedProfile.id)}
                  >
                    {testing ? 'Testing...' : 'Test headless'}
                  </button>
                  {testing ? (
                    <button
                      type="button"
                      className={quietClass}
                      data-testid={TEST_ID.settingsAgentHeadlessCancel}
                      onClick={cancelTest}
                    >
                      Cancel test
                    </button>
                  ) : null}
                  <span className="text-xs text-ink-muted">
                    Runs the saved headless arguments once on this computer with a short fixed
                    prompt.
                  </span>
                </div>
                {headlessTest?.state === 'passed' ? (
                  <div data-testid={TEST_ID.settingsAgentHeadlessResult}>
                    <p className="text-xs text-ink-secondary">Output:</p>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[6px] bg-surface p-2 font-mono text-xs text-ink">
                      {headlessTest.text === '' ? '(empty output)' : headlessTest.text}
                    </pre>
                  </div>
                ) : headlessTest?.state === 'failed' ? (
                  <div role="alert" data-testid={TEST_ID.settingsAgentHeadlessResult}>
                    <p className="text-xs text-error">{headlessTest.message}</p>
                    {headlessTest.stderrTail !== null ? (
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-[6px] bg-surface p-2 font-mono text-xs text-ink-secondary">
                        {headlessTest.stderrTail}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            <p className="border-t border-edge px-4 py-3 text-xs text-ink-muted">
              Use your CLI's parameters or configuration for a provider or model. Keep API keys in
              your CLI's login or configuration. On Windows, use a native executable or node.exe
              with the CLI script, rather than a .cmd or .ps1 launcher.
            </p>
            <GroupFooter status={<SaveStatus saved={false} error={error} />}>
              <button
                type="button"
                disabled={guard.busy}
                className={secondaryClass}
                onClick={closeForm}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || checkingHeadless}
                className={primaryClass}
                onClick={() => void save()}
              >
                Save AI profile
              </button>
            </GroupFooter>
          </GroupBox>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup label="Default AI profile">
            <GroupBox>
              <FieldRow
                label="Default AI profile"
                htmlFor="ai-default-profile"
                description="Used by app features and plugins that have no AI profile of their own. Only profiles with headless mode can be selected."
              >
                <AiProfileSelect
                  id="ai-default-profile"
                  value={aiSelection?.defaultProfileId ?? null}
                  profiles={library.profiles}
                  emptyLabel="None"
                  disabled={aiSelection === null || guard.busy}
                  testId={TEST_ID.settingsAiAppDefault}
                  onChange={(next) => void saveDefault(next)}
                />
              </FieldRow>
            </GroupBox>
            {selectionError !== null ? (
              <p role="alert" className="text-xs text-error">
                {selectionError}
              </p>
            ) : null}
          </SettingsGroup>
          <SettingsGroup label="AI profiles">
            <SectionLabel
              title={
                library.profiles.length === 1
                  ? '1 AI profile'
                  : `${library.profiles.length} AI profiles`
              }
              action={
                <button
                  type="button"
                  className={secondaryClass}
                  onClick={() => openForm(EMPTY_FORM)}
                >
                  <SettingsIcon icon={Icon.plus} size={14} />
                  Add AI profile
                </button>
              }
            />
            {library.profiles.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                No AI profiles. Add one from a template or a custom command.
              </p>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {library.profiles.map((profile) => (
                  <li
                    key={profile.id}
                    className="overflow-hidden rounded-[10px] border border-edge bg-group text-xs"
                  >
                    <div className="flex items-center gap-2 px-4 py-2">
                      <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                        {profile.name}
                      </p>
                      {note?.profileId === profile.id && note.error === null ? (
                        <SaveStatus saved />
                      ) : null}
                      <button
                        ref={note?.profileId === profile.id ? savedEdit : undefined}
                        type="button"
                        aria-label={`Edit ${profile.name}`}
                        disabled={guard.busy}
                        className={quietClass}
                        onClick={() => edit(profile, false)}
                      >
                        <SettingsIcon icon={Icon.edit} size={13} />
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Clone ${profile.name}`}
                        disabled={guard.busy}
                        className={quietClass}
                        onClick={() => edit(profile, true)}
                      >
                        <SettingsIcon icon={Icon.copy} size={13} />
                        Clone
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${profile.name}`}
                        disabled={guard.busy}
                        className={cn(quietClass, 'text-error')}
                        onClick={() => void askDelete(profile)}
                      >
                        <SettingsIcon icon={Icon.trash} size={13} />
                        Delete
                      </button>
                    </div>
                    {note?.profileId === profile.id && note.error !== null ? (
                      <p role="alert" className="px-4 pb-3 text-error">
                        {note.error}
                      </p>
                    ) : null}
                    <div className="border-t border-edge px-4 py-3">
                      <code className="block break-all font-mono text-ink-secondary">
                        {serializeAgentCommand(profile)}
                      </code>
                      {profile.interactiveArgs !== undefined ? (
                        <p className="mt-1 break-all text-ink-secondary">
                          New session arguments:{' '}
                          {serializeAgentArguments(profile.interactiveArgs) || '(none)'}
                        </p>
                      ) : null}
                      {profile.headlessArgs !== undefined ? (
                        <p className="mt-1 break-all text-ink-secondary">
                          Headless arguments: {serializeAgentArguments(profile.headlessArgs)}
                        </p>
                      ) : null}
                      {profile.originProjectName ? (
                        <p className="mt-1 text-ink-muted">From {profile.originProjectName}</p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </SettingsGroup>
        </>
      )}
      {discarding ? (
        <ConfirmDialog
          title="Discard changes?"
          body="The changes to this AI profile are not saved."
          confirmLabel="Discard"
          destructive
          onConfirm={closeForm}
          onCancel={() => setDiscarding(false)}
        />
      ) : null}
      {profileToDelete ? (
        <ConfirmDialog
          title="Delete AI profile"
          body={`Delete AI profile "${profileToDelete.name}"? This affects future launches in projects that use it.`}
          confirmLabel="Delete"
          destructive
          confirmDisabled={guard.busy}
          onConfirm={async () => {
            const id = profileToDelete.id
            try {
              await remove(id)
            } finally {
              setProfileToDelete(null)
            }
          }}
          onCancel={() => setProfileToDelete(null)}
        />
      ) : null}
    </div>
  )
}
