import type { AgentInfo, On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { agentInfo } from './agentinfo'
import { appendRunlog, runlogLine, statsTable } from './runlog'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const FIXTURE = `# Run log

2026-10-22 | old task | haiku | 1 | done | old format
2026-10-23 | A | haiku | low | 1 | done | 0 | 80000 | first try
2026-10-23 | B | haiku | low | 1 | strike | 1 | 120000 | wrong approach
2026-10-23 | B | haiku | low | 2 | done | 0 | 90000 | fixed
2026-10-23 | C | haiku | medium | 1 | done | 2 | 100000 | two rounds
2026-10-23 | D | sonnet | high | 1 | failed | 0 | 50000 | gave up
2026-10-23 | E | sonnet | high | 1 | blocked | 0 | 10000 | denied
2026-10-23 | F | haiku | low | 1 | done | 0 | 80000 | reason with | a pipe | 10 fields
2026-10-23 | G | haiku | low | 1 | donee | 0 | 80000 | typo outcome
`
const WANT = `model   effort  tries tasks 1st-try strike fail block rounds tokens tokens/done
haiku   low         3     2     50%      1    0     0    0.3  96667      145000
haiku   medium      1     1    100%      0    0     0    2.0 100000      100000
sonnet  high        2     2      0%      0    1     1    0.0  30000           -
skipped 3 lines without the 9-field format
tokens known for 6 of 6 attempts
rounds known for 6 of 6 attempts`

test('the stats table matches the expected table for its fixture', () => {
  expect(statsTable(FIXTURE)).toBe(WANT)
})

test('a line keeps nine fields whatever the reason holds', () => {
  const line = runlogLine({ date: '2026-10-30', task: 'a | b', model: 'haiku', effort: 'low', attempt: 1, outcome: 'done', tokens: 5, reason: 'x | y\nz' })
  expect(line).toBe('2026-10-30 | a/b | haiku | low | 1 | done | - | 5 | x/y z')
  expect(runlogLine({ date: '2026-10-30', task: 't', model: 'codex | gpt', effort: 'low', attempt: 1, outcome: 'done', reason: 'r' })).toBe('2026-10-30 | t | codex/gpt | low | 1 | done | - | - | r')
})

function fakeFs() {
  const files: Record<string, string> = {}
  const $ = {
    fs: {
      exists: async (path: string) => path in files,
      read: async (path: string) => files[path] ?? Promise.reject(new Error('missing')),
      write: async (path: string, text: string) => void (files[path] = text),
    },
  }

  return { $: $ as never, files }
}

test('local state writes the run log under the root and ignores the folder', async () => {
  const { $, files } = fakeFs()
  await appendRunlog($, '/main', 'one')
  await appendRunlog($, '/main', 'two')

  expect(files).toEqual({ '/main/.village/.gitignore': '*\n', '/main/.village/RUNLOG.md': 'one\ntwo\n' })
})

function engine(on: On, roster: AgentInfo[], repo: { root: string } | null) {
  const files: Record<string, string> = {}
  mock.env(on, {})
  mock.clock(on)
  on('fs.exists', (_, e) => ({ value: e.path in files }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    if (!(e.path in files)) throw new Error('missing')

    return { value: files[e.path]! }
  })
  on('fs.write', (_, e) => {
    if (state.failWrite) throw new Error('disk full')
    files[e.path] = e.text

    return { value: undefined }
  })
  const state = { cleared: false, spawns: 0, logs: [] as string[], refuse: '', bash: '', failWrite: false }
  on('ui.log', (_, e) => {
    state.logs.push(e.text)

    return { value: undefined }
  })
  on('session.send', (_, e) => (e.to === state.refuse ? { isDelivered: false as const, reason: 'nobody' } : { isDelivered: true as const }))
  on('session.repo', () => ({ value: repo as never }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.root', () => ({ value: '/linked' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: roster }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash') return { result: { stdout: state.bash, stderr: '', interrupted: false }, text: state.bash }
    if (e.tool === 'Agent') return { result: { agentId: `a${++state.spawns}` } }
    if (e.tool === 'TaskUpdate' && state.cleared) return { result: { success: false, taskId: e.taskId, updatedFields: [], error: 'Task not found' } }
    if (e.tool === 'TaskCreate') return { result: { task: { id: e.subject, subject: e.subject } } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } }
    if (e.tool === 'TaskList') return { result: { tasks: [] } }

    return { result: {} }
  })

  return { files, state }
}

