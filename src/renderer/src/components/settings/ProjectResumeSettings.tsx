import type {
  AgentSkillPreview,
  AppApi,
  ResumeSourceLibrary,
  ResumeSourceTemplate,
  WorkRecordSkillPreview,
} from '@shared/ipc-contract'
import { WORK_RECORD_SKILL_FILE_PATH } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { summarizeResumeSource } from '../../lib/resume-source-summary'
import { TEST_ID } from '../../lib/test-ids'
import { AgentSkillTeachDialog, type AgentSkillTeachTestIds } from './AgentSkillTeachDialog'
import {
  createProjectSetupDrafts,
  type ProjectSetupDrafts,
  takeDraft,
  UNSAVED_CHANGES,
} from './project-setup-drafts'
import {
  FieldRow,
  GroupBox,
  GroupFooter,
  InfoStrip,
  PageIntro,
  primaryClass,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  secondaryClass,
} from './settings-ui'

export interface ProjectResumeSettingsProps {
  app: AppApi
  projectId: string | null
  onManageTemplates?: () => void
  /** Unsaved choices that outlive this page (`project-work-record.draft`). */
  drafts?: ProjectSetupDrafts
  /** The project is opened over SSH: no work records here. */
  remote?: boolean
  /** App Settings covers this page; Manage sources gets the focus back after it. */
  suspended?: boolean
}

/** Open `Teach agents` dialog: the preview, the selected profile names, and a reload notice. */
interface TeachDialogState {
  /** Null after a failed reload: nothing is shown as writable and Confirm is off. */
  preview: WorkRecordSkillPreview | null
  profiles: { id: string; name: string }[]
  notice: string | null
}

const TEACH_STALE_NOTICE = 'The skill file or its source changed. Review the new preview.'

