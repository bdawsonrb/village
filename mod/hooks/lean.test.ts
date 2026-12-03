import type { AgentInfo, PromptOrigin } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { CONTRACT_START, contractFor, reminderFor } from './lean'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const
type Test = Parameters<TestBody>

// Stands in for the engine. The spawn stub keeps the prompt that reached the bottom of the chain, and the tool stub refuses a Read of /denied.
function engine(on: Test[1], config?: object) {
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  mock.clock(on)
  mock.session(on)
  const seen = { logged: [] as string[], prompts: [] as string[], config: config && JSON.stringify(config) }
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)

    return { value: undefined }
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    if (!e.path.endsWith('.claude/village.json') || seen.config === undefined) throw new Error('no such file')

    return { value: seen.config }
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.list', () => ({ value: [] as AgentInfo[] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.receive', (_, e) => ({ text: e.text }))
  on('agent.spawn', (_, e) => {
    seen.prompts.push(e.prompt)

    return { model: 'm' }
  })
  on('tool.call', (_, e) => ('file_path' in e && e.file_path === '/denied' ? { deny: 'no' } : { result: {} }))

  return seen
}

const toggleLead = ($: Test[0], origin: PromptOrigin = { kind: 'composer' }) =>
  $.command.run({ command: 'village', args: 'lead', origin, presentation: PRESENTATION })
const spawn = ($: Test[0], input: object) =>
  $.agent.spawn({ tool_use_id: 'x', prompt: 'Build it', description: 'Fix the parser', subagentType: 'implementer', parentModel: 'opus', background: false, fork: false, ...input } as Parameters<typeof $.agent.spawn>[0])
const start = async ($: Test[0], on: Test[1], config?: object, leadRules = true) => {
  const seen = engine(on, config)
  await $.session.start(START)
  if (leadRules) await toggleLead($)

  return seen
}

const from = (name: string) => ({ kind: 'peer' as const, teammate: name, isVerified: true })
const report = (n: number, blank = false) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join(blank ? '\n\n' : '\n')
const receive = ($: Test[0], text: string, extra: object = {}) => $.session.receive({ origin: from('impl-1'), text, ...extra } as Parameters<typeof $.session.receive>[0])
const long = (seen: { logged: string[] }) => seen.logged.filter(line => line.startsWith('long report'))

const read = ($: Test[0], file_path = '/a', extra: object = {}) => $.tool.call({ tool: 'Read', file_path, ...extra } as Parameters<typeof $.tool.call>[0])
const grep = ($: Test[0]) => $.tool.call({ tool: 'Grep', pattern: 'x' } as never)
const glob = ($: Test[0]) => $.tool.call({ tool: 'Glob', pattern: '*.ts' } as never)
const bash = ($: Test[0]) => $.tool.call({ tool: 'Bash', command: 'ls' } as Parameters<typeof $.tool.call>[0])
const endTurn = ($: Test[0]) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
const contextOf = (ran: { context?: readonly string[] }) => ran.context

test('a spawn from the lead while leadRules gets the contract once, with the default line count', async ($, on) => {
  const seen = await start($, on)
  await spawn($, { name: 'fletcher' })
  await spawn($, {})

  expect(seen.prompts).toEqual([`${contractFor(8)}\n\nBuild it`, `${contractFor(8)}\n\nBuild it`])
  expect(contractFor(8)).toContain('report to the lead (SendMessage to team-lead) in at most 8 lines: what you did')
  expect(contractFor(8).startsWith(CONTRACT_START)).toBe(true)
  expect(contractFor(8)).toContain('If your brief sets its own report length or shape, follow the brief instead.')
})

test('the contract uses the configured line count', async ($, on) => {
  const seen = await start($, on, { lead: { lean: { reportLines: 5 } } })
  await spawn($, { name: 'fletcher' })

  expect(seen.prompts[0]).toContain('in at most 5 lines')
  expect(seen.prompts[0]).not.toContain('at most 8')
})

test('a report limit of 0 leaves the count out of the contract', async ($, on) => {
  const seen = await start($, on, { lead: { lean: false } })
  await spawn($, { name: 'fletcher' })

  expect(seen.prompts).toEqual([`${contractFor(0)}\n\nBuild it`])
  expect(seen.prompts[0]).toContain('When you finish, report to the lead (SendMessage to team-lead): what you did')
  expect(seen.prompts[0]).not.toContain('at most')
})

test('a prompt that already holds the contract is left alone, and a resent brief does not stack it', async ($, on) => {
  const seen = await start($, on)
  await spawn($, { name: 'fletcher', prompt: `${contractFor(8)}\n\nBuild it` })
  await spawn($, { name: 'adagio', prompt: `${CONTRACT_START} Build it` })
  await spawn($, { name: 'glazier' })
  await spawn($, { name: 'glazier', prompt: seen.prompts[2]! })

  expect(seen.prompts[0]).toBe(`${contractFor(8)}\n\nBuild it`)
  expect(seen.prompts[1]).toBe(`${CONTRACT_START} Build it`)
  expect(seen.prompts[3]).toBe(seen.prompts[2])
  expect(seen.prompts[3]!.split(CONTRACT_START)).toHaveLength(2)
})