const impl = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@t`, name: 'impl', description: 'impl', type: 'teammate', status: 'running' })
const LOG = '/main/.village/RUNLOG.md'

test('a first-try verify writes one done line with summed tokens, from a linked worktree to the main checkout', async ($, on) => {
  const seen = engine(on, [impl('a1')], { root: '/main' })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl', status: 'in_progress' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  const usage = { model: 'm', input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 }
  await $.turn.complete({ agentId: 'a1', reason: 'answer', usage, durationMs: 1 } as never)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', usage, durationMs: 1 } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: '12 tests pass', rounds: 1 } })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: 'checked again' } })

  expect(seen.files['/main/.village/.gitignore']).toBe('*\n')
  expect(seen.files[LOG]).toMatch(/^\d{4}-\d\d-\d\d \| hero \| haiku \| low \| 1 \| done \| 1 \| 20\/40\/200\/10 \| 12 tests pass\n$/)
  expect(Object.keys(seen.files).filter(p => p.includes('linked'))).toEqual([])
})

test('a verify with a model in its metadata logs that model, and keeps the holder effort and its own tokens', async ($, on) => {
  const seen = engine(on, [impl('a1')], { root: '/main' })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl', status: 'in_progress' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  const usage = { model: 'm', input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  await $.turn.complete({ agentId: 'a1', reason: 'answer', usage, durationMs: 1 } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: 'ok', model: 'codex/gpt-test' } })

  expect(seen.files[LOG]).toMatch(/^\d{4}-\d\d-\d\d \| hero \| codex\/gpt-test \| low \| 1 \| done \| - \| 10\/0\/0\/0 \| ok\n$/)
})

test('a strike with a model in its metadata logs that model', async ($, on) => {
  const seen = engine(on, [impl('a1')], { root: '/main' })
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { strike: 'wrong approach', model: 'codex/gpt-test' } })

  expect(seen.files[LOG]).toMatch(/ \| hero \| codex\/gpt-test \| low \| 1 \| strike \| - \| 0\/0\/0\/0 \| wrong approach\n$/)
})

test('a strike then a respawn under the same name writes a strike line, then attempt 2', async ($, on) => {
  const seen = engine(on, [impl('a1')], { root: '/main' })
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { strike: 'wrong approach' } })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { strike: 'again' } })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'opus', effort: 'high', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: 'ok' } })

  const lines = seen.files[LOG]!.trim().split('\n').map(l => l.split(' | ').slice(2))
  expect(lines).toEqual([['haiku', 'low', '1', 'strike', '-', '0/0/0/0', 'wrong approach'], ['sonnet', 'high', '2', 'strike', '-', '0/0/0/0', 'again'], ['opus', 'high', '3', 'done', '-', '0/0/0/0', 'ok']])
})

test('the lead verifying its own task logs the lead model, and a session outside a repo writes under its own root', async ($, on) => {
  const seen = engine(on, [], null)
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'mine', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'mine', status: 'completed', metadata: { verified: 'checked' } })

  expect(seen.files['/linked/.village/RUNLOG.md']).toMatch(/ \| mine \| claude-opus-5-5 \| - \| 1 \| done \| - \| - \| checked\n$/)
})

test('a teammate cannot write a run log line', async ($, on) => {
  const seen = engine(on, [], { root: '/main' })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'x' }, agentId: 'a1' })

  expect(seen.files[LOG]).toBeUndefined()
})

test('a late turn of a replaced agent, and a verified teammate taking a new task, leave the next count alone, and a respawn without a strike is still attempt 1', async ($, on) => {
  const seen = engine(on, [impl('a1'), impl('a2')], { root: '/main' })
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  const usage = { model: 'm', input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const turn = (agentId: string) => $.turn.complete({ agentId, reason: 'answer', usage, durationMs: 1 } as never)
  for (const subject of ['one', 'two']) await $.tool.call({ tool: 'TaskCreate', subject, description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'one', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await turn('a1')
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await turn('a2')
  await turn('a1')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'one', status: 'completed', metadata: { verified: 'ok' } })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', owner: 'impl' })
  await turn('a2')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', status: 'completed', metadata: { verified: 'ok' } })

  const lines = seen.files[LOG]!.trim().split('\n').map(l => l.split(' | ').slice(4, 8))
  expect(lines).toEqual([['1', 'done', '-', '10/0/0/0'], ['1', 'done', '-', '10/0/0/0']])
})

test('with lead rules off, complete then verify still logs, and a verify on an unfinished task logs nothing', async ($, on) => {
  const seen = engine(on, [], { root: '/main' })
  await $.session.start(START)
  for (const subject of ['one', 'two']) await $.tool.call({ tool: 'TaskCreate', subject, description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', metadata: { verified: 'too early' } })
  expect(seen.files[LOG]).toBeUndefined()
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'one', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'one', metadata: { verified: 'ok' } })

  expect(seen.files[LOG]).toMatch(/ \| one \| .* \| done \| - \| - \| ok\n$/)
})

test('a verify the engine answers with task not found, after it cleared its list, still logs one line', async ($, on) => {
  const seen = engine(on, [], { root: '/main' })
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed' })
  seen.state.cleared = true
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'ok' } })

  expect(seen.files[LOG]).toMatch(/ \| hero \| .* \| done \| - \| - \| ok\n$/)
})

test('a teammate cannot add an attempt, and a replaced agent that never reported cannot take its replacement', async ($, on) => {
  const seen = engine(on, [impl('a1'), impl('a3')], { root: '/main' })
  await $.session.start(START)
  const usage = { model: 'm', input_tokens: 7, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const turn = (agentId: string) => $.turn.complete({ agentId, reason: 'answer', usage, durationMs: 1 } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'opus', effort: 'high', prompt: 'p', description: 'd', agentId: 'a9' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await turn('a1')
  await turn('a3')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: 'ok' } })

  expect(seen.files[LOG]).toMatch(/ \| hero \| sonnet \| high \| 1 \| done \| - \| 7\/0\/0\/0 \| ok\n$/)
})

test('a log the mod wrote reads in the stats table', () => {
  const log = ['2026-10-30 | a | haiku | low | 1 | strike | - | 0 | x', '2026-10-30 | a | haiku | low | 2 | done | 2 | 100 | y', '2026-10-30 | b | haiku | low | 1 | done | - | - | z'].join('\n')

  expect(statsTable(log)).toBe(`model   effort  tries tasks 1st-try strike fail block rounds tokens tokens/done
