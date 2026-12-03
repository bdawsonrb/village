import { expect, test } from 'claude-code/testing'

import type { Team } from '../types'
import { emptyTeam, setTask, withAgent } from './model'
import { ticker } from './band'
import { width } from './creatures'

const text = (team: Team, placed = true, columns = 80) =>
  ticker(team, placed, columns)
    .map(s => s.text)
    .join('')

const withTasks = (team: Team) =>
  [1, 2, 3, 4, 5].reduce((t, i) => setTask(t, String(i), { state: i === 1 ? 'done' : 'todo' }), team)

test('with tasks the band shows progress and the latest message', () => {
  const team = { ...withTasks(emptyTeam()), lastMessage: { from: 'impl-2', to: 'lead', text: 'PR #4 up' } }
  expect(text(team)).toBe('• [•······] 1 of 5 › impl-2 → lead: PR #4 up')
})

test('without tasks it counts who is working and resting', () => {
  const team = emptyTeam()
  team.agents.lead!.status = 'running'
  expect(text(team)).toBe('• 1 working · 0 resting › …')
})

test('needs-you comes first, in yellow', () => {
  const team = { ...emptyTeam(), needsYou: [{ id: 'a', kind: 'idle' as const, agentId: 'lead', text: 'x' }] }
  const [first] = ticker(team, true, 80)
  expect(first).toEqual({ text: '! 1 needs you ', color: 'warning' })
})

test('the village hint shows only while the village is not placed and a teammate exists', () => {
  const team = withAgent(emptyTeam(), 'a', 'teammate', 'impl-1')
  expect(text(team, false)).toContain('/village to show the village')
  expect(text(team, true)).not.toContain('/village')
  expect(text(emptyTeam(), false)).not.toContain('/village')
})

test('the bar fills only when every task is done', () => {
  const tasks = (done: number, total: number) =>
    Array.from({ length: total }, (_, i) => i).reduce((t, i) => setTask(t, String(i), { state: i < done ? 'done' : 'todo' }), emptyTeam())
  expect(text(tasks(13, 14))).toContain('[••••••·] 13 of 14')
  expect(text(tasks(14, 14))).toContain('[•••••••] 14 of 14')
})

test('emoji and wide characters are cut by columns, never split', () => {
  const cases = [
    ['🎉', '🎉'],
    ['🚀', '🚀'],
    ['✅', '✅'],
    ['你好世界', '你'],
  ] as const
  for (const [unit, kept] of cases) {
    const team = { ...emptyTeam(), lastMessage: { from: 'a', to: 'lead', text: unit.repeat(30) } }
    const line = text(team, true, 40)
    expect(line).toBe(`• 0 working · 1 resting › a → lead: ${kept}…`)
    expect(width(line)).toBeLessThanOrEqual(40)
  }
})

test('the ticker fits in 40 columns', () => {
  const team = {
    ...withTasks(withAgent(emptyTeam(), 'a', 'teammate', 'impl-1')),
    needsYou: [{ id: 'a', kind: 'idle' as const, agentId: 'lead', text: 'x' }],
    lastMessage: { from: 'implementer-one', to: 'lead', text: 'a very long message about the pull request' },
  }
  const line = text(team, false, 40)
  expect(width(line)).toBeLessThanOrEqual(40)
  expect(line).toBe('! 1 needs you • [•······] 1 of 5 › /vil…')
})

test('the band draws the ticker above the prompt', async $ => {
  const ui = await $.ui.mount({
    plugin: 'village',
    component: 'AbovePrompt',
    requestId: 'band',
    surface: 'terminal',
    props: { hasSurvey: false, isWorking: false, maxRows: 5, bodyColumns: 40, scroll: { offset: 0, bodyRows: 5 }, view: {} },
  } as never)
  expect(await ui.find({ type: 'Text', text: /working/ })).toBeTruthy()
  await ui.unmount()
})
