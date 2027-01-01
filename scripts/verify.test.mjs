import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { expandScript } from './verify.mjs'

const verify = fileURLToPath(new URL('./verify.mjs', import.meta.url))

test('expands nested pnpm run steps in order and keeps other steps', () => {
  const scripts = {
    lint: 'biome check .',
    'typecheck:node': 'tsc -p a.json',
    'typecheck:web': 'tsc -p b.json',
    typecheck: 'pnpm run typecheck:node && pnpm run typecheck:web',
    verify: 'pnpm run lint && pnpm run typecheck && node scripts/test.mjs',
  }
  assert.deepEqual(expandScript(scripts, 'verify'), [
    'biome check .',
    'tsc -p a.json',
    'tsc -p b.json',
    'node scripts/test.mjs',
  ])
})

test('rejects an unknown script and a cycle', () => {
  assert.throws(() => expandScript({}, 'missing'), /unknown package.json script: missing/)
  assert.throws(
    () => expandScript({ a: 'pnpm run b', b: 'pnpm run a' }, 'a'),
    /script cycle: a -> b -> a/,
  )
})

test('the real package.json gate scripts expand without pnpm steps', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(scripts.verify, 'node scripts/verify.mjs verify')
  assert.deepEqual(
    expandScript(scripts, 'verify'),
    [
      'lint',
      'typecheck:node',
      'typecheck:web',
      'test',
      'test:runner',
      'test:package',
      'test:release',
      'test:verify',
      'test:adapters',
    ].map((name) => scripts[name]),
  )
  for (const name of ['lint', 'typecheck', 'verify']) {
    const steps = expandScript(scripts, name)
    assert.ok(steps.length > 0)
    assert.ok(
      steps.every((step) => !step.startsWith('pnpm ')),
      `${name}: ${steps.join(' | ')}`,
    )
  }
})

test('exits non-zero with usage when no script is named', () => {
  const result = spawnSync(process.execPath, [verify], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /usage: node scripts\/verify\.mjs/)
})

const windows = { skip: process.platform !== 'win32' }

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'nekode verify '))
  const first = join(base, 'first')
  const linked = join(base, 'linked')
  const other = join(base, 'other')
  const alias = join(base, 'alias')
  const events = join(base, 'events')
  const pending = new Set()
  t.after(async () => {
    for (const request of pending) request.child.kill()
    await Promise.all([...pending].map((request) => request.done))
    rmSync(base, { recursive: true, force: true, maxRetries: 10 })
  })
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
  )
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=NUL', ...args], { cwd: base, env, stdio: 'pipe' })
  git('init', first)
  symlinkSync(first, alias, 'junction')
  git('init', other)
  git(
    '-C',
    first,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '--no-gpg-sign',
    '-m',
    'fixture',
  )
  git('-C', first, 'worktree', 'add', '--detach', linked)
  function setup(dir, code = 0) {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'verify-fixture',
        private: true,
        scripts: {
          verify: 'node scripts/verify.mjs verify',
          'verify:checks': `node check.cjs ${code} && node -p 123456`,
        },
      }),
    )
  }
  for (const dir of [first, linked, other]) {
    setup(dir)
    mkdirSync(join(dir, 'scripts'))
    for (const file of ['verify.mjs', 'verify-steps.mjs', 'local-windows.mjs']) {
      copyFileSync(new URL(file, import.meta.url), join(dir, 'scripts', file))
    }
    // Redirect only the Windows known-folder boundary. No test ticket
    // survives in the developer's profile, even after a forced exit.
    writeFileSync(
      join(dir, 'scripts', 'verify_queue.py'),
      `
import ctypes, os, runpy, threading, time
def local_folder(hwnd, folder, token, flags, target):
    target.value = os.environ["STORAGE"]
    return 0
ctypes.windll.shell32.SHGetFolderPathW = local_folder
if os.environ["ID"] == "supervisor":
    def crash():
        while not os.path.exists(os.environ["EVENTS"] + "abort"):
            time.sleep(0.05)
        os._exit(87)
    threading.Thread(target=crash, daemon=True).start()
runpy.run_path(${JSON.stringify(join(fileURLToPath(new URL('.', import.meta.url)), 'verify_queue.py'))},run_name="__main__")
`,
    )
    writeFileSync(
      join(dir, 'check.cjs'),
      `
      const fs = require('node:fs')
      const { ID, EVENTS } = process.env
      function log(what) {fs.appendFileSync(EVENTS, ID + '-' + what + '\\n')}
      if (process.argv[2] === 'child') {
        console.log('descendant', process.pid)
        setTimeout(() => log('orphan'), 10000)
      } else {
        log('start')
        console.log('started', require('node:path').basename(process.cwd()))
        if (['crash','supervisor'].includes(ID)) require('node:child_process').spawn(process.execPath,[__filename,'child'],{stdio:'inherit'})
        setInterval(() => {
          if (fs.existsSync(EVENTS + ID)) {
            log('end')
            process.exit(Number(process.argv[2]))
          }
        }, 50)
        setTimeout(() => process.exit(90),30000)
      }
    `,
    )
  }
  function launch(dir, id, { pnpm = false, ci = '', storage = base } = {}) {
    const child = spawn(
      pnpm ? 'cmd.exe' : process.execPath,
      pnpm ? ['/d', '/c', 'pnpm run verify'] : ['scripts/verify.mjs', 'verify'],
      {
        cwd: dir,
        env: { ...env, CI: ci, ID: id, EVENTS: events, STORAGE: storage },
      },
    )
    let output = ''
    child.stdout.on('data', (data) => {
      output += data
    })
    child.stderr.on('data', (data) => {
      output += data
    })
    const done = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code) => {
        pending.delete(request)
        resolve(code)
      })
    })
    const request = {
      child,
      done,
      release: () => writeFileSync(events + id, ''),
      async wait(re) {
        for (let i = 0; i < 200 && child.exitCode === null && !re.test(output); i++) await delay(50)
        assert.match(output, re)
        return output
      },
    }
    pending.add(request)
    return request
  }
  return {
    first,
    alias,
    abortSupervisor: () => writeFileSync(`${events}abort`, ''),
    linked,
    other,
    setup,
    launch,
    queues: join(base, 'NeKode', 'verify'),
    events: () => readFileSync(events, 'utf8').trim().split('\n'),
  }
}