haiku   low         3     2     50%      1    0     0    2.0     50          50
skipped 0 lines without the 9-field format
tokens known for 2 of 3 attempts
rounds known for 1 of 3 attempts`)
})

test('a task stopped from outside on attempt 1 and done on attempt 2 is first-try done', () => {
  const log = ['2026-10-30 | T1 | haiku | low | 1 | blocked | - | - | stopped', '2026-10-30 | T1 | haiku | low | 2 | done | - | 100 | ok'].join('\n')

  expect(statsTable(log)).toBe(`model   effort  tries tasks 1st-try strike fail block rounds tokens tokens/done
haiku   low         2     1    100%      0    0     1      -    100         100
skipped 0 lines without the 9-field format
tokens known for 1 of 2 attempts
rounds known for 0 of 2 attempts`)
})

test('a task whose later attempt ran in another group has no first try there', () => {
  const log = ['2026-10-30 | T2 | sonnet | high | 1 | strike | 1 | 100 | wrong', '2026-10-30 | T2 | haiku | low | 2 | done | - | 50 | fixed'].join('\n')

  expect(statsTable(log)).toBe(`model   effort  tries tasks 1st-try strike fail block rounds tokens tokens/done
haiku   low         1     1       -      0    0     0      -     50          50
sonnet  high        1     1      0%      1    0     0    1.0    100           -
skipped 0 lines without the 9-field format
tokens known for 2 of 2 attempts
rounds known for 1 of 2 attempts`)
})

test('a respawn the roster names impl-2 still has its tokens counted, by the id its spawn returned', async ($, on) => {
  const seen = engine(on, [impl('a1'), { ...impl('a2'), name: 'impl-2' }], { root: '/main' })
  await $.session.start(START)
  const usage = { model: 'm', input_tokens: 9, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage, durationMs: 1 } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: 'ok' } })

  expect(seen.files[LOG]).toMatch(/ \| hero \| sonnet \| high \| 1 \| done \| - \| 9\/0\/0\/0 \| ok\n$/)
})

test('--since keeps only the lines dated on or after it', () => {
  const log = ['2026-10-22 | A | haiku | low | 1 | done | - | 10 | old', '2026-10-23 | B | haiku | low | 1 | done | - | 20 | new'].join('\n')

  expect(statsTable(log, '2026-10-23')).toBe(`model   effort  tries tasks 1st-try strike fail block rounds tokens tokens/done
