import type React from 'react'
import { useRef, useState } from 'react'
import { TEST_ID } from '../../lib/test-ids'
import { useSettingsStore } from '../../stores/useSettingsStore'
import {
  GroupBox,
  GroupFooter,
  monoClass,
  primaryClass,
  quietClass,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
} from './settings-ui'

const APP_LIST_USED = 'Saved. This project uses the App Settings list.'

/**
 * Git branches group of App Settings > General (`projectId` null) and of
 * Project Settings > Shell (spec left-panel rules 33-35).
 */
export function GitBranchesSettings({
  projectId,
}: {
  projectId: string | null
}): React.JSX.Element {
  const appList = useSettingsStore((state) => state.mainBranches)
  const value = useSettingsStore((state) =>
    projectId === null ? state.mainBranches : (state.projectMainBranches[projectId] ?? ''),
  )
  const storedError = useSettingsStore((state) =>
    projectId === null
      ? state.mainBranchesError
      : (state.projectMainBranchesErrors[projectId] ?? null),
  )
  const save = useSettingsStore((state) => state.saveMainBranches)
  /** Null until the user edits: the field then follows the stored list. */
  const [draft, setDraft] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)

  const fieldId = projectId === null ? 'app-main-branches' : 'project-main-branches'
  const descriptionId = `${fieldId}-description`
  const errorId = `${fieldId}-error`
  const shownError = saveError ?? storedError
  const text = draft ?? value

  async function submit(next: string): Promise<void> {
    // The buttons stay enabled: disabling the focused one would drop the focus.
    if (busyRef.current) return
    busyRef.current = true
    setStatus(null)
    const result = await save(projectId, next)
    busyRef.current = false
    if (!result.ok) {
      setSaveError(result.message)
      if (result.invalid) inputRef.current?.focus()
      return
    }
    setSaveError(null)
    // Text typed during the write is a new edit.
    setDraft((current) => (current === draft ? null : current))
    const empty = next.replaceAll(',', '').trim().length === 0
    if (!empty) setStatus('Saved')
    else setStatus(projectId === null ? 'Default restored' : APP_LIST_USED)
  }

  return (
    <SettingsGroup label="Git branches">
      <SectionLabel title="Git branches" />
      <GroupBox>
        <div className="flex flex-col gap-2 px-4 py-3">
          <label htmlFor={fieldId} className="text-[13px] font-medium text-ink">
            {projectId === null ? 'Main branches' : 'Main branches of this project'}
          </label>
          <p id={descriptionId} className="text-xs text-ink-muted">
            {projectId === null
              ? 'The Projects list shows the branch of a project when it is not on this list. Separate names with commas. A project can have its own list in Project Settings.'
              : `The Projects list shows the branch of this project when it is not on this list. Separate names with commas. Leave empty to use the App Settings list: ${appList}.`}
          </p>
          <input
            ref={inputRef}
            id={fieldId}
            type="text"
            className={monoClass}
            value={text}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={shownError !== null}
            aria-describedby={shownError !== null ? `${descriptionId} ${errorId}` : descriptionId}
            data-testid={TEST_ID.settingsMainBranches}
            onChange={(event) => {
              setDraft(event.target.value)
              setSaveError(null)
              setStatus(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              void submit(text)
            }}
          />
          {shownError !== null ? (
            <p id={errorId} role="alert" className="text-xs text-error">
              {shownError}
            </p>
          ) : null}
        </div>
        <GroupFooter status={<SaveStatus saved={status !== null} message={status ?? undefined} />}>
          <button
            type="button"
            className={quietClass}
            data-testid={TEST_ID.settingsMainBranchesReset}
            onClick={() => void submit('')}
          >
            {projectId === null ? 'Restore default' : 'Use App Settings list'}
          </button>
          <button
            type="button"
            className={primaryClass}
            data-testid={TEST_ID.settingsMainBranchesSave}
            onClick={() => void submit(text)}
          >
            Save
          </button>
        </GroupFooter>
      </GroupBox>
    </SettingsGroup>
  )
}
