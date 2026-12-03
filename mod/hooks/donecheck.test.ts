import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Team } from '../types'
import { gateNote, skipNote } from './donecheck'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
type Test = Parameters<TestBody>

type Gate = { name: string; argv: string[]; timeoutMs?: number; fix?: string }
type Run = { argv: string[]; cwd?: string; timeoutMs?: number }

// Stands in for the engine. `answers` maps a gate's first word to what the process does.
function engine(on: Test[1], gates: Gate[], answers: Record<string, 'pass' | 'fail' | 'timeout' | 'reject'>, type = 'village:implementer', refuse?: string) {
  const seen = { runs: [] as Run[], logs: [] as string[], activities: [] as (string | undefined)[], team: undefined as Team | undefined }
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  mock.clock(on)
  mock.session(on)
  on('ui.log', (_, e) => { seen.logs.push(e.text); return { value: undefined } })
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('.claude/village.json')) return { value: JSON.stringify({ gates }) }
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.list', () => ({ value: [{ id: 'a1', name: 'fletcher', type } as AgentInfo] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team

    return next(e)
  })
  on('process.run', (_, e) => {
    if (e.argv[0] !== 'git') seen.activities.push(seen.team?.agents.a1?.activity)
    seen.runs.push({ argv: [...e.argv], cwd: e.init?.cwd, timeoutMs: e.init?.timeoutMs })
    if (e.argv[0] === 'git') return e.argv.includes('/tmp') ? { value: { exitCode: 128, stdout: '', stderr: 'not a repo' } as never } : ({ value: { exitCode: 0, stdout: '/work/impl\n', stderr: '' } as never })
    if (answers[e.argv[0]!] === 'reject') return { deny: 'spawn ENOENT' }
    const answer = answers[e.argv[0]!]
    if (answer === 'timeout') return { deny: 'process timed out after 1000ms' }

    return { value: { exitCode: answer === 'fail' ? 1 : 0, stdout: '', stderr: answer === 'fail' ? 'line one\nboom' : '' } as never }
  })
  on('tool.call', (_, e) => {
    if (e.tool === 'Edit' && (e as { file_path?: string }).file_path === refuse) return { deny: 'refused' }
    if (e.tool === 'TaskUpdate') return { result: { success: e.taskId !== 'missing', taskId: e.taskId, updatedFields: [] } }

    return { result: {} }
  })

  return seen
}

const complete = ($: Test[0], extra: object = { agentId: 'a1' }) => $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed', ...extra } as never)
const edit = ($: Test[0], file = '/work/impl/mod/a.ts') => $.tool.call({ tool: 'Edit', file_path: file, old_string: 'a', new_string: 'b', agentId: 'a1' } as never)

test('a failing gate adds its name, command, stderr tail and fix to the implementer result', async ($, on) => {
  const seen = engine(on, [{ name: 'lint', argv: ['lintr', '--check'], fix: 'run lintr --fix' }, { name: 'unit', argv: ['unit'] }], { lintr: 'fail', unit: 'pass' })
  await $.session.start(START)
  await edit($, '/work/impl/mod/a.ts')
  const out = await complete($)

  expect(out.context).toEqual([gateNote({ name: 'lint', argv: ['lintr', '--check'], fix: 'run lintr --fix' }, 'failed', 'line one\nboom')])
  expect(out.context![0]).toContain('boom')
  expect(out.context![0]).toContain('run lintr --fix')
  expect(out.deny).toBeUndefined()
  expect(seen.runs.filter(r => r.argv[0] !== 'git').map(r => r.cwd)).toEqual(['/work/impl', '/work/impl'])
})

test('the owner reads gate: <name> while each gate runs', async ($, on) => {
  const seen = engine(on, [{ name: 'lint', argv: ['lintr'] }, { name: 'unit', argv: ['unit'] }], { lintr: 'pass', unit: 'pass' })
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' } as never)
  await edit($, '/work/impl/mod/a.ts')
  await complete($)

  expect(seen.activities).toEqual(['gate: lint', 'gate: unit'])
  expect(seen.team?.agents.a1?.activity).toBe('planning')
})

