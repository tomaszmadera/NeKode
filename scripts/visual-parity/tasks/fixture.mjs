// Shared data of the task view pairs: the app reads it through the fixture plugin,
// the reference draws the same rows into the static Designs templates.
export const STATES = [
  { id: 'ideas', name: 'Ideas', group: 'backlog', order: 0 },
  { id: 'backlog', name: 'Backlog', group: 'backlog', order: 1 },
  { id: 'todo', name: 'Todo', group: 'unstarted', order: 2 },
  { id: 'in-progress', name: 'In progress', group: 'started', order: 3 },
  { id: 'done', name: 'Done', group: 'completed', order: 4 },
  { id: 'cancelled', name: 'Cancelled', group: 'cancelled', order: 5 },
]

const LONG_TITLE =
  'Sprawdzić, czy bardzo długi tytuł zadania z wieloma słowami nie wypycha priorytetu ani przycisków poza wiersz i czy na wąskim ekranie zawija się do kolejnych linii'

const task = (ref, stateId, title, rest = {}) => ({
  ref,
  stateId,
  title,
  description: '',
  priority: null,
  parent: '',
  comments: [],
  ...rest,
})

export const TASKS = [
  task(
    'HARNESS-278',
    'backlog',
    'harness-config-update: .agents/README.md nie jest aktualizowany i ma martwe odwołania',
    {
      priority: 'high',
      description:
        'Po aktualizacji konfiguracji plik .agents/README.md zostaje w starej wersji.\n\nOdwołania do usuniętych plików prowadzą donikąd. Aktualizacja powinna objąć także ten plik.',
    },
  ),
  task('HARNESS-277', 'backlog', LONG_TITLE, {
    priority: 'low',
    comments: [
      {
        author: 'Tomek',
        at: '2026-12-05T16:20:00Z',
        text: 'Powtarza się przy każdym projekcie na wersji 8.6.',
      },
    ],
  }),
  task('HARNESS-276', 'in-progress', 'Wdrożyć poprawki po audycie agent-harness 9.0.3 (D1-D19)', {
    priority: 'urgent',
    description:
      'Audyt wersji 9.0.3 wykazał 19 uwag, oznaczonych D1-D19.\n\nKażdą uwagę popraw albo opisz, dlaczego zostaje bez zmian. Na końcu uruchom pełną weryfikację.',
    comments: [
      {
        author: 'Tomek',
        at: '2026-12-05T09:12:00Z',
        text: 'Zacznij od D1-D6, bo blokują aktualizację w innych projektach.',
      },
      {
        author: 'agent.harness',
        at: '2026-12-05T18:47:00Z',
        text: 'D1-D6 poprawione, testy przechodzą.\nNastępny krok: D7.',
      },
    ],
  }),
  task('HARNESS-275', 'done', 'Zebrać uwagi D1-D19 w jedną listę', { parent: 'HARNESS-276' }),
  task('HARNESS-274', 'done', 'Uzgodnić kolejność poprawek', { parent: 'HARNESS-276' }),
  task('HARNESS-273', 'todo', 'Opisać nowy format konfiguracji', {
    priority: 'medium',
    parent: 'HARNESS-276',
  }),
  // A family of two levels in one status; the parents above stand in other statuses.
  task('HARNESS-272', 'todo', 'Podzielić testy na szybkie i pełne', {
    priority: 'medium',
    parent: 'HARNESS-269',
  }),
  task('HARNESS-271', 'todo', LONG_TITLE, { priority: 'low', parent: 'HARNESS-268' }),
  task('HARNESS-269', 'todo', 'Przyspieszyć testy', { priority: 'high' }),
  task('HARNESS-268', 'todo', 'Uruchamiać testy równolegle', { parent: 'HARNESS-269' }),
  task('HARNESS-270', 'cancelled', 'Przenieść szablony kart do osobnego repozytorium'),
]

const BLOCKERS = 'Laptop nie odpowiada przez SSH.'
export const LONG_BLOCKERS = [
  'Pierwsza',
  'Druga',
  'Trzecia',
  'Czwarta',
  'Piąta',
  'Szósta',
  'Siódma',
  'Ósma',
  'Dziewiąta',
  'Dziesiąta',
  'Jedenasta',
  'Dwunasta',
]
  .map((ordinal) => `${ordinal} linia przyczyny.`)
  .join('\n')

