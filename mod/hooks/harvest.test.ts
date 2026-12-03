import { expect, test } from 'claude-code/testing'

import { emptyTeam, setTask } from './model'
import { codexInRun, gaugeCells, harvestLabel, runFacts, runTasks } from './harvest'

test('run 1 is first harvest, the round numbers get a star, and every other run is a plain harvest', () => {
  expect(harvestLabel(1)).toBe('first harvest ★')
  for (const n of [10, 25, 50, 100, 200, 1300]) expect(harvestLabel(n)).toBe(`harvest no. ${n} ★`)
  for (const n of [2, 9, 11, 24, 26, 99, 101, 150]) expect(harvestLabel(n)).toBe(`harvest no. ${n}`)
})

test('runTasks holds only the tasks the run started with', () => {
  let team = setTask(setTask(emptyTeam(), 't1', { subject: 'in' }), 't2', { subject: 'out' })
  team = { ...team, run: { start: 0, needs: 0, dropped: 0, failed: 0, tasks: ['t1'] } }
  expect(runTasks(team).map(t => t.subject)).toEqual(['in'])
})

test('codexInRun counts only the calls from the run start on, with each label once', () => {
  const team = { ...emptyTeam(), run: { start: 100, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  const calls = [{ at: 50, label: 'task' }, { at: 100, label: 'review' }, { at: 120, label: 'task' }, { at: 130, label: 'review' }]
  expect(codexInRun({ calls }, team)).toEqual({ count: 3, labels: ['review', 'task'] })
  expect(codexInRun({ calls: [calls[0]!] }, team)).toBeUndefined()
  expect(codexInRun({ calls }, emptyTeam())).toBeUndefined()
})

test('the gauge lights a tenth per ten percent, and nothing while the use is unknown', () => {
  expect([undefined, 0, 4, 5, 15, 100, 130].map(gaugeCells)).toEqual([0, 0, 0, 1, 2, 10, 10])
})

test('codexInRun leaves out calls made after the run ended', () => {
  const team = { ...emptyTeam(), run: { start: 100, end: 200, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  expect(codexInRun({ calls: [{ at: 150, label: 'review' }, { at: 250, label: 'task' }] }, team)).toEqual({ count: 1, labels: ['review'] })
})

test('runFacts words the run spent in dollars, and has none when it is unknown', () => {
  const run = { start: 0, end: 60_000, needs: 0, dropped: 0, failed: 0, tasks: [] }
  expect(runFacts({ ...emptyTeam(), run: { ...run, costStart: 1, cost: 3.5 } }).spent).toBe('$2.50')
  expect(runFacts({ ...emptyTeam(), run: { ...run, cost: 3.5 } }).spent).toBeUndefined()
  expect(runFacts({ ...emptyTeam(), run: { ...run, costStart: null, cost: 3.5 } }).spent).toBeUndefined()
  expect(runFacts({ ...emptyTeam(), run: { ...run, costStart: 1 } }).spent).toBeUndefined()
  // A cleared session ledger puts the cost below the start, which no run spent.
  expect(runFacts({ ...emptyTeam(), run: { ...run, costStart: 1.4, cost: 1 } }).spent).toBeUndefined()
})
