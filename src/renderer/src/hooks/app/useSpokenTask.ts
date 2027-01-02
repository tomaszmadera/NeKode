import type { AppNotificationInput } from '@shared/contracts/notifications-contract'
import {
  NOTIFICATION_MESSAGE_MAX,
  NOTIFICATION_TITLE_MAX,
} from '@shared/contracts/notifications-contract'
import type { AppApi, KanbanCreateInput, KanbanState, ProjectInfo } from '@shared/ipc-contract'
import { LOCAL_FILE_ADAPTER_ID } from '@shared/ipc-contract'
import { useCallback, useEffect, useRef, useState } from 'react'
import { runAiDictation, useAiDictationProfile } from '../../components/kanban/ai-dictation-run'
import type { SpokenTranscript } from '../../components/kanban/KanbanBoard'
import { writeFailureMessage } from '../../components/kanban/kanban-board-logic'
import {
  type SpokenTaskControl,
  type SpokenTaskPhase,
  TASK_ALREADY_ADDED,
} from '../../components/kanban/SpokenTaskButtons'
import { useOwnDictationTake } from '../../components/kanban/useOwnDictationTake'
import type { NotificationAction } from '../../components/notifications/useNotificationActions'
import { spokenDictationError } from '../../lib/dictation/error-message'
import { dictationBusyReason, dictationPlace } from '../../lib/dictation/place'
import { shorten } from '../../lib/shorten'
import type { DesktopDictationControl } from '../useDesktopDictation'
import type { UseDictationReturn } from '../useDictation'

// Task from the toolbar microphone (spec kanban-ai-dictation, NEKODE-277): one
// take, one AI run and one `kanban:createItem`, without the form. All three
// belong to the app shell, so they outlive the board, its tab and its project
// view. The task goes to the project and the source where the recording started.

const SOURCE_CHANGED = 'The task source of this project changed during the dictation.'
const WORDS_KEPT = 'Your words are kept.'

interface Source {
  adapterId: string | null
  /** Adapter and values; main never returns secrets here. */
  key: string
}

interface Job {
  requestId: string
  project: Pick<ProjectInfo, 'id' | 'name'>
  todo: KanbanState
  source: Promise<Source>
  /** Changes with each saved change of the source, also of a secret. */
  version: number
  transcript: string | null
  aiRunning: boolean
  /** The create request is on its way: too late to cancel. */
  sent: boolean
}

export interface UseSpokenTaskOptions {
  app: Pick<AppApi, 'ai' | 'state' | 'kanban' | 'dictation'>
  dictation: UseDictationReturn
  desktopDictation: DesktopDictationControl
  projects: readonly ProjectInfo[]
  boundProjectIds: ReadonlySet<string>
  /** Project whose task list is on screen; null on any other tab. */
  shownProjectId: string | null
  /** Todo of the shown board: null without one, undefined until it loads. */
  todo: KanbanState | null | undefined
  /** Source versions of useKanbanHome. */
  versions: Readonly<Record<string, number>>
  /** A settings window is open: closing it can have changed what applies. */
  settingsOpen: boolean
  /** Short message of the app shell. */
  notify: (text: string) => void
  showNotification: (input: AppNotificationInput, action?: NotificationAction) => Promise<void>
  /** Last resort when a notification cannot be shown. */
  reportError: (text: string) => void
  /** The board of the project loads again, with the new task. */
  reloadBoard: (projectId: string) => void
  /** Closes open windows and shows the task list of the project. */
  openBoard: (projectId: string) => void
}

export interface UseSpokenTaskReturn {
  control: SpokenTaskControl
  /** Transcript that waits for the New task form of a project. */
  spoken: (SpokenTranscript & { projectId: string }) | null
}

/** Why no take can start: the settings of the local method or of the provider say so. */
async function readUnavailable(app: UseSpokenTaskOptions['app']): Promise<string | null> {
  const active = await app.dictation.getActiveProvider()
  const off =
    active === 'openwhispr'
      ? (await app.dictation.getSettings())?.enabled === false
      : (await app.dictation.providersList()).some(
          ({ id, configured }) => id === active && !configured,
        )
  return off
    ? 'Dictation is not available. Check the microphone and App Settings > Dictation.'
    : null
}

