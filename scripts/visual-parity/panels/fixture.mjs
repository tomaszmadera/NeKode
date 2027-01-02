// Shared data of the panel pairs. The app reads it through the fixture plugins, the notes file
// and its own API; the reference draws the same data into the static Designs templates.
const container = (name, image, state, tone, status, ports = []) => ({
  id: name,
  title: name,
  subtitle: `${image} - ${status}`,
  status: { label: state, tone },
  badges: ports.map((port) => ({ label: String(port), href: `http://localhost:${port}` })),
  actions: state.startsWith('running')
    ? [
        { id: 'stop', label: 'Stop', icon: 'stop' },
        { id: 'restart', label: 'Restart', icon: 'restart' },
      ]
    : [{ id: 'start', label: 'Start', icon: 'play' }],
})
const group = (title, items) => ({
  id: `group:${title}`,
  title,
  actions:
    title === 'Standalone'
      ? []
      : [
          { id: 'start-all', label: 'Start all', icon: 'play' },
          { id: 'stop-all', label: 'Stop all', icon: 'stop' },
          { id: 'restart-all', label: 'Restart all', icon: 'restart' },
        ],
  items,
})

const SECTIONS = [
  group('demo-shop', [
    container(
      'demo-shop-api',
      'demo-shop/api:dev',
      'running (healthy)',
      'ok',
      'Up 3 hours (healthy)',
      [3000],
    ),
    container('demo-shop-cache', 'redis:8-alpine', 'running', 'ok', 'Up 3 hours', [6379]),
    container('demo-shop-worker', 'demo-shop/worker:dev', 'exited', 'neutral', 'Exited (137)'),
  ]),
  group('reports', [
    container('reports-db', 'postgres:16', 'exited', 'neutral', 'Exited (0) 2 days ago'),
    container(
      'reports-web',
      'nginx:1.29',
      'running (unhealthy)',
      'warning',
      'Up 26 minutes (unhealthy)',
      [8081],
    ),
  ]),
  group('Standalone', [
    container('mailpit', 'axllent/mailpit:v1.27', 'running', 'ok', 'Up 3 hours', [1025, 8025]),
  ]),
]
const LONG = 'bardzo-dluga-nazwa-projektu-compose-z-wieloma-uslugami-i-srodowiskiem-testowym'

/** Views of the Docker plugin, by the name that a case uses. */
export const VIEWS = {
  normal: {
    summary: {
      text: 'Docker 4/6',
      tone: 'warning',
      short: '4/6 running',
      tooltip: '1 unhealthy',
    },
    sections: SECTIONS,
  },
  healthy: {
    summary: { text: 'Docker 2/3', tone: 'neutral', short: '2/3 running' },
    sections: [SECTIONS[0]],
  },
  stale: {
    summary: { text: 'Docker 2/3', tone: 'neutral', short: '2/3 running' },
    notice: { text: 'Last refresh failed: docker ps did not answer in 10 s.', tone: 'warning' },
    sections: [SECTIONS[0]],
  },
  unavailable: {
    summary: { text: 'Docker unavailable', tone: 'neutral', short: 'Unavailable' },
    notice: { text: 'Docker daemon is not running', tone: 'neutral' },
    sections: [],
    emptyText: 'Start Docker. The list loads by itself.',
  },
  error: {
    summary: { text: 'Docker unavailable', tone: 'error', short: 'Unavailable' },
    notice: { text: 'Set either Docker context or Docker host, not both.', tone: 'error' },
    sections: [],
    emptyText: 'Change it in App Settings, Plugins.',
  },
  empty: {
    summary: { text: 'Docker 0', tone: 'neutral', short: '0 containers' },
    sections: [],
    emptyText: 'No containers.',
  },
  // More rows than the window, a name without a place to break and many ports.
  long: {
    summary: { text: 'Docker 24/24', tone: 'ok', short: '24/24 running' },
    sections: [
      group(
        LONG,
        Array.from({ length: 24 }, (_, i) =>
          container(
            i === 0 ? `${LONG}-serwis-zamowien-1` : `serwis-${i}`,
            `registry.example.com/zespol/${i === 0 ? LONG : 'serwis'}:2026.12.24`,
            'running',
            'ok',
            'Up 3 hours',
            i === 0 ? [3000, 3001, 3002, 3003, 3004, 3005, 3006] : [4000 + i],
          ),
        ),
      ),
    ],
  },
}

