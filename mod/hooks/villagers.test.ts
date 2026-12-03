import type { AgentInfo, PromptOrigin } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Agent, Team } from '../types'
import { agentInfo } from './agentinfo'
import { awaitsYou, ruledStatus, converse, handedIn, lookToward, mood, rosterRow, squares } from './villagers'
import { palette } from './creatures'
import { LEAD, emptyTeam, patchAgent } from './model'
import { columns } from './village'

const MID = palette('mid').creatures
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const
type Test = Parameters<TestBody>

const teammate = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status: 'running' })

// Stands in for the engine and reads the model back as last written, since a test's `$` has no state noun.
function engine(on: Test[1]) {
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  const seen = { team: undefined as Team | undefined, bowed: [] as string[], asking: undefined as unknown, rejectAsk: false, roster: [teammate('impl-1')], watching: '' }
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team
    if (e.plugin === 'village' && e.key === 'watching') seen.watching = String(e.value)
    if (e.plugin === 'village' && e.key === 'bows') seen.bowed.push(...Object.keys(e.value as object))

    return next(e)
  })
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.list', () => ({ value: seen.roster }))
  on('ui.panes', () => ({ value: [{ id: 'village', title: 'village', isShown: true, isFocused: false, isPlaced: true }] }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.close', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: e.subject, subject: e.subject } } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } }
    if (e.tool === 'TaskList') return { result: { tasks: [] } }
    if (e.tool === 'AskUserQuestion') seen.asking = ruledStatus(seen.team!, seen.team!.agents[LEAD]!, MID)
    if (e.tool === 'AskUserQuestion' && seen.rejectAsk) throw new Error('aborted')

    return { result: {} }
  })

  return seen
}

const toggleLead = ($: Test[0], origin: PromptOrigin = { kind: 'composer' }) =>
  $.command.run({ command: 'village', args: 'lead', origin, presentation: PRESENTATION })
const create = ($: Test[0], subject: string) => $.tool.call({ tool: 'TaskCreate', subject, description: '' })
const measure = ($: Test[0], percent?: number) =>
  $.session.measure({ context: { window: 200_000, ...(percent !== undefined && { percent }) }, rateLimits: [], changed: ['context'] })
const status = (seen: { team?: Team }, id: string) => ruledStatus(seen.team!, seen.team!.agents[id]!, MID)

test('a verified task bows its owner once and reads ✓ <subject> until its next task starts', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await clock.advance(1000)
  await toggleLead($)
  for (const id of ['hero', 'copy']) await create($, id)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl-1', status: 'in_progress', agentId: 'impl-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', agentId: 'impl-1' })
  expect(status(seen, 'impl-1')).toBeUndefined()
  seen.bowed.length = 0

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'tests pass' } })
  expect(status(seen, 'impl-1')).toEqual({ text: '✓ hero', color: expect.any(String) })
  expect(seen.bowed).toEqual(['impl-1'])

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'again' } })
  expect(new Set(seen.bowed)).toEqual(new Set(['impl-1']))
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'copy', owner: 'impl-1', status: 'in_progress', agentId: 'impl-1' })
  expect(status(seen, 'impl-1')).toBeUndefined()
})

test('the ✓ line goes when its owner next goes to work, or when its task is deleted', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  const verified = async () => {
    await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl-1', status: 'completed', agentId: 'impl-1' })
    await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'ok' } })
    expect(status(seen, 'impl-1')?.text).toBe('✓ hero')
  }

  await verified()
  await $.turn.start({ text: 'follow-up', turnId: 't1', agentId: 'impl-1' })
  expect(status(seen, 'impl-1')).toBeUndefined()
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'impl-1', reason: 'answer' })
  expect(status(seen, 'impl-1')).toBeUndefined()

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: null } })
  await verified()
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'deleted' })
  expect(status(seen, 'impl-1')).toBeUndefined()
})

