import type { AgentInfo, On, StateRead } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { Team } from '../types'
import { agentInfo } from './agentinfo'
import { PERMISSION_GRACE_MS, REPEAT_WINDOW_MS } from './team'

const needPermission = ($: Engine, id: string, tool: string, agentId?: string) =>
  $.tool.check({ tool, input: {}, tool_use_id: id, agentId, approver: 'person' })

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

const teammate = (id: string, status: AgentInfo['status'] = 'running'): AgentInfo => agentInfo({
  id,
  teammateId: `${id}@team`,
  name: id,
  description: id,
  type: 'teammate',
  status,
})
const subagent = (id: string, parentId: string, status: AgentInfo['status'] = 'running'): AgentInfo => agentInfo({
  id,
  parentId,
  description: `${id} task`,
  type: 'Explore',
  status,
})

// Stands in for the engine: the roster, the session's start and every tool call.
// It reads the model back as last written, since a test's `$` has no state noun.
function engine(on: On, roster: { list: AgentInfo[] }) {
  const seen: { team?: Team; asked?: Team } = {}
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team

    return next(e)
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('fs.read', (_, e) => {
    if (e.path.includes('/protocol/')) return { value: 'x' }
    throw new Error('no such file')
  })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('tool.check', (_, e) => ({ decision: e.approver === 'person' && !(e.input as { allow?: boolean }).allow ? 'ask' : 'allow' }))
  on('agent.list', () => ({ value: roster.list }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('session.receive', (_, e) => ({ text: e.text }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: String(e.subject.length), subject: e.subject } } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } }
    if (e.tool === 'TaskList') return { result: { tasks: [] } }
    if (e.tool === 'Write' || (e.tool === 'SendMessage' && e.to === 'denied')) return { deny: 'no' }
    if (e.tool === 'AskUserQuestion') seen.asked = seen.team

    return { result: {} }
  })

  return seen
}

const ask = (question: string) => ({
  tool: 'AskUserQuestion' as const,
  questions: [{ question, header: 'Pick', options: [], multiSelect: false }],
})

const from = (name: string) => ({ kind: 'peer' as const, teammate: name, isVerified: true })
const idleText = (name: string, reason = 'available') =>
  JSON.stringify({ type: 'idle_notification', from: name, timestamp: '2026-10-23T10:00:00Z', idleReason: reason, result: 'Job 1 done: commit abc, tests pass' })
const hold = (name: string) => `held idle report from ${name} (repeats its last message)`

test('a lead, two teammates and a subagent give three creatures and a glyph, kept over a reload', async ($, on) => {
  mock.clock(on)
  const roster = { list: [teammate('impl-1'), teammate('impl-2'), subagent('s1', 'impl-1')] }
  const seen = engine(on, roster)
  await $.session.start(START)

  const villagers = Object.values(seen.team!.agents).filter(a => a.kind !== 'subagent')
  expect(villagers).toHaveLength(3)
  expect(new Set(villagers.map(a => a.creature)).size).toBe(3)
  expect(new Set(villagers.map(a => a.colour)).size).toBe(3)
  expect(seen.team!.agents.s1).toMatchObject({ kind: 'subagent', parentId: 'impl-1' })

  roster.list = [roster.list[1]!, roster.list[0]!, roster.list[2]!]
  await $.session.start(START)
  for (const a of villagers) expect(seen.team!.agents[a.id]).toMatchObject({ creature: a.creature, colour: a.colour })
})

test('a reload drops needs-you items whose agent is gone', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('impl-1')] }
  const seen = engine(on, roster)
  await $.session.start(START)
  await needPermission($, 'a', 'Bash', 'impl-1')
  await clock.advance(GRACE)
  expect(seen.team!.needsYou).toHaveLength(1)

  roster.list = []
  await $.session.start(START)
  expect(seen.team!.needsYou).toEqual([])
})

