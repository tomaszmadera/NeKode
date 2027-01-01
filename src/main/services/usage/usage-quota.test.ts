import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseUsageDocument, type UsageReport } from '@shared/contracts/usage-contract'
import { expect, it } from 'vitest'

it('isolates five direct subscriptions, failed requests and cancellation in one plugin process', async () => {
  const plugin = spawn(
    process.execPath,
    [resolve(__dirname, '../../../../scripts/fixtures/usage-quota.cjs')],
    { windowsHide: true },
  )
  const closed = once(plugin, 'close')
  const events = createInterface({ input: plugin.stderr })[Symbol.asyncIterator]()
  const lines = createInterface({ input: plugin.stdout })[Symbol.asyncIterator]()
  const send = (request: object) =>
    plugin.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...request })}\n`)
  const names = ['ChatGPT', 'Claude', 'Google AI', 'Grok', 'OpenCode Go']
  const ids = ['chatgpt', 'claude', 'google-ai', 'grok', 'opencode-go']
  function read(id: number, subscription: string, goKey = 'fixture-go') {
    send({
      method: id % 2 ? 'usage/read' : 'usage/refresh',
      id,
      params: { connectionId: `source-${id}`, config: { subscription, goKey } },
    })
  }
  try {
    read(99, 'OpenCode Go', 'slow')
    send({ method: '$/cancelRequest', params: { id: 99 } })
    expect((await events.next()).value).toBe('cancelled')
    for (const [id, name] of names.entries()) read(id, name)
    read(5, 'unknown')
    read(6, 'OpenCode Go', '')
    read(7, 'OpenCode Go', 'expired')
    read(8, 'OpenCode Go', 'blocked')
    read(9, 'OpenCode Go', 'invalid')
    const seen = new Set<number>()
    for (let i = 0; i < 10; i++) {
      const { value } = await lines.next()
      if (value === undefined) throw new Error('Usage Quota exited before sending every reply')
      expect(value).not.toMatch(/fixture-|private/)
      const { id, result, error } = JSON.parse(value)
      expect(seen.has(id)).toBe(false)
      seen.add(id)
      expect(id).toBeLessThan(10)
      if (id >= 5) {
        expect(error.data.code).toBe(
          ['config', 'config', 'auth', 'rate_limited', 'protocol'][id - 5],
        )
        if (id === 8) expect(error.data.retryAfterSeconds).toBe(90)
        continue
      }
      expect(error, names[id]).toBeUndefined()
      const [report] = parseUsageDocument(result.data).reports
      expect(report).toMatchObject({
        id: `source-${id}`,
        serviceId: 'usage-quota',
        subscriptions: [{ id: ids[id] }],
      })
      const available = report.metrics.filter((m) => m.state === 'available')
      expect(available.map((m) => m.usedPercent)).toEqual(id === 4 ? [55, 100, 2] : [(id + 1) * 11])
      expect(available.every((m) => m.resetsAt && m.subscriptionId === ids[id])).toBe(true)
      if (id === 2) expect(available.map((metric) => metric.id)).toEqual(['5h'])
    }
    for (const id of [10, 11, 12]) {
      read(id, 'Grok')
      const { value } = await lines.next()
      if (!value) throw new Error('Missing billing response')
      const reply = JSON.parse(value)
      expect(reply.id).toBe(id)
      if (id === 12) expect(reply.result.data.reports[0].metrics[0].usedPercent).toBe(0)
      else expect(reply.error.data.code).toBe('protocol')
    }
  } finally {
    plugin.stdin.end()
    await closed
  }
}, 20000)

it('preserves direct AGY quota groups, window IDs and unavailable readings', async () => {
  const plugin = spawn(
    process.execPath,
    [resolve(__dirname, '../../../../scripts/fixtures/usage-quota.cjs'), 'agy-groups'],
    { windowsHide: true },
  )
  const closed = once(plugin, 'close')
  const lines = createInterface({ input: plugin.stdout })[Symbol.asyncIterator]()
  const read = async (id: number) => {
    plugin.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'usage/read',
        params: { connectionId: 'old-google-source', config: { subscription: 'Google AI' } },
      })}\n`,
    )
    const { value } = await lines.next()
    if (!value) throw new Error('Usage Quota exited before sending the AGY reply')
    expect(value).not.toContain('private-')
    const reply = JSON.parse(value)
    expect(reply.id).toBe(id)
    return reply
  }
  const report = async (id: number): Promise<UsageReport> => {
    const { error, result } = await read(id)
    expect(error).toBeUndefined()
    return parseUsageDocument(result.data).reports[0]
  }

  try {
    const first = await report(1)
    expect(first).toMatchObject({
      id: 'old-google-source',
      serviceId: 'usage-quota',
      sourceKind: 'cli',
    })
    expect(first.subscriptions.map((group) => group.label)).toEqual([
      'Gemini Models',
      'Image Models',
    ])
    expect(first.metrics).toHaveLength(5)
    expect(first.metrics).toEqual([
      expect.objectContaining({
        id: 'weekly',
        subscriptionId: 'google-ai',
        usedPercent: 87.5,
        resetsAt: '2030-01-08T10:00:00.000Z',
      }),
      expect.objectContaining({
        id: '5h',
        subscriptionId: 'google-ai',
        usedPercent: 0,
        resetsAt: '2030-01-01T10:00:00.000Z',
      }),
      expect.objectContaining({ label: 'Image Models weekly', usedPercent: 0.5, resetsAt: null }),
      expect.objectContaining({ label: 'Image Models 5h', usedPercent: 100, resetsAt: null }),
      expect.objectContaining({ label: 'Image Models daily', usedPercent: 25, resetsAt: null }),
    ])
    const identities = (read: UsageReport) =>
      new Map(read.metrics.map(({ label, id, subscriptionId }) => [label, { id, subscriptionId }]))
    const reordered = await report(2)
    expect(reordered.subscriptions.map((group) => group.label)).toEqual([
      'Image Models',
      'Gemini Models',
    ])
    expect(identities(reordered)).toEqual(identities(first))

    const images = await report(3)
    expect(images.subscriptions).toEqual([
      { id: first.subscriptions[1].id, label: 'Image Generation Models' },
    ])
    expect(images.metrics.map(({ id }) => id)).toEqual(first.metrics.slice(2).map(({ id }) => id))

    const missing = await report(4)
    expect(missing.status).toBe('unavailable')
    expect(missing.metrics).toEqual([
      expect.objectContaining({ id: first.metrics[3].id, state: 'unavailable', usedPercent: null }),
    ])
    expect(await report(5)).toMatchObject({ status: 'unavailable', subscriptions: [], metrics: [] })
    const samePeriod = await report(6)
    const otherWindows = samePeriod.metrics.filter(
      (metric) => metric.subscriptionId !== 'google-ai',
    )
    expect(otherWindows.map(({ label, usedPercent }) => [label, usedPercent])).toEqual([
      ['Other Models weekly', 10],
      ['Other Models weekly', 20],
      ['Other Models Standard weekly', 30],
      ['Other Models Priority weekly', 40],
    ])
    const idsByValue = (reading: UsageReport) =>
      new Map(reading.metrics.map(({ usedPercent, id }) => [usedPercent, id]))
    expect(idsByValue(await report(7))).toEqual(idsByValue(samePeriod))
    const mixed = await report(8)
    expect(mixed.metrics.find(({ id }) => id === 'weekly')).toMatchObject({
      subscriptionId: 'google-ai',
      label: 'Gemini Models weekly',
      usedPercent: 87.5,
    })
    expect(mixed.metrics.find(({ label }) => label === 'Gemini weekly')).toMatchObject({
      id: expect.stringMatching(/^agy-/),
      usedPercent: 10,
    })
    const ambiguous = await report(9)
    expect(ambiguous.metrics).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^agy-/),
        subscriptionId: expect.stringMatching(/^agy-/),
        label: 'Gemini weekly',
        usedPercent: 10,
      }),
    ])
    const repeated = await report(10)
    expect(repeated.subscriptions.map(({ label }) => label)).toEqual(['Gemini', 'Image Models'])
    expect(repeated.metrics.map(({ label, usedPercent }) => [label, usedPercent])).toEqual([
      ['Gemini weekly', 10],
      ['Gemini daily', 25],
      ['Image Models weekly', 0.5],
      ['Image Models 5h', 100],
      ['Image Models daily', 25],
    ])
    expect(
      repeated.metrics.every(
        ({ id, subscriptionId }) => id !== 'weekly' && subscriptionId !== 'google-ai',
      ),
    ).toBe(true)
    expect(identities(await report(11))).toEqual(identities(repeated))
    const imageOnly = await report(12)
    const withEmptyAlias = await report(13)
    expect(withEmptyAlias.subscriptions).toEqual(imageOnly.subscriptions)
    expect(identities(withEmptyAlias)).toEqual(identities(imageOnly))
    expect(withEmptyAlias.metrics).toEqual([
      expect.objectContaining({ label: 'Image Models weekly', usedPercent: 60 }),
    ])
    const withGeminiWindow = await report(14)
    expect(withGeminiWindow.metrics).toEqual([
      expect.objectContaining({ id: imageOnly.metrics[0].id, usedPercent: 60 }),
      expect.objectContaining({ id: '5h', subscriptionId: 'google-ai', usedPercent: 0 }),
    ])
    const conflicting = await report(15)
    const conflictingReordered = await report(16)
    const expectedReadings = [
      ['Gemini Models weekly', 87.5],
      ['Gemini weekly', 10],
      ['Image Models 5h', 40],
    ]
    for (const reading of [conflicting, conflictingReordered]) {
      expect(reading.metrics.map(({ label, usedPercent }) => [label, usedPercent]).sort()).toEqual(
        expectedReadings,
      )
      for (const { id, subscriptionId } of reading.metrics) {
        expect(id).toMatch(/^agy-/)
        expect(subscriptionId).toMatch(/^agy-/)
      }
    }
    expect(identities(conflictingReordered)).toEqual(identities(conflicting))

    for (const [responseId, validPeriod, usedPercent, conflictingPeriod] of [
      [17, 'weekly', 87.5, '5h'],
      [19, '5h', 62.5, 'weekly'],
    ] as const) {
      const byPeriod = await report(responseId)
      const byPeriodReordered = await report(responseId + 1)
      for (const reading of [byPeriod, byPeriodReordered]) {
        const sharedGroup = reading.subscriptions.find(({ label }) => label === 'Gemini Models')
        expect(sharedGroup?.id).toMatch(/^agy-/)
        expect(reading.metrics).toHaveLength(3)
        expect(reading.metrics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: validPeriod,
              subscriptionId: 'google-ai',
              label: `Gemini ${validPeriod}`,
              usedPercent,
            }),
            expect.objectContaining({
              id: expect.stringMatching(/^agy-/),
              subscriptionId: sharedGroup?.id,
              label: `Gemini Models ${conflictingPeriod}`,
              usedPercent: 40,
            }),
            expect.objectContaining({
              id: expect.stringMatching(/^agy-/),
              subscriptionId: sharedGroup?.id,
              label: 'Gemini Models daily',
              usedPercent: 25,
            }),
          ]),
        )
      }
      expect(identities(byPeriodReordered)).toEqual(identities(byPeriod))
    }

    const split = await report(21)
    expect(split.metrics).toEqual([
      expect.objectContaining({ id: 'weekly', label: 'Gemini weekly', usedPercent: 87.5 }),
      expect.objectContaining({ id: '5h', label: 'Gemini Models 5h', usedPercent: 62.5 }),
    ])
    expect(split.subscriptions).toEqual([
      { id: split.metrics[0].subscriptionId, label: 'Gemini' },
      { id: split.metrics[1].subscriptionId, label: 'Gemini Models' },
    ])
    expect(split.metrics[0].subscriptionId).not.toBe(split.metrics[1].subscriptionId)
    expect(identities(await report(22))).toEqual(identities(split))

    const withFallback = await report(23)
    expect(withFallback.metrics.find(({ id }) => id === '5h')).toMatchObject({
      label: 'Gemini 5h',
      subscriptionId: 'google-ai',
      usedPercent: 20,
    })
    const withoutFallback = await report(24)
    expect(withoutFallback.metrics).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/^agy-/), label: 'Gemini Models 5h' }),
      expect.objectContaining({ id: 'weekly', subscriptionId: 'google-ai', usedPercent: 87.5 }),
    ])

    const alternate = await report(25)
    const alternateReordered = await report(26)
    for (const reading of [alternate, alternateReordered]) {
      expect(reading.metrics).toEqual([
        expect.objectContaining({
          id: expect.stringMatching(/^agy-/),
          subscriptionId: expect.stringMatching(/^agy-/),
          label: 'Gemini Models 5h',
          usedPercent: 40,
        }),
      ])
    }
    expect(identities(alternateReordered)).toEqual(identities(alternate))

    const historical = await report(27)
    const historicalReordered = await report(28)
    for (const reading of [historical, historicalReordered]) {
      expect(reading.metrics).toHaveLength(2)
      expect(reading.metrics.find(({ id }) => id === '5h')).toMatchObject({
        label: 'Gemini 5h',
        subscriptionId: 'google-ai',
        usedPercent: 20,
      })
      expect(reading.metrics.find(({ label }) => label === 'Gemini Models 5h')).toMatchObject({
        id: alternate.metrics[0].id,
        subscriptionId: alternate.metrics[0].subscriptionId,
        usedPercent: 40,
      })
    }
    expect(identities(historicalReordered)).toEqual(identities(historical))

    for (const [responseId, weeklyReported] of [
      [29, true],
      [31, false],
    ] as const) {
      const mixedOrigin = await report(responseId)
      const mixedOriginReordered = await report(responseId + 1)
      for (const reading of [mixedOrigin, mixedOriginReordered]) {
        const values = reading.metrics.map(({ label, usedPercent }) => [label, usedPercent]).sort()
        expect(values).toEqual([
          ['Gemini 5h', 20],
          ['Gemini Models 5h', 40],
          ...(weeklyReported ? [['Gemini Models weekly', 87.5]] : []),
        ])
        for (const { id, subscriptionId } of reading.metrics) {
          expect(id).toMatch(/^agy-/)
          expect(subscriptionId).toMatch(/^agy-/)
        }
        expect(reading.metrics.find(({ label }) => label === 'Gemini Models 5h')).toMatchObject({
          id: alternate.metrics[0].id,
          subscriptionId: alternate.metrics[0].subscriptionId,
        })
      }
      expect(identities(mixedOriginReordered)).toEqual(identities(mixedOrigin))
    }

    for (const [responseId, weeklyLabel, hasHistoricalShort, keepsPin] of [
      [33, 'Gemini gemini-weekly', false, false],
      [35, 'Gemini monthly', false, false],
      [37, 'Gemini gemini-weekly', true, true],
      [39, 'Gemini monthly', true, false],
    ] as const) {
      const byMetadata = await report(responseId)
      const byMetadataReordered = await report(responseId + 1)
      for (const reading of [byMetadata, byMetadataReordered]) {
        expect(reading.metrics).toHaveLength(hasHistoricalShort ? 3 : 2)
        expect(reading.metrics.find(({ label }) => label === weeklyLabel)).toMatchObject({
          id: expect.stringMatching(/^agy-/),
          usedPercent: 87.5,
        })
        expect(reading.metrics.find(({ label }) => label === 'Gemini Models 5h')).toMatchObject({
          id: alternate.metrics[0].id,
          subscriptionId: alternate.metrics[0].subscriptionId,
          usedPercent: 40,
        })
        if (hasHistoricalShort) {
          expect(reading.metrics.find(({ label }) => label === 'Gemini 5h')).toMatchObject({
            id: keepsPin ? '5h' : expect.stringMatching(/^agy-/),
            subscriptionId: keepsPin ? 'google-ai' : expect.stringMatching(/^agy-/),
            usedPercent: 20,
          })
        }
      }
      expect(identities(byMetadataReordered)).toEqual(identities(byMetadata))
    }
    expect((await read(41)).error.data.code).toBe('auth')
  } finally {
    plugin.stdin.end()
    await closed
  }
}, 20000)