function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`
}

export function useSpokenTask(options: UseSpokenTaskOptions): UseSpokenTaskReturn {
  const { app, dictation, desktopDictation, projects, boundProjectIds, shownProjectId } = options
  const { todo, versions, settingsOpen } = options
  const [phase, setPhase] = useState<SpokenTaskPhase>('idle')
  const [spoken, setSpoken] = useState<UseSpokenTaskReturn['spoken']>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const job = useRef<Job | null>(null)
  const latest = useRef(options)
  latest.current = options

  const profile = useAiDictationProfile(app, shownProjectId)
  const { refresh: refreshProfile } = profile
  const wasSettingsOpen = useRef(false)
  useEffect(() => {
    if (wasSettingsOpen.current && !settingsOpen) refreshProfile()
    wasSettingsOpen.current = settingsOpen
  }, [settingsOpen, refreshProfile])
  useEffect(() => {
    if (settingsOpen) return
    let current = true
    readUnavailable(app).then(
      (reason) => {
        if (current) setUnavailable(reason)
      },
      // The take itself reports what is wrong with the provider.
      () => {
        if (current) setUnavailable(null)
      },
    )
    return () => {
      current = false
    }
  }, [app, settingsOpen])

  const active = phase !== 'idle'
  const { hold } = dictation
  useEffect(() => (active ? hold?.('board-toolbar') : undefined), [active, hold])

  function end(): void {
    job.current = null
    setPhase('idle')
  }

  async function readSource(projectId: string): Promise<Source> {
    const { adapterId, values } = await app.kanban.getConfig(projectId)
    return { adapterId, key: JSON.stringify([adapterId, Object.entries(values).sort()]) }
  }

  function show(input: AppNotificationInput, action?: NotificationAction, kept = ''): void {
    const { showNotification } = latest.current
    showNotification(input, action).catch((cause: unknown) => {
      console.error('[spoken-task] Cannot show the notification:', cause)
      latest.current.reportError(
        `${input.title}: ${input.message}${kept && ` ${WORDS_KEPT} ${kept}`}`,
      )
    })
  }

  function fail(own: Job, reason: string): void {
    if (job.current !== own) return
    end()
    const { transcript, project } = own
    show(
      {
        kind: 'error',
        title: shorten(`Task not added in ${project.name}`, NOTIFICATION_TITLE_MAX),
        message: shorten(sentence(reason.trim()), NOTIFICATION_MESSAGE_MAX),
      },
      transcript === null
        ? undefined
        : {
            label: 'Open in New task',
            note: WORDS_KEPT,
            run: () => openTranscript(project, transcript),
          },
      transcript ?? '',
    )
  }

  async function add(own: Job, transcript: string): Promise<void> {
    own.transcript = transcript
    setPhase('writing')
    const isCurrent = (): boolean => job.current === own
    const { id: projectId, name } = own.project
    let failure = 'AI Dictation failed.'
    try {
      own.aiRunning = true
      const answer = await runAiDictation(
        app,
        projectId,
        { title: '', description: '', transcript },
        own.requestId,
        isCurrent,
      )
      own.aiRunning = false
      if (!isCurrent()) return
      if (answer === null) {
        fail(own, 'The AI answer has an unexpected format.')
        return
      }
      failure = 'Could not create the task.'
      const source = await own.source
      const isSameSource = async (): Promise<boolean> =>
        (await readSource(projectId)).key === source.key &&
        (latest.current.versions[projectId] ?? 0) === own.version
      let revision: number | undefined
      if (source.adapterId === LOCAL_FILE_ADAPTER_ID && (await isSameSource())) {
        // A write to the task file needs the revision last read.
        revision = (await app.kanban.listBoard(projectId)).revision
      }
      const isSame = await isSameSource()
      if (!isCurrent()) return
      if (!isSame) {
        fail(own, SOURCE_CHANGED)
        return
      }
      const input: KanbanCreateInput = { title: answer.title, stateRef: own.todo.id }
      if (answer.description.trim() !== '') input.description = answer.description
      own.sent = true
      setPhase('adding')
      const created = await (revision === undefined
        ? app.kanban.createItem(projectId, input)
        : app.kanban.createItem(projectId, input, revision))
      if (!isCurrent()) return
      end()
      latest.current.reloadBoard(projectId)
      show({
        kind: 'success',
        title: shorten(`Task added to ${own.todo.name} in ${name}`, NOTIFICATION_TITLE_MAX),
        message: shorten(`${created.ref} ${created.title}`, NOTIFICATION_MESSAGE_MAX),
      })
    } catch (cause) {
      fail(own, writeFailureMessage(cause, failure))
    }
  }

  const take = useOwnDictationTake(
    dictation,
    'kanban-task-ai',
    (_field, text) => {
      const own = job.current
      if (own === null) return
      if (text.trim() === '') fail(own, 'No speech detected.')
      else void add(own, text)
    },
    (result) => {
      const own = job.current
      if (own === null) return
      if (result?.outcome === 'cancelled') end()
      else if (result === null || result.error === null)
        fail(
          own,
          result?.outcome === 'no-speech' || result?.outcome === 'success'
            ? 'No speech detected.'
            : 'Dictation failed.',
        )
      else if (result.error === 'recording-failure')
        fail(own, 'The microphone stopped working. Check it, then dictate again.')
      else fail(own, spokenDictationError(result.error, 'dictating a task', result.providerId))
    },
  )

  // Stop can come while the microphone still starts, so it waits for the recording.
  const { recording, stop: stopTake } = take
  // biome-ignore lint/correctness/useExhaustiveDependencies: one stop per recording; the callback is new on every render.
  useEffect(() => {
    if (phase === 'writing' && recording) stopTake()
  }, [phase, recording])

  // Away from the board nobody sees the recording, so it ends there (rule 4).
  useEffect(() => {
    if (phase === 'recording' && job.current?.project.id !== shownProjectId) setPhase('writing')
  }, [phase, shownProjectId])

  function abandon(): void {
    const own = job.current
    if (own === null) return
    end()
    if (own.aiRunning) void app.ai.cancel(own.requestId).catch(() => undefined)
    take.cancel()
  }
  const abandonRef = useRef(abandon)
  abandonRef.current = abandon
  useEffect(() => () => abandonRef.current(), [])

  // A removed project takes its dictation and its waiting transcript with it.
  useEffect(() => {
    const own = job.current
    if (own !== null && !projects.some(({ id }) => id === own.project.id)) abandonRef.current()
  }, [projects])
  useEffect(() => {
    if (spoken !== null && !boundProjectIds.has(spoken.projectId))
      spoken.settle('This project has no task list. Choose one first.')
  }, [spoken, boundProjectIds])

  const waiting = useRef(false)
  const openTranscript = useCallback(
    async (project: Job['project'], text: string): Promise<boolean> => {
      const { notify, openBoard, ...now } = latest.current
      if (waiting.current) return false
      const place = dictationPlace(now.dictation)
      const refusal = !now.projects.some(({ id }) => id === project.id)
        ? `${project.name} is no longer in NeKode.`
        : !now.boundProjectIds.has(project.id)
          ? `${project.name} has no task list. Choose one first.`
          : place === 'new-task'
            ? dictationBusyReason(place)
            : null
      if (refusal !== null) {
        notify(refusal)
        return false
      }
      waiting.current = true
      openBoard(project.id)
      const reason = await new Promise<string | null>((resolve) => {
        setSpoken({ projectId: project.id, text, settle: resolve })
      })
      waiting.current = false
      setSpoken(null)
      if (reason !== null) latest.current.notify(reason)
      return reason === null
    },
    [],
  )

  const off =
    desktopDictation.selected === true
      ? 'Dictation here does not work with the OpenWhispr desktop shortcut. Choose another provider in App Settings > Dictation.'
      : desktopDictation.selected === null
        ? (desktopDictation.disabledReason ?? 'Checking dictation settings...')
        : (unavailable ??
          profile.reason ??
          (todo === null ? 'This board has no Todo column. Use New task instead.' : null))

  function toggle(): void {
    if (phase === 'recording') {
      setPhase('writing')
      return
    }
    if (phase !== 'idle') return
    const place = dictationPlace(dictation)
    const refusal = off ?? (place === null ? null : dictationBusyReason(place))
    if (refusal !== null) {
      options.notify(refusal)
      return
    }
    const project = projects.find(({ id }) => id === shownProjectId)
    if (project === undefined || !todo || !take.start('description')) return
    const source = readSource(project.id)
    // Handled where it is awaited; a cancelled dictation never gets there.
    source.catch(() => undefined)
    job.current = {
      requestId: crypto.randomUUID(),
      project: { id: project.id, name: project.name },
      todo,
      source,
      version: versions[project.id] ?? 0,
      transcript: null,
      aiRunning: false,
      sent: false,
    }
    setPhase('recording')
  }

  return {
    control: {
      phase,
      seconds: recording ? dictation.durationSeconds : 0,
      off,
      subscribeLevel: dictation.subscribeLevel,
      toggle,
      cancel() {
        if (job.current?.sent) options.notify(TASK_ALREADY_ADDED)
        else abandon()
      },
    },
    spoken,
  }
}