test('task calls fill the board, and unknown ids create tasks', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)

  for (const subject of ['a', 'bb', 'ccc', 'dddd', 'eeeee']) {
    await $.tool.call({ tool: 'TaskCreate', subject, description: '' })
  }
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress', owner: 'impl-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '42', status: 'in_progress' })

  const { tasks } = seen.team!
  expect(tasks['2']).toMatchObject({ id: '2', subject: 'bb', owner: 'impl-1', state: 'doing' })
  expect(tasks['3']?.state).toBe('done')
  expect(tasks['42']?.state).toBe('doing')
})

test('moved names the task the last TaskUpdate changed the state of, and a TaskList seed never sets it', async ($, on) => {
  mock.clock(on)
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: [{ id: '1', subject: 'a', status: 'completed', blockedBy: [] }] } }))
  const seen = engine(on, { list: [] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'b', description: '' })
  expect(seen.team!.moved).toBeUndefined()

  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  expect(seen.team!.moved).toBe('1')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', metadata: { note: 'x' } })
  expect(seen.team!.moved).toBe('1')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress' })
  expect(seen.team!.moved).toBe('2')

  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.moved).toBe('2')
})

test('a TaskCreate on the moved id does not leave the marker on the new task', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  expect(seen.team!.moved).toBe('1')

  await $.tool.call({ tool: 'TaskCreate', subject: 'b', description: '' })
  expect(seen.team!.moved).toBeUndefined()
})

test('a TaskList row on the moved id with another subject does not keep the marker', async ($, on) => {
  mock.clock(on)
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: [{ id: '1', subject: 'other', status: 'pending', blockedBy: [] }] } }))
  const seen = engine(on, { list: [] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  expect(seen.team!.moved).toBe('1')

  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.moved).toBeUndefined()
})

test("the lead's question is a needs-you item until answered", async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)
  await $.tool.call(ask('A or B?'))

  expect(seen.asked?.needsYou).toEqual([expect.objectContaining({ kind: 'question', agentId: 'lead', text: 'A or B?' })])
  expect(seen.team!.needsYou).toEqual([])
})

const GRACE = PERMISSION_GRACE_MS

test('a permission request still waiting after the grace period is an item, and clears when the tool runs or is denied', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await needPermission($, 'a', 'Bash')
  await needPermission($, 'b', 'Write', 'impl-1')
  expect(seen.team!.needsYou).toEqual([])
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => [n.kind, n.agentId, n.text])).toEqual([
    ['permission', 'lead', 'Bash'],
    ['permission', 'impl-1', 'Write'],
  ])

  await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'a' })
  await $.tool.call({ tool: 'Write', file_path: 'a', content: '', agentId: 'impl-1', tool_use_id: 'b' })
  expect(seen.team!.needsYou).toEqual([])
})

test('a permission item names the command or file, and clears when its call is denied after the item was raised', async ($, on) => {
  const clock = mock.clock(on)
  // The engine pins a dispatch's reads to the moment of its first read until one of its writes misses,
  // so the call's own hook reads the model from before the item was raised.
  const ref = { plugin: 'village', key: 'model' } as const
  let last: StateRead<Team> | undefined
  let pinned: StateRead<Team> | undefined
  on('state.get', ref, async (_, e, next) => (pinned ? { value: pinned } : next(e)))
  on('state.set', ref, async (_, e, next) => {
    const ran = await next(e)
    if (ran.value?.isSet) last = { value: e.value, version: ran.value.version }
    else pinned = undefined

    return ran
  })
  let release = () => {}
  on('tool.call', { tool: 'Bash' }, async () => {
    const began = last
    await new Promise<void>(resolve => (release = resolve))
    pinned = began

    return { deny: 'The user said no' }
  })
  const seen = engine(on, { list: [] })
  await $.session.start(START)

  await $.tool.check({ tool: 'Bash', input: { command: 'curl -sI https://example.com\necho hi' }, tool_use_id: 'a', approver: 'person' })
  const call = $.tool.call({ tool: 'Bash', command: 'curl -sI https://example.com\necho hi', tool_use_id: 'a' })
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => n.text)).toEqual(['Bash: curl -sI https://example.com'])

  release()
  await call
  pinned = undefined
  expect(seen.team!.needsYou).toEqual([])
})

