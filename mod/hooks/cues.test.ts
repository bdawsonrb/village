import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { NeedsYou } from '../types'
import { agentInfo } from './agentinfo'
import { itemText } from './cues'
import { LEAD, emptyTeam } from './model'
import { PERMISSION_GRACE_MS } from './team'
import { ALL_DONE, NEEDS_YOU } from './tones'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const RUN = { origin: { kind: 'plugin', name: 'village' }, presentation: { isFullscreen: false, columns: 80 } } as const
type Test = Parameters<TestBody>

function engine(on: Test[1], seeded: { id: string; subject: string; status: string }[] = [], roster: { list: AgentInfo[] } = { list: [] }, env: Record<string, string> = {}) {
  mock.env(on, env)
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  const played: string[] = []
  on('audio.play', (_, e) => {
    played.push(e.clip.base64 === ALL_DONE.base64 ? 'chime' : e.clip.base64 === NEEDS_YOU.base64 ? 'needs' : '?')

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('fs.read', (_, e) => ({ value: e.path.includes('/protocol/') ? 'x' : '{}' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: roster.list }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('tool.check', (_, e) => ({ decision: e.approver === 'person' ? 'ask' : 'allow' }))
  on('tool.call', (_, e) => ({
    result:
      e.tool === 'TaskCreate'
        ? { task: { id: e.subject, subject: e.subject } }
        : e.tool === 'TaskList'
          ? { tasks: seeded }
          : e.tool === 'TaskUpdate'
            ? { success: true, taskId: e.taskId, updatedFields: [] }
            : {},
  }))

  return played
}

const create = ($: Test[0], subject: string) => $.tool.call({ tool: 'TaskCreate', subject, description: '' })
const start = async ($: Test[0]) => {
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'sound' })
}
const complete = ($: Test[0], id: string) => $.tool.call({ tool: 'TaskUpdate', taskId: id, status: 'completed' })

test('the chime plays once per batch, not with no tasks, on reload or when muted', async ($, on) => {
  mock.clock(on)
  const played = engine(on)
  await start($)
  expect(played).toEqual([])

  await create($, 'a')
  await create($, 'b')
  await complete($, 'a')
  expect(played).toEqual([])
  await complete($, 'b')
  expect(played).toEqual(['chime'])

  await $.session.start(START)
  expect(played).toEqual(['chime'])

  await create($, 'c')
  expect((await $.command.run({ ...RUN, command: 'village', args: 'mute' })).text).toBe('Sound and notifications muted.')
  await complete($, 'c')
  expect(played).toEqual(['chime'])

  await $.command.run({ ...RUN, command: 'village', args: 'mute' })
  await create($, 'd')
  await complete($, 'd')
  expect(played).toEqual(['chime', 'chime'])
})

test('a further write to an all-done board plays no second chime', async ($, on) => {
  mock.clock(on)
  const played = engine(on)
  await start($)
  await create($, 'a')
  await complete($, 'a')
  await complete($, 'a')
  await create($, 'b')
  await complete($, 'b')
  expect(played).toEqual(['chime', 'chime'])
})

test('switching lead rules off with tasks in CHECKING plays no chime', async ($, on) => {
  mock.clock(on)
  const played = engine(on)
  mock.session(on)
  const toggleLead = () => $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  await start($)
  await toggleLead()
  await create($, 'a')
  await complete($, 'a')
  await toggleLead()
  expect(played).toEqual([])
})

test('tasks seeded already done at session start play nothing', async ($, on) => {
  mock.clock(on)
  const played = engine(on, [{ id: '1', subject: 'a', status: 'completed' }])
  await start($)
  expect(played).toEqual([])
})


test("each played cue logs one line, and muted cues log the status line without 'played'", async ($, on) => {
  const clock = mock.clock(on)
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }))
  engine(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  await start($)
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'p', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  await create($, 'a')
  await complete($, 'a')
  await complete($, 'a')
  expect(logged).toHaveLength(3)
  expect(logged[1]).toMatch(/^played NEEDS_YOU · lead: Bash · ! 1 needs you • /)
  expect(logged[2]).toMatch(/^played ALL_DONE · ! 1 needs you • \[•••••••\] 1 of 1/)

  await $.command.run({ ...RUN, command: 'village', args: 'mute' })
  await create($, 'b')
  await complete($, 'b')
  expect(logged).toHaveLength(4)
  expect(logged[3]).toMatch(/^ALL_DONE · ! 1 needs you • /)
})

