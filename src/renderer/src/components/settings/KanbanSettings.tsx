import type { PluginInfo } from '@shared/contracts/plugins-contract'
import type {
  AgentSkillPreview,
  AppApi,
  KanbanAdapterInfo,
  KanbanConfigField,
  KanbanProjectConfig,
  KanbanSkillPreview,
} from '@shared/ipc-contract'
import {
  AGENT_SKILL_FILE_PATH,
  LOCAL_FILE_ADAPTER_ID,
  LOCAL_TASK_FILE_PATH,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { cn } from '../../lib/cn'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { AgentSkillTeachDialog, type AgentSkillTeachTestIds } from './AgentSkillTeachDialog'
import {
  createProjectSetupDrafts,
  type ProjectSetupDrafts,
  sameValues,
  takeDraft,
  UNSAVED_CHANGES,
} from './project-setup-drafts'
import {
  FieldRow,
  GroupBox,
  GroupFooter,
  InfoStrip,
  MaskedKeyControl,
  monoClass,
  PageIntro,
  primaryClass,
  RequiredMark,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  secondaryClass,
} from './settings-ui'

// Kanban tab of the Project Settings modal (spec kanban-adapter-interface
// Behaviour 7–8, 12–13). The adapter select lists the current Kanban
// plugins; a disabled one keeps its entry with ` (disabled)` and a hint to
// enable it (NEKODE-210 Behaviour 3). Selecting one renders its `kanban`
// `configSchema` as a form. Secret fields
// are write-only: `kanban:getConfig` returns null for them plus `secretKeys`,
// so the form shows "stored" and never renders a stored value. Save forwards
// { adapterId, values } through the Stage 1 channel only; an empty secret is
// omitted (keep the stored secret) while an empty non-secret is sent as ''
// (main clears it). Test connection invokes the adapter with the currently
// entered values, unsaved, and renders its result inline — never a toast.
// The built-in `Local file` source (project-home spec Behaviour 7, 10) is the
// first adapter entry: it has no fields, shows its relative path and Test
// (which parses the file), and while no source is bound the section offers
// `Use a local task list`. Saving `Local file` runs the same create-and-bind
// action; a process adapter's Save stores its config. While a source is bound,
// `Teach agents` opens a confirm dialog that previews the one skill file main
// writes (project-home spec Behaviour 11, 13): path, new or replace, origin,
// the exact text, and a line diff when replacing, plus the project's selected
// agent profiles. Main builds the text; Confirm sends only the preview token,
// so a stale preview gets `conflict` and a new preview instead of a write.

interface KanbanSettingsProps {
  app: AppApi
  projectId: string | null
  /** After a successful save; `sourceChanged` is false when it bound the same source. */
  onInvalidate?: (projectId: string | null, sourceChanged: boolean) => void
  /** Unsaved values that outlive this page (`project-work-items.draft`). */
  drafts?: ProjectSetupDrafts
  /** The project is opened over SSH: no local file and no agent skill file. */
  remote?: boolean
  /** Live plugin list; names a plugin that stopped working. */
  plugins?: PluginInfo[]
}

type TestState = 'idle' | 'running' | 'success' | 'error'

/** Open `Teach agents` dialog: the preview, the selected profile names, and a reload notice. */
interface TeachDialogState {
  /** Null after a failed reload: nothing is shown as writable and Confirm is off. */
  preview: KanbanSkillPreview | null
  profiles: { id: string; name: string }[]
  notice: string | null
}

const TEACH_STALE_NOTICE = 'The skill file or its source changed. Review the new preview.'

function teachOriginLabel(preview: AgentSkillPreview): string {
  switch (preview.origin) {
    case 'local-file':
      return 'Local file instructions'
    case 'adapter':
      return `Instructions from the ${preview.sourceName} adapter`
    case 'default':
      return `NeKode default instructions for ${preview.sourceName}`
    case 'local-progress':
      return 'Local work record instructions'
    case 'agent-harness':
      return 'Agent Harness instructions'
    case 'file-source':
      return `Instructions for the ${preview.sourceName} file source`
    case 'command-source':
      return `Instructions for the ${preview.sourceName} command source`
  }
}

/** Effective stored values as returned by getConfig (non-secret) or null. */
type StoredValues = Record<string, string | null>

/**
 * Initial form values for a schema: stored non-secret values win, then the
 * manifest default, then an empty/select-first fallback. Secret fields always
 * start empty — a stored secret is never echoed into the DOM.
 */
function initialValues(stored: StoredValues, schema: KanbanConfigField[]): Record<string, string> {
  const next: Record<string, string> = {}
  for (const field of schema) {
    if (field.type === 'secret') {
      next[field.key] = ''
      continue
    }
    const value = stored[field.key] ?? null
    if (field.type === 'boolean') {
      if (value !== null) {
        next[field.key] = value === 'true' ? 'true' : 'false'
      } else {
        next[field.key] = field.default === true ? 'true' : 'false'
      }
      continue
    }
    if (field.type === 'select') {
      const options = field.options ?? []
      const fallback = typeof field.default === 'string' ? field.default : ''
      const candidate = value ?? fallback
      next[field.key] =
        candidate.length > 0 && options.includes(candidate) ? candidate : (options[0] ?? '')
      continue
    }
    next[field.key] = value ?? (typeof field.default === 'string' ? field.default : '')
  }
  return next
}

/**
 * Values payload for kanban:setConfig / kanban:test. An empty secret is
 * omitted (main keeps the stored secret); every non-secret is sent verbatim,
 * so an empty one clears the stored value (spec Behaviour 7, AC5).
 */
function valuesPayload(
  schema: KanbanConfigField[],
  values: Record<string, string>,
): Record<string, string> {
  const payload: Record<string, string> = {}
  for (const field of schema) {
    const value = values[field.key] ?? ''
    if (field.type === 'secret') {
      if (value !== '') payload[field.key] = value
      continue
    }
    payload[field.key] = value
  }
  return payload
}

/**
 * Local view after main has accepted a save. An empty non-secret is removed,
 * matching setConfig, so a missing value compares as the manifest default
 * rather than as "". A secret in the payload counts as stored and leaves the
 * form. A failed reload keeps this view; a successful one replaces it.
 */
function savedView(
  schema: KanbanConfigField[],
  stored: StoredValues,
  secretKeys: ReadonlySet<string>,
  payload: Record<string, string>,
): { stored: StoredValues; values: Record<string, string>; secretKeys: ReadonlySet<string> } {
  const nextStored: StoredValues = { ...stored }
  const nextSecrets = new Set(secretKeys)
  for (const field of schema) {
    if (field.type === 'secret') {
      if (field.key in payload) nextSecrets.add(field.key)
      continue
    }
    if (payload[field.key] === '') delete nextStored[field.key]
    else if (payload[field.key] !== undefined) nextStored[field.key] = payload[field.key]
  }
  return { stored: nextStored, values: initialValues(nextStored, schema), secretKeys: nextSecrets }
}

/**
 * Whether saving `payload` for the bound adapter gives it other values than
 * the stored ones. Main never returns a stored secret, so a typed one cannot
 * be compared and counts as a change.
 */
function valuesChanged(
  schema: KanbanConfigField[],
  payload: Record<string, string>,
  stored: StoredValues,
): boolean {
  return schema.some((field) =>
    field.type === 'secret'
      ? field.key in payload
      : payload[field.key] !== (stored[field.key] ?? ''),
  )
}

/** Every empty required field with its message, mirroring main's save validation (Spec Errors). */
function requiredErrors(
  schema: KanbanConfigField[],
  values: Record<string, string>,
  secretKeys: ReadonlySet<string>,
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const field of schema) {
    if (!field.required) continue
    if ((values[field.key] ?? '').trim() !== '') continue
    if (field.type === 'secret' && secretKeys.has(field.key)) continue
    errors[field.key] = `Field "${field.label}" is required.`
  }
  return errors
}