test(
  'Windows FIFO serializes linked worktrees, reloads steps, skips CI and separates repositories',
  windows,
  async (t) => {
    const { first, alias, linked, other, launch, setup, events } = fixture(t)
    const probe = spawnSync('where.exe', ['pnpm.cmd', 'pnpm.exe', 'pnpm.bat'], { cwd: first })
    assert.ifError(probe.error)
    assert.ok(probe.status === 0 || probe.status === 1, probe.stderr.toString())
    const pnpm = probe.status === 0
    t.diagnostic(
      pnpm
        ? 'Testing node and pnpm run verify together'
        : 'Testing direct node requests only. Install pnpm on PATH for mixed launcher coverage.',
    )
    const a = launch(first, 'a', { ci: 'false' })
    await a.wait(/started first/)
    const b = launch(linked, 'b', { pnpm })
    await b.wait(/waiting, position 2/)
    const c = launch(alias, 'c', { ci: '0' })
    await c.wait(/waiting, position 3/)
    setup(linked, 17)
    const d = launch(other, 'd')
    d.release()
    assert.equal(await d.done, 0)
    const ci = launch(first, 'ci', { ci: 'true' })
    ci.release()
    assert.equal(await ci.done, 0)
    assert.doesNotMatch(await ci.wait(/started first/), /\[verify\]/)
    a.release()
    assert.equal(await a.done, 0)
    await b.wait(/started linked/)
    b.release()
    assert.equal(await b.done, 17)
    assert.doesNotMatch(await b.wait(/completed \(exit 17\)/), /123456/)
    c.release()
    assert.equal(await c.done, 0)
    assert.deepEqual(events(), [
      'a-start',
      'd-start',
      'd-end',
      'ci-start',
      'ci-end',
      'a-end',
      'b-start',
      'b-end',
      'c-start',
      'c-end',
    ])
  },
)

test(
  'Windows cancellation removes just the waiter and forced exit reaps verification descendants',
  windows,
  async (t) => {
    const { first, linked, launch, events } = fixture(t)
    const owner = launch(first, 'crash')
    const output = await owner.wait(/descendant \d+/)
    const pid = Number(/descendant (\d+)/.exec(output)[1])
    process.kill(pid, 0)
    const waiter = launch(linked, 'cancel')
    await waiter.wait(/position 2/)
    const next = launch(first, 'next')
    await next.wait(/position 3/)
    waiter.child.kill()
    assert.notEqual(await waiter.done, 0)
    await next.wait(/position 2/)
    owner.child.kill()
    await next.wait(/started first/)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    assert.notEqual(await owner.done, 0)
    next.release()
    assert.equal(await next.done, 0)
    assert.deepEqual(events(), ['crash-start', 'next-start', 'next-end'])
  },
)

test('Windows recovers after supervisor death with a live descendant', windows, async (t) => {
  const { first, linked, launch, abortSupervisor } = fixture(t)
  const owner = launch(first, 'supervisor')
  const output = await owner.wait(/descendant \d+/)
  const pid = Number(/descendant (\d+)/.exec(output)[1])
  process.kill(pid, 0)
  const next = launch(linked, 'after')
  await next.wait(/position 2/)
  abortSupervisor()
  await next.wait(/started linked/)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.equal(await owner.done, 87)
  next.release()
  assert.equal(await next.done, 0)
})

test(
  'Windows recovers stale metadata regardless of live PID and fails closed on lost storage',
  windows,
  async (t) => {
    const { first, launch, queues, events } = fixture(t)
    const original = launch(first, 'original')
    original.release()
    assert.equal(await original.done, 0)
    const queue = join(queues, readdirSync(queues)[0])
    renameSync(join(queue, '1'), join(queue, String(process.pid)))
    const recovered = launch(first, 'recovered')
    recovered.release()
    assert.equal(await recovered.done, 0)
    const blocked = launch(first, 'blocked', { storage: join(first, 'package.json') })
    blocked.release()
    assert.notEqual(await blocked.done, 0)
    await blocked.wait(/Cannot coordinate verification.*LocalAppData permissions/)
    assert.deepEqual(events(), [
      'original-start',
      'original-end',
      'recovered-start',
      'recovered-end',
    ])
  },
)