test('VILLAGE_MUTE=1 plays no sound and sends no push, and the cue lines still log', async ($, on) => {
  const clock = mock.clock(on)
  const pushed: string[] = []
  const logged: string[] = []
  on('ui.notify', (_, e) => {
    pushed.push(e.text)

    return { value: { isSent: true, channel: 'terminal_bell' } }
  })
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  const played = engine(on, [], { list: [] }, { VILLAGE_MUTE: '1' })
  await start($)
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'a', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  await create($, 'a')
  await complete($, 'a')
  expect(played).toEqual([])
  expect(pushed).toEqual([])
  expect(logged.some(l => /^NEEDS_YOU · /.test(l))).toBe(true)
  expect(logged.some(l => /^ALL_DONE · /.test(l))).toBe(true)
})

test('a new needs-you item plays the alert', async ($, on) => {
  const clock = mock.clock(on)
  const played = engine(on)
  await start($)
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'a', approver: 'person' })
  expect(played).toEqual([])
  await clock.advance(PERMISSION_GRACE_MS)
  expect(played).toEqual(['needs'])
})

test('a permission request already open plays no second alert', async ($, on) => {
  const clock = mock.clock(on)
  const played = engine(on)
  await start($)
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'a', approver: 'person' })
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'a', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(played).toEqual(['needs'])
})

test('a new needs-you item pushes once, never when muted, repeated or on reload', async ($, on) => {
  const clock = mock.clock(on)
  const pushed: string[] = []
  const logged: string[] = []
  on('ui.notify', (_, e) => {
    pushed.push(`${e.title}: ${e.text}`)

    return { value: { isSent: false, reason: 'no-channel' } }
  })
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  engine(on)
  await start($)
  expect(pushed).toEqual([])
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'Bash', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(pushed).toHaveLength(1)
  expect(pushed[0]).toContain('Village needs you: ')
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'Bash', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(pushed).toHaveLength(1)
  expect(logged.filter(l => l.startsWith('notify'))).toEqual(['notify {"isSent":false,"reason":"no-channel"}'])

  await $.command.run({ ...RUN, command: 'village', args: 'mute' })
  await $.tool.check({ tool: 'Edit', input: {}, tool_use_id: 'Edit', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(pushed).toHaveLength(1)
})

test('the team-idle tone plays again only once the team was busy or the person wrote since it last rang', async ($, on) => {
  mock.clock(on)
  const teammate = (status: AgentInfo['status']): AgentInfo => agentInfo({ id: 'a', teammateId: 'a@team', name: 'a', description: 'a', type: 'teammate', status })
  const roster = { list: [teammate('idle')] }
  const played = engine(on, [], roster)
  await start($)
  const leadEnds = () => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  const teammateWakesLead = async () => {
    await $.turn.start({ text: 'hi', turnId: 'u', agentId: 'a' })
    await $.turn.start({ text: 'from a', turnId: 'v' })
    await leadEnds()
  }

  await leadEnds()
  await teammateWakesLead()
  await teammateWakesLead()
  expect(played).toEqual(['needs'])

  roster.list = [teammate('running')]
  await $.turn.start({ text: 'go', turnId: 'w' })
  await leadEnds()
  roster.list = [teammate('idle')]
  await teammateWakesLead()
  expect(played).toEqual(['needs', 'needs'])

  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  await $.turn.start({ text: 'next', turnId: 'x' })
  await leadEnds()
  expect(played).toEqual(['needs', 'needs', 'needs'])
})

test('one rest pushes once, however many teammate wakes raise its item again', async ($, on) => {
  mock.clock(on)
  const pushed: string[] = []
  on('ui.notify', (_, e) => {
    pushed.push(e.text)

    return { value: { isSent: true } as never }
  })
  on('ui.log', () => ({ value: undefined }))
  const roster = { list: [{ id: 'a', teammateId: 'a@team', name: 'a', description: 'a', type: 'teammate', status: 'idle' } as AgentInfo] }
  const played = engine(on, [], roster)
  await start($)
  const leadEnds = () => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })

  await leadEnds()
  for (const turnId of ['u', 'v']) {
    await $.turn.start({ text: 'hi', turnId, agentId: 'a' })
    await $.turn.start({ text: 'from a', turnId: `${turnId}-lead` })
    await leadEnds()
  }
  expect(played).toEqual(['needs'])
  expect(pushed).toEqual(['team is waiting for you'])
})