test('a gate that times out reads timed out, never failed', async ($, on) => {
  engine(on, [{ name: 'slow', argv: ['slowc'] }], { slowc: 'timeout' })
  await $.session.start(START)
  await edit($)
  const out = await complete($)

  expect(out.context![0]).toContain('gate timed out')
  expect(out.context![0]).not.toContain('gate failed')
})

test('passing gates add nothing, and the lead completing a task runs no gate', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'pass' })
  await $.session.start(START)
  await edit($)

  expect((await complete($)).context).toBeUndefined()
  seen.runs.length = 0
  await complete($, {})
  expect(seen.runs).toEqual([])
})

test('with no gates configured it logs that once', async ($, on) => {
  const seen = engine(on, [], {})
  await $.session.start(START)
  await complete($)
  await complete($)

  expect(seen.logs.filter(l => l === 'done-check off: no gates configured')).toHaveLength(1)
})

test('a gate that cannot start reads did not run', async ($, on) => {
  engine(on, [{ name: 'gone', argv: ['gonec'] }], { gonec: 'reject' })
  await $.session.start(START)
  await edit($)
  const out = await complete($)

  expect(out.context![0]).toContain('gate did not run')
})

test('an implementer that edited nothing gets a visible skip, and no gate runs', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' })
  await $.session.start(START)
  const out = await complete($)

  expect(out.context).toEqual([skipNote('fletcher')])
  expect(seen.runs).toEqual([])
  expect(seen.logs).toContain(skipNote('fletcher'))
})

test('a reviewer or scout that edited files runs no gate and gets no note', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' }, 'village:code-reviewer')
  await $.session.start(START)
  await edit($)
  const out = await complete($)

  expect(out.context).toBeUndefined()
  expect(seen.runs).toEqual([])
})

test('an implementer whose edits sit in no git repo is skipped with a note, never run in the session directory', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' })
  await $.session.start(START)
  await edit($, '/tmp/notes.md')
  const out = await complete($)

  expect(out.context).toEqual([skipNote('fletcher')])
  expect(seen.runs.some(r => r.argv[0] === 'unit')).toBe(false)
})

test('a later edit outside any repo does not hide an earlier edit in the worktree', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'pass' })
  await $.session.start(START)
  await edit($)
  await edit($, '/tmp/notes.md')
  await complete($)

  expect(seen.runs.filter(r => r.argv[0] === 'unit').map(r => r.cwd)).toEqual(['/work/impl'])
})

test('a refused edit does not choose the folder the gates run in', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' }, 'village:implementer', '/work/lead/mod/a.ts')
  await $.session.start(START)
  await edit($, '/work/lead/mod/a.ts')
  const out = await complete($)

  expect(out.context).toEqual([skipNote('fletcher')])
  expect(seen.runs.some(r => r.argv[0] === 'unit')).toBe(false)
})

test('a status other than completed runs no gate', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' })
  await $.session.start(START)
  await edit($)
  seen.runs.length = 0
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress', agentId: 'a1' } as never)

  expect(seen.runs).toEqual([])
})

test('a second completion after a fix made with Bash runs the gates again in the same worktree', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' })
  await $.session.start(START)
  await edit($)
  await complete($)
  const again = await complete($)

  expect(again.context![0]).toContain('gate failed')
  expect(seen.runs.filter(r => r.argv[0] === 'unit').map(r => r.cwd)).toEqual(['/work/impl', '/work/impl'])
})

test('an update the engine reports as unsuccessful runs no gate', async ($, on) => {
  const seen = engine(on, [{ name: 'unit', argv: ['unit'] }], { unit: 'fail' })
  await $.session.start(START)
  await edit($)
  seen.runs.length = 0
  const out = await $.tool.call({ tool: 'TaskUpdate', taskId: 'missing', status: 'completed', agentId: 'a1' } as never)

  expect(out.context).toBeUndefined()
  expect(seen.runs).toEqual([])
})