test("a teammate's own spawn, a fork, a workflow agent and a resumed run get no contract", async ($, on) => {
  const seen = await start($, on)
  await spawn($, { name: 'x', parentAgentId: 'impl-1' })
  await spawn($, { name: 'x', fork: true })
  await spawn($, { name: 'x', workflow: { runId: 'wf_1', agentIndex: 1 } })
  await spawn($, { name: 'x', resume: { agentId: 'a1' } })

  expect(seen.prompts).toEqual(['Build it', 'Build it', 'Build it', 'Build it'])
})

test('with lead rules off or contract off the prompt is unchanged, and switching lead rules off stops it', async ($, on) => {
  const seen = await start($, on, undefined, false)
  await spawn($, { name: 'fletcher' })
  await toggleLead($)
  await spawn($, { name: 'fletcher' })
  await toggleLead($)
  await spawn($, { name: 'fletcher' })

  expect(seen.prompts).toEqual(['Build it', `${contractFor(8)}\n\nBuild it`, 'Build it'])
})

test('contract off leaves the prompt unchanged while lead rules are on', async ($, on) => {
  const seen = await start($, on, { lead: { contract: false } })
  await spawn($, { name: 'fletcher' })

  expect(seen.prompts).toEqual(['Build it'])
})

test('a message to the lead past the limit logs its sender and line count, and one within it logs nothing', async ($, on) => {
  const seen = await start($, on)
  const delivered = await receive($, report(12))
  await receive($, report(8))
  await receive($, report(9))

  expect(delivered).toEqual({ text: report(12) })
  expect(long(seen)).toEqual(['long report from impl-1 (12 lines)', 'long report from impl-1 (9 lines)'])
})

test('blank lines do not count toward a report', async ($, on) => {
  const seen = await start($, on)
  await receive($, report(8, true))

  expect(long(seen)).toEqual([])
})

test('a shutdown request, a shutdown response and a 12-line idle notification log nothing', async ($, on) => {
  const seen = await start($, on)
  const pad = report(12).split('\n')
  for (const body of [
    { type: 'shutdown_request', reason: pad },
    { type: 'shutdown_response', request_id: 'r1', approve: true, reason: pad },
    { type: 'idle_notification', from: 'impl-1', idleReason: 'available', result: pad },
  ]) {
    const text = JSON.stringify(body, null, 2)
    expect(text.split('\n').length).toBeGreaterThan(8)
    await receive($, text)
  }

  expect(long(seen)).toEqual([])
})

test("a teammate-to-teammate message, the lead's own and a sender that is not a teammate log nothing", async ($, on) => {
  const seen = await start($, on)
  await receive($, report(12), { agentId: 'impl-2' })
  await $.session.receive({ origin: { kind: 'coordinator', teammate: 'team-lead', isVerified: true }, text: report(12) })
  await $.session.receive({ origin: { kind: 'peer' }, text: report(12) })
  await $.session.receive({ origin: { kind: 'task-notification' }, text: report(12) })

  expect(long(seen)).toEqual([])
})

test('long reports follow the configured limit, and are off with lead rules off or the limit at 0', async ($, on) => {
  const seen = await start($, on, { lead: { lean: { reportLines: 12 } } })
  await receive($, report(12))
  await receive($, report(13))
  expect(long(seen)).toEqual(['long report from impl-1 (13 lines)'])

  await toggleLead($)
  await receive($, report(20))
  expect(long(seen)).toHaveLength(1)
})

test('a report limit of 0 logs no long report', async ($, on) => {
  const seen = await start($, on, { lead: { lean: { reportLines: 0 } } })
  await receive($, report(20))

  expect(long(seen)).toEqual([])
})

test("the lead's third Read, Grep or Glob in a turn gets the reminder, the fourth does not, and the next turn counts from zero", async ($, on) => {
  await start($, on)
  const first = [await read($), await grep($), await glob($), await read($), await grep($)]

  expect(first.map(contextOf)).toEqual([undefined, undefined, [reminderFor(3)], undefined, undefined])
  expect(first.map(ran => ran.deny)).toEqual([undefined, undefined, undefined, undefined, undefined])
  expect(first[2]!.result).toEqual({})
  expect(reminderFor(3)).toBe("Lead: that's 3 reads this turn. Have a subagent do the rest and report its conclusion.")

  await endTurn($)
  const next = [await glob($), await read($), await grep($)]
  expect(next.map(contextOf)).toEqual([undefined, undefined, [reminderFor(3)]])
})

test("a teammate's reads, the lead's Bash calls and a refused read never count", async ($, on) => {
  await start($, on)
  for (let i = 0; i < 5; i++) await read($, '/a', { agentId: 'impl-1' })
  const calls = [await read($), await bash($), await read($), await bash($), await read($, '/denied'), await bash($), await read($)]

  expect(calls.map(contextOf)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, [reminderFor(3)]])
  expect(calls[4]!.deny).toBe('no')
})

test('the read nudge follows the configured count, and is off with lead rules off or the count at 0', async ($, on) => {
  const seen = await start($, on, { lead: { lean: { reads: 2 } } })
  expect([await read($), await read($), await read($)].map(contextOf)).toEqual([undefined, [reminderFor(2)], undefined])

  await toggleLead($)
  await endTurn($)
  expect([await read($), await read($), await read($)].map(contextOf)).toEqual([undefined, undefined, undefined])
  expect(seen.logged).toContain('lead rules off')
})

test('a read count of 0 gives no reminder', async ($, on) => {
  await start($, on, { lead: { lean: { reads: 0 } } })

  expect([await read($), await read($), await read($), await read($)].map(contextOf)).toEqual([undefined, undefined, undefined, undefined])
})
