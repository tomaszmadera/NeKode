import {
  NOTIFICATION_MESSAGE_MAX,
  type NotificationsApi,
} from '@shared/contracts/notifications-contract'
import { isPluginEditorText, type PluginsApi } from '@shared/contracts/plugins-contract'
import type {
  QuickNote,
  QuickNotePreview,
  QuickNotesAction,
} from '@shared/contracts/quick-notes-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { spokenDictationError } from '../../lib/dictation/error-message'
import { dictationBusyReason, dictationPlace } from '../../lib/dictation/place'

export type QuickNotesDictationState =
  | 'idle'
  | 'preparing'
  | 'recording'
  | 'transcribing'
  | 'saving'

/** Title of the Quick notes copy notifications (notifications spec rule 22). */
const NOTIFICATION_TITLE = 'Quick notes'

/** `Copy failed: <reason>` bounded to the 300-character notification message (rule 3). */
function copyFailedMessage(reason: string): string {
  const message = `Copy failed: ${reason}`
  return message.length > NOTIFICATION_MESSAGE_MAX
    ? `${message.slice(0, NOTIFICATION_MESSAGE_MAX - 1)}…`
    : message
}

type NoteAction = Exclude<QuickNotesAction, { kind: 'list' }>
type NoteWrite = Exclude<NoteAction, { kind: 'read' }>
type Request = { instanceId: string; kind: NoteAction['kind'] }

interface Draft {
  text: string
  isNew: boolean
  base: QuickNote | null
  latest: QuickNote | null
  instanceId?: string
  request?: Request
  pending?: NoteWrite
  feedback?: string
  saved?: boolean
}

interface NoteList {
  instanceId: string
  notes: QuickNotePreview[]
  hasMore: boolean
  loading: boolean
  error?: string
}

function hasContent(text: string): boolean {
  return text.trim().length > 0
}

function isDirty(draft: Draft): boolean {
  return draft.isNew ? hasContent(draft.text) : draft.text !== (draft.base?.text ?? '')
}

function isAtRisk(draft: Draft): boolean {
  return isDirty(draft) || Boolean(draft.pending)
}

function newDraft(isNew: boolean, text = ''): Draft {
  return { isNew, text, base: null, latest: null }
}

function fromNote(note: QuickNote, instanceId: string, saved?: boolean): Draft {
  return { isNew: false, text: note.text, base: note, latest: note, instanceId, saved }
}

function reconcile(draft: Draft, note: QuickNote | null, instanceId: string): Draft {
  const pending = draft.pending
  if (pending?.kind === 'delete') {
    if (!note) return { ...newDraft(false), instanceId }
    if (!isDirty(draft)) return { ...fromNote(note, instanceId), feedback: draft.feedback }
  }
  if (note && pending && pending.kind !== 'delete') {
    const revision = pending.kind === 'create' ? 1 : pending.revision + 1
    if (note.text === pending.text && note.revision >= revision)
      return { ...fromNote(note, instanceId, draft.text === note.text), text: draft.text }
  }
  if (note && (!isDirty(draft) || note.text === draft.text) && !pending)
    return fromNote(note, instanceId, draft.saved && draft.text === note.text)
  return {
    ...draft,
    isNew: draft.isNew && note === null,
    base: note && draft.base?.text === note.text ? note : draft.base,
    latest: note,
    instanceId,
    pending: undefined,
    feedback: pending
      ? (draft.feedback ?? 'The previous change could not be confirmed.')
      : undefined,
  }
}

