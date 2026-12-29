import { describe, expect, it } from 'vitest'
import { ViewError, validateView, viewHasAction, viewHasLink } from './view'

const item = (overrides: Record<string, unknown> = {}) => ({ id: 'c1', title: 'web', ...overrides })
const view = (overrides: Record<string, unknown> = {}) => ({
  summary: { text: 'Docker 1/1', tone: 'ok' },
  sections: [{ id: 'project:a', title: 'a', items: [item()] }],
  ...overrides,
})
const rejects = (raw: unknown) => {
  try {
    validateView(raw)
  } catch (error) {
    expect(error).toBeInstanceOf(ViewError)
    return (error as Error).message
  }
  throw new Error('view was accepted')
}

describe('validateView', () => {
  it('accepts a full view', () => {
    const parsed = validateView(
      view({
        summary: { text: 'Docker 1/1', tone: 'ok', short: '1/1 running', tooltip: 'ok' },
        notice: { text: 'Last refresh failed', tone: 'warning' },
        emptyText: 'None',
        sections: [
          {
            id: 'project:a',
            title: 'a',
            actions: [{ id: 'stop-all', label: 'Stop all', icon: 'stop' }],
            items: [
              item({
                subtitle: 'nginx - Up',
                status: { label: 'running', tone: 'ok' },
                badges: [{ label: '8080', href: 'http://localhost:8080' }],
                actions: [{ id: 'stop', label: 'Stop', icon: 'stop' }],
                busy: false,
              }),
            ],
          },
        ],
      }),
    )
    expect(parsed.summary?.short).toBe('1/1 running')
    expect(parsed.sections[0].items[0].badges?.[0].href).toBe('http://localhost:8080')
  })

  it('enforces text limits, tones, ids and counts', () => {
    expect(rejects(view({ summary: { text: 'x'.repeat(41), tone: 'ok' } }))).toContain(
      'summary.text',
    )
    expect(rejects(view({ summary: { text: 'x', tone: 'ok', short: 'x'.repeat(41) } }))).toContain(
      'summary.short',
    )
    expect(rejects(view({ summary: { text: 'x', tone: 'blue' } }))).toContain('summary.tone')
    expect(rejects(view({ notice: { text: 'x'.repeat(201), tone: 'ok' } }))).toContain(
      'notice.text',
    )
    expect(rejects(view({ sections: [{ id: 'a b', title: 'a', items: [] }] }))).toContain(
      'id must match',
    )
    expect(
      rejects(
        view({
          sections: Array.from({ length: 51 }, (_, i) => ({ id: `s${i}`, title: 's', items: [] })),
        }),
      ),
    ).toContain('at most 50 sections')
    expect(
      rejects(
        view({
          sections: [
            {
              id: 'a',
              title: 'a',
              items: Array.from({ length: 300 }, (_, i) => item({ id: `a${i}` })),
            },
            {
              id: 'b',
              title: 'b',
              items: Array.from({ length: 201 }, (_, i) => item({ id: `b${i}` })),
            },
          ],
        }),
      ),
    ).toContain('at most 500 items')
    expect(
      rejects(view({ sections: [{ id: 'a', title: 'a', items: [item(), item()] }] })),
    ).toContain('unique')
    expect(
      rejects(
        view({ sections: [{ id: 'a', title: 'a', items: [item({ title: 'x'.repeat(121) })] }] }),
      ),
    ).toContain('title')
    expect(
      rejects(
        view({
          sections: [
            {
              id: 'a',
              title: 'a',
              items: [
                item({
                  actions: Array.from({ length: 7 }, (_, i) => ({ id: `x${i}`, label: 'X' })),
                }),
              ],
            },
          ],
        }),
      ),
    ).toContain('at most 6 actions')
    expect(
      rejects(
        view({
          sections: [
            {
              id: 'a',
              title: 'a',
              items: [item({ actions: [{ id: 'x', label: 'X', icon: 'bolt' }] })],
            },
          ],
        }),
      ),
    ).toContain('icon')
    expect(rejects(view({ extra: 1 }))).toContain('unknown field "extra"')
  })

  it('rejects any badge link that is not http or https', () => {
    for (const href of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@host/'])
      expect(
        rejects(
          view({
            sections: [{ id: 'a', title: 'a', items: [item({ badges: [{ label: 'x', href }] })] }],
          }),
        ),
      ).toContain('href')
  })
})

describe('view lookups', () => {
  const parsed = validateView(
    view({
      sections: [
        {
          id: 'project:a',
          title: 'a',
          actions: [{ id: 'stop-all', label: 'Stop all' }],
          items: [
            item({
              actions: [{ id: 'stop', label: 'Stop' }],
              badges: [{ label: '80', href: 'http://localhost:80' }],
            }),
          ],
        },
      ],
    }),
  )
  it('finds actions only on their own target', () => {
    expect(viewHasAction(parsed, 'stop', 'c1')).toBe(true)
    expect(viewHasAction(parsed, 'stop-all', 'project:a')).toBe(true)
    expect(viewHasAction(parsed, 'stop-all', 'c1')).toBe(false)
    expect(viewHasAction(parsed, 'start', 'c1')).toBe(false)
    expect(viewHasAction(null, 'stop', 'c1')).toBe(false)
  })
  it('finds links of the view', () => {
    expect(viewHasLink(parsed, 'http://localhost:80')).toBe(true)
    expect(viewHasLink(parsed, 'http://example.com')).toBe(false)
  })
})