test("the lead reads you: while its question is open, checking while it works on a CHECKING task, and its squares otherwise", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await measure($, 50)
  expect(status(seen, LEAD)).toEqual({ text: '■■■■□□□□' })

  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which colour for the hero?', header: 'Colour', options: [], multiSelect: false }] })
  expect(seen.asking).toEqual({ text: 'you: Colour', color: 'warning' })
  expect(status(seen, LEAD)).toEqual({ text: '■■■■□□□□' })

  await create($, 'hero')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'completed', agentId: 'impl-1' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(status(seen, LEAD)).toEqual({ text: 'checking' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(status(seen, LEAD)).toEqual({ text: '■■■■□□□□' })
})

test('the squares fill one per 12.5% and turn yellow from 60%', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  expect(squares(59)).toEqual({ text: '■■■■□□□□' })
  expect(squares(60)).toEqual({ text: '▣▣▣▣□□□□', color: 'warning' })
  expect(squares(100)).toEqual({ text: '▣▣▣▣▣▣▣▣', color: 'warning' })

  await measure($, 59)
  expect(status(seen, LEAD)).toEqual({ text: '■■■■□□□□' })
  await measure($)
  expect(status(seen, LEAD)).toBeUndefined()
})

test('with lead rules off the villager row reads as before', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await measure($, 50)
  expect(status(seen, LEAD)).toBeUndefined()
})

test('the ✓ line goes when the verification is taken back or the task reopens, and a failed teammate keeps its word', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  const verified = async () => {
    await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl-1', status: 'completed', agentId: 'impl-1' })
    await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'ok' } })
    expect(status(seen, 'impl-1')?.text).toBe('✓ hero')
  }

  await verified()
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: null } })
  expect(status(seen, 'impl-1')).toBeUndefined()

  await verified()
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', status: 'pending' })
  expect(status(seen, 'impl-1')).toBeUndefined()

  await verified()
  expect(ruledStatus(seen.team!, { ...seen.team!.agents['impl-1']!, status: 'failed' }, MID)).toBeUndefined()
})

test("the lead's you: line clears when its question is abandoned", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  seen.rejectAsk = true
  await $.tool
    .call({ tool: 'AskUserQuestion', questions: [{ question: 'Which?', header: 'Pick', options: [], multiSelect: false }] })
    .catch(() => undefined)
  expect(seen.asking).toEqual({ text: 'you: Pick', color: 'warning' })
  expect(status(seen, LEAD)).toBeUndefined()
})

test('a respawned teammate takes over its name: its verified task bows and labels it, and watch opens it', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  // A second open task keeps the batch unfinished, so only the owner bows.
  for (const id of ['hero', 'copy']) await create($, id)
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', owner: 'impl-1', status: 'completed', agentId: 'impl-1' })
  seen.roster = [{ ...teammate('impl-1'), status: 'killed' }]
  await clock.advance(1000)
  await clock.advance(11_000)
  seen.roster = [{ ...teammate('impl-1'), status: 'killed' }, { ...teammate('impl-1b'), name: 'impl-1' }]
  await clock.advance(1000)
  seen.bowed.length = 0

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'hero', metadata: { verified: 'ok' } })
  expect(seen.bowed).toEqual(['impl-1b'])
  expect(status(seen, 'impl-1b')?.text).toBe('✓ hero')
  expect(columns(seen.team!).done[0]?.owner?.id).toBe('impl-1b')

  await $.command.run({ command: 'village', args: 'watch impl-1', origin: { kind: 'composer' }, presentation: PRESENTATION })
  expect(seen.watching).toBe('impl-1b')
})

test("a subagent's item marks its parent, and a teammate's item does not mark the lead", () => {
  const lead = emptyTeam().agents[LEAD]!
  const agents = {
    [LEAD]: lead,
    sub: { ...lead, id: 'sub', kind: 'subagent' as const, name: 'sub', parentId: undefined },
    'impl-1': { ...lead, id: 'impl-1', kind: 'teammate' as const, name: 'impl-1', parentId: LEAD },
  }
  const item = (agentId: string): Team => ({ ...emptyTeam(), agents, needsYou: [{ id: 'p1', kind: 'permission', agentId, text: 'npm test' }] })
  expect(awaitsYou(item('sub'), lead)).toBe(true)
  expect(awaitsYou(item('impl-1'), lead)).toBe(false)
  expect(awaitsYou(item('impl-1'), agents['impl-1'])).toBe(true)
})