test('a call settled before the grace period raises no item', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)

  await needPermission($, 'a', 'Bash')
  await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'a' })
  await clock.advance(GRACE)
  expect(seen.team!.needsYou).toEqual([])
})

test('a teammate call whose check names no approver raises an item while it stays open past the grace period', async ($, on) => {
  const clock = mock.clock(on)
  on('tool.check', { tool: 'Bash' }, () => ({ decision: 'ask' }))
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  // A teammate's ask reaches the lead's terminal, though its check carries no approver.
  await $.tool.check({ tool: 'Bash', input: { command: 'wc -l PLAN.md' }, tool_use_id: 'open', agentId: 'impl-1' })
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'denied', agentId: 'impl-1' })
  await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'denied', agentId: 'impl-1' })
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => [n.id, n.agentId, n.text])).toEqual([['open', 'impl-1', 'Bash: wc -l PLAN.md']])
})

test('only an ask on a real call that no host answers raises an item', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)

  const person = { input: {}, approver: 'person' } as const
  await $.tool.check({ ...person, tool: 'Bash', approver: 'host', tool_use_id: 'host' })
  await $.tool.check({ ...person, tool: 'Bash', tool_use_id: undefined })
  await $.tool.check({ ...person, tool: 'AskUserQuestion', tool_use_id: 'q' })
  await $.tool.check({ ...person, input: { allow: true }, tool: 'Bash', tool_use_id: 'allowed' })
  await clock.advance(GRACE)
  expect(seen.team!.needsYou).toEqual([])
})

test("the lead's turn ending is a needs-you item until the next message", async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)

  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(seen.team!.needsYou).toEqual([expect.objectContaining({ kind: 'idle', agentId: 'lead' })])

  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(seen.team!.needsYou).toEqual([])
})

test("the lead's turn ending raises the team-idle item only when no other agent is active", async ($, on) => {
  mock.clock(on)
  const roster = { list: [teammate('a', 'running'), subagent('s', 'a', 'idle')] }
  const seen = engine(on, roster)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start(START)
  const done = { answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const

  await $.turn.complete(done)
  expect(seen.team!.needsYou).toEqual([])

  roster.list = [teammate('a', 'idle'), subagent('s', 'a', 'completed')]
  await $.turn.complete(done)
  expect(seen.team!.needsYou).toEqual([expect.objectContaining({ kind: 'idle', text: 'team is waiting for you' })])

  await $.turn.start({ text: 'wake', turnId: 't2', agentId: 'a' })
  expect(seen.team!.needsYou).toEqual([])
})

test("the lead's turn ending raises the item when the only running teammate has approved shutdown", async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.tool.call({ tool: 'SendMessage', to: 'team-lead', message: { type: 'shutdown_response', request_id: 'r1', approve: true }, agentId: 'impl-1' })
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(seen.team!.needsYou).toEqual([expect.objectContaining({ kind: 'idle', text: 'team is waiting for you' })])
})

test("an aborted turn raises no team-idle item, and an error or refusal words it as a failure", async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [] })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start(START)
  const done = { answer: '', durationMs: 1, isAborted: false, turnId: 't1' } as const

  await $.turn.complete({ ...done, isAborted: true, reason: 'aborted' })
  expect(seen.team!.needsYou).toEqual([])
  expect(seen.team!.agents.lead?.status).toBe('idle')
  await $.turn.complete({ ...done, reason: 'error' })
  expect(seen.team!.needsYou).toEqual([expect.objectContaining({ kind: 'idle', text: "lead's turn failed (error)" })])
  await $.turn.start({ text: 'again', turnId: 't2' })
  await $.turn.complete({ ...done, reason: 'refusal', refusal: { category: null, explanation: null } })
  expect(seen.team!.needsYou).toEqual([expect.objectContaining({ kind: 'idle', text: "lead's turn failed (refusal)" })])
})

