import { expect, test } from 'claude-code/testing'

import type { AgentStatus, Team } from '../types'
import { runFacts } from './harvest'
import {
  COLOURS,
  describeCall,
  addNeed,
  dropNeeds,
  DESIGNS,
  LEAD,
  emptyTeam,
  progress,
  setTask,
  statusWord,
  withAgent,
} from './model'

test('every status shows its word', () => {
  const words: Record<AgentStatus, string> = {
    pending: 'arriving',
    running: 'editing spec.md',
    idle: 'resting',
    waiting: 'waiting',
    completed: '✓ done',
    failed: '✗ failed',
    killed: 'stopped',
  }
  const lead = emptyTeam().agents[LEAD]!

  for (const [status, word] of Object.entries(words)) {
    expect(statusWord({ ...lead, status: status as AgentStatus, activity: 'editing spec.md' })).toBe(word)
  }
})

test('a member of an open channel reads meeting while running or idle, and its own word otherwise', () => {
  const agent = { ...emptyTeam().agents[LEAD]!, meeting: true as const, activity: 'editing spec.md' }

  expect(statusWord({ ...agent, status: 'running' })).toBe('meeting')
  expect(statusWord({ ...agent, status: 'idle' })).toBe('meeting')
  expect(statusWord({ ...agent, status: 'waiting' })).toBe('waiting')
  expect(statusWord({ ...agent, status: 'failed' })).toBe('✗ failed')
})

test('the lead is the orange lead and teammates take distinct pairs', () => {
  let team = emptyTeam()
  for (let i = 0; i < 2 * DESIGNS; i++) team = withAgent(team, `t${i}`, 'teammate', `t${i}`)
  team = withAgent(team, 's1', 'subagent', 's1', 't0')

  expect(team.agents[LEAD]).toMatchObject({ creature: 0, colour: 0 })
  const villagers = Object.values(team.agents).filter(a => a.kind !== 'subagent')
  const pairs = new Set(villagers.map(a => `${a.creature}/${a.colour}`))
  expect(pairs.size).toBe(villagers.length)
  for (const a of villagers.filter(a => a.kind === 'teammate')) {
    expect(a.creature).toBeGreaterThan(0)
    expect(a.creature).toBeLessThan(DESIGNS)
    expect(a.colour).toBeGreaterThan(0)
    expect(a.colour).toBeLessThan(COLOURS)
  }
  expect(team.agents.s1?.creature).toBeUndefined()
  expect(withAgent(team, 't0', 'teammate', 't0')).toBe(team)
})

test('five tasks with one done count as 1 of 5', () => {
  let team = emptyTeam()
  for (const id of ['1', '2', '3', '4', '5']) team = setTask(team, id, { subject: `task ${id}` })
  team = setTask(team, '3', { state: 'done' })

  expect(progress(team)).toEqual({ done: 1, total: 5 })
  expect(setTask(emptyTeam(), '9', { state: 'doing' }).tasks['9']).toEqual({
    id: '9',
    subject: '#9',
    state: 'doing',
  })
})

test('the run facts count a failed teammate and an open needs-you item, and leave out the lead as a worker', () => {
  const team: Team = {
    ...emptyTeam(),
    run: { start: 0, end: 90_000, needs: 2, dropped: 0, failed: 1, tasks: ['1', '2'], open: 1 },
    needsYou: [{ id: 'q', kind: 'question', agentId: 'lead', text: 'q' }],
    agents: {
      ...emptyTeam().agents,
      a: { id: 'a', kind: 'teammate', name: 'impl-1', status: 'failed', activity: '' },
    },
    tasks: {
      '1': { id: '1', subject: 'x', owner: 'impl-1', state: 'done', verified: {} },
      '2': { id: '2', subject: 'y', owner: 'lead', state: 'done', verified: {} },
    },
  }

  expect(runFacts(team)).toMatchObject({ n: 2, time: '2 min', workers: 1, needed: '2 times', failed: 1, dropped: 0, open: 1 })
})

test('team-idle items raised during a run do not count towards the run needs', () => {
  let team: Team = { ...emptyTeam(), run: { start: 0, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  team = addNeed(team, { id: 'lead-idle', kind: 'idle', agentId: 'lead', text: 'team is waiting for you' }, 0)
  team = addNeed(dropNeeds(team, () => false), { id: 'lead-idle', kind: 'idle', agentId: 'lead', text: 'team is waiting for you' }, 0)
  expect(team.run!.needs).toBe(0)
  expect(addNeed(team, { id: 'q', kind: 'question', agentId: 'lead', text: 'q' }, 0).run!.needs).toBe(1)
})

test('a question or permission item during a run keeps its time, name and text, and a team-idle item is not kept', () => {
  let team: Team = { ...withAgent(emptyTeam(), 'a1', 'teammate', 'scribe'), run: { start: 0, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  team = addNeed(team, { id: 'q1', kind: 'question', agentId: 'a1', text: 'Which palette?' }, 1_000)
  team = addNeed(team, { id: 'lead-idle', kind: 'idle', agentId: LEAD, text: 'team is waiting for you' }, 2_000)
  team = addNeed(team, { id: 'p1', kind: 'permission', agentId: LEAD, text: 'Bash: npm test' }, 3_000)
  expect(team.run!.asked).toEqual([
    { at: 1_000, name: 'scribe', text: 'Which palette?' },
    { at: 3_000, name: 'lead', text: 'Bash: npm test' },
  ])
})

test('an asked text longer than 80 characters is cut to 79 with an ellipsis', () => {
  const team: Team = { ...emptyTeam(), run: { start: 0, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  const asked = addNeed(team, { id: 'q', kind: 'question', agentId: LEAD, text: 'x'.repeat(100) }, 0).run!.asked

  expect(asked).toEqual([{ at: 0, name: 'lead', text: `${'x'.repeat(79)}…` }])
})

test('an asked text is kept on one line, with its whitespace collapsed', () => {
  const team: Team = { ...emptyTeam(), run: { start: 0, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  const asked = addNeed(team, { id: 'q', kind: 'question', agentId: LEAD, text: 'Bash: ls\n## Next\n  more' }, 0).run!.asked

  expect(asked).toEqual([{ at: 0, name: 'lead', text: 'Bash: ls ## Next more' }])
})

test('an item raised with no run open, or after the run ended, is not kept', () => {
  const item = { id: 'q', kind: 'question' as const, agentId: LEAD, text: 'q' }

  expect(addNeed(emptyTeam(), item, 0).run).toBeUndefined()
  const ended: Team = { ...emptyTeam(), run: { start: 0, end: 5, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  expect(addNeed(ended, item, 6).run!.asked).toBeUndefined()
})

test('a tool with no word of its own reads working', () => {
  expect(describeCall({ tool: 'mcp__github__get_me' })).toBe('working')
  expect(describeCall({ tool: 'TaskUpdate' })).toBe('planning')
})
