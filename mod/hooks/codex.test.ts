import { expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, FsEntry } from 'claude-code'
import type { TestBody } from 'claude-code/testing'

import { agentInfo } from './agentinfo'
import { allowReadOnlyCodex, parseActivity, recognize, continueCall } from './codex'
import { SUBAGENT_LINGER_MS } from './model'

type Test = Parameters<TestBody>
const bash = ($: Test[0], extra: object = {}) => $.tool.call({ tool: 'Bash', command: 'bin/codex review --cwd .', ...extra } as never)
const jsonl = (...rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
const count = (percent: number) => ({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: percent } } } })
const item = (type: string, extra = {}) => ({ type: 'response_item', payload: { type, ...extra } })
const output = (stdout: string, extra = {}) => ({ result: { stdout, stderr: '', interrupted: false, ...extra }, text: stdout })
const usage = 'codex usage: 3K tokens (7 cached) · 5h 4% · week 0%'
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function engine(on: Test[1], list: AgentInfo[] = []) {
  const clock = mock.clock(on)
  mock.session(on)
  mock.env(on, {})
  const seen = { use: undefined as import('../types').CodexUse | undefined, guests: [] as import('./codex').Guest[], processes: [] as string[][], logs: [] as string[], files: {} as Record<string, string>, entries: [] as FsEntry[], directories: {} as Record<string, FsEntry[]>, physical: {} as Record<string, string> }
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'codexGuests') seen.guests = e.value as import('./codex').Guest[]
    if (e.plugin === 'village' && e.key === 'codexUse') seen.use = e.value as import('../types').CodexUse
    return next(e)
  })
  on('session.cwd', () => ({ value: '/work/caller' }))
  on('ui.log', (_, e) => { seen.logs.push(e.text); return { value: undefined } })
  on('process.run', (_, e) => {
    seen.processes.push([...e.argv])
    const path = e.argv.at(-1)!
    const contents = e.argv[0] === 'printenv' ? '/home/test\n' : e.argv[0] === 'git' ? '/work/caller/.git\n' : seen.files[path]
    return { value: { exitCode: contents === undefined ? 1 : 0, stdout: contents === undefined ? '' : e.argv[0] === 'head' ? contents.split('\n')[0] + '\n' : contents, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.stat', (_, e) => {
    expect(e.resolve).toBe(true)
    const realPath = seen.physical[e.path]
    if (!realPath) throw new Error('no such folder')
    return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: true, realPath } }
  })
  on('fs.list', (_, e) => ({ value: seen.directories[e.path ?? ''] ?? seen.entries }))
  on('fs.read', (_, e) => ({ value: seen.files[e.path] ?? '' }))
  on('fs.exists', (_, e) => ({ value: seen.files[e.path] !== undefined }))
  on('agent.list', () => ({ value: list }))
  return { clock, seen }
}

for (const [command, expected] of [
  ['bin/codex review --cwd .', { label: 'review', cwd: '/work/caller' }],
  ['bin/codex adversarial-review --cwd ../other', { label: 'adversarial-review', cwd: '/work/other' }],
  ['/repo/mod/bin/codex task --cwd "/tmp/a b"', { label: 'task', cwd: '/tmp/a b' }],
  ['bin/codex task --resume-last --cwd=./a', { label: 'resume', cwd: '/work/caller/a' }],
  ['bin/codex review', { label: 'review' }],
  ['echo bin/codex review', undefined],
  ['"bin/codex review"', undefined],
  ["echo 'bin/codex task --cwd /tmp'", undefined],
  ['bin/codex reviews', undefined],
  ['scripts/codex review', undefined],
] as const) {
  test(`recognize ${command}`, () => expect(recognize(command, '/work/caller')).toEqual(expected))
}