haiku   low         1     1    100%      0    0     0      -     20          20
skipped 0 lines without the 9-field format
tokens known for 1 of 1 attempts
rounds known for 0 of 1 attempts`)
})

test('a file of review lines prints a table per reviewer, with a trailing name stripped', () => {
  const log = ['# Review log', '2026-10-31 | #215 | sonnet | sonnet (weaver) | 3 | 3 | 0', '2026-10-31 | #216 | sonnet | sonnet (miller) | 5 over 3 rounds | 4 | 1', '2026-10-31 | #215 | sonnet | codex/gpt-6.1-sol | 0 | 0 | 0'].join('\n')

  expect(statsTable(log)).toBe(`reviewer          reviews findings real real-share also-found
codex/gpt-6.1-sol       1        0    0          -          0
sonnet                  2        8    7        87%          1`)
})

test('a review that never ran, written with dashes, is not counted as a clean one', () => {
  expect(statsTable('2026-10-31 | #203 | sonnet | codex/gpt-6.1-sol | - | - | -\n2026-10-31 | #204 | sonnet | opus | 1 | 1 | 0')).toBe(`reviewer reviews findings real real-share also-found
opus           1        1    1       100%          0`)
})

test('tokens/done counts every known token over the done lines, and is a dash when no tokens are known', () => {
  const log = ['2026-10-30 | A | haiku | high | 1 | done | - | - | x', '2026-10-30 | B | haiku | low | 1 | done | - | 100 | x', '2026-10-30 | C | haiku | low | 1 | done | - | - | x'].join('\n')
  const lines = statsTable(log).split('\n')

  expect(lines[1]).toMatch(/ - +-$/)
  expect(lines[2]).toMatch(/ 100 +50$/)
})

test('--since does not make a task struck before it a first-try success', () => {
  const log = ['2026-10-22 | T | haiku | low | 1 | strike | - | 10 | x', '2026-10-23 | T | haiku | low | 2 | done | - | 20 | x'].join('\n')

  expect(statsTable(log, '2026-10-23').split('\n')[1]).toMatch(/ 1 + 1 + - /)
})

test('a long model name widens the model column for the header and every row', () => {
  const log = ['2026-10-30 | A | claude-sonnet-5-5 | high | 1 | done | - | 5 | x', '2026-10-30 | B | haiku | low | 1 | done | - | 5 | x'].join('\n')
  const lines = statsTable(log).split('\n')

  expect(lines.slice(0, 3).map(l => l.search(/ (effort|high|low) /))).toEqual([17, 17, 17])
})

test('tokens/done carries the tokens of a strike into the cost of the done attempt', () => {
  const log = ['2026-10-30 | T | haiku | low | 1 | strike | - | 120000 | x', '2026-10-30 | T | haiku | low | 2 | done | - | 90000 | x'].join('\n')

  expect(statsTable(log).split('\n')[1]).toMatch(/ 210000$/)
})

test('a review file stays a review table when --since or dashes leave no review to count', () => {
  const header = 'reviewer reviews findings real real-share also-found'
  const log = ['2026-10-22 | #203 | sonnet | opus | 1 | 1 | 0', '2026-10-31 | #204 | sonnet | opus | - | - | -'].join('\n')

  expect(statsTable(log, '2026-10-30')).toBe(header)
  expect(statsTable('2026-10-31 | #204 | sonnet | opus | - | - | -')).toBe(header)
})

const REVIEWER = 'village:code-reviewer'
const rev = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@t`, name: 'rev', description: 'rev', type: 'teammate', status: 'running' })

