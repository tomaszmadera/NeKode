import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { constants, getPriority, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('./test.mjs', import.meta.url))

test('test script preserves file selection, full runs and failure exits', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'nekode-test-runner-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const config = join(root, 'vitest.config.mjs')
  writeFileSync(config, 'export default { test: { globals: true, include: ["*.test.js"] } }')
  writeFileSync(join(root, 'selected.test.js'), 'test("selected", () => expect(1).toBe(1))')
  writeFileSync(join(root, 'other.test.js'), 'test("other", () => expect(2).toBe(2))')
  let attempt = 0
  const run = (...args) => {
    const output = join(root, `result-${++attempt}.json`)
    const result = spawnSync(
      process.execPath,
      [
        runner,
        ...args,
        '--root',
        root,
        '--config',
        config,
        '--reporter=json',
        '--outputFile',
        output,
      ],
      { cwd: root, encoding: 'utf8', timeout: 30_000 },
    )
    assert.ifError(result.error)
    return { ...result, report: () => JSON.parse(readFileSync(output, 'utf8')) }
  }
  for (const args of [['selected.test.js'], ['--', 'selected.test.js']]) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    const report = result.report()
    assert.equal(report.numTotalTests, 1)
    assert.equal(report.testResults.length, 1)
    assert.equal(report.testResults[0].name, join(root, 'selected.test.js').replaceAll('\\', '/'))
  }
  const full = run()
  assert.equal(full.status, 0, full.stderr)
  assert.equal(full.report().numTotalTests, 2)

  writeFileSync(join(root, 'failure.test.js'), 'test("failure", () => expect(1).toBe(2))')
  const failed = run('--', 'failure.test.js')
  assert.equal(failed.status, 1, failed.stderr)
  assert.equal(failed.report().numFailedTests, 1)

  const missing = run('--', 'missing.test.js')
  assert.equal(missing.status, 1, missing.stderr)
})

test('Windows Vitest shares one worker limit across projects and watch reruns', {
  skip: process.platform !== 'win32',
}, (t) => {
  const repo = dirname(dirname(runner))
  const root = mkdtempSync(join(repo, '.runner-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  copyFileSync(join(repo, 'vitest.config.ts'), join(root, 'vitest.config.ts'))
  mkdirSync(join(root, 'scripts'))
  copyFileSync(join(repo, 'scripts/local-windows.mjs'), join(root, 'scripts/local-windows.mjs'))
  mkdirSync(join(root, 'src/renderer/src/test'), { recursive: true })
  writeFileSync(join(root, 'src/renderer/src/test/vitest-setup.ts'), '')
  mkdirSync(join(root, 'src/main'))
  const manifest = Array.from(
    { length: 8 },
    (_, i) => `src/${i < 6 ? 'main' : 'renderer'}/sample${i}.test.ts`,
  )
  for (const file of manifest) {
    writeFileSync(
      join(root, file),
      `
      import { test } from 'vitest'
      import { getPriority } from 'node:os'
      import { writeFileSync } from 'node:fs'
      test('sample', async () => {
        const start = Date.now()
        await new Promise(resolve => setTimeout(resolve, 350))
        writeFileSync('${file}.' + start + '.json', JSON.stringify({
          start, end: Date.now(), pid: process.pid, priority: getPriority(), file: '${file}'
        }))
      })
    `,
    )
  }
  writeFileSync(
    join(root, 'reporter.mjs'),
    `
    import { appendFileSync, writeFileSync } from 'node:fs'
    import { getPriority } from 'node:os'
    export default class Reporter {
      onInit(ctx) {
        this.ctx = ctx
        writeFileSync('runner.json', JSON.stringify({
          priority: getPriority(), pid: process.pid,
          limits: ctx.projects.map(project => project.config.maxWorkers)
        }))
      }
      onWatcherStart() {
        if (this.reran) return this.ctx.close()
        this.reran = true
        appendFileSync('${manifest[0]}', '\\n// rerun')
      }
    }
  `,
  )
  const parent = getPriority()
  function run(
    capacity,
    limit,
    args,
    envLimit = '',
    { denied = false, rerun = false, freeGiB = 12, ci = '' } = {},
  ) {
    writeFileSync(
      join(root, 'host.mjs'),
      `
      import os from 'node:os'
      import { syncBuiltinESMExports } from 'node:module'
      os.availableParallelism = () => ${capacity}
      os.freemem = () => ${freeGiB} * 1024 ** 3
      if (${denied}) os.setPriority = () => { throw new Error('test access denied') }
      syncBuiltinESMExports()
    `,
    )
    const result = spawnSync(
      process.execPath,
      ['--import', './host.mjs', runner, ...args, '--reporter=./reporter.mjs'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 45_000,
        env: { ...process.env, CI: ci, VITEST_MAX_WORKERS: envLimit },
      },
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr + result.stdout)
    const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'))
    const main = read('runner.json')
    assert.deepEqual(main.limits, [limit, limit])
    assert.equal(getPriority(), parent)
    if (!denied) assert.equal(main.priority, constants.priority.PRIORITY_BELOW_NORMAL)
    const samples = []
    for (const dir of ['src/main', 'src/renderer']) {
      for (const name of readdirSync(join(root, dir))) {
        if (!name.endsWith('.json')) continue
        const file = join(dir, name)
        samples.push(read(file))
        rmSync(join(root, file))
      }
    }
    const expected = rerun ? [...manifest, manifest[0]] : manifest
    assert.deepEqual(samples.map((s) => s.file).sort(), [...expected].sort())
    let peak = 0
    for (const sample of samples) {
      assert.notEqual(sample.pid, main.pid)
      if (!denied) assert.equal(sample.priority, constants.priority.PRIORITY_BELOW_NORMAL)
      const active = samples.filter((s) => s.start <= sample.start && sample.start < s.end)
      peak = Math.max(peak, new Set(active.map((s) => s.pid)).size)
    }
    t.diagnostic(
      JSON.stringify({ capacity, freeGiB, limit, args, envLimit, parent, main, peak, samples }),
    )
    assert.ok(peak >= 1 && peak <= limit)
    return result.stderr
  }
  assert.match(run(16, 6, ['--maxWorkers=12'], '', { ci: 'false' }), /maxWorkers.*6/)
  assert.match(run(16, 3, ['--maxWorkers=6'], '', { freeGiB: 5.75 }), /maxWorkers.*3/)
  run(16, 1, [], '', { freeGiB: 1.5, ci: '0' })
  assert.match(run(3, 2, ['--', 'sample'], '10'), /maxWorkers.*2/)
  run(16, 2, ['sample', '--maxWorkers=2'], '8')
  const { scripts } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  const watchArgs = scripts['test:watch'].split(' ').slice(2)
  run(16, 6, watchArgs)
  run(16, 6, [...watchArgs, '--', '--no-watch'])
  run(16, 1, [...watchArgs, '--watch'], '1', { rerun: true })
  assert.equal(run(3, 2, [], '', { denied: true }).match(/test access denied/g)?.length, 1)
})