for (const [row, activity] of [
  [item('reasoning'), 'thinking'],
  [item('function_call', { name: 'exec_command' }), 'running a command'],
  [item('custom_tool_call', { name: 'apply_patch' }), 'editing'],
  [item('function_call', { name: 'write_file' }), 'editing'],
  [item('message', { role: 'assistant' }), 'writing'],
] as const) {
  test(`activity ${activity}`, () => {
    expect(parseActivity(jsonl(count(0), row) + 'malformed\n' + JSON.stringify(item('reasoning')))).toEqual({ activity, percent: 0 })
  })
}
test('the latest relevant activity and latest count win, independently', () => {
  expect(parseActivity(jsonl(count(2), item('reasoning'), count(4.6), item('message', { role: 'assistant' }), item('function_call_output')))).toEqual({ activity: 'writing', percent: 5 })
})

test('foreground enters before Bash resolves, preserves its result, lingers, and stops polling', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($)
  await entered.promise
  expect(seen.guests).toMatchObject([{ parentId: 'lead', label: 'review', activity: 'starting' }])
  const result = output(`${usage}\ncodex usage: 7K tokens · 5h 9% · week 0%`)
  pending.resolve(result)
  expect(await call).toEqual(result)
  expect(seen.guests).toMatchObject([{ activity: 'done', percent: 9 }])
  const reads = seen.processes.length
  await clock.advance(SUBAGENT_LINGER_MS)
  expect(seen.guests).toEqual([])
  expect(seen.processes).toHaveLength(reads)
})

test('a finished call keeps its label and the plan use after the guest has left', async ($, on) => {
  const { clock, seen } = engine(on)
  on('tool.call', () => output(`${usage}\ncodex usage: 7K tokens · 5h 9% · week 3%`))
  await bash($)
  await clock.advance(SUBAGENT_LINGER_MS)
  expect(seen.guests).toEqual([])
  expect(seen.use).toMatchObject({ calls: [{ label: 'review' }], five: 9, week: 3, readAt: expect.any(Number) })
})

test('a rejected Bash call leaves a failed guest', async ($, on) => {
  const { seen } = engine(on)
  const error = new Error('interrupted')
  // Hook errors are wrapped by the testing engine after our hook rethrows them.
  on('tool.call', () => { throw error })
  try { await bash($) } catch { /* engine reports the failed bottom hook */ }
  expect(seen.guests).toMatchObject([{ activity: 'failed' }])
})

for (const extra of [{ interrupted: true }, { exitCode: 1 }]) {
  test(`Bash failure ${JSON.stringify(extra)} keeps the final usage`, async ($, on) => {
    const { seen } = engine(on)
    on('tool.call', () => output(usage, extra))
    await bash($)
    expect(seen.guests).toMatchObject([{ activity: 'failed', percent: 4 }])
  })
}

test('background completion waits for its output usage line, including unknown', async ($, on) => {
  const { clock, seen } = engine(on)
  on('tool.call', () => ({ result: { backgroundTaskId: 'bg' }, text: 'Output is being written to: /tmp/tasks/bg.output' }))
  await bash($, { command: 'bin/codex task' })
  seen.files['/tmp/tasks/bg.output'] = 'working\n'
  await clock.advance(2000)
  expect(seen.guests).toMatchObject([{ activity: 'starting' }])
  seen.files['/tmp/tasks/bg.output'] += 'codex usage: unknown (no session log)\n'
  await clock.advance(2000)
  expect(seen.guests).toMatchObject([{ activity: 'done' }])
  expect(seen.guests[0]?.percent).toBeUndefined()
  await clock.advance(SUBAGENT_LINGER_MS)
  expect(seen.guests).toEqual([])
})