async function pair($: Engine, metadata?: object) {
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '', ...(metadata && { metadata }) })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'Agent', name: 'rev', subagent_type: REVIEWER, model: 'sonnet', prompt: 'p', description: 'd' })
}
const verdict = ($: Engine, text: string, from = 'a2', to = 'impl') => $.session.send({ to, text, agentId: from } as never)
const verify = ($: Engine, metadata: object = {}) => $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', metadata: { verified: 'ok', ...metadata } })

test('two CHANGES verdicts then APPROVE log 2 rounds, and an explicit metadata.rounds wins over them', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await verdict($, 'CHANGES\n1. runlog.ts:3 wrong')
  await verdict($, '**Verdict: CHANGES**')
  await verdict($, 'APPROVE, no findings')
  await verify($, { rounds: 5 })
  expect(seen.files[LOG]).toMatch(/ \| done \| 5 \| 0\/0\/0\/0 \| ok\n$/)

  await $.tool.call({ tool: 'TaskCreate', subject: 'two', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', owner: 'impl' })
  await verdict($, 'CHANGES')
  await verdict($, 'APPROVE')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', status: 'completed', metadata: { verified: 'ok' } })
  expect(seen.files[LOG]!.trim().split('\n').at(-1)).toMatch(/ \| done \| 1 \| 0\/0\/0\/0 \| ok$/)
})

test('a verdict whose send is refused counts nothing, and one to the roster name impl-2 counts', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2'), { ...impl('a3'), name: 'impl-2' }], { root: '/main' })
  await pair($)
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  seen.state.refuse = 'impl'
  await verdict($, 'CHANGES')
  seen.state.refuse = ''
  await verdict($, 'CHANGES', 'a2', 'impl-2')
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| done \| 1 \| 0\/0\/0\/0 \| ok\n$/)
})

test('a verdict to a replaced implementer by its id, or to a name spelled with a ref, lands on the right attempt', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2'), impl('a3')], { root: '/main' })
  await pair($)
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await verdict($, 'CHANGES', 'a2', 'a1')
  await verdict($, 'CHANGES', 'a2', 'impl [x1]')
  await verdict($, 'APPROVE', 'a2', 'impl [x1]')
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| sonnet \| high \| 1 \| done \| 1 \| 0\/0\/0\/0 \| ok\n$/)
})

test('an APPROVE first logs 0 rounds', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await verdict($, 'Verdict: APPROVE')
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| done \| 0 \| 0\/0\/0\/0 \| ok\n$/)
})

test('the word changes in prose, a verdict from a non-reviewer and one to the lead count nothing', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await verdict($, 'The changes look fine to me, but I will APPROVE only after CHANGES to the docs are listed.')
  await verdict($, 'CHANGES', 'a1', 'rev')
  await verdict($, 'CHANGES', 'a2', 'team-lead')
  await verdict($, '> CHANGES\nYes, that finding still stands.')
  await verify($, { rounds: 3 })

  expect(seen.files[LOG]).toMatch(/ \| done \| 3 \| 0\/0\/0\/0 \| ok\n$/)
})

test('a verify with no verdict seen and no metadata.rounds gets a note naming the field, and a counted one gets none', async ($, on) => {
  engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  const noted = await verify($)
  expect(noted.context?.join('\n')).toMatch(/metadata\.rounds/)

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl', status: 'in_progress' })
  await verdict($, 'APPROVE')
  const quiet = await verify($)
  expect(quiet.context).toBeUndefined()
})