test('mood picks failed, then asking you, then a bow, then lids when resting or arriving, then a blink only while moving', () => {
  const team: Team = emptyTeam()
  const lead = team.agents[LEAD]!
  const asking: Team = { ...team, needsYou: [{ id: 'p1', kind: 'permission', agentId: LEAD, text: 'npm test' }] }
  const as = (status: Agent['status']) => ({ ...lead, status })
  expect(mood(asking, as('failed'), true, 0, true)).toBe('failed')
  expect(mood(asking, as('running'), true, 0, true)).toBe('asks')
  expect(mood(team, as('running'), true, 0, true)).toBe('bow')
  expect(mood(team, as('idle'), false, 0, false)).toBe('lids')
  expect(mood(team, as('pending'), false, 0, false)).toBe('lids')
  expect(mood(team, as('running'), true, 20, false)).toBe('blink')
  expect(mood(team, as('running'), true, 41, false)).toBe('open')
  expect(mood(team, as('running'), false, 20, false)).toBe('open')
  expect(mood(team, as('killed'), false, 20, false)).toBe('open')
})

test('any agent with an open needs-you item awaits you, and the others do not', () => {
  const team: Team = { ...emptyTeam(), needsYou: [{ id: 'p1', kind: 'permission', agentId: 'impl-1', text: 'npm test' }] }
  expect(awaitsYou(team, { ...team.agents[LEAD]!, id: 'impl-1' })).toBe(true)
  expect(awaitsYou(team, team.agents[LEAD]!)).toBe(false)
})

// A resting teammate whose finished task waits in CHECKING.
const checking = (): Team => ({
  ...emptyTeam(),
  leadRules: true,
  agents: { ...emptyTeam().agents, 'impl-1': { id: 'impl-1', kind: 'teammate', name: 'impl-1', status: 'idle', activity: '' } },
  tasks: { a: { id: 'a', subject: 'a', owner: 'impl-1', state: 'done' } },
})

test('a resting owner of an unverified task reads handed in, and a verified one or an owner at work does not', () => {
  const team = checking()
  const owner = team.agents['impl-1']!
  expect(handedIn(team, owner)).toBe(true)
  expect(ruledStatus(team, owner, MID)).toEqual({ text: 'handed in' })
  expect(handedIn(team, { ...owner, status: 'running' })).toBe(false)
  const verified: Team = { ...team, tasks: { a: { ...team.tasks.a!, verified: { evidence: 'tests pass' } } } }
  expect(handedIn(verified, owner)).toBe(false)
  expect(handedIn(team, team.agents[LEAD]!)).toBe(false)
})

test('with lead rules off nobody is handed in', () => {
  const team: Team = { ...checking(), leadRules: undefined }
  expect(handedIn(team, team.agents['impl-1']!)).toBe(false)
  expect(ruledStatus(team, team.agents['impl-1']!, MID)).toBeUndefined()
})

test('lookToward turns a seat to the target by column, then up for a lower row, and nobody when there is no target', () => {
  expect(lookToward(2, 0, 5)).toBe('left')
  expect(lookToward(1, 3, 5)).toBe('right')
  expect(lookToward(5, 0, 5)).toBe('up')
  expect(lookToward(7, 0, 5)).toBe('left')
  expect(lookToward(0, 0, 5)).toBeUndefined()
  expect(lookToward(1, 1, 5)).toBeUndefined()
  expect(lookToward(2, -1, 5)).toBeUndefined()
})

test('a look comes after a bow and before lids in mood', () => {
  const team = checking()
  const owner = team.agents['impl-1']!
  expect(mood(team, owner, false, 0, false, 'left')).toBe('left')
  expect(mood(team, owner, false, 0, true, 'left')).toBe('bow')
  expect(mood(team, owner, false, 0, false)).toBe('lids')
})

// Attendees a, b, c at seats 1 to 3 of an open meeting, with the lead at seat 0 and b the latest poster.
const meeting = (over: Partial<NonNullable<Team['channels']>[string]> = {}): Team => {
  const base = emptyTeam()
  const agent = (id: string): Agent => ({ id, kind: 'teammate', name: id, status: 'idle', activity: '' })

  return {
    ...base,
    agents: { ...base.agents, a: agent('a'), b: agent('b'), c: agent('c') },
    channels: { t: { topic: 't', chair: LEAD, members: ['a', 'b', 'c'], posted: ['a', 'b'], hearing: [], heard: [], last: { from: 'b', at: 1 }, ...over } },
  }
}
const SEATS = [LEAD, 'a', 'b', 'c']

