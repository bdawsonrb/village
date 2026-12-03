import { expect, test } from 'claude-code/testing'

import type { Team } from '../types'
import { addNeed, emptyTeam, LEAD, setTask, withAgent } from './model'
import { runSummary } from './summary'

const at = (hour: number, minute: number) => new Date(2026, 9, 31, hour, minute).getTime()

const run = (): Team => ({ ...withAgent(emptyTeam(), 'a1', 'teammate', 'scribe'), run: { start: at(9, 0), needs: 0, dropped: 0, failed: 0, tasks: [] } })

test('the run summary lists each question and permission item in order with its time, and leaves out a team-idle item', () => {
  let team = addNeed(run(), { id: 'q1', kind: 'question', agentId: LEAD, text: 'Which palette?' }, at(9, 5))
  team = addNeed(team, { id: 'lead-idle', kind: 'idle', agentId: LEAD, text: 'team is waiting for you' }, at(9, 10))
  team = addNeed(team, { id: 'p1', kind: 'permission', agentId: 'a1', text: 'Bash: npm test' }, at(9, 20))
  team = { ...team, run: { ...team.run!, end: at(9, 30) } }

  expect(runSummary(team)).toContain('## Asked you\n- 09:05 lead: Which palette?\n- 09:20 scribe: Bash: npm test\n')
})

test('the run summary has no asked section when no question or permission item came in during the run', () => {
  expect(runSummary({ ...run(), run: { ...run().run!, end: at(9, 30) } })).not.toContain('## Asked you')
})

test('the run summary puts the session total straight after the duration', () => {
  const team = { ...run(), run: { ...run().run!, end: at(9, 30) } }
  expect(runSummary(team, 1.5)).toContain('\nDuration: 30 min\nCost: $1.50 (session total)\n')
})

test('the run summary leaves out the cost line when the session total is absent', () => {
  const team = { ...run(), run: { ...run().run!, end: at(9, 30) } }
  expect(runSummary(team)).not.toContain('\nCost:')
  expect(runSummary(team, undefined)).not.toContain('\nCost:')
})

test('the run summary includes a zero session total', () => {
  const team = { ...run(), run: { ...run().run!, end: at(9, 30) } }
  expect(runSummary(team, 0)).toContain('\nCost: $0.00 (session total)\n')
})

test('the run summary names a task with no owner as nobody', () => {
  const team = setTask({ ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1'] } }, 't1', { subject: 'tidy' })
  expect(runSummary(team)).toContain('- tidy (nobody)')
})

test('the run summary lists each owner\'s tasks in start order with their start and end times', () => {
  let team = run()
  team = { ...team, run: { ...team.run!, end: at(10, 0), tasks: ['t1', 't2', 't3'] } }
  team = setTask(team, 't1', { subject: 'draw', owner: 'a1', startedAt: at(9, 30), doneAt: at(9, 45) })
  team = setTask(team, 't2', { subject: 'glaze', owner: 'a1', startedAt: at(9, 5), doneAt: at(9, 20) })
  team = setTask(team, 't3', { subject: 'wait', owner: 'a1' })
  expect(runSummary(team)).toContain('## Timeline\n- scribe: glaze 09:05-09:20, draw 09:30-09:45\n')
})

test('the run summary has no timeline section when no task carries a time', () => {
  const team = setTask({ ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1'] } }, 't1', { subject: 'tidy' })
  expect(runSummary(team)).not.toContain('## Timeline')
})

test('the run summary adds the strike count and the last reason to a struck task\'s line', () => {
  let team: Team = { ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1', 't2'] } }
  team = setTask(team, 't1', { subject: 'draw', owner: 'a1', strikes: 2, struck: 'tests failed twice', verified: { evidence: 'tests pass' } })
  team = setTask(team, 't2', { subject: 'glaze', owner: 'a1', strikes: 1, struck: 'wrong file' })
  expect(runSummary(team)).toContain('- draw (scribe): tests pass, 2 strikes, last: tests failed twice\n')
  expect(runSummary(team)).toContain('- glaze (scribe) (no check recorded), 1 strike, last: wrong file\n')
})

test('the run summary leaves a task line alone when it has no strikes', () => {
  const team = setTask({ ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1'] } }, 't1', { subject: 'tidy', owner: 'a1', strikes: 0 })
  expect(runSummary(team)).toContain('- tidy (scribe) (no check recorded)\n')
})

test('the run summary names a task\'s pull request after its evidence, and a task with none is unchanged', () => {
  let team: Team = { ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1', 't2'] } }
  team = setTask(team, 't1', { subject: 'draw', owner: 'a1', verified: { evidence: 'tests pass' }, pr: 12 })
  team = setTask(team, 't2', { subject: 'glaze', owner: 'a1' })
  expect(runSummary(team)).toContain('- draw (scribe): tests pass, PR #12\n')
  expect(runSummary(team)).toContain('- glaze (scribe) (no check recorded)\n')
})

test('the run summary opens with a look-first section listing each unchecked or struck task and why', () => {
  let team: Team = { ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1', 't2', 't3', 't4'] } }
  team = setTask(team, 't1', { subject: 'clean', owner: 'a1', state: 'done', verified: { evidence: 'tests pass' } })
  team = setTask(team, 't2', { subject: 'draw', owner: 'a1', state: 'done' })
  team = setTask(team, 't3', { subject: 'glaze', owner: 'a1', state: 'done', strikes: 2, struck: 'wrong file' })
  team = setTask(team, 't4', { subject: 'paint', state: 'done', verified: { evidence: 'ok' }, strikes: 1, struck: 'misread' })
  const text = runSummary(team)
  expect(text).toContain('## Look first\n- draw (scribe): no check recorded\n- glaze (scribe): no check recorded, 2 strikes\n- paint (nobody): 1 strike\n## Villagers')
  expect(text.indexOf('## Look first')).toBeLessThan(text.indexOf('## Tasks'))
  expect(text.split('\n').filter(l => l.startsWith('- clean')).length).toBe(1)
})

test('the run summary has no look-first section when every task is checked, closed and unstruck', () => {
  const team = setTask({ ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1'] } }, 't1', { subject: 'tidy', state: 'done', verified: { evidence: 'ok' } })
  expect(runSummary(team)).not.toContain('## Look first')
})

test('the run summary leaves out the last reason when the strike had none, and keeps a reason on one line', () => {
  let team: Team = { ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1', 't2'] } }
  team = setTask(team, 't1', { subject: 'draw', owner: 'a1', strikes: 1, struck: '' })
  team = setTask(team, 't2', { subject: 'glaze', owner: 'a1', strikes: 1, struck: 'wrong\nfile' })
  expect(runSummary(team)).toContain('- draw (scribe) (no check recorded), 1 strike\n')
  expect(runSummary(team)).toContain('1 strike, last: wrong file\n')
})

test('a subject with a newline stays on one line in the look-first and task lists', () => {
  const team = setTask({ ...run(), run: { ...run().run!, end: at(9, 30), tasks: ['t1'] } }, 't1', { subject: 'tidy\n## Villagers', owner: 'a1', state: 'done', startedAt: at(9, 5), doneAt: at(9, 20) })
  const text = runSummary(team)
  expect(text).toContain('- tidy ## Villagers (scribe): no check recorded\n')
  expect(text).toContain('- tidy ## Villagers (scribe) (no check recorded)\n')
  expect(text).toContain('- scribe: tidy ## Villagers 09:05-09:20\n')
})