export function useQuickNotes(
  instanceId: string | undefined,
  open: boolean,
  api: PluginsApi,
  notify: NotificationsApi['show'],
  dictation?: UseDictationReturn,
  desktopDictation?: DesktopDictationControl,
) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const draftsRef = useRef(drafts)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [list, setList] = useState<NoteList | null>(null)
  const [savingDictationId, setSavingDictationId] = useState<string | null>(null)
  const [dictationFeedback, setDictationFeedback] = useState<{ status?: string; error?: string }>(
    {},
  )
  const [dictatedNoteSaved, setDictatedNoteSaved] = useState(false)
  const [listNotice, setListNotice] = useState<string | null>(null)
  /** A start was refused because another dictation runs. */
  const [refused, setRefused] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const listRequest = useRef<object | null>(null)
  const inFlight = useRef(new Map<string, Request>())
  const currentInstance = useRef(instanceId)
  const popoverSession = useRef(0)
  const wasOpen = useRef(false)
  const openRef = useRef(open)
  const selectedIdRef = useRef(selectedId)
  const authorizedTake = useRef<{ popoverSession: number } | null>(null)
  const handledSessions = useRef(new Set<string>())

  useLayoutEffect(() => {
    currentInstance.current = instanceId
  }, [instanceId])

  useLayoutEffect(() => {
    if (open && !wasOpen.current) popoverSession.current += 1
    wasOpen.current = open
    openRef.current = open
    selectedIdRef.current = selectedId
  }, [open, selectedId])

  const updateDraft = useCallback((id: string, update: (draft: Draft) => Draft | null) => {
    const next = new Map(draftsRef.current)
    const draft = update(draftsRef.current.get(id) ?? newDraft(false))
    if (draft) next.set(id, draft)
    else next.delete(id)
    draftsRef.current = next
    setDrafts(next)
  }, [])

  const discardEmptyDraft = useCallback(
    (id: string | null) => {
      if (!id) return
      const existing = draftsRef.current.get(id)
      if (existing?.isNew && !hasContent(existing.text) && !existing.pending && !existing.request) {
        updateDraft(id, () => null)
      }
    },
    [updateDraft],
  )

  const loadList = useCallback(
    async (instance: string, offset = 0) => {
      const request = {}
      listRequest.current = request
      setList((current) => ({
        instanceId: instance,
        notes: current?.instanceId === instance ? current.notes : [],
        hasMore: offset > 0 && current?.instanceId === instance && current.hasMore,
        loading: true,
      }))
      const isCurrent = () =>
        listRequest.current === request && currentInstance.current === instance
      try {
        const result = await api.quickNotes(instance, { kind: 'list', offset })
        if (result.kind !== 'list') throw new Error('Quick notes did not return the list.')
        if (isCurrent())
          setList((current) => ({
            instanceId: instance,
            notes: [...(offset ? (current?.notes ?? []) : []), ...result.notes],
            hasMore: result.hasMore,
            loading: false,
          }))
      } catch (error) {
        if (isCurrent())
          setList((current) => ({
            instanceId: instance,
            notes: current?.notes ?? [],
            hasMore: current?.hasMore ?? false,
            error: formatErrorMessage(error, 'Cannot load Quick notes.'),
            loading: false,
          }))
      }
    },
    [api],
  )

  const run = useCallback(
    async (
      instance: string,
      action: NoteAction,
      refreshAfterRead = false,
      returnToList = false,
    ): Promise<'ok' | 'error' | 'stale'> => {
      const { id } = action
      if (inFlight.current.get(id)?.instanceId === instance) return 'stale'
      const request = { instanceId: instance, kind: action.kind }
      inFlight.current.set(id, request)
      updateDraft(id, (draft) => ({
        ...draft,
        request,
        ...(action.kind === 'read' ? {} : { pending: action, feedback: undefined, saved: false }),
      }))
      const isCurrent = () =>
        inFlight.current.get(id) === request && currentInstance.current === instance
      try {
        const result = await api.quickNotes(instance, action)
        if (action.kind !== result.kind) throw new Error('Quick notes returned an invalid result.')
        if (!isCurrent()) return 'stale'
        if (result.kind === 'delete') {
          updateDraft(id, () => null)
          setSelectedId((selected) => (selected === id ? null : selected))
          setListNotice('Note deleted.')
        } else if (result.kind === 'read') {
          let saved = false
          updateDraft(id, (draft) => {
            const next = reconcile(draft, result.note, instance)
            saved = next.saved === true
            return next
          })
          if (returnToList && saved) {
            setSelectedId((selected) => (selected === id ? null : selected))
            setListNotice('Note saved.')
          }
        } else if (result.kind === 'create' || result.kind === 'update') {
          updateDraft(id, () => fromNote(result.note, instance, true))
          if (returnToList) {
            setSelectedId((selected) => (selected === id ? null : selected))
            setListNotice('Note saved.')
          }
        }
        if (result.kind !== 'read' || result.note === null || refreshAfterRead)
          void loadList(instance)
        return 'ok'
      } catch (error) {
        if (isCurrent()) {
          updateDraft(id, (draft) => ({
            ...draft,
            feedback: formatErrorMessage(error, 'Cannot confirm the change to this note.'),
          }))
          if (action.kind !== 'read') void loadList(instance)
          return 'error'
        }
        return 'stale'
      } finally {
        if (inFlight.current.get(id) === request) {
          inFlight.current.delete(id)
          updateDraft(id, (draft) => {
            if (draft.request === request) return { ...draft, request: undefined }
            if (draft.latest || draft.isNew || draft.pending || draft.instanceId) return draft
            return null
          })
        }
      }
    },
    [api, loadList, updateDraft],
  )

  // The copy result and a note dictated with the popover closed go to the
  // global notification system (rule 22). A failed notification call is
  // logged; the copy or the save itself already happened.
  const report = useCallback(
    (kind: 'success' | 'error', message: string): void => {
      notify({ kind, title: NOTIFICATION_TITLE, message }).catch((error: unknown) => {
        console.error('[quick-notes] Cannot show the notification:', error)
      })
    },
    [notify],
  )

  const copyNote = useCallback(
    async (id: string): Promise<void> => {
      const instance = currentInstance.current
      if (!instance) return
      const local = draftsRef.current.get(id)
      let text: string
      if (local && (local.isNew || isDirty(local))) {
        text = local.text
      } else {
        try {
          const result = await api.quickNotes(instance, { kind: 'read', id })
          if (result.kind !== 'read') throw new Error('Quick notes did not return the note.')
          if (currentInstance.current !== instance) return
          if (result.note === null) {
            report('error', copyFailedMessage('This note was deleted.'))
            void loadList(instance)
            return
          }
          text = result.note.text
        } catch (error) {
          if (currentInstance.current !== instance) return
          const reason = formatErrorMessage(error, '')
          report('error', reason ? copyFailedMessage(reason) : 'Copy failed')
          return
        }
      }
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null
      if (!clipboard) {
        report('error', 'Copy failed')
        return
      }
      try {
        await clipboard.writeText(text)
      } catch {
        if (currentInstance.current === instance) report('error', 'Copy failed')
        return
      }
      if (currentInstance.current === instance) report('success', 'Note copied')
    },
    [api, loadList, report],
  )

  const deleteFromList = useCallback(
    async (id: string, revision: number | null): Promise<boolean> => {
      const existing = draftsRef.current.get(id)
      if (existing?.request || existing?.pending) return false
      setDeleteError(null)
      setDictatedNoteSaved(false)
      setListNotice(null)
      if (revision === null) {
        if (!existing?.isNew || existing.latest) return false
        updateDraft(id, () => null)
        setListNotice('Note deleted.')
        return true
      }
      const instance = currentInstance.current
      if (!instance) return false
      const outcome = await run(instance, {
        kind: 'delete',
        id,
        revision: existing?.latest?.revision ?? revision,
      })
      if (outcome === 'ok') return true
      if (outcome === 'error') {
        setDeleteError(draftsRef.current.get(id)?.feedback ?? 'Cannot delete this note.')
      }
      return false
    },
    [run, updateDraft],
  )

  const selected = open ? selectedId : null
  const draft = selected ? drafts.get(selected) : undefined
  const needsLoad = !draft || ((!draft.isNew || draft.pending) && draft.instanceId !== instanceId)

  useEffect(() => {
    if (!open) {
      discardEmptyDraft(selectedIdRef.current)
      setSelectedId(null)
      setDeleteError(null)
      setDictatedNoteSaved(false)
      setListNotice(null)
    }
    if (open && instanceId) void loadList(instanceId)
  }, [open, instanceId, loadList, discardEmptyDraft])

  useEffect(() => {
    if (selected && instanceId && needsLoad)
      void run(instanceId, { kind: 'read', id: selected }, true)
  }, [instanceId, needsLoad, run, selected])

  useEffect(() => {
    const result = dictation?.result
    if (result?.destination?.kind !== 'quick-notes') return
    const take = authorizedTake.current
    if (!take) return
    if (result.sessionId && handledSessions.current.has(result.sessionId)) return
    authorizedTake.current = null
    if (result.sessionId) handledSessions.current.add(result.sessionId)

    if (result.outcome === 'cancelled') {
      setDictationFeedback({})
      return
    }
    if (result.outcome === 'no-speech') {
      setDictationFeedback({ status: 'No speech detected.' })
      return
    }
    if (result.outcome === 'failed') {
      setDictationFeedback({
        error: result.error
          ? spokenDictationError(result.error, 'dictating a note', result.providerId)
          : 'Dictation failed.',
      })
      return
    }
    if (result.text.trim().length === 0) {
      setDictationFeedback({ status: 'No speech detected.' })
      return
    }

    const noteId = crypto.randomUUID()
    const shouldOpen = () =>
      openRef.current &&
      popoverSession.current === take.popoverSession &&
      selectedIdRef.current === null

    if (!isPluginEditorText(result.text)) {
      updateDraft(noteId, () => ({
        ...newDraft(true, result.text),
        feedback: 'The transcript exceeds 16 KiB. Edit it before saving.',
      }))
      setDictationFeedback({
        error: 'The transcript exceeds 16 KiB and was kept as an unsaved draft.',
      })
      if (shouldOpen()) setSelectedId(noteId)
      return
    }

    const instance = currentInstance.current
    if (!instance) {
      updateDraft(noteId, () => ({
        ...newDraft(true, result.text),
        feedback: 'Quick notes was unavailable. Save this draft when ready.',
      }))
      setDictationFeedback({
        error: 'Quick notes was unavailable. The transcript was kept as an unsaved draft.',
      })
      return
    }

    updateDraft(noteId, () => newDraft(true, result.text))
    setSavingDictationId(noteId)
    setDictationFeedback({})
    setListNotice(null)
    void run(instance, { kind: 'create', id: noteId, text: result.text }).then((outcome) => {
      setSavingDictationId((current) => (current === noteId ? null : current))
      if (outcome === 'ok') {
        if (openRef.current) setDictatedNoteSaved(true)
        else report('success', 'Dictated note saved')
      }
      if (outcome === 'error') {
        setDictationFeedback({
          error: 'Could not save the dictated note. The transcript was kept as a draft.',
        })
      }
      if ((outcome === 'ok' || outcome === 'error') && shouldOpen()) {
        setSelectedId(noteId)
      }
    })
  }, [dictation?.result, report, run, updateDraft])

  const isOwnDictation = dictation?.destination?.kind === 'quick-notes'
  const isOwnDictationBusy = Boolean(dictation?.isBusy && isOwnDictation)
  useEffect(() => {
    if (instanceId !== undefined) return
    if (!isOwnDictationBusy && authorizedTake.current === null) return
    authorizedTake.current = null
    setDictationFeedback({})
    if (isOwnDictationBusy) void dictation?.cancel()
  }, [dictation, instanceId, isOwnDictationBusy])
  const place = dictation && !isOwnDictationBusy ? dictationPlace(dictation) : null
  const busyReason = place === null ? null : dictationBusyReason(place)
  useEffect(() => {
    if (!open || busyReason === null) setRefused(false)
  }, [open, busyReason])
  const unavailableReason =
    desktopDictation?.selected === true
      ? 'Automatic capture is unavailable in OpenWhispr Desktop shortcut mode. Switch to an in-app provider in Settings.'
      : desktopDictation?.selected === null
        ? (desktopDictation.disabledReason ?? 'Checking dictation settings…')
        : !dictation
          ? 'Dictation is unavailable.'
          : null
  const dictationState: QuickNotesDictationState = savingDictationId
    ? 'saving'
    : isOwnDictation && dictation?.state === 'recording'
      ? 'recording'
      : isOwnDictation &&
          (dictation?.state === 'transcribing' || dictation?.state === 'post_processing')
        ? 'transcribing'
        : isOwnDictation && dictation?.state === 'preparing'
          ? 'preparing'
          : 'idle'
  const dictationStatus =
    dictationState === 'recording'
      ? (dictation?.durationSeconds ?? 0) > 0
        ? `Recording (${dictation?.durationSeconds}s)…`
        : 'Recording…'
      : dictationState === 'preparing'
        ? 'Starting microphone…'
        : dictationState === 'transcribing'
          ? 'Transcribing…'
          : dictationState === 'saving'
            ? 'Saving dictated note…'
            : (dictationFeedback.status ?? (dictatedNoteSaved ? 'Dictated note saved.' : undefined))

  const currentList = list?.instanceId === instanceId ? list : null
  const notes = currentList?.notes ?? []
  const visibleIds = new Set(notes.map((note) => note.id))
  const otherDrafts = [...drafts].filter(
    ([id, draft]) =>
      ((draft.isNew && hasContent(draft.text)) || isAtRisk(draft)) && !visibleIds.has(id),
  )
  const request = draft?.request?.instanceId === instanceId ? draft?.request : undefined
  const available = Boolean(instanceId && draft && (draft.isNew || draft.instanceId === instanceId))
  const missing = Boolean(draft && available && !draft.isNew && !draft.latest)
  const overLimit = Boolean(draft && !isPluginEditorText(draft.text))
  const conflict = Boolean(
    draft?.latest && isDirty(draft) && draft.latest.text !== draft.base?.text,
  )
  const canWrite = Boolean(available && !missing && !request && !draft?.pending)
  const canSave = Boolean(
    canWrite && !overLimit && draft && hasContent(draft.text) && (draft.isNew || isDirty(draft)),
  )
  const canDelete = Boolean(
    canWrite && !conflict && (draft?.latest || (draft?.isNew && hasContent(draft.text))),
  )
  const deleteTarget: {
    preview: string
    kind: 'saved' | 'saved-with-draft' | 'unsaved-draft'
  } | null =
    draft && canDelete
      ? draft.isNew && !draft.latest
        ? { preview: draft.text, kind: 'unsaved-draft' }
        : {
            preview: draft.latest?.text ?? draft.base?.text ?? draft.text,
            kind: isDirty(draft) ? 'saved-with-draft' : 'saved',
          }
      : null
  const editorRequest: 'read' | 'save' | null =
    request?.kind === 'read' ? 'read' : request && request.kind !== 'delete' ? 'save' : null

  function startDraft(text = ''): void {
    setDictatedNoteSaved(false)
    setListNotice(null)
    const id = crypto.randomUUID()
    updateDraft(id, () => newDraft(true, text))
    setSelectedId(id)
  }

  return {
    notes,
    otherDrafts,
    loading: Boolean(instanceId && (!currentList || currentList.loading)),
    listError: currentList?.error,
    listNotice,
    deleteError,
    hasMore: currentList?.hasMore ?? false,
    atRisk: [...drafts.values()].some(isAtRisk) || isOwnDictationBusy || savingDictationId !== null,
    dictation: {
      state: dictationState,
      status: dictationStatus,
      error: dictationState === 'idle' ? dictationFeedback.error : undefined,
      /** A dictated note was saved while this popover was open. */
      noteSaved: dictationState === 'idle' && dictatedNoteSaved,
      unavailableReason,
      /** Another dictation runs: a start says where. */
      busyReason: unavailableReason === null ? busyReason : null,
      /** The message of a refused start, for the open panel. */
      refusal: refused ? busyReason : null,
      start() {
        if (unavailableReason || dictationState !== 'idle' || !dictation) return
        if (busyReason !== null) {
          if (open) setRefused(true)
          else dictation.refuse?.(busyReason)
          return
        }
        authorizedTake.current = { popoverSession: popoverSession.current }
        setDictationFeedback({})
        setDictatedNoteSaved(false)
        setListNotice(null)
        void dictation.start({ kind: 'quick-notes' })
      },
      stop() {
        if (dictationState === 'recording') void dictation?.stop()
      },
      cancel() {
        authorizedTake.current = null
        setDictationFeedback({})
        if (isOwnDictationBusy) void dictation?.cancel()
      },
    },
    hasDraft: (id: string) => {
      const entry = drafts.get(id)
      return entry !== undefined && isAtRisk(entry)
    },
    selected,
    missing,
    changing: Boolean(request),
    waitingForDelete: draft?.pending?.kind === 'delete',
    canDelete,
    deleteTarget,
    canCopy: Boolean(missing && draft && isAtRisk(draft)),
    readError: request ? undefined : draft?.feedback,
    editorReady: available && !missing,
    newNote: () => startDraft(),
    back() {
      discardEmptyDraft(selectedIdRef.current)
      setDictatedNoteSaved(false)
      setListNotice(null)
      setSelectedId(null)
    },
    copyNote,
    deleteFromList,
    isBusy: (id: string) => {
      const entry = drafts.get(id)
      return Boolean(entry?.request || entry?.pending)
    },
    select(id: string) {
      setDictatedNoteSaved(false)
      setListNotice(null)
      setSelectedId(id)
      const entry = drafts.get(id)
      if (instanceId && (!entry?.isNew || entry.pending))
        void run(instanceId, { kind: 'read', id }, Boolean(entry?.pending))
    },
    copyToDraft() {
      if (selected && draft) {
        startDraft(draft.text)
        updateDraft(selected, () => null)
      }
    },
    refresh() {
      setDeleteError(null)
      setListNotice(null)
      if (instanceId) void loadList(instanceId)
    },
    loadMore() {
      if (instanceId && currentList?.hasMore && !currentList.loading)
        void loadList(instanceId, notes.length)
    },
    deleteNote() {
      setDictatedNoteSaved(false)
      setListNotice(null)
      if (!selected || !canWrite || conflict || !draft) return
      if (draft.isNew && !draft.latest) {
        updateDraft(selected, () => null)
        setSelectedId(null)
        setListNotice('Note deleted.')
        return
      }
      if (instanceId && draft.latest)
        void run(instanceId, { kind: 'delete', id: selected, revision: draft.latest.revision })
    },
    editor: {
      text: draft?.text ?? '',
      feedback: request?.kind === 'delete' ? 'Deleting…' : draft?.feedback,
      saved: Boolean(draft?.saved),
      request: editorRequest,
      needsRead: Boolean(draft?.pending && (!request || request.kind === 'read')),
      conflict,
      overLimit,
      canSave,
      change(text: string) {
        setDictatedNoteSaved(false)
        setListNotice(null)
        if (selected) updateDraft(selected, (current) => ({ ...current, text, saved: false }))
      },
      save(againstLatest = false) {
        if (!canSave || !instanceId || !selected || !draft || (conflict && !againstLatest)) return
        setDictatedNoteSaved(false)
        setListNotice(null)
        const revision = (againstLatest ? draft.latest : draft.base)?.revision
        if (draft.isNew)
          void run(instanceId, { kind: 'create', id: selected, text: draft.text }, false, true)
        else if (revision !== undefined)
          void run(
            instanceId,
            { kind: 'update', id: selected, text: draft.text, revision },
            false,
            true,
          )
      },
      read() {
        if (instanceId && selected) void run(instanceId, { kind: 'read', id: selected }, true, true)
      },
      useSaved() {
        const latest = draft?.latest
        if (instanceId && selected && latest)
          updateDraft(selected, () => fromNote(latest, instanceId))
      },
    },
  }
}