test('poll chooses a fresh counted log for the cwd, binds it, and reads with bounded tail', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($)
  await entered.promise
  const now = clock.now()
  seen.entries = ['wrong', 'parent', 'good', 'stale'].map((name, i) => ({ name: `${name}.jsonl`, kind: 'file', size: 9000000, isLink: false, mtimeMs: i === 3 ? now - 1 : now + 100 - i }))
  for (const days of [0, 1]) {
    const date = new Date(now - days * 86400000)
    const dir = `/home/test/.codex/sessions/${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
    for (const name of ['wrong', 'parent', 'good', 'stale']) seen.files[`${dir}/${name}.jsonl`] = jsonl({ type: 'session_meta', payload: { cwd: name === 'wrong' ? '/other' : '/work/caller' } }, ...(name === 'parent' ? [] : [count(name === 'stale' ? 90 : 0)]), item('reasoning'))
  }
  await clock.advance(2000)
  expect(seen.guests).toMatchObject([{ activity: 'thinking', percent: 0, log: expect.stringMatching(/good\.jsonl$/) }])
  const heads = seen.processes.filter(argv => argv[0] === 'head').length
  await clock.advance(2000)
  expect(seen.processes.filter(argv => argv[0] === 'head')).toHaveLength(heads)
  expect(seen.processes.filter(argv => argv[0] === 'printenv')).toHaveLength(1)
  expect(seen.processes.some(argv => argv[0] === 'tail' && argv[2] === '200')).toBe(true)
  pending.resolve(output(usage))
  await call
})

test('logs that have not appeared retain status without writing a transcript line', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($)
  await entered.promise
  await clock.advance(6000)
  expect(seen.guests).toMatchObject([{ activity: 'starting' }])
  expect(seen.logs.filter(line => line.includes('Codex'))).toHaveLength(0)
  pending.resolve(output(''))
  await call
})

test('no process runs without a running guest', async ($, on) => {
  const { clock, seen } = engine(on)
  await clock.advance(6000)
  expect(seen.processes).toEqual([])
})


test('the call continuation rethrows the original exception unchanged', async () => {
  const error = new Error('interrupted')
  let failed = false, caught: unknown
  try { await continueCall(async () => { throw error }, async () => { failed = true }) } catch (err) { caught = err }
  expect(failed).toBe(true)
  expect(caught).toBe(error)
})

test('a parent leaving removes its guest and a late Bash result cannot restore it', async ($, on) => {
  const list = [agentInfo({ id: 'a', name: 'tanner', teammateId: 'tanner@team', type: 'teammate', description: 'review', status: 'running' })]
  const { clock, seen } = engine(on, list)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', (_, e) => {
    if (e.tool !== 'Bash') return { result: { tasks: [] } }
    entered.resolve()
    return pending.promise
  })
  await $.session.start({ cwd: '/work/caller', surface: 'terminal', isInteractive: true })
  const call = bash($, { agentId: 'a' })
  await entered.promise
  expect(seen.guests).toMatchObject([{ parentId: 'a', cwd: '/work/caller' }])
  list.length = 0
  await clock.advance(1000)
  expect(seen.guests).toEqual([])
  pending.resolve(output(usage))
  await call
  expect(seen.guests).toEqual([])
})

test('a call without cwd stays visible without reading logs, and preserves a final zero percent', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($, { command: 'bin/codex task --resume-last' })
  await entered.promise
  await clock.advance(4000)
  expect(seen.guests).toMatchObject([{ label: 'resume', activity: 'starting' }])
  expect(seen.guests[0]?.percent).toBeUndefined()
  expect(seen.processes).toEqual([])
  pending.resolve(output('codex usage: 0 tokens · 5h 0% · week 0%'))
  await call
  expect(seen.guests).toMatchObject([{ activity: 'done', percent: 0 }])
})

for (const [exit, activity] of [[0, 'done'], [1, 'failed'], [130, 'failed'], [143, 'failed'], [129, 'failed']] as const) {
  test(`background completion uses wrapper exit ${exit} from the output line`, async ($, on) => {
    const { clock, seen } = engine(on)
    on('tool.call', () => ({ result: { backgroundTaskId: 'bg', interrupted: true, exitCode: 1 }, text: '/tmp/tasks/bg.output' }))
    await bash($)
    expect(seen.guests).toMatchObject([{ activity: 'starting' }])
    seen.files['/tmp/tasks/bg.output'] = `${usage} · exit ${exit}\n`
    await clock.advance(2000)
    expect(seen.guests).toMatchObject([{ activity, percent: 4 }])
    const reads = seen.processes.length
    await clock.advance(SUBAGENT_LINGER_MS)
    expect(seen.guests).toEqual([])
    expect(seen.processes).toHaveLength(reads)
  })
}

test('a background call without an output path finishes with unknown usage and stops polling', async ($, on) => {
  const { clock, seen } = engine(on)
  on('tool.call', () => ({ result: { backgroundTaskId: 'bg' }, text: 'stopped' }))
  await bash($)
  expect(seen.guests).toMatchObject([{ activity: 'done' }])
  expect(seen.guests[0]?.percent).toBeUndefined()
  await clock.advance(2000)
  expect(seen.processes).toEqual([])
})

test('a resumed task finds its recorded session in an older directory and ignores other session ids', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($, { command: 'bin/codex task --resume-last --cwd .' })
  await entered.promise
  const root = '/home/test/.codex/sessions'
  const entry = (name: string, kind: 'file' | 'dir', mtimeMs = -86400000 * 10): FsEntry => ({ name, kind, size: 100, isLink: false, mtimeMs })
  seen.files['/work/caller/.git/codex-task-session'] = 'task-id\n'
  seen.directories[root] = [entry('1969', 'dir')]
  seen.directories[`${root}/1969`] = [entry('12', 'dir')]
  seen.directories[`${root}/1969/12`] = [entry('01', 'dir')]
  seen.directories[`${root}/1969/12/01`] = [entry('rollout-task-id.jsonl', 'file'), entry('review.jsonl', 'file', clock.now())]
  const log = `${root}/1969/12/01/rollout-task-id.jsonl`
  seen.files[log] = jsonl({ type: 'session_meta', payload: { cwd: '/work/caller', id: 'task-id' } }, count(7), item('reasoning'))
  seen.files[`${root}/1969/12/01/review.jsonl`] = jsonl({ type: 'session_meta', payload: { cwd: '/work/caller', id: 'review-id' } }, count(99))
  await clock.advance(2000)
  expect(seen.guests).toMatchObject([{ activity: 'thinking', percent: 7, log }])
  expect(seen.logs).toEqual([])
  pending.resolve(output(usage))
  await call
})

test('a resumed task never opens a newer log named for another session', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($, { command: 'bin/codex task --resume-last --cwd .' })
  await entered.promise
  const root = '/home/test/.codex/sessions'
  const entry = (name: string, mtimeMs: number): FsEntry => ({ name, kind: 'file', size: 100, isLink: false, mtimeMs })
  seen.files['/work/caller/.git/codex-task-session'] = 'task-id\n'
  seen.directories[root] = [entry('rollout-2069-other-id.jsonl', clock.now()), entry('rollout-1969-task-id.jsonl', -86400000 * 10)]
  seen.files[`${root}/rollout-2069-other-id.jsonl`] = jsonl({ type: 'session_meta', payload: { cwd: '/work/caller', id: 'other-id' } }, count(99))
  seen.files[`${root}/rollout-1969-task-id.jsonl`] = jsonl({ type: 'session_meta', payload: { cwd: '/work/caller', id: 'task-id' } }, count(7), item('reasoning'))
  await clock.advance(2000)
  expect(seen.processes.filter(argv => argv[0] === 'head').map(argv => argv.at(-1))).not.toContain(`${root}/rollout-2069-other-id.jsonl`)
  expect(seen.guests).toMatchObject([{ activity: 'thinking', percent: 7 }])
  pending.resolve(output(usage))
  await call
})

test('head read failures retain status and warn once per guest', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($)
  await entered.promise
  seen.entries = [{ name: 'unreadable.jsonl', kind: 'file', size: 100, isLink: false, mtimeMs: clock.now() }]
  await clock.advance(6000)
  expect(seen.guests).toMatchObject([{ activity: 'starting' }])
  expect(seen.logs.filter(line => line.includes('head could not read'))).toHaveLength(1)
  pending.resolve(output(''))
  await call
})

test('foreground completion reads a failure from the wrapper usage line', async ($, on) => {
  const { seen } = engine(on)
  on('tool.call', () => output(`${usage} · exit 1`))
  await bash($)
  expect(seen.guests).toMatchObject([{ activity: 'failed', percent: 4 }])
})

test('logs without counts retain status without writing a transcript line', async ($, on) => {
  const { clock, seen } = engine(on)
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($)
  await entered.promise
  seen.entries = [{ name: 'parent.jsonl', kind: 'file', size: 100, isLink: false, mtimeMs: clock.now() }]
  for (const days of [0, 1]) {
    const date = new Date(clock.now() - days * 86400000)
    const dir = `/home/test/.codex/sessions/${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
    seen.files[`${dir}/parent.jsonl`] = jsonl({ type: 'session_meta', payload: { cwd: '/work/caller' } })
  }
  await clock.advance(4000)
  expect(seen.guests).toMatchObject([{ activity: 'starting' }])
  expect(seen.logs).toEqual([])
  pending.resolve(output(''))
  await call
})