export const RECORDS = [
  {
    id: 'harness-276',
    title: 'Wdrożyć poprawki po audycie agent-harness 9.0.3 (D1-D19)',
    state: 'active',
    modified: '2026-12-05T18:47:00Z',
    done: 3,
    next: 'Poprawić uwagę D7.',
    steps: [
      'Sprawdzić repozytorium',
      'Uzgodnić kolejność poprawek',
      'Poprawić uwagi D1-D6',
      'Poprawić uwagi D7-D12 w skryptach aktualizacji i w dokumentacji',
      'Poprawić uwagi D13-D19',
      'Uruchomić pełną weryfikację',
    ],
    short: [
      'Repozytorium',
      'Kolejność',
      'Uwagi D1-D6',
      'Uwagi D7-D12',
      'Uwagi D13-D19',
      'Weryfikacja',
    ],
  },
  {
    id: 'harness-271',
    title: 'Zaktualizować agent-harness na laptopie',
    state: 'blocked',
    modified: '2026-12-04T15:20:00Z',
    done: 1,
    next: 'Uruchomić aktualizację na laptopie.',
    blockers: BLOCKERS,
    steps: ['Sprawdzić wersję na laptopie', 'Uruchomić aktualizację', 'Porównać konfigurację'],
    short: ['Wersja', 'Aktualizacja', 'Konfiguracja'],
  },
  {
    id: 'harness-275',
    title: 'Zebrać uwagi D1-D19 w jedną listę',
    state: 'completed',
    modified: '2026-12-04T10:32:00Z',
    done: 3,
    archived: true,
    steps: ['Przeczytać raport z audytu', 'Spisać uwagi', 'Usunąć powtórzenia'],
    short: ['Raport', 'Uwagi', 'Powtórzenia'],
  },
  {
    id: 'harness-272',
    title: 'Uporządkować szablony kart',
    state: 'active',
    modified: '2026-12-03T11:05:00Z',
    done: 0,
    steps: [],
    error: 'The field `current_step` is missing.',
  },
].map((record) => ({
  ...record,
  ref: record.id.toUpperCase(),
  path: `.agents/tasks/${record.archived ? 'archive/' : ''}${record.id}/task.md`,
}))

/** More steps than the timeline shows at once. */
const LONG_RECORD = {
  id: 'harness-277',
  ref: 'HARNESS-277',
  path: '.agents/tasks/harness-277/task.md',
  title: LONG_TITLE,
  state: 'active',
  modified: '2026-12-05T16:20:00Z',
  done: 5,
  next: 'Sprawdzić krok 6.',
  steps: Array.from({ length: 12 }, (_, i) => `Sprawdzić wiersz ${i + 1} na wąskim ekranie`),
  short: Array.from({ length: 12 }, (_, i) => `Wiersz ${i + 1}`),
}

export const PROFILES = ['Claude Code', 'Codex', 'Grok'].map((name) => ({
  id: name.toLowerCase().replace(' ', '-'),
  name,
  executable: { 'Claude Code': 'claude', Codex: 'codex', Grok: 'grok' }[name],
}))

// `mode` is what the fixture plugin answers; `records` is what the record source finds.
export const PROJECTS = [
  { id: 'ready', name: 'harness', tasks: TASKS, records: RECORDS, profiles: true },
  {
    id: 'blocked',
    name: 'harness-blocked',
    tasks: TASKS,
    records: RECORDS.map((record) =>
      record.id === 'harness-276'
        ? { ...record, state: 'blocked', blockers: LONG_BLOCKERS }
        : record,
    ),
    profiles: true,
  },
  { id: 'bare', name: 'harness-bare', tasks: TASKS, records: [], profiles: false },
  { id: 'long', name: 'harness-long', tasks: TASKS, records: [LONG_RECORD], profiles: false },
  { id: 'empty', name: 'harness-empty', tasks: [], records: [], profiles: false },
  { id: 'error', name: 'harness-error', tasks: null, records: null, profiles: false },
  { id: 'none', name: 'harness-none', tasks: undefined, records: undefined, profiles: false },
]
