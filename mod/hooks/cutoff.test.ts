import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import { agentInfo } from './agentinfo'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const teammate = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status: 'running' })

test('a final max_tokens step logs a cut-off line, and a recovered one does not', async ($, on) => {
  mock.clock(on)
  const logged: string[] = []
  const stops: Record<string, string> = {}
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('fs.read', (_, e) => ({ value: e.path.includes('/protocol/') ? 'x' : '{}' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  // eslint-disable-next-line require-yield
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: stops[`${e.agentId}:${e.index}`] ?? 'end_turn', usage: null } as never
  })
  await $.session.start(START)
  const step = async (index: number, agentId: string) => {
    for await (const _ of $.turn.step({ turnId: 't', index, model: 'm', messageCount: 1, agentId })) void _
  }
  const end = (agentId: string, reason: 'answer' | 'aborted' | 'error' | 'refusal' = 'answer') =>
    $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId, reason } as never)

  stops['impl-1:0'] = 'max_tokens'
  await step(0, 'impl-1')
  await step(1, 'impl-1')
  await end('impl-1')
  expect(logged).toEqual([])

  stops['impl-1:3'] = 'max_tokens'
  await step(2, 'impl-1')
  await step(3, 'impl-1')
  await end('impl-1')
  expect(logged).toEqual(["impl-1's reply was cut off (max_tokens)"])

  await end('impl-1')
  expect(logged).toHaveLength(1)
})

test('an aborted or errored turn leaves no cut-off state for the next answer', async ($, on) => {
  mock.clock(on)
  const logged: string[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('fs.read', (_, e) => ({ value: e.path.includes('/protocol/') ? 'x' : '{}' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  // eslint-disable-next-line require-yield
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'max_tokens', usage: null } as never
  })
  await $.session.start(START)
  const run = async (reason: 'answer' | 'aborted' | 'error' | 'refusal', steps: number) => {
    for (let index = 0; index < steps; index++) {
      for await (const _ of $.turn.step({ turnId: 't', index, model: 'm', messageCount: 1, agentId: 'impl-1' })) void _
    }
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId: 'impl-1', reason } as never)
  }

  await run('aborted', 1)
  await run('answer', 0)
  await run('error', 1)
  await run('answer', 0)
  await run('refusal', 1)
  await run('answer', 0)
  expect(logged).toEqual([])
})