test('a failing roster read is logged once per outage and the tick keeps running', async ($, on) => {
  const clock = mock.clock(on)
  let broken = true
  const roster = {
    get list(): AgentInfo[] {
      // A malformed answer makes applyRoster throw, which is what the tick must survive.
      return broken ? (undefined as never) : [teammate('impl-1')]
    },
  }
  const seen = engine(on, roster)
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  await $.session.start(START)
  await clock.advance(1000)
  await clock.advance(1000)
  expect(logged.filter(l => l.includes('roster'))).toHaveLength(2)

  broken = false
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']).toBeDefined()

  // A second outage after a good tick is logged again.
  broken = true
  await clock.advance(1000)
  await clock.advance(1000)
  expect(logged.filter(l => l.includes('roster'))).toHaveLength(3)
})

test('a subagent glyph goes 10 seconds after the subagent finishes', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('impl-1'), subagent('s1', 'impl-1')] }
  const seen = engine(on, roster)
  await $.session.start(START)

  roster.list = [teammate('impl-1'), subagent('s1', 'impl-1', 'completed')]
  await clock.advance(1000)
  await clock.advance(9000)
  expect(seen.team!.agents.s1?.status).toBe('completed')
  await clock.advance(1000)
  expect(seen.team!.agents.s1).toBeUndefined()
  await clock.advance(1000)
  expect(seen.team!.agents.s1).toBeUndefined()
})

test('the last message is its summary, or its text on one line', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.tool.call({ tool: 'SendMessage', to: 'main', message: 'PR #4 up.\n\n  Tests:\tpass', agentId: 'impl-1' })
  expect(seen.team!.lastMessage).toEqual({ from: 'impl-1', to: 'lead', text: 'PR #4 up. Tests: pass' })
  await $.tool.call({ tool: 'SendMessage', to: 'impl-1', message: 'long\nbrief', summary: 'next task' })
  expect(seen.team!.lastMessage?.text).toBe('next task')
})

test('a teammate that approves a shutdown reads as stopped while the roster still says running', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.tool.call({
    tool: 'SendMessage',
    to: 'team-lead',
    message: { type: 'shutdown_response', request_id: 'r1', approve: true },
    agentId: 'impl-1',
  })
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']?.status).toBe('killed')
})

test('a stopped or completed teammate leaves after the linger, a failed one stays, and none returns while listed ended', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('a'), teammate('b'), teammate('c'), teammate('d')] }
  const seen = engine(on, roster)
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', owner: 'a', status: 'in_progress' })

  roster.list = [teammate('a', 'killed'), teammate('b', 'completed'), teammate('c', 'failed'), teammate('d', 'idle')]
  await clock.advance(1000)
  expect(seen.team!.agents.a?.status).toBe('killed')
  await clock.advance(10_000)
  const { agents } = seen.team!
  expect(Object.values(agents).filter(a => !a.left).map(a => a.id).sort()).toEqual(['c', 'd', 'lead'])
  expect(agents.a).toMatchObject({ left: true, colour: 1 })
  await clock.advance(5000)
  expect(seen.team!.agents.a).toMatchObject({ left: true, status: 'killed' })
  expect(seen.team!.tasks['1']).toMatchObject({ owner: 'a', state: 'doing' })

  roster.list = [teammate('a')]
  await clock.advance(1000)
  expect(seen.team!.agents.a).toMatchObject({ status: 'running', colour: 1 })
  expect(seen.team!.agents.a?.left).toBeUndefined()
})

test('a teammate that runs again before the linger ends stays', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('a')] }
  const seen = engine(on, roster)
  await $.session.start(START)

  roster.list = [teammate('a', 'killed')]
  await clock.advance(5000)
  roster.list = [teammate('a')]
  await clock.advance(10_000)
  expect(seen.team!.agents.a).toMatchObject({ status: 'running' })
  expect(seen.team!.agents.a?.endedAt).toBeUndefined()
})