const limit = (id, label, percent, resetMinutes, ageMinutes, weekly = false) => ({
  id,
  label,
  percent,
  resetMinutes,
  ageMinutes,
  weekly,
})
const HOUR = 60
const DAY = 24 * HOUR
export const SUBSCRIPTIONS = [
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    limits: [
      limit('chatgpt-5h', 'ChatGPT 5h', 23, HOUR + 5, 1),
      limit('chatgpt-weekly', 'ChatGPT weekly', 99, 4 * DAY + 9 * HOUR + 30, 2 * HOUR, true),
    ],
  },
  {
    id: 'google-ai',
    label: 'Google AI',
    limits: [
      limit('google-ai-5h', 'Google AI 5h', 57, HOUR + 48, 30),
      limit('google-ai-weekly', 'Google AI weekly', 42, 4 * DAY + 14 * HOUR + 30, 1, true),
    ],
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    limits: [
      limit('opencode-go-5h', 'OpenCode Go 5h', 8, HOUR + 52, 2 * HOUR),
      limit('opencode-go-weekly', 'OpenCode Go weekly', 5, 5 * DAY + 6 * HOUR + 30, 120, true),
      limit('opencode-go-monthly', 'OpenCode Go monthly', 55, 15 * DAY + 5 * HOUR + 30, 120),
    ],
  },
]
export const READINGS = { subscriptions: SUBSCRIPTIONS, fails: ['chatgpt-weekly'] }

export const USAGE_SETTINGS = {
  connections: [
    {
      id: 'pdh',
      label: 'PDH',
      serviceId: 'panel-usage',
      adapterId: 'panel-usage',
      enabled: true,
      config: {},
    },
  ],
  pin: { connectionId: 'pdh', metricId: 'chatgpt-5h' },
  export: { enabled: false, path: null },
}

const noteId = (n) => `20d854cc-4720-42cc-8a11-${String(n).padStart(12, '0')}`
/** Newest first, as Quick notes keeps them. */
export const NOTES = [
  ['GPT-6.3-Astra medium', '2026-12-22'],
  ['- czy to zadanie warto zrealizować? Co zmieni się dla użytkownika?', '2026-12-19'],
  ['Zrób commit całego worktree, bump, push i sprawdź CI.', '2026-12-16'],
  ['> Proszę przejrzyj porządnie sesję\ni wypisz, co zostało do zrobienia.', '2026-12-16'],
  ['This repo is full of low-signal unit tests. Find the ones worth deleting.', '2026-12-14'],
].map(([text, day], i) => ({
  id: noteId(i + 1),
  text,
  revision: 1,
  createdAt: Date.parse(`${day}T12:00:00Z`),
}))
export const MANY_NOTES = Array.from({ length: 30 }, (_, i) => ({
  ...NOTES[i % NOTES.length],
  id: noteId(i + 1),
  createdAt: NOTES[0].createdAt - i * 3_600_000,
}))

export const NOTIFICATIONS = [
  { kind: 'success', title: 'Quick notes', message: 'Note copied' },
  {
    kind: 'info',
    title: 'Example',
    message: 'Node v24.11.0 found in the local environment.',
  },
  {
    kind: 'error',
    title: 'Example',
    message: 'ai/run failed (timeout): the AI profile did not answer in 60 s.',
  },
]
export const LONG_NOTIFICATIONS = [
  {
    kind: 'error',
    title: 'Bardzo długa nazwa wtyczki, która nie mieści się w jednym wierszu powiadomienia',
    message:
      'Nie udało się odczytać pliku /home/tomek/projekty/bardzo-dluga-nazwa-katalogu/bez-miejsca-na-zlamanie-wiersza/konfiguracja.json, bo nie istnieje. Sprawdź ścieżkę w ustawieniach wtyczki i spróbuj jeszcze raz.',
  },
  NOTIFICATIONS[0],
]
export const MANY_NOTIFICATIONS = Array.from({ length: 24 }, (_, i) => NOTIFICATIONS[i % 3])

const TRANSCRIPT = 'Sprawdź jeszcze, czy karty na pulpicie mieszczą się przy 390 px, i dopisz test.'
export const TRANSCRIPTS = { short: TRANSCRIPT, long: Array(8).fill(TRANSCRIPT).join(' ') }

export const WSL = {
  distributions: ['Ubuntu-24.04', 'Debian'],
  directories: [
    '/home/tomek/projects/gerde.pl',
    '/home/tomek/projects/invoices',
    '/home/tomek/projects/invoices-api',
    '/home/tomek/projects/broken-start',
    '/home/tomek/notes',
    '/srv/www',
  ],
}

export const NEW_ACTION = {
  scope: 'project',
  projectId: 'ready',
  title: 'Check',
  icon: null,
  group: null,
  command: 'node --version',
  cwd: null,
  runMode: 'background',
  confirm: false,
  sortOrder: 0,
}