const KANBAN_TEACH_TEST_IDS: AgentSkillTeachTestIds = {
  file: TEST_ID.settingsKanbanTeachFile,
  replace: TEST_ID.settingsKanbanTeachReplace,
  new: TEST_ID.settingsKanbanTeachNew,
  origin: TEST_ID.settingsKanbanTeachOrigin,
  text: TEST_ID.settingsKanbanTeachText,
  diff: TEST_ID.settingsKanbanTeachDiff,
  noChanges: TEST_ID.settingsKanbanTeachNoChanges,
  currentHidden: TEST_ID.settingsKanbanTeachCurrentHidden,
  notice: TEST_ID.settingsKanbanTeachNotice,
  boundary: TEST_ID.settingsKanbanTeachBoundary,
  profiles: TEST_ID.settingsKanbanTeachProfiles,
  noProfiles: TEST_ID.settingsKanbanTeachNoProfiles,
  error: TEST_ID.settingsKanbanTeachError,
}

export function KanbanSettings({
  app,
  projectId,
  onInvalidate,
  drafts,
  remote = false,
  plugins = [],
}: KanbanSettingsProps): React.JSX.Element {
  const [adapters, setAdapters] = useState<KanbanAdapterInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [adapterId, setAdapterId] = useState<string | null>(null)
  // The binding id last confirmed by getConfig / a successful save. Test
  // connection runs against the STORED binding in main (`kanban:test` resolves
  // the persisted adapter), so it may only run when the displayed adapter is
  // this one — otherwise it would test the previously bound adapter with the
  // new values or reject with "No Kanban adapter is configured" (Behaviour 8).
  const [persistedAdapterId, setPersistedAdapterId] = useState<string | null>(null)
  const [storedValues, setStoredValues] = useState<StoredValues>({})
  const [secretKeys, setSecretKeys] = useState<ReadonlySet<string>>(new Set())
  const [sessionOnlySecrets, setSessionOnlySecrets] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [discarding, setDiscarding] = useState(false)
  /** `Use a local task list` removed itself, so focus moves to Source. */
  const [focusSource, setFocusSource] = useState(false)
  const sourceRef = useRef<HTMLSelectElement>(null)
  const [ownDrafts] = useState(createProjectSetupDrafts)
  const draftStore = (drafts ?? ownDrafts).workItems
  // Each Test run takes a token; an answer whose token is no longer current
  // (an edit, a save or another project meanwhile) is ignored.
  const testRequest = useRef(0)
  const [savedState, setSavedState] = useState<'idle' | 'saved'>('idle')
  const [testState, setTestState] = useState<TestState>('idle')
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [teachDialog, setTeachDialog] = useState<TeachDialogState | null>(null)
  const [teachWriting, setTeachWriting] = useState(false)
  const [teachError, setTeachError] = useState<string | null>(null)
  const [teachDone, setTeachDone] = useState(false)
  // A stored secret stays masked until Change. There is no clear: an empty
  // secret is omitted on save and main keeps the stored value.
  const [editingSecrets, setEditingSecrets] = useState<ReadonlySet<string>>(new Set())
  const teachOpen = useRef(false)
  teachOpen.current = teachDialog !== null
  // The opener is disabled while the status loads, so the dialog cannot rely
  // on the element focused at its mount; focus returns here on close.
  const teachButtonRef = useRef<HTMLButtonElement>(null)
  const teachWasOpen = useRef(false)
  const guard = useMutationGuard()

  useEffect(() => {
    if (teachDialog !== null) {
      teachWasOpen.current = true
      return
    }
    if (!teachWasOpen.current) return
    teachWasOpen.current = false
    // Runs after the dialog's unmount cleanup, so this focus wins.
    teachButtonRef.current?.focus()
  }, [teachDialog])

  const resetTest = useCallback((): void => {
    testRequest.current += 1
    setTestState('idle')
    setTestMessage(null)
  }, [])

  // One scan + config load on tab entry. The component mounts fresh each time
  // the tab is selected, so a plain mount effect is the entry hook (AC1: a
  // newly dropped adapter appears without restart).
  const fetchState = useCallback(async () => {
    const list = await app.kanban.adaptersList()
    const config = projectId === null ? null : await app.kanban.getConfig(projectId)
    return { list, config }
  }, [app, projectId])

  const applyState = useCallback(
    (state: { list: KanbanAdapterInfo[]; config: KanbanProjectConfig | null }): void => {
      const draft = projectId === null ? undefined : draftStore.get(projectId)
      const shownId = draft === undefined ? (state.config?.adapterId ?? null) : draft.adapterId
      const schema = state.list.find((adapter) => adapter.id === shownId)?.configSchema ?? []
      setAdapters(state.list)
      setAdapterId(shownId)
      setPersistedAdapterId(state.config?.adapterId ?? null)
      setStoredValues(state.config?.values ?? {})
      const keys = new Set(state.config?.secretKeys ?? [])
      setSecretKeys(keys)
      setSessionOnlySecrets(state.config?.sessionOnlySecrets === true)
      setValues({ ...initialValues(state.config?.values ?? {}, schema), ...draft?.values })
      setSavedState('idle')
      setFormError(null)
      setFieldErrors({})
      resetTest()
      setTeachDone(false)
      setEditingSecrets(draft?.editingSecrets ?? new Set())
    },
    [draftStore, projectId, resetTest],
  )

  useEffect(() => {
    let alive = true
    setLoading(true)
    setLoadError(null)
    fetchState()
      .then((state) => {
        if (alive) {
          applyState(state)
          setLoading(false)
        }
      })
      .catch((cause: unknown) => {
        if (alive) {
          setLoading(false)
          setLoadError(
            parseAppErrorPayload(cause)?.message ?? 'Failed to load the work item source settings.',
          )
        }
      })
    return () => {
      alive = false
    }
  }, [fetchState, applyState])

  const selectedAdapter =
    adapterId === null ? null : (adapters.find((adapter) => adapter.id === adapterId) ?? null)
  const schema = selectedAdapter?.configSchema ?? []
  // A stored binding whose adapter is gone from the directory is marked
  // "(missing)" and stays clearable/re-bindable (spec Edge cases).
  const missing = adapterId !== null && selectedAdapter === null
  // The saved source has no plugin, so there are no instructions for agents.
  const savedMissing =
    persistedAdapterId !== null && !adapters.some((adapter) => adapter.id === persistedAdapterId)
  const failedPlugin =
    selectedAdapter === null || selectedAdapter.enabled === false
      ? undefined
      : plugins.find(
          (plugin) =>
            plugin.id === adapterId &&
            plugin.enabled &&
            plugin.status !== 'running' &&
            plugin.status !== 'starting',
        )
  const changed = isChanged(adapterId, values)
  // Test connection is only valid once the displayed adapter equals the
  // persisted binding: `kanban:test` resolves the STORED binding in main, so a
  // freshly selected or changed adapter is not yet testable (Behaviour 8). The
  // binding is made testable by the Save button — never by an implicit persist.
  const bindingSaved = adapterId !== null && adapterId === persistedAdapterId
  const isLocalFile = adapterId === LOCAL_FILE_ADAPTER_ID
  // The built-in entry is always listed; the empty notice is about the
  // adapters directory only.
  const discoveredCount = adapters.filter((adapter) => adapter.id !== LOCAL_FILE_ADAPTER_ID).length

  /** The form differs from what main holds. An open but empty secret does not. */
  function isChanged(id: string | null, next: Record<string, string>): boolean {
    if (id !== persistedAdapterId) return true
    const saved = adapters.find((adapter) => adapter.id === id)
    return saved !== undefined && !sameValues(next, initialValues(storedValues, saved.configSchema))
  }

  /** Keeps the shown form for this project while it holds changes. */
  function keepDraft(
    id: string | null,
    next: Record<string, string>,
    editing: ReadonlySet<string>,
  ): void {
    if (projectId === null) return
    if (isChanged(id, next))
      draftStore.set(projectId, { adapterId: id, values: next, editingSecrets: editing })
    else draftStore.delete(projectId)
  }

  // An SSH project has no local task file here. A binding that already names
  // it stays visible as the current value.
  const listedAdapters = remote
    ? adapters.filter(
        (adapter) =>
          adapter.id !== LOCAL_FILE_ADAPTER_ID ||
          adapter.id === adapterId ||
          adapter.id === persistedAdapterId,
      )
    : adapters

  function selectAdapter(nextId: string): void {
    const next = nextId === '' ? null : nextId
    setAdapterId(next)
    setSavedState('idle')
    setFormError(null)
    setFieldErrors({})
    resetTest()
    setEditingSecrets(new Set())
    const nextSchema =
      next === null ? [] : (adapters.find((adapter) => adapter.id === next)?.configSchema ?? [])
    const nextValues = initialValues(storedValues, nextSchema)
    setValues(nextValues)
    keepDraft(next, nextValues, new Set())
  }

  function updateValue(key: string, value: string, editing = editingSecrets): void {
    const next = { ...values, [key]: value }
    setValues(next)
    keepDraft(adapterId, next, editing)
    setSavedState('idle')
    setFormError(null)
    setFieldErrors(({ [key]: _fixed, ...rest }) => rest)
    // The running or shown test checked the old values.
    resetTest()
  }

  async function save(): Promise<void> {
    if (projectId === null || guard.inFlight()) return
    // Before the guard: it turns the fields off, and those cannot take focus.
    const invalid = requiredErrors(schema, values, secretKeys)
    const firstInvalid = schema.find((field) => invalid[field.key] !== undefined)
    if (firstInvalid !== undefined) {
      setFormError(null)
      setSavedState('idle')
      resetTest()
      setFieldErrors(invalid)
      document.getElementById(testIdFor.kanbanField(firstInvalid.key))?.focus()
      return
    }
    await guard.run(async () => {
      setFormError(null)
      setFieldErrors({})
      setSavedState('idle')
      // The footer shows one message: an old test result must not hide the save.
      resetTest()
      if (adapterId === null) {
        const restoreDraft = takeDraft(draftStore, projectId)
        // Deselecting clears the binding; stored field values stay (Behaviour 7).
        try {
          await app.kanban.setConfig(projectId, { adapterId: null, values: {} })
          onInvalidate?.(projectId, persistedAdapterId !== null)
          setPersistedAdapterId(null)
          setSavedState('saved')
        } catch (cause) {
          restoreDraft()
          setFormError(
            parseAppErrorPayload(cause)?.message ?? 'Failed to save the work item source settings.',
          )
        }
        return
      }
      const restoreDraft = takeDraft(draftStore, projectId)
      const payload = valuesPayload(schema, values)
      try {
        if (adapterId === LOCAL_FILE_ADAPTER_ID) {
          // Saving Local file is the same action as Use a local task list:
          // main creates the file when absent, then binds it.
          await app.kanban.bindLocalFile(projectId)
        } else {
          await app.kanban.setConfig(projectId, { adapterId, values: payload })
        }
      } catch (cause) {
        // A failed save leaves the binding unsaved (Test stays gated).
        restoreDraft()
        setFormError(
          parseAppErrorPayload(cause)?.message ?? 'Failed to save the work item source settings.',
        )
        return
      }
      // setConfig resolved, so main holds this binding: mark it persisted/testable
      // now, independently of the reload below, which may fail without
      // un-persisting anything (Behaviour 7–8 gating).
      onInvalidate?.(
        projectId,
        adapterId !== persistedAdapterId || valuesChanged(schema, payload, storedValues),
      )
      setPersistedAdapterId(adapterId)
      // Main holds these now; the reload below may fail without undoing the save.
      const view = savedView(schema, storedValues, secretKeys, payload)
      setStoredValues(view.stored)
      setSecretKeys(view.secretKeys)
      setEditingSecrets(new Set())
      setValues(view.values)
      setSavedState('saved')
      try {
        // Refresh the stored-secret view: a typed secret now reads "stored" and
        // its plaintext is dropped from the form (never re-rendered).
        const state = await fetchState()
        applyState(state)
        setSavedState('saved')
      } catch (cause) {
        // The binding is persisted; only the refresh failed. Surface it inline
        // without reverting the saved/persisted state.
        setFormError(
          parseAppErrorPayload(cause)?.message ?? 'Failed to reload the work item source settings.',
        )
      }
    })
  }

  /**
   * `Use a local task list` (project-home spec Behaviour 7): offered only while
   * no source is bound. Main creates the file when absent and binds it.
   */
  async function startLocalTaskList(): Promise<void> {
    if (projectId === null || persistedAdapterId !== null) return
    await guard.run(async () => {
      setFormError(null)
      setFieldErrors({})
      setSavedState('idle')
      const restoreDraft = takeDraft(draftStore, projectId)
      try {
        await app.kanban.bindLocalFile(projectId)
      } catch (cause) {
        restoreDraft()
        setFocusSource(true)
        setFormError(
          parseAppErrorPayload(cause)?.message ?? 'Could not create the local task list.',
        )
        return
      }
      onInvalidate?.(projectId, true)
      setAdapterId(LOCAL_FILE_ADAPTER_ID)
      setPersistedAdapterId(LOCAL_FILE_ADAPTER_ID)
      setValues({})
      setFocusSource(true)
      try {
        applyState(await fetchState())
      } catch (cause) {
        setFormError(
          parseAppErrorPayload(cause)?.message ?? 'Failed to reload the work item source settings.',
        )
      }
    })
  }

  // The confirmation returns focus to its opener first, so this waits for it.
  useEffect(() => {
    if (!focusSource || guard.busy || discarding) return
    sourceRef.current?.focus()
    setFocusSource(false)
  }, [focusSource, guard.busy, discarding])

  /** A fresh preview for the open dialog; `notice` says why it was reloaded. */
  const reloadTeachPreview = useCallback(
    async (notice: string | null): Promise<void> => {
      if (projectId === null) return
      try {
        const preview = await app.kanban.skillPreview(projectId)
        setTeachError(null)
        setTeachDialog((current) => (current === null ? null : { ...current, preview, notice }))
      } catch (cause) {
        // The shown preview is stale and no new one exists: drop it so the
        // dialog shows only the error and Confirm cannot run.
        setTeachDialog((current) =>
          current === null ? null : { ...current, preview: null, notice },
        )
        setTeachError(
          parseAppErrorPayload(cause)?.message ?? 'Could not prepare the agent skill file.',
        )
      }
    },
    [app, projectId],
  )

  // Saving another source or clearing the binding while the dialog is open
  // reloads the preview, or closes the dialog when no source remains.
  const lastTeachBinding = useRef(persistedAdapterId)
  useEffect(() => {
    if (lastTeachBinding.current === persistedAdapterId) return
    lastTeachBinding.current = persistedAdapterId
    if (!teachOpen.current) return
    if (persistedAdapterId === null) {
      setTeachDialog(null)
      setTeachError(null)
      return
    }
    void reloadTeachPreview(TEACH_STALE_NOTICE)
  }, [persistedAdapterId, reloadTeachPreview])

  /**
   * `Teach agents` (project-home spec Behaviour 11, 13): loads the preview
   * and the project's selected profiles, then opens the confirm dialog.
   * Nothing is written until Confirm.
   */
  async function openTeachAgents(): Promise<void> {
    if (projectId === null || persistedAdapterId === null) return
    await guard.run(async () => {
      setFormError(null)
      setTeachDone(false)
      try {
        const [preview, document] = await Promise.all([
          app.kanban.skillPreview(projectId),
          app.agentProfiles.get(projectId),
        ])
        setTeachError(null)
        setTeachDialog({
          preview,
          profiles: document.profiles.map((profile) => ({ id: profile.id, name: profile.name })),
          notice: null,
        })
      } catch (cause) {
        setFormError(
          parseAppErrorPayload(cause)?.message ?? 'Could not prepare the agent skill file.',
        )
      }
    })
  }

  /**
   * Confirm: one write of the previewed text. A stale preview (`conflict`)
   * writes nothing and loads a new preview that needs its own confirm; any
   * other failure stays inline and keeps the dialog open (spec Errors).
   */
  async function confirmTeachAgents(): Promise<void> {
    if (projectId === null || teachDialog?.preview == null || teachWriting) return
    const { path, token } = teachDialog.preview
    setTeachWriting(true)
    setTeachError(null)
    try {
      await app.kanban.writeSkill(projectId, token)
      setTeachDialog(null)
      setTeachDone(true)
    } catch (cause) {
      const error = parseAppErrorPayload(cause)
      if (error?.code === 'conflict') {
        await reloadTeachPreview(TEACH_STALE_NOTICE)
      } else {
        setTeachError(error?.message ?? `Could not write ${path}.`)
      }
    } finally {
      setTeachWriting(false)
    }
  }

  async function runTest(): Promise<void> {
    // Guard the exact rule the button state expresses: never test against an
    // unsaved binding (the displayed adapter must equal the persisted one) and
    // never start a second run while one is already in flight.
    if (projectId === null || !bindingSaved || missing || testState === 'running') return
    if (guard.inFlight()) return
    testRequest.current += 1
    const token = testRequest.current
    setTestState('running')
    setTestMessage(null)
    try {
      await app.kanban.test(projectId, valuesPayload(schema, values))
      if (token !== testRequest.current) return
      setTestState('success')
    } catch (cause) {
      if (token !== testRequest.current) return
      setTestState('error')
      setTestMessage(
        parseAppErrorPayload(cause)?.message ??
          (isLocalFile
            ? 'The task file could not be read.'
            : 'The adapter connection test failed.'),
      )
    }
  }

  function beginSecretEdit(key: string): void {
    setEditingSecrets((current) => {
      const next = new Set(current)
      next.add(key)
      return next
    })
  }

  function cancelSecretEdit(key: string): void {
    const next = new Set(editingSecrets)
    next.delete(key)
    setEditingSecrets(next)
    updateValue(key, '', next)
  }

  function fieldLabel(field: KanbanConfigField): React.JSX.Element {
    return (
      <>
        <span>{field.label}</span>
        {field.required ? <RequiredMark /> : null}
      </>
    )
  }

  function renderField(field: KanbanConfigField, divided: boolean): React.JSX.Element {
    const value = values[field.key] ?? ''
    const testId = testIdFor.kanbanField(field.key)
    const fieldError = fieldErrors[field.key]
    const errorId = fieldError === undefined ? undefined : `${testId}-error`
    const errorText =
      fieldError === undefined ? null : (
        <p id={errorId} role="alert" className="text-xs text-error">
          {fieldError}
        </p>
      )
    if (field.type === 'boolean') {
      return (
        <label
          key={field.key}
          className="flex items-center gap-2 border-t border-edge px-4 py-3 text-[13px] font-medium text-ink"
        >
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={value === 'true'}
            data-testid={testId}
            onChange={(event) => updateValue(field.key, event.target.checked ? 'true' : 'false')}
          />
          <span>{field.label}</span>
          {field.required ? <RequiredMark /> : null}
        </label>
      )
    }
    if (field.type === 'secret') {
      const masked = secretKeys.has(field.key) && !editingSecrets.has(field.key)
      return (
        <FieldRow
          key={field.key}
          label={fieldLabel(field)}
          htmlFor={masked ? undefined : testId}
          description="Stored securely on this computer."
          divided={divided}
        >
          <div className="flex min-w-0 flex-col gap-1">
            <MaskedKeyControl
              masked={masked ? 'Stored' : null}
              tone="stored"
              value={value}
              inputId={testId}
              invalid={fieldError !== undefined}
              describedBy={errorId}
              onValueChange={(next) => updateValue(field.key, next)}
              onEdit={() => beginSecretEdit(field.key)}
              onCancel={
                editingSecrets.has(field.key) ? () => cancelSecretEdit(field.key) : undefined
              }
              previewTestId={testIdFor.kanbanSecretStored(field.key)}
              inputTestId={testId}
            />
            {errorText}
          </div>
        </FieldRow>
      )
    }
    return (
      <FieldRow key={field.key} label={fieldLabel(field)} htmlFor={testId} divided={divided}>
        <div className="flex min-w-0 flex-col gap-1">
          {field.type === 'select' ? (
            <SettingsSelect
              id={testId}
              value={value}
              testId={testId}
              invalid={fieldError !== undefined}
              onChange={(next) => updateValue(field.key, next)}
            >
              {(field.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </SettingsSelect>
          ) : (
            <input
              id={testId}
              type="text"
              className={cn(monoClass, fieldError !== undefined && 'border-error')}
              value={value}
              spellCheck={false}
              data-testid={testId}
              aria-invalid={fieldError !== undefined || undefined}
              aria-describedby={errorId}
              onChange={(event) => updateValue(field.key, event.target.value)}
            />
          )}
          {errorText}
        </div>
      </FieldRow>
    )
  }

  const testStatus =
    testState === 'running' ? (
      <span className="text-ink-secondary" data-testid={TEST_ID.settingsKanbanTestResult}>
        Testing…
      </span>
    ) : testState === 'success' ? (
      <span className="text-success" data-testid={TEST_ID.settingsKanbanTestResult}>
        {isLocalFile ? 'The task file is readable.' : 'Connection succeeded.'}
      </span>
    ) : testState === 'error' && testMessage !== null ? (
      <span role="alert" className="text-error" data-testid={TEST_ID.settingsKanbanTestResult}>
        {testMessage}
      </span>
    ) : savedState === 'saved' ? (
      <SaveStatus saved testId={TEST_ID.settingsKanbanSaved} />
    ) : changed ? (
      <span role="status">{UNSAVED_CHANGES}</span>
    ) : (
      <span role="status">Not tested yet</span>
    )

  return (
    <div data-testid={TEST_ID.settingsKanbanPanel} className="flex max-w-[660px] flex-col gap-7">
      <PageIntro title="Work items" description="Choose the source for this project's board." />
      {loading ? (
        <p
          className="text-[13px] text-ink-secondary"
          data-testid={TEST_ID.settingsKanbanLoading}
          role="status"
        >
          Loading adapters…
        </p>
      ) : (
        <>
          {loadError ? (
            <p role="alert" className="text-[13px] text-error">
              {loadError}
            </p>
          ) : null}
          {projectId === null ? (
            <p className="text-[13px] text-ink-secondary">
              Select a project to connect a work item source.
            </p>
          ) : loadError !== null ? null : (
            <>
              <SettingsGroup label="Work items">
                <SectionLabel title="Work items" />
                <GroupBox>
                  {/* An edit during a write would be lost or shown as saved. */}
                  <fieldset disabled={guard.busy} className="contents">
                    <FieldRow
                      label="Source"
                      htmlFor="settings-kanban-adapter"
                      description="Reads and writes board items."
                    >
                      <SettingsSelect
                        id="settings-kanban-adapter"
                        value={adapterId ?? ''}
                        testId={TEST_ID.settingsKanbanAdapterSelect}
                        selectRef={sourceRef}
                        onChange={selectAdapter}
                      >
                        <option value="">(none)</option>
                        {listedAdapters.map((adapter) => (
                          <option key={adapter.id} value={adapter.id}>
                            {adapter.id === LOCAL_FILE_ADAPTER_ID
                              ? adapter.name
                              : `${adapter.name} · ${adapter.id}${adapter.enabled === false ? ' (disabled)' : ''}`}
                          </option>
                        ))}
                        {missing ? (
                          <option value={adapterId as string}>{adapterId} (missing)</option>
                        ) : null}
                      </SettingsSelect>
                    </FieldRow>
                    {selectedAdapter?.enabled === false ? (
                      <p
                        role="status"
                        className="border-t border-edge px-4 py-3 text-xs text-warning"
                        data-testid={TEST_ID.settingsKanbanPluginDisabled}
                      >
                        Enable it in Settings &gt; Plugins.
                      </p>
                    ) : null}
                    {failedPlugin !== undefined ? (
                      <p
                        role="status"
                        className="border-t border-edge px-4 py-3 text-xs text-warning"
                        data-testid={TEST_ID.settingsKanbanPluginFailed}
                      >
                        {failedPlugin.name} stopped working
                        {failedPlugin.error === null ? '.' : `: ${failedPlugin.error}`} Check it in
                        Settings &gt; Plugins.
                      </p>
                    ) : null}
                    {remote ? (
                      <InfoStrip>
                        Local file and Teach agents are not available for SSH projects.
                      </InfoStrip>
                    ) : null}
                    {isLocalFile ? (
                      <InfoStrip>
                        Task file:{' '}
                        <code
                          className="font-mono text-ink-secondary"
                          data-testid={TEST_ID.settingsKanbanLocalPath}
                        >
                          {LOCAL_TASK_FILE_PATH}
                        </code>
                      </InfoStrip>
                    ) : null}
                    {schema.map((field) => renderField(field, true))}
                    {discoveredCount === 0 ? (
                      <p
                        className="border-t border-edge px-4 py-3 text-xs text-ink-muted"
                        data-testid={TEST_ID.settingsKanbanEmpty}
                      >
                        No external work item sources are installed. Install a plugin with the
                        Kanban capability in Settings &gt; Plugins, then reopen this tab.
                      </p>
                    ) : null}
                    {missing ? (
                      <p
                        className="border-t border-edge px-4 py-3 text-xs text-error"
                        data-testid={TEST_ID.settingsKanbanAdapterMissing}
                      >
                        The selected source “{adapterId}” is not installed as a Kanban plugin.
                        Requests through it will fail until it is restored; you can clear or re-bind
                        here.
                      </p>
                    ) : null}
                    {sessionOnlySecrets && schema.some((field) => field.type === 'secret') ? (
                      <p
                        role="status"
                        className="border-t border-edge px-4 py-3 text-xs text-warning"
                        data-testid={TEST_ID.settingsKanbanSecretSessionOnly}
                      >
                        No system keyring is available, so secrets are kept only until NeKode closes
                        and are never saved in plain text. Install and unlock a keyring (for example
                        gnome-keyring with libsecret) to keep them across restarts.
                      </p>
                    ) : null}
                    {formError ? (
                      <p role="alert" className="border-t border-edge px-4 py-2 text-xs text-error">
                        {formError}
                      </p>
                    ) : null}
                    {adapterId !== null && !bindingSaved ? (
                      <p
                        className="border-t border-edge px-4 py-2 text-xs text-ink-secondary"
                        data-testid={TEST_ID.settingsKanbanTestHint}
                      >
                        Save the adapter binding before testing the connection.
                      </p>
                    ) : null}
                    <GroupFooter status={testStatus}>
                      {persistedAdapterId === null && !remote ? (
                        <button
                          type="button"
                          disabled={guard.busy}
                          className={secondaryClass}
                          data-testid={TEST_ID.settingsKanbanUseLocal}
                          onClick={() => {
                            if (changed) setDiscarding(true)
                            else void startLocalTaskList()
                          }}
                        >
                          Use a local task list
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={secondaryClass}
                        data-testid={TEST_ID.settingsKanbanTest}
                        disabled={!bindingSaved || missing || testState === 'running' || guard.busy}
                        onClick={() => {
                          void runTest()
                        }}
                      >
                        {isLocalFile ? 'Test' : 'Test connection'}
                      </button>
                      <button
                        type="button"
                        disabled={guard.busy}
                        className={primaryClass}
                        data-testid={TEST_ID.settingsKanbanSave}
                        onClick={() => {
                          void save()
                        }}
                      >
                        Save
                      </button>
                    </GroupFooter>
                  </fieldset>
                </GroupBox>
              </SettingsGroup>
              {persistedAdapterId !== null && !remote ? (
                <SettingsGroup label="Agents">
                  <SectionLabel title="Agents" />
                  <GroupBox>
                    <div className="flex items-center gap-6 px-4 py-3">
                      <span className="min-w-0 flex-1 text-[13px] font-medium text-ink">
                        Teach agents how to use this work item source
                        {savedMissing ? (
                          <span
                            id="settings-kanban-teach-off"
                            className="mt-0.5 block text-xs font-normal text-ink-muted"
                          >
                            The saved source "{persistedAdapterId}" is not installed.
                          </span>
                        ) : null}
                      </span>
                      <button
                        ref={teachButtonRef}
                        type="button"
                        disabled={guard.busy || savedMissing}
                        aria-describedby={savedMissing ? 'settings-kanban-teach-off' : undefined}
                        className={secondaryClass}
                        data-testid={TEST_ID.settingsKanbanTeachAgents}
                        onClick={() => {
                          void openTeachAgents()
                        }}
                      >
                        Teach agents
                      </button>
                    </div>
                    {teachDone ? (
                      <p
                        className="border-t border-edge px-4 py-2 text-xs text-success"
                        data-testid={TEST_ID.settingsKanbanTeachDone}
                      >
                        Wrote {AGENT_SKILL_FILE_PATH}.
                      </p>
                    ) : null}
                  </GroupBox>
                </SettingsGroup>
              ) : null}
              {discarding ? (
                <ConfirmDialog
                  title="Discard changes?"
                  body="The changes to this source are not saved."
                  confirmLabel="Discard"
                  destructive
                  onConfirm={() => {
                    setDiscarding(false)
                    void startLocalTaskList()
                  }}
                  onCancel={() => setDiscarding(false)}
                />
              ) : null}
              <AgentSkillTeachDialog
                open={teachDialog !== null}
                body="NeKode writes one agent skill file that tells agents where this project's work items live. It contains no work items or source settings."
                preview={teachDialog?.preview ?? null}
                profiles={teachDialog?.profiles ?? []}
                notice={teachDialog?.notice ?? null}
                error={teachError}
                writing={teachWriting}
                originLabel={teachOriginLabel}
                testIds={KANBAN_TEACH_TEST_IDS}
                onConfirm={() => {
                  void confirmTeachAgents()
                }}
                onCancel={() => {
                  setTeachDialog(null)
                  setTeachError(null)
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  )
}