const respond = (approve: boolean, to = 'team-lead') =>
  ({ tool: 'SendMessage', to, message: { type: 'shutdown_response', request_id: 'r1', approve }, agentId: 'impl-1' }) as const

test('a rejected or denied shutdown_response leaves the teammate running', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.tool.call(respond(false))
  await $.tool.call(respond(true, 'denied'))
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']?.status).toBe('running')
})

test("a shut-down teammate's next turn releases it, and the roster keeps it running", async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [teammate('impl-1')] })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start(START)

  await $.tool.call(respond(true))
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']?.status).toBe('killed')
  await $.turn.start({ text: 'wake', turnId: 't2', agentId: 'impl-1' })
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']).toMatchObject({ status: 'running' })
  expect(seen.team!.agents['impl-1']?.shutdown).toBeUndefined()
})

test('a teammate the roster reports killed runs again when the roster says running', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('impl-1')] }
  const seen = engine(on, roster)
  await $.session.start(START)
  roster.list = [teammate('impl-1', 'killed')]
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']?.status).toBe('killed')

  roster.list = [teammate('impl-1')]
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']?.status).toBe('running')
})

test('a teammate first seen already stopped is added, so its tasks keep an owner, then lingers and leaves', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [teammate('a', 'killed')] })
  await $.session.start(START)
  expect(seen.team!.agents.a).toMatchObject({ status: 'killed', colour: 1 })
  expect(seen.team!.agents.a?.left).toBeUndefined()

  await clock.advance(11_000)
  expect(seen.team!.agents.a).toMatchObject({ status: 'killed', colour: 1, left: true })
})

test('a teammate the roster no longer lists reads stopped, then leaves', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('a')] }
  const seen = engine(on, roster)
  await $.session.start(START)

  roster.list = []
  await clock.advance(1000)
  expect(seen.team!.agents.a?.status).toBe('killed')
  await clock.advance(11_000)
  expect(seen.team!.agents.a).toMatchObject({ status: 'killed', left: true })
})

test('permission items pause while the parent is in auto mode, and the pause is logged once per change', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [] })
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('agent.spawn', () => ({ model: 'm' }))
  await $.session.start(START)
  const spawn = (permissionMode: string) =>
    $.agent.spawn({ tool_use_id: 'x', parentModel: 'm', permissionMode, background: false } as Parameters<typeof $.agent.spawn>[0])

  await needPermission($, 'unknown', 'Bash')
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => n.id)).toEqual(['unknown'])

  await spawn('auto')
  await spawn('auto')
  await needPermission($, 'a', 'Bash')
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => n.id)).toEqual(['unknown'])

  await spawn('default')
  await spawn('default')
  // A teammate's own subagent inherits the teammate's mode, which says nothing of the lead's.
  await $.agent.spawn({ tool_use_id: 'y', parentModel: 'm', permissionMode: 'bypassPermissions', parentAgentId: 'impl-1', background: false } as Parameters<typeof $.agent.spawn>[0])
  await needPermission($, 'b', 'Bash')
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => n.id)).toEqual(['unknown', 'b'])
  expect(logged.filter(line => line.startsWith('permission items'))).toEqual(['permission items paused in auto mode', 'permission items resumed'])
})

test("a hook's ask still raises a permission item in auto mode, and a plain ask does not", async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [] })
  on('ui.log', () => ({ value: undefined }))
  on('agent.spawn', () => ({ model: 'm' }))
  await $.session.start(START)
  await $.agent.spawn({ tool_use_id: 'x', parentModel: 'm', permissionMode: 'auto', background: false } as Parameters<typeof $.agent.spawn>[0])

  await needPermission($, 'plain', 'Bash')
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'gh pr create --fill' }, tool_use_id: 'guarded', approver: 'person' })).toMatchObject({ decision: 'ask', plugin: 'village' })
  await clock.advance(GRACE)
  expect(seen.team!.needsYou.map(n => n.id)).toEqual(['guarded'])
})

