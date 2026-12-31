import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseUsageDocument } from '@shared/contracts/usage-contract'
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