test('a respawned implementer starts at 0 rounds, and a verified teammate starts again', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2'), impl('a3')], { root: '/main' })
  await pair($)
  await verdict($, 'CHANGES')
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await verdict($, 'APPROVE')
  await verify($)
  expect(seen.files[LOG]).toMatch(/ \| done \| 0 \| 0\/0\/0\/0 \| ok\n$/)

  await $.tool.call({ tool: 'TaskCreate', subject: 'two', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', owner: 'impl' })
  await verdict($, 'CHANGES')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', status: 'completed', metadata: { verified: 'ok' } })
  expect(seen.files[LOG]!.trim().split('\n').at(-1)).toMatch(/ \| two \| .* \| 1 \| done \| 1 \| 0\/0\/0\/0 \| ok$/)
})

test('counts survive a reload', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await verdict($, 'CHANGES')
  await $.session.start(START)
  await verdict($, 'CHANGES')
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| done \| 2 \| 0\/0\/0\/0 \| ok\n$/)
})

test('a reviewer type of the project fails open with one log line and falls back to metadata.rounds', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await $.tool.call({ tool: 'Agent', name: 'rev2', subagent_type: 'house-reviewer', model: 'sonnet', prompt: 'p', description: 'd' })
  await $.tool.call({ tool: 'Agent', name: 'rev3', subagent_type: 'house-reviewer', model: 'sonnet', prompt: 'p', description: 'd' })
  await $.session.send({ to: 'impl', text: 'CHANGES', agentId: 'a3' } as never)
  await verify($, { rounds: 2 })

  expect(seen.state.logs.filter(l => /house-reviewer/.test(l))).toHaveLength(1)
  expect(seen.files[LOG]).toMatch(/ \| done \| 2 \| 0\/0\/0\/0 \| ok\n$/)
})

test('metadata.class from TaskCreate goes into the reason as class=', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($, { class: 'mechanical' })
  await verdict($, 'APPROVE')
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| class=mechanical ok\n$/)
})

test('a task created without a class drops the class an earlier task left on its reused id', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '', metadata: { class: 'mechanical' } })
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| done \| - \| - \| ok\n$/)
})

test('rounds known for N of M prints beside the tokens line', () => {
  const log = ['2026-10-30 | A | haiku | low | 1 | done | 1 | 5 | x', '2026-10-30 | B | haiku | low | 1 | done | - | 5 | x'].join('\n')

  expect(statsTable(log).split('\n').slice(-2)).toEqual(['tokens known for 2 of 2 attempts', 'rounds known for 1 of 2 attempts'])
})

const U = (input: number, output = 0) => ({ model: 'm', input_tokens: input, output_tokens: output, cache_read_input_tokens: input * 10, cache_creation_input_tokens: 1 })

test('a reviewer turn before and after its first message credits the implementer it reviews, and a late turn after the verify credits nothing', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await $.turn.complete({ agentId: 'a1', reason: 'answer', usage: U(1), durationMs: 1 } as never)
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(2), durationMs: 1 } as never)
  await verdict($, 'CHANGES')
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(3), durationMs: 1 } as never)
  await verify($)
  await $.tool.call({ tool: 'TaskCreate', subject: 'two', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', owner: 'impl' })
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(4), durationMs: 1 } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', status: 'completed', metadata: { verified: 'ok' } })

  const lines = seen.files[LOG]!.trim().split('\n').map(l => l.split(' | ')[7])
  expect(lines).toEqual(['6/0/60/3', '0/0/0/0'])
})

test('an implementer messaging its reviewer first pairs them too', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(2), durationMs: 1 } as never)
  await $.session.send({ to: 'rev', text: 'PR is up', agentId: 'a1' } as never)
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(3), durationMs: 1 } as never)
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| 5\/0\/50\/2 \| ok\n$/)
})

test('the Codex usage line adds to the holder own counts, and a resume replaces rather than adds', async ($, on) => {
  const seen = engine(on, [impl('a1')], { root: '/main' })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl' })
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.turn.complete({ agentId: 'a1', reason: 'answer', usage: U(1), durationMs: 1 } as never)
  seen.state.bash = 'codex usage: 650K tokens (585K cached) · 5h 7% · week 1% · model gpt-test · exit 0\n'
  await $.tool.call({ tool: 'Bash', command: 'mod/bin/codex task --write', agentId: 'a1' } as never)
  seen.state.bash = 'codex usage: 750K tokens (600K cached) · 5h 8% · week 1% · model gpt-test · exit 0\n'
  await $.tool.call({ tool: 'Bash', command: 'mod/bin/codex task --write --resume-last', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'mod/bin/codex review --base main', agentId: 'a1' } as never)
  await verify($, { model: 'codex/gpt-test' })

  expect(seen.files[LOG]).toMatch(/ \| 150001\/0\/600010\/1 \| ok\n$/)
})