test('a TaskList row with no owner clears the card owner and moves it back to todo', async ($, on) => {
  mock.clock(on)
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: [{ id: '1', subject: 'aa', status: 'pending', blockedBy: [] }] } }))
  const seen = engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', owner: 'impl-1', status: 'in_progress' })
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks['1']).toMatchObject({ state: 'todo' })
  expect(seen.team!.tasks['1']!.owner).toBeUndefined()
})

test("an idle report right after the teammate's message is held, and logged", async ($, on) => {
  const clock = mock.clock(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.session.receive({ origin: from('impl-1'), text: 'Job 1 done: commit abc' })
  await clock.advance(5000)
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1') })).toEqual({ consumed: hold('impl-1') })
  expect(logged).toEqual([`${hold('impl-1')}: Job 1 done: commit abc, tests pass`])
})

test("a teammate's only idle report is delivered", async ($, on) => {
  mock.clock(on)
  engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1') })).toEqual({ text: idleText('impl-1') })
})

test('an idle report after the repeat window is delivered', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.session.receive({ origin: from('impl-1'), text: 'Job 1 done: commit abc' })
  await clock.advance(REPEAT_WINDOW_MS)
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1') })).toEqual({ text: idleText('impl-1') })
})

test("another teammate's message does not hold this teammate's idle report", async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [teammate('impl-1'), teammate('impl-2')] })
  await $.session.start(START)

  await $.session.receive({ origin: from('impl-2'), text: 'Job 2 done: probe' })
  await clock.advance(1000)
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1') })).toEqual({ text: idleText('impl-1') })
})

test('a failed or interrupted idle report is delivered inside the window', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [teammate('impl-1')] })
  await $.session.start(START)

  await $.session.receive({ origin: from('impl-1'), text: 'Job 1 done: commit abc' })
  await clock.advance(1000)
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1', 'failed') })).toEqual({ text: idleText('impl-1', 'failed') })
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1', 'interrupted') })).toEqual({ text: idleText('impl-1', 'interrupted') })
})

test("a held idle report leaves the board's idle state alone", async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [teammate('impl-1')] }
  const seen = engine(on, roster)
  await $.session.start(START)

  await $.session.receive({ origin: from('impl-1'), text: 'Job 1 done: commit abc' })
  roster.list = [teammate('impl-1', 'idle')]
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1') })).toEqual({ consumed: hold('impl-1') })
  await clock.advance(1000)
  expect(seen.team!.agents['impl-1']?.status).toBe('idle')
})

test("the lead's own deliveries and teammate-bound deliveries are untouched", async ($, on) => {
  mock.clock(on)
  engine(on, { list: [teammate('impl-1'), teammate('impl-2')] })
  await $.session.start(START)

  await $.session.receive({ origin: from('impl-1'), text: 'Job 1 done: commit abc' })
  expect(await $.session.receive({ origin: from('impl-1'), text: idleText('impl-1'), agentId: 'impl-2' })).toEqual({ text: idleText('impl-1') })
  expect(await $.session.receive({ origin: { kind: 'coordinator', teammate: 'team-lead', isVerified: true }, text: idleText('impl-1'), agentId: 'impl-1' })).toEqual({ text: idleText('impl-1') })
})

const PRESENTATION = { isFullscreen: false, columns: 80 } as const
const idleTo = (name: string, summary?: string, reason = 'available') =>
  JSON.stringify({ type: 'idle_notification', from: name, timestamp: '2026-10-23T10:00:00Z', idleReason: reason, ...(summary && { summary }), result: 'PR 141 round 1 sent' })
const peerHold = (name: string, to: string) => `held idle report from ${name} (messaged ${to})`

// The engine stand-in plus what the lead command needs, then lead rules on unless `leadRules` is false.
async function ruled($: Engine, on: On, leadRules = true) {
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  mock.session(on)
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  const seen = engine(on, { list: [teammate('impl-1'), teammate('impl-2')] })
  await $.session.start(START)
  if (leadRules) await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })

  return { seen, logged }
}

