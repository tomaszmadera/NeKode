// Unsaved values of the Work items, Work record and Step progress pages, one
// per project. The opener of Project Settings owns them, so they outlive a
// page, the dialog and a project switch until the application closes
// (`project-work-items.draft`, `project-work-record.draft`,
// `project-progress.draft`). They stay in renderer memory only: a typed secret
// is written nowhere before Save.

export interface WorkItemsDraft {
  adapterId: string | null
  /** Form values by field key, a typed secret included. */
  values: Record<string, string>
  /** Stored secrets whose input is open. */
  editingSecrets: ReadonlySet<string>
}

export interface StepProgressDraft {
  adapterId: string | null
  values: Record<string, string>
  /** Project the values were copied from; null when typed here. */
  copiedFrom: string | null
}

export interface ProjectSetupDrafts {
  workItems: Map<string, WorkItemsDraft>
  /** Chosen source id; an empty string is None. */
  workRecord: Map<string, string>
  stepProgress: Map<string, StepProgressDraft>
}

export function createProjectSetupDrafts(): ProjectSetupDrafts {
  return { workItems: new Map(), workRecord: new Map(), stepProgress: new Map() }
}

/**
 * Takes the draft out for the time of a write, so that a page reopened during
 * it does not offer the same content again. The returned function puts it back
 * after a failed write, unless a newer edit has replaced it.
 */
export function takeDraft<T>(drafts: Map<string, T>, projectId: string): () => void {
  const kept = drafts.get(projectId)
  drafts.delete(projectId)
  return () => {
    if (kept !== undefined && !drafts.has(projectId)) drafts.set(projectId, kept)
  }
}

/** Equal form values, whatever the order of the keys. */
export function sameValues(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

export const UNSAVED_CHANGES = 'Unsaved changes'
