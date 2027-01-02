// Quota readings of the visual parity capture, as old as readings.json says. Nothing is read
// from a provider. A manual refresh fails for the metrics that the file lists in `fails`. While
// a file named `down` is beside it, every read fails.
'use strict'

const { existsSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

function usage(method, { connectionId, refreshSubscriptions }) {
  const file = JSON.parse(readFileSync(path.join(__dirname, 'readings.json'), 'utf8'))
  const subscriptions = file.subscriptions.filter(
    ({ id }) => !refreshSubscriptions || refreshSubscriptions.includes(id),
  )
  const now = Date.now()
  // A refresh reads new values; a failed limit has none, so the app keeps the earlier one.
  const live = method === 'usage/refresh'
  const failed = live ? file.fails : []
  const metrics = subscriptions.flatMap(({ id, limits }) =>
    limits
      .filter((limit) => !failed.includes(limit.id))
      .map((limit) => {
        // Half a minute more, so the shown minutes stay the same during the capture.
        const resetsAt = now + limit.resetMinutes * MINUTE - MINUTE / 2
        return {
          id: limit.id,
          label: limit.label,
          subscriptionId: id,
          kind: 'window',
          state: 'available',
          observedAt: new Date(now - (live ? 0 : limit.ageMinutes) * MINUTE).toISOString(),
          usedPercent: limit.percent,
          resetsAt: new Date(resetsAt).toISOString(),
          ...(limit.weekly ? { periodStart: new Date(resetsAt - 7 * DAY).toISOString() } : {}),
        }
      }),
  )
  const data = {
    schemaVersion: 2,
    reports: [
      {
        id: connectionId,
        serviceId: 'panel-usage',
        label: 'PDH',
        sourceKind: 'api',
        status: 'available',
        subscriptions: subscriptions.map(({ id, label }) => ({ id, label })),
        metrics,
      },
    ],
  }
  const result = { data, refreshableSubscriptions: subscriptions.map(({ id }) => id) }
  if (method === 'usage/refresh') {
    const status = (failed) =>
      failed ? { status: 'failed', errorCode: 'network' } : { status: 'succeeded' }
    result.refresh = {
      status: 'partial',
      requestId: 'request-1',
      measurementId: 'measurement-1',
      reportId: 'report-1',
      sources: subscriptions.map(({ id, limits }) => ({
        sourceId: id,
        status: 'succeeded',
        windows: limits.map((limit) => ({
          metricId: limit.id,
          ...status(failed.includes(limit.id)),
        })),
      })),
    }
  }
  return result
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'exit') process.exit(0)
  if (id === undefined) return
  if (method === 'initialize') send({ id, result: { apiVersion: 3 } })
  else if (method.startsWith('usage/') && existsSync(path.join(__dirname, 'down')))
    send({ id, error: { code: -32000, message: 'down', data: { code: 'network' } } })
  else if (method.startsWith('usage/')) send({ id, result: usage(method, params) })
  else send({ id, result: {} })
})