test('while leadRules, an idle report after a message to another teammate is held, and logged', async ($, on) => {
  mock.clock(on)
  const { logged } = await ruled($, on)

  const text = idleTo('impl-1', '[to impl-2] PR 141 round 1 findings')
  expect(await $.session.receive({ origin: from('impl-1'), text })).toEqual({ consumed: peerHold('impl-1', 'impl-2') })
  expect(logged).toContain(`${peerHold('impl-1', 'impl-2')}: PR 141 round 1 findings`)
})

test('while leadRules, an idle report after a message to the lead is delivered', async ($, on) => {
  mock.clock(on)
  await ruled($, on)

  const text = idleTo('impl-1', '[to lead] PR 141 APPROVED at 552e854')
  expect(await $.session.receive({ origin: from('impl-1'), text })).toEqual({ text })
})

test('an idle report with no summary, or a summary naming no teammate, is delivered', async ($, on) => {
  mock.clock(on)
  await ruled($, on)

  for (const text of [idleTo('impl-1'), idleTo('impl-1', 'PR 141 round 1 findings'), idleTo('impl-1', '[to nobody] hello')]) {
    expect(await $.session.receive({ origin: from('impl-1'), text })).toEqual({ text })
  }
})

test('a failed or interrupted idle report after a message to a teammate is delivered', async ($, on) => {
  mock.clock(on)
  await ruled($, on)

  for (const reason of ['failed', 'interrupted']) {
    const text = idleTo('impl-1', '[to impl-2] PR 141 round 1 findings', reason)
    expect(await $.session.receive({ origin: from('impl-1'), text })).toEqual({ text })
  }
})

test("a teammate's plain message is never held, even when it mentions a teammate", async ($, on) => {
  mock.clock(on)
  await ruled($, on)

  const text = '[to impl-2] PR 141 round 1 findings'
  expect(await $.session.receive({ origin: from('impl-1'), text })).toEqual({ text })
})

test('with lead rules off, an idle report after a message to another teammate is delivered', async ($, on) => {
  mock.clock(on)
  await ruled($, on, false)

  const text = idleTo('impl-1', '[to impl-2] PR 141 round 1 findings')
  expect(await $.session.receive({ origin: from('impl-1'), text })).toEqual({ text })
})

test('a held teammate-to-teammate idle report leaves the board and the roster alone', async ($, on) => {
  mock.clock(on)
  const { seen } = await ruled($, on)

  const held = await $.session.receive({ origin: from('impl-1'), text: idleTo('impl-1', '[to impl-2] PR 141 round 1 findings') })
  expect(held).toEqual({ consumed: peerHold('impl-1', 'impl-2') })
  expect(seen.team!.agents['impl-1']).toMatchObject({ kind: 'teammate', name: 'impl-1' })
})

test('a task is stamped when it first starts and when it is done, and a reopened task loses its done time', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { list: [] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  expect(seen.team!.tasks['1']?.startedAt).toBeUndefined()

  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  const started = seen.team!.tasks['1']?.startedAt
  expect(typeof started).toBe('number')

  await clock.advance(5000)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  expect(seen.team!.tasks['1']?.startedAt).toBe(started)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  expect(seen.team!.tasks['1']?.doneAt).toBeGreaterThan(started!)

  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  expect(seen.team!.tasks['1']?.doneAt).toBeUndefined()
  expect(seen.team!.tasks['1']?.startedAt).toBe(started)
})

test('a task seeded already in progress gets no start time from a later update that does not move it', async ($, on) => {
  mock.clock(on)
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: [{ id: '1', subject: 'a', status: 'in_progress', blockedBy: [] }] } }))
  const seen = engine(on, { list: [] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks['1']?.state).toBe('doing')

  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', owner: 'impl-1' })
  expect(seen.team!.tasks['1']).toMatchObject({ owner: 'impl-1', state: 'doing' })
  expect(seen.team!.tasks['1']?.startedAt).toBeUndefined()
})