test("a lead turn that fails after a rest is news: it rings, pushes and logs its status line", async ($, on) => {
  mock.clock(on)
  const pushed: string[] = []
  const logged: string[] = []
  on('ui.notify', (_, e) => {
    pushed.push(e.text)

    return { value: { isSent: true } as never }
  })
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  const played = engine(on)
  await start($)
  const leadEnds = (reason: 'answer' | 'error') => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason })

  await leadEnds('answer')
  await $.turn.start({ text: 'from a', turnId: 'u' })
  await leadEnds('error')
  expect(played).toEqual(['needs', 'needs'])
  expect(pushed).toEqual(['team is waiting for you', "lead's turn failed (error)"])
  expect(logged.filter(l => l.startsWith('played NEEDS_YOU'))).toHaveLength(2)
})

test("a teammate's work after the lead rested makes the next rest ring, and its messages alone don't", async ($, on) => {
  mock.clock(on)
  const roster = { list: [{ id: 'a', teammateId: 'a@team', name: 'a', description: 'a', type: 'teammate', status: 'idle' } as AgentInfo] }
  const played = engine(on, [], roster)
  await start($)
  const leadEnds = () => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  const teammateTurn = async (work: boolean) => {
    await $.turn.start({ text: 'hi', turnId: 'u', agentId: 'a' })
    if (work) await $.tool.call({ tool: 'Read', file_path: 'spec.md', agentId: 'a' })
    await $.tool.call({ tool: 'SendMessage', to: 'team-lead', message: 'done', summary: 'done', agentId: 'a' })
    await $.turn.start({ text: 'from a', turnId: 'v' })
    await leadEnds()
  }

  // The lead's turn ends while the teammate it just messaged still reads idle.
  await leadEnds()
  await teammateTurn(false)
  expect(played).toEqual(['needs'])
  await teammateTurn(true)
  expect(played).toEqual(['needs', 'needs'])
})

