import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { loopLine } from './loop'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
type Test = Parameters<TestBody>

// Stands in for the engine, keeping each line the mod logs.
function engine(on: Test[1]) {
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  mock.clock(on)
  mock.session(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.list', () => ({ value: [{ id: 'a1', name: 'fletcher' }, { id: 'a2', name: 'miller' }] as AgentInfo[] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('tool.call', () => ({ result: {} }))

  return logged
}

const call = ($: Test[0], input: object) => $.tool.call({ tool: 'Bash', command: 'gh pr checks 5', ...input } as Parameters<typeof $.tool.call>[0])
const times = async (n: number, $: Test[0], input: object = {}) => {
  for (let i = 0; i < n; i++) await call($, { tool_use_id: `t${i}`, ...input })
}
const warnings = (logged: string[]) => logged.filter(line => line.startsWith('village: ') && line.includes(' repeated '))

test('the fifth identical call logs one line and the sixth does not log again', async ($, on) => {
  const logged = engine(on)
  await $.session.start(START)
  await times(4, $)
  expect(warnings(logged)).toEqual([])
  await times(1, $)
  expect(warnings(logged)).toEqual(['village: lead repeated Bash 5 times: gh pr checks 5'])
  await times(3, $)
  expect(warnings(logged)).toHaveLength(1)
})

test('a different call ends the episode and the next run of five logs again', async ($, on) => {
  const logged = engine(on)
  await $.session.start(START)
  await times(4, $)
  await times(1, $, { command: 'gh pr checks 6' })
  await times(4, $)
  expect(warnings(logged)).toEqual([])
  await times(1, $)
  expect(warnings(logged)).toEqual(['village: lead repeated Bash 5 times: gh pr checks 5'])
})

test('sleep and --watch commands never count', async ($, on) => {
  const logged = engine(on)
  await $.session.start(START)
  await times(6, $, { command: 'sleep 30' })
  await times(6, $, { command: 'gh run watch 1 --watch' })
  expect(warnings(logged)).toEqual([])
})

test('agents are counted apart and named from the roster', async ($, on) => {
  const logged = engine(on)
  await $.session.start(START)
  for (let i = 0; i < 4; i++) {
    await call($, { agentId: 'a1' })
    await call($, { agentId: 'a2' })
  }
  expect(warnings(logged)).toEqual([])
  await call($, { agentId: 'a2' })
  expect(warnings(logged)).toEqual(['village: miller repeated Bash 5 times: gh pr checks 5'])
})

test('a long input is cut', () => {
  expect(loopLine('lead', 'Read', 'x'.repeat(80))).toBe(`village: lead repeated Read 5 times: ${'x'.repeat(60)}...`)
})