test('old plain-number lines and new four-count lines both read in stats, and dashes stay out of the means', () => {
  const log = ['2026-11-01 | A | haiku | low | 1 | done | - | 100 | old', '2026-11-01 | B | haiku | low | 1 | done | - | 10/20/30/40 | new', '2026-11-01 | C | codex/gpt-test | low | 1 | done | - | -/-/600/- | codex', '2026-11-01 | D | haiku | low | 1 | done | - | -/-/-/- | none'].join('\n')
  const lines = statsTable(log).split('\n')

  expect(lines[1]).toMatch(/^codex\/gpt-test low +1 +1 +100% +0 +0 +0 +- +600 +600$/)
  expect(lines[2]).toMatch(/^haiku +low +3 +3 +100% +0 +0 +0 +- +100 +67$/)
  expect(lines.at(-3)).toBe('tokens known for 3 of 4 attempts')
  expect(lines.at(-1)).toBe('a codex line counts in as the uncached input and the output together')
})

test('verdicts from two reviewers on one implementer are ambiguous, so metadata.rounds is used or a note asks for it', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2'), { ...rev('a3'), name: 'rev2' }], { root: '/main' })
  await pair($)
  await $.tool.call({ tool: 'Agent', name: 'rev2', subagent_type: REVIEWER, model: 'sonnet', prompt: 'p', description: 'd' })
  await verdict($, 'CHANGES')
  await verdict($, 'CHANGES', 'a3')
  const noted = await verify($)
  expect(noted.context?.join('\n')).toMatch(/metadata\.rounds/)
  expect(seen.files[LOG]).toMatch(/ \| done \| - \| /)

  await $.tool.call({ tool: 'TaskCreate', subject: 'two', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', owner: 'impl' })
  await verdict($, 'CHANGES')
  await verdict($, 'CHANGES', 'a3')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', status: 'completed', metadata: { verified: 'ok', rounds: 2 } })
  expect(seen.files[LOG]!.trim().split('\n').at(-1)).toMatch(/ \| done \| 2 \| /)
})

test('a verdict to a name credits the roster agent that name resolves to, not the newest spawn under it', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2'), { ...impl('a3'), name: 'impl-2' }], { root: '/main' })
  await pair($)
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await verdict($, 'CHANGES', 'a2', 'impl')
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| sonnet \| high \| 1 \| done \| - \| /)
})

test('a reviewer first addressing a retired spawn by id credits that spawn, not its replacement', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2'), impl('a3')], { root: '/main' })
  await pair($)
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'sonnet', effort: 'high', prompt: 'p', description: 'd' })
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(2), durationMs: 1 } as never)
  await verdict($, 'APPROVE', 'a2', 'a1')
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(3), durationMs: 1 } as never)
  await verify($)

  expect(seen.files[LOG]).toMatch(/ \| sonnet \| high \| 1 \| done \| - \| 0\/0\/0\/0 \| ok\n$/)
})

test('a failed log write still closes the reviewer pairs', async ($, on) => {
  const seen = engine(on, [impl('a1'), rev('a2')], { root: '/main' })
  await pair($)
  await verdict($, 'APPROVE')
  seen.state.failWrite = true
  await verify($)
  seen.state.failWrite = false
  await $.tool.call({ tool: 'TaskCreate', subject: 'two', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', owner: 'impl' })
  await $.turn.complete({ agentId: 'a2', reason: 'answer', usage: U(5), durationMs: 1 } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'two', status: 'completed', metadata: { verified: 'ok' } })

  expect(seen.state.logs.some(l => /run log not written/.test(l))).toBe(true)
  expect(seen.files[LOG]).toMatch(/ \| two \| .* \| 0\/0\/0\/0 \| ok\n$/)
})