test('sound is off until turned on, and notifications still push', async ($, on) => {
  const clock = mock.clock(on)
  const pushed: string[] = []
  on('ui.notify', (_, e) => {
    pushed.push(e.text)

    return { value: { isSent: true, channel: 'terminal_bell' } }
  })
  const played = engine(on)
  await $.session.start(START)
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'a', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(played).toEqual([])
  expect(pushed).toHaveLength(1)

  expect((await $.command.run({ ...RUN, command: 'village', args: 'sound' })).text).toBe('Sound on.')
  await $.tool.check({ tool: 'Edit', input: {}, tool_use_id: 'b', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(played).toEqual(['needs'])
  expect((await $.command.run({ ...RUN, command: 'village', args: 'sound' })).text).toBe('Sound off.')
})

test('the NEEDS_YOU log line names the question and its agent', async ($, on) => {
  mock.clock(on)
  engine(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-channel' } }))
  await start($)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which palette?', header: 'Palette', options: [], multiSelect: false }] })
  expect(logged.filter(l => l.includes('NEEDS_YOU'))).toHaveLength(1)
  expect(logged.at(-1)).toMatch(/^(played )?NEEDS_YOU · lead: Which palette\? · ! 1 needs you /)
})

test('a muted NEEDS_YOU log line still names the question, without "played"', async ($, on) => {
  mock.clock(on)
  engine(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-channel' } }))
  await start($)
  await $.command.run({ ...RUN, command: 'village', args: 'mute' })
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which palette?', header: 'Palette', options: [], multiSelect: false }], tool_use_id: 'q' })
  expect(logged.at(-1)).toMatch(/^NEEDS_YOU · lead: Which palette\? · ! 1 needs you /)
})

test('the NEEDS_YOU log line names a permission item by its tool', async ($, on) => {
  const clock = mock.clock(on)
  engine(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  await start($)
  await $.tool.check({ tool: 'Bash', input: {}, tool_use_id: 'p', approver: 'person' })
  await clock.advance(PERMISSION_GRACE_MS)
  expect(logged.at(-1)).toMatch(/^(played )?NEEDS_YOU · lead: Bash · ! 1 needs you /)
})

test('the NEEDS_YOU log line says the team is waiting when the lead rests', async ($, on) => {
  mock.clock(on)
  engine(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  await start($)
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  expect(logged.at(-1)).toMatch(/^(played )?NEEDS_YOU · lead: team is waiting for you · ! 1 needs you /)
})

test("a failed lead turn's log line says so", async ($, on) => {
  mock.clock(on)
  engine(on)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  await start($)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'error' })
  expect(logged.at(-1)).toMatch(/^played NEEDS_YOU · lead: lead's turn failed \(error\) · ! 1 needs you /)
})

test('the NEEDS_YOU log line leads with the first new item and counts the rest', () => {
  const q = (id: string, text: string): NeedsYou => ({ id, kind: 'question', agentId: LEAD, text })
  const news = [q('a', 'First?'), q('b', 'Second?'), q('c', 'Third?')]
  expect(itemText(emptyTeam(), news)).toBe('lead: First? +2')
  expect(itemText(emptyTeam(), news.slice(0, 1))).toBe('lead: First?')
  expect(itemText(emptyTeam(), [])).toBe('')
  expect(itemText(emptyTeam(), [{ id: 'a', kind: 'question', agentId: LEAD, text: '' }])).toBe('lead')
})

test('a long needs-you text is cut to a fixed width with an ellipsis, and newlines become spaces', () => {
  const text = 'Which palette should\nthe village use for the next three runs and the night after that?'
  const line = itemText(emptyTeam(), [{ id: 'a', kind: 'question', agentId: LEAD, text }])
  expect(line).toBe(`${`lead: ${text.replace(/\s+/g, ' ')}`.slice(0, 59)}…`)
  expect([...line].length).toBe(60)
})

test('the NEEDS_YOU log line keeps the item near the cue name when the last message is long', async ($, on) => {
  mock.clock(on)
  const roster = { list: [{ id: 'a', teammateId: 'a@team', name: 'a', description: 'a', type: 'teammate', status: 'idle' } as AgentInfo] }
  engine(on, [], roster)
  const logged: string[] = []
  on('ui.log', (_, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('ui.notify', () => ({ value: { isSent: false, reason: 'no-channel' } }))
  await start($)
  await $.turn.start({ text: 'hi', turnId: 'u', agentId: 'a' })
  await $.tool.call({ tool: 'SendMessage', to: 'team-lead', message: 'done', summary: 'word '.repeat(60), agentId: 'a' })
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which palette?', header: 'Palette', options: [], multiSelect: false }], tool_use_id: 'q' })
  expect(logged.at(-1)!.indexOf('lead: Which palette?')).toBeLessThan(80)
})