test('converse turns each attendee toward the speaker, and the speaker toward its nearest attendee', () => {
  const team = meeting()
  expect(converse(team, team.agents.a!, SEATS, 5)).toEqual({ speech: 'listener', look: 'right' })
  expect(converse(team, team.agents.c!, SEATS, 5)).toEqual({ speech: undefined, look: 'left' })
  expect(converse(team, team.agents.b!, SEATS, 5)).toEqual({ speech: 'speaker', look: 'left' })
})

test('converse looks up to a speaker in the row above, and a lone attendee has nobody to look at', () => {
  const team = meeting()
  expect(converse(team, team.agents.c!, SEATS, 1)).toEqual({ speech: undefined, look: 'up' })
  const alone = meeting({ members: ['b'], posted: ['b'] })
  expect(converse(alone, alone.agents.b!, SEATS, 5)).toEqual({ speech: 'speaker', look: undefined })
})

test('converse draws nothing before the first post, and nothing for an agent outside a meeting', () => {
  const quiet = meeting({ posted: [], last: undefined })
  expect(converse(quiet, quiet.agents.a!, SEATS, 5)).toEqual({})
  expect(converse(emptyTeam(), emptyTeam().agents[LEAD]!, SEATS, 5)).toBeUndefined()
})

test('converse names no speaker once the latest poster has left, and skips attendees that are off the village', () => {
  const left = meeting({ members: ['a', 'c'], posted: ['a'] })
  expect(converse(left, left.agents.a!, SEATS, 5)).toEqual({})
  const team = meeting()
  expect(converse(team, team.agents.b!, [LEAD, 'b'], 5)).toEqual({ speech: 'speaker', look: undefined })
  expect(converse(team, team.agents.a!, [LEAD, 'a'], 5)).toEqual({ speech: 'listener', look: undefined })
})

const crew = (): Team => {
  const team = emptyTeam()

  return {
    ...team,
    agents: {
      ...team.agents,
      a: { id: 'a', kind: 'teammate', name: 'a', status: 'running', activity: 'editing', creature: 1, colour: 1 },
    },
    tasks: { 1: { id: '1', subject: 'Fix it', owner: 'a', state: 'doing', strikes: 1 } },
  }
}

test('rosterRow carries the word, the open task, its try and the caller extras', () => {
  const team = crew()
  expect(rosterRow(team, team.agents.a!, { creatures: MID, tokens: 1200, quiet: true })).toEqual({
    word: 'editing',
    color: undefined,
    task: 'Fix it',
    tokens: 1200,
    quiet: true,
    tries: 2,
    gone: false,
    orphan: false,
  })
})

test('rosterRow takes the ruled word and colour, and reads a failed agent as gone in the error colour', () => {
  const team = { ...crew(), leadRules: true as const }
  expect(rosterRow(team, patchAgent(team, 'a', { checked: 'Fix it' }).agents.a!, { creatures: MID })).toMatchObject({ word: '✓ Fix it', color: MID[1] })
  const failed = patchAgent(team, 'a', { status: 'failed' })
  expect(rosterRow(failed, failed.agents.a!, { creatures: MID })).toMatchObject({ word: '✗ failed', color: 'error', gone: true })
})

test('rosterRow marks a gone agent with a task in progress as an orphan, and not one with no task or one still working', () => {
  const team = patchAgent(crew(), 'a', { left: true, status: 'killed' })
  expect(rosterRow(team, team.agents.a!, { creatures: MID })).toMatchObject({ orphan: true, gone: true, task: 'Fix it' })
  const done = { ...team, tasks: { 1: { ...team.tasks[1]!, state: 'done' as const } } }
  expect(rosterRow(done, done.agents.a!, { creatures: MID })).toMatchObject({ orphan: false, gone: true, task: undefined, tries: undefined })
  expect(rosterRow(crew(), crew().agents.a!, { creatures: MID }).orphan).toBe(false)
  const lead = emptyTeam()
  expect(rosterRow(lead, lead.agents[LEAD]!, { creatures: MID })).toMatchObject({ orphan: false, quiet: false, word: 'resting' })
})
