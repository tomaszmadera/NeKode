import type {
  PluginEditorAction,
  PluginEditorValue,
  PluginInfo,
  PluginsApi,
} from '@shared/contracts/plugins-contract'
import { isPluginEditorText } from '@shared/contracts/plugins-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

type Snapshot = PluginEditorValue & { instanceId: string; editorId: string }
type Save = Extract<PluginEditorAction, { kind: 'save' }>

interface Draft {
  base: PluginEditorValue
  latest: Snapshot
  text: string
  pending?: Save
  error?: string
  saved?: boolean
}

function fromSnapshot(value: Snapshot): Draft {
  return { base: value, latest: value, text: value.text }
}

function reconcile(draft: Draft | null, value: Snapshot, settled = false): Draft {
  if (!draft || draft.latest.editorId !== value.editorId) return fromSnapshot(value)
  const sameInstance = draft.latest.instanceId === value.instanceId
  if (sameInstance && value.revision < draft.latest.revision) value = draft.latest
  const pending = draft.pending
  if (pending && value.revision > pending.revision && value.text === pending.text) {
    return {
      ...draft,
      base: value,
      latest: value,
      pending: undefined,
      error: undefined,
      saved: true,
    }
  }
  if (pending && sameInstance && !settled) return { ...draft, latest: value }
  if (!pending && (draft.text === draft.base.text || draft.text === value.text)) {
    const saved = draft.saved && draft.text === value.text
    return { ...fromSnapshot(value), saved }
  }
  return {
    ...draft,
    latest: value,
    base: draft.base.text === value.text ? value : draft.base,
    pending: undefined,
    error: draft.error ?? (pending ? 'The save could not be confirmed.' : undefined),
  }
}

export function usePluginEditor(plugin: PluginInfo | undefined, api: PluginsApi) {
  const editor = plugin?.view?.editor
  const instanceId = plugin?.editorInstanceId
  const [draft, setDraft] = useState<Draft | null>(null)
  const [request, setRequest] = useState<PluginEditorAction['kind'] | null>(null)
  const inFlight = useRef<PluginEditorAction | null>(null)
  const currentEditor = useRef({ instanceId, id: editor?.id, actionId: editor?.saveActionId })

  useLayoutEffect(() => {
    currentEditor.current = { instanceId, id: editor?.id, actionId: editor?.saveActionId }
  }, [editor?.id, editor?.saveActionId, instanceId])

  useEffect(() => {
    if (editor && instanceId)
      setDraft((current) => reconcile(current, { ...editor, instanceId, editorId: editor.id }))
  }, [editor, instanceId])

  async function invoke(action: PluginEditorAction): Promise<void> {
    if (!plugin || !editor || inFlight.current) return
    const targetsCurrentEditor = () =>
      currentEditor.current.instanceId === action.instanceId &&
      currentEditor.current.id === editor.id &&
      currentEditor.current.actionId === editor.saveActionId
    inFlight.current = action
    setRequest(action.kind)
    if (action.kind === 'save')
      setDraft(
        (current) => current && { ...current, pending: action, saved: false, error: undefined },
      )

    try {
      const value = await api.invokeAction(plugin.id, editor.saveActionId, editor.id, action)
      if (!value) throw new Error('The plugin did not return the saved note.')
      if (targetsCurrentEditor()) {
        const snapshot = { ...value, instanceId: action.instanceId, editorId: editor.id }
        setDraft((current) => reconcile(current, snapshot, true))
      }
    } catch (error) {
      if (targetsCurrentEditor()) {
        const message = formatErrorMessage(error, 'Cannot confirm the saved note.')
        setDraft((current) => {
          if (!current || (action.kind === 'save' && current.pending !== action)) return current
          return { ...current, error: message }
        })
      }
    } finally {
      inFlight.current = null
      setRequest(null)
    }
  }

  const ready = Boolean(
    editor &&
      instanceId &&
      draft?.latest.instanceId === instanceId &&
      draft.latest.editorId === editor.id,
  )
  const dirty = Boolean(draft && draft.text !== draft.base.text)
  const conflict = Boolean(dirty && draft && draft.latest.text !== draft.base.text)
  const overLimit = Boolean(draft && !isPluginEditorText(draft.text))
  const canSave = ready && dirty && !overLimit && !request && !draft?.pending

  return {
    ready,
    text: draft?.text ?? '',
    atRisk: dirty || Boolean(draft?.pending),
    feedback: draft?.error,
    saved: Boolean(draft?.saved && !dirty),
    request,
    needsRead: Boolean(draft?.pending && request !== 'save'),
    conflict,
    overLimit,
    canSave,
    change(text: string): void {
      setDraft((current) => current && { ...current, text, saved: false })
    },
    save(againstLatest = false): void {
      if (!canSave || !draft || !instanceId || (conflict && !againstLatest)) return
      void invoke({
        kind: 'save',
        instanceId,
        text: draft.text,
        revision: againstLatest ? draft.latest.revision : draft.base.revision,
      })
    },
    read(): void {
      if (ready && instanceId) void invoke({ kind: 'read', instanceId })
    },
    useSaved(): void {
      setDraft((current) => current && fromSnapshot(current.latest))
    },
  }
}