function workRecordOriginLabel(preview: AgentSkillPreview): string {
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

const WORK_RECORD_TEACH_TEST_IDS: AgentSkillTeachTestIds = {
  file: TEST_ID.settingsWorkRecordTeachFile,
  replace: TEST_ID.settingsWorkRecordTeachReplace,
  new: TEST_ID.settingsWorkRecordTeachNew,
  origin: TEST_ID.settingsWorkRecordTeachOrigin,
  text: TEST_ID.settingsWorkRecordTeachText,
  diff: TEST_ID.settingsWorkRecordTeachDiff,
  noChanges: TEST_ID.settingsWorkRecordTeachNoChanges,
  currentHidden: TEST_ID.settingsWorkRecordTeachCurrentHidden,
  notice: TEST_ID.settingsWorkRecordTeachNotice,
  boundary: TEST_ID.settingsWorkRecordTeachBoundary,
  profiles: TEST_ID.settingsWorkRecordTeachProfiles,
  noProfiles: TEST_ID.settingsWorkRecordTeachNoProfiles,
  error: TEST_ID.settingsWorkRecordTeachError,
}

const errorMessage = (cause: unknown) =>
  parseAppErrorPayload(cause)?.message ?? 'Failed to update work record source selection.'

export function ProjectResumeSettings({
  app,
  projectId,
  onManageTemplates,
  drafts,
  remote = false,
  suspended = false,
}: ProjectResumeSettingsProps): React.JSX.Element | null {
  const [ownDrafts] = useState(createProjectSetupDrafts)
  const draftStore = (drafts ?? ownDrafts).workRecord
  const manageRef = useRef<HTMLButtonElement>(null)
  const managing = useRef(false)
  const [templates, setTemplates] = useState<ResumeSourceTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('')
  /** The saved binding, not the draft select value: `Teach agents` follows it. */
  const [boundTemplateId, setBoundTemplateId] = useState<string>('')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  /** The saved choice is known; before that a save would overwrite it blindly. */
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [teachDialog, setTeachDialog] = useState<TeachDialogState | null>(null)
  const [teachError, setTeachError] = useState<string | null>(null)
  const [teachWriting, setTeachWriting] = useState(false)
  const [teachDone, setTeachDone] = useState(false)
  const teachOpen = useRef(false)
  teachOpen.current = teachDialog !== null
  // The opener is disabled while the binding loads, so the dialog cannot rely
  // on the element focused at its mount; focus returns here on close.
  const teachButtonRef = useRef<HTMLButtonElement>(null)
  const teachWasOpen = useRef(false)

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

  useEffect(() => {
    if (suspended || !managing.current) return
    managing.current = false
    manageRef.current?.focus()
  }, [suspended])

  useEffect(() => {
    let alive = true
    setLoaded(false)
    setLoadError(null)
    setError(null)
    setSaveError(null)
    if (projectId === null || remote || !app.resumeSources) {
      setTemplates([])
      setSelectedTemplateId('')
      setBoundTemplateId('')
      setSaved(false)
      return
    }

    const id = projectId

    /** Shows the library; a draft of a source deleted meanwhile is dropped. */
    function showLibrary(library: ResumeSourceLibrary, bound: string): void {
      const draft = draftStore.get(id)
      if (draft && !library.templates.some((template) => template.id === draft))
        draftStore.delete(id)
      setLoaded(true)
      setLoadError(null)
      setTemplates(library.templates)
      setBoundTemplateId(bound)
      setSelectedTemplateId(draftStore.get(id) ?? bound)
    }

    async function load(): Promise<void> {
      try {
        const [library, binding] = await Promise.allSettled([
          app.resumeSources.list(),
          app.resumeSources.binding(id),
        ])
        if (!alive) return
        if (binding.status === 'rejected') throw binding.reason
        const bound = binding.value.templateId ?? ''
        if (library.status === 'rejected') {
          // The library cannot be read, but None can still be saved.
          setBoundTemplateId(bound)
          setSelectedTemplateId(draftStore.get(id) ?? bound)
          setLoaded(true)
          throw library.reason
        }
        showLibrary(library.value, bound)
        setSaved(false)
      } catch (cause) {
        if (!alive) return
        setLoadError(errorMessage(cause))
      }
    }

    void load()

    const unsubscribe = app.resumeSources.onChanged?.(() => {
      void Promise.all([app.resumeSources.list(), app.resumeSources.binding(id)])
        .then(([library, binding]) => {
          if (alive) showLibrary(library, binding.templateId ?? '')
        })
        .catch(() => undefined)
    })

    return () => {
      alive = false
      unsubscribe?.()
    }
  }, [app, projectId, draftStore, remote])

  const reloadTeachPreview = useCallback(
    async (notice: string | null): Promise<void> => {
      if (projectId === null) return
      try {
        const preview = await app.resumeSources.skillPreview(projectId)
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
  const lastTeachBinding = useRef(boundTemplateId)
  useEffect(() => {
    if (lastTeachBinding.current === boundTemplateId) return
    lastTeachBinding.current = boundTemplateId
    if (!teachOpen.current) return
    if (boundTemplateId === '') {
      setTeachDialog(null)
      setTeachError(null)
      return
    }
    void reloadTeachPreview(TEACH_STALE_NOTICE)
  }, [boundTemplateId, reloadTeachPreview])

  async function handleSave(): Promise<void> {
    if (projectId === null || !app.resumeSources) return
    setSaving(true)
    setSaved(false)
    setSaveError(null)
    setError(null)
    const restoreDraft = takeDraft(draftStore, projectId)
    try {
      await app.resumeSources.bind(projectId, selectedTemplateId ? selectedTemplateId : null)
      setBoundTemplateId(selectedTemplateId)
      setSaved(true)
      setTeachDone(false)
    } catch (cause) {
      restoreDraft()
      setSaveError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  /**
   * `Teach agents` (separation spec): loads the preview and the project's
   * selected profiles, then opens the confirm dialog. Nothing is written until
   * Confirm.
   */
  async function openTeachAgents(): Promise<void> {
    if (projectId === null || boundTemplateId === '') return
    setTeachError(null)
    setTeachDone(false)
    setError(null)
    try {
      const [preview, document] = await Promise.all([
        app.resumeSources.skillPreview(projectId),
        app.agentProfiles.get(projectId),
      ])
      setTeachDialog({
        preview,
        profiles: document.profiles.map((profile) => ({ id: profile.id, name: profile.name })),
        notice: null,
      })
    } catch (cause) {
      setTeachDialog(null)
      setError(parseAppErrorPayload(cause)?.message ?? 'Could not prepare the agent skill file.')
    }
  }

  /**
   * Confirm: one write of the previewed text. A stale preview (`conflict`)
   * writes nothing and loads a new preview that needs its own confirm.
   */
  async function confirmTeachAgents(): Promise<void> {
    if (projectId === null || teachDialog?.preview == null || teachWriting) return
    const { path, token } = teachDialog.preview
    setTeachWriting(true)
    setTeachError(null)
    try {
      await app.resumeSources.writeSkill(projectId, token)
      setTeachDialog(null)
      setTeachDone(true)
    } catch (cause) {
      const appError = parseAppErrorPayload(cause)
      if (appError?.code === 'conflict') {
        await reloadTeachPreview(TEACH_STALE_NOTICE)
      } else {
        setTeachError(appError?.message ?? `Could not write ${path}.`)
      }
    } finally {
      setTeachWriting(false)
    }
  }

  if (projectId === null) {
    return null
  }

  const intro = (
    <PageIntro
      title="Work record"
      description="Where Resume finds the record of work in this project."
    />
  )

  if (remote) {
    return (
      <>
        {intro}
        <SettingsGroup label="Work record">
          <SectionLabel title="Work record" />
          <GroupBox>
            <InfoStrip>
              Work records, Resume and Teach agents are not available for SSH projects.
            </InfoStrip>
          </GroupBox>
        </SettingsGroup>
      </>
    )
  }

  const selected = templates.find((template) => template.id === selectedTemplateId)

  return (
    <>
      {intro}
      <SettingsGroup label="Work record">
        <SectionLabel title="Work record" />
        <GroupBox>
          <div data-testid="project-resume-settings">
            <FieldRow
              label="Work record source"
              htmlFor="project-resume-template"
              description="Configures where Resume finds the record of work on a work item. The Resume instruction is set in Application settings, Instructions."
            >
              <div className="nk-work-record-control flex items-center gap-2">
                <SettingsSelect
                  id="project-resume-template"
                  value={selectedTemplateId}
                  disabled={saving || !loaded}
                  onChange={(value) => {
                    setSelectedTemplateId(value)
                    if (value === boundTemplateId) draftStore.delete(projectId)
                    else draftStore.set(projectId, value)
                    setSaved(false)
                    setSaveError(null)
                  }}
                >
                  <option value="">None (Unconfigured)</option>
                  {boundTemplateId !== '' &&
                  !templates.some((template) => template.id === boundTemplateId) ? (
                    <option value={boundTemplateId}>{boundTemplateId} (unavailable)</option>
                  ) : null}
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </SettingsSelect>
                {onManageTemplates ? (
                  <button
                    ref={manageRef}
                    type="button"
                    className={cn(secondaryClass, 'shrink-0 whitespace-nowrap')}
                    onClick={() => {
                      managing.current = true
                      onManageTemplates()
                    }}
                  >
                    Manage sources
                  </button>
                ) : null}
              </div>
            </FieldRow>
            {selected ? (
              <div
                className="border-t border-edge px-4 py-2 text-xs text-ink-secondary"
                data-testid="project-resume-source-summary"
              >
                <p className="font-mono">{summarizeResumeSource(selected.source)}</p>
              </div>
            ) : null}
            {loadError ? (
              <p role="alert" className="border-t border-edge px-4 py-2 text-xs text-error">
                {loadError}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="border-t border-edge px-4 py-2 text-xs text-error">
                {error}
              </p>
            ) : null}
            <GroupFooter
              status={
                saveError === null && !saved && selectedTemplateId !== boundTemplateId ? (
                  <span role="status">{UNSAVED_CHANGES}</span>
                ) : (
                  <SaveStatus saved={saved} error={saveError} testId="project-resume-saved" />
                )
              }
            >
              <button
                type="button"
                disabled={saving || !loaded}
                className={primaryClass}
                onClick={() => void handleSave()}
              >
                Save
              </button>
            </GroupFooter>
          </div>
        </GroupBox>
      </SettingsGroup>
      {boundTemplateId !== '' ? (
        <SettingsGroup label="Agents">
          <SectionLabel title="Agents" />
          <GroupBox>
            <div className="flex items-center gap-6 px-4 py-3">
              <span className="min-w-0 flex-1 text-[13px] font-medium text-ink">
                Teach agents how to keep this project's work record
              </span>
              <button
                ref={teachButtonRef}
                type="button"
                disabled={teachWriting}
                className={secondaryClass}
                data-testid={TEST_ID.settingsWorkRecordTeachAgents}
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
                data-testid={TEST_ID.settingsWorkRecordTeachDone}
              >
                Wrote {WORK_RECORD_SKILL_FILE_PATH}.
              </p>
            ) : null}
          </GroupBox>
        </SettingsGroup>
      ) : null}
      <AgentSkillTeachDialog
        open={teachDialog !== null}
        body="NeKode writes one agent skill file that tells agents how to keep this project's work record. It contains no work items, existing records, or source settings."
        preview={teachDialog?.preview ?? null}
        profiles={teachDialog?.profiles ?? []}
        notice={teachDialog?.notice ?? null}
        error={teachError}
        writing={teachWriting}
        originLabel={workRecordOriginLabel}
        testIds={WORK_RECORD_TEACH_TEST_IDS}
        onConfirm={() => {
          void confirmTeachAgents()
        }}
        onCancel={() => {
          setTeachDialog(null)
          setTeachError(null)
        }}
      />
    </>
  )
}