test('a symlinked cwd matches the physical cwd in the session log', async ($, on) => {
  const { clock, seen } = engine(on)
  const linked = '/work/linked'
  const canonical = '/work/physical'
  seen.physical[linked] = canonical
  const entered = deferred<void>()
  const pending = deferred<ReturnType<typeof output>>()
  on('tool.call', () => { entered.resolve(); return pending.promise })
  const call = bash($, { command: `bin/codex review --cwd ${linked}` })
  await entered.promise
  expect(seen.guests).toMatchObject([{ cwd: canonical }])
  seen.entries = [{ name: 'run.jsonl', kind: 'file', size: 100, isLink: false, mtimeMs: clock.now() }]
  for (const days of [0, 1]) {
    const date = new Date(clock.now() - days * 86400000)
    const dir = `/home/test/.codex/sessions/${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
    seen.files[`${dir}/run.jsonl`] = jsonl({ type: 'session_meta', payload: { cwd: canonical } }, count(6), item('reasoning'))
  }
  await clock.advance(2000)
  expect(seen.guests).toMatchObject([{ activity: 'thinking', percent: 6 }])
  pending.resolve(output(usage))
  await call
})

test('a missing cwd keeps its lexical path', async ($, on) => {
  const { seen } = engine(on)
  on('tool.call', () => output(''))
  await bash($, { command: 'bin/codex review --cwd /work/missing' })
  expect(seen.guests).toMatchObject([{ cwd: '/work/missing' }])
})

for (const tool of ['TaskStop', 'KillShell']) {
  test(`${tool} stops its background guest without a usage line and cancels polling through the linger`, async ($, on) => {
    const { clock, seen } = engine(on)
    const stopped = { result: { success: true }, text: 'stopped' }
    on('tool.call', (_, e) => e.tool === 'Bash' ? { result: { backgroundTaskId: 'bg' }, text: '/tmp/tasks/bg.output' } : stopped)
    seen.files['/tmp/tasks/bg.output'] = 'working\n'
    await bash($, { command: 'bin/codex task' })
    await clock.advance(2000)
    expect(seen.guests).toMatchObject([{ activity: 'starting' }])
    expect(seen.processes).toHaveLength(1)
    await $.tool.call({ tool, task_id: 'other' } as never)
    expect(seen.guests).toMatchObject([{ activity: 'starting' }])
    expect(await $.tool.call({ tool, task_id: 'bg' } as never)).toEqual(stopped)
    expect(seen.guests).toMatchObject([{ activity: 'stopped' }])
    expect(seen.guests[0]?.percent).toBeUndefined()
    const reads = seen.processes.length
    seen.files['/tmp/tasks/bg.output'] += `${usage} · exit 143\n`
    await clock.advance(SUBAGENT_LINGER_MS - 1)
    expect(seen.guests).toMatchObject([{ activity: 'stopped' }])
    expect(seen.processes).toHaveLength(reads)
    await clock.advance(1)
    expect(seen.guests).toEqual([])
    expect(seen.processes).toHaveLength(reads)
  })
}


test('a stop call accepts the deprecated shell_id and prefers task_id when both are present', async ($, on) => {
  const { clock, seen } = engine(on)
  on('tool.call', (_, e) => e.tool === 'Bash' ? { result: { backgroundTaskId: 'bg' }, text: '/tmp/tasks/bg.output' } : { result: { success: true } })
  seen.files['/tmp/tasks/bg.output'] = 'working\n'
  await bash($, { command: 'bin/codex task' })
  await $.tool.call({ tool: 'TaskStop', task_id: 'other', shell_id: 'bg' } as never)
  expect(seen.guests).toMatchObject([{ activity: 'starting' }])
  await $.tool.call({ tool: 'KillShell', shell_id: 'bg' } as never)
  expect(seen.guests).toMatchObject([{ activity: 'stopped' }])
  expect(seen.guests[0]?.percent).toBeUndefined()
  const reads = seen.processes.length
  await clock.advance(SUBAGENT_LINGER_MS)
  expect(seen.guests).toEqual([])
  expect(seen.processes).toHaveLength(reads)
})

for (const tool of ['TaskStop', 'KillShell']) {
  for (const failure of ['throws', 'denied', 'error']) {
    test(`${tool} ${failure} keeps its guest polling until a later successful stop`, async ($, on) => {
      const { clock, seen } = engine(on)
      let failing = true
      const stopped = { result: { success: true }, text: 'stopped' }
      on('tool.call', (_, e) => {
        if (e.tool === 'Bash') return { result: { backgroundTaskId: 'bg' }, text: '/tmp/tasks/bg.output' }
        if (!failing) return stopped
        if (failure === 'throws') throw new Error('stop failed')
        if (failure === 'denied') return { deny: 'stop denied' }
        return { isError: true, result: 'stop failed', text: 'stop failed' }
      })
      seen.files['/tmp/tasks/bg.output'] = 'working\n'
      await bash($, { command: 'bin/codex task' })
      let caught: unknown
      try { await $.tool.call({ tool, task_id: 'bg' } as never) } catch (error) { caught = error }
      if (failure === 'throws') expect(caught).toBeDefined()
      expect(seen.guests).toMatchObject([{ activity: 'starting' }])
      const reads = seen.processes.length
      await clock.advance(SUBAGENT_LINGER_MS + 2000)
      expect(seen.guests).toMatchObject([{ activity: 'starting' }])
      expect(seen.processes.length).toBeGreaterThan(reads)
      failing = false
      expect(await $.tool.call({ tool, task_id: 'bg' } as never)).toEqual(stopped)
      expect(seen.guests).toMatchObject([{ activity: 'stopped' }])
      const finalReads = seen.processes.length
      await clock.advance(SUBAGENT_LINGER_MS)
      expect(seen.guests).toEqual([])
      expect(seen.processes).toHaveLength(finalReads)
    })
  }
}


test('a long foreground review gets its final usage from the saved output path in the model text', async ($, on) => {
  const { seen } = engine(on)
  const path = '/tmp/tool-results/long-review.txt'
  seen.files[path] = `full review\n${usage} · exit 0\n`
  const result = { ...output('review preview '.repeat(2000)), text: `<persisted-output>\nOutput too large. Full output saved to: ${path}\n\nPreview:\nreview preview\n</persisted-output>` }
  on('tool.call', () => result)
  expect(await bash($)).toEqual(result)
  expect(seen.guests).toMatchObject([{ activity: 'done', percent: 4 }])
  expect(seen.processes).toEqual([['tail', '-n', '200', path]])
})

test('foreground output without a saved path still finishes with unknown usage', async ($, on) => {
  const { seen } = engine(on)
  on('tool.call', () => ({ ...output('long review preview'), text: 'review complete' }))
  await bash($)
  expect(seen.guests).toMatchObject([{ activity: 'done' }])
  expect(seen.guests[0]?.percent).toBeUndefined()
  expect(seen.processes).toEqual([])
})

for (const contents of [undefined, 'review complete\n']) {
  test(`saved foreground output ${contents === undefined ? 'that is missing' : 'without a usage line'} keeps unknown usage`, async ($, on) => {
    const { seen } = engine(on)
    const path = '/tmp/tool-results/review.txt'
    if (contents !== undefined) seen.files[path] = contents
    on('tool.call', () => ({ ...output('review preview'), text: `Full output saved to: ${path}` }))
    await bash($)
    expect(seen.guests).toMatchObject([{ activity: 'done' }])
    expect(seen.guests[0]?.percent).toBeUndefined()
    expect(seen.processes).toEqual(contents === undefined ? [] : [['tail', '-n', '200', path]])
  })
}

test('the wrapper path turns an ask into an allow only for the read-only subcommands, with no shell operators, while review.codex is on', () => {
  const root = '/plugin'
  const ask = { decision: 'ask' } as const
  const decide = (command: string, enabled = true, verdict: { decision: 'ask' | 'allow' | 'deny' } = ask) => allowReadOnlyCodex(verdict, command, root, enabled).decision

  expect(decide(`${root}/bin/codex review --base main --cwd /w`)).toBe('allow')
  expect(decide(`${root}/bin/codex adversarial-review --base main --cwd /w "look at locks"`)).toBe('allow')
  for (const command of [
    `${root}/bin/codex task --write --cwd /w "x"`,
    `${root}/bin/codex review --cwd /w; ls`,
    `${root}/bin/codex review --cwd /w && ls`,
    `${root}/bin/codex review --cwd $(pwd)`,
    `${root}/bin/codex review > /tmp/out`,
    `${root}/bin/codex reviews`,
    `${root}/bin/codex review\ntouch /tmp/x`,
    `${root}/bin/codex review --cwd /w\ntouch /tmp/x`,
    `${root}-x/bin/codex review`,
    'scripts/codex review',
    `echo "${root}/bin/codex review"`,
    `git commit -m "${root}/bin/codex review"`,
  ]) expect(decide(command)).toBe('ask')
  expect(decide(`${root}/bin/codex review --cwd /w`, false)).toBe('ask')
  expect(decide(`${root}/bin/codex review --cwd /w`, true, { decision: 'deny' })).toBe('deny')
})

test('a call the permission check refuses is not counted as Codex taking part', async ($, on) => {
  const { seen } = engine(on)
  on('tool.call', () => ({ deny: 'not allowed' }))
  await bash($)
  expect(seen.use?.calls ?? []).toEqual([])
})

test('the stored calls hold only the current run, with no cap on a long run', async ($, on) => {
  const { clock, seen } = engine(on)
  let start = 0
  on('state.get', { plugin: 'village', key: 'model' }, async (_, e, next) => {
    const got = await next(e)
    if ('deny' in got || !got.value?.value) return got
    const team = got.value.value as import('../types').Team
    return { value: { ...got.value, value: { ...team, run: { start, needs: 0, dropped: 0, failed: 0, tasks: [] } } } }
  })
  on('tool.call', () => output(usage))
  await bash($)
  await clock.advance(1000)
  start = clock.now()
  for (let i = 0; i < 55; i++) await bash($)
  expect(seen.use?.calls).toHaveLength(55)
  expect(seen.use?.calls.every(call => call.at >= start)).toBe(true)
})
