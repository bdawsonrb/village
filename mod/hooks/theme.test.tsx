import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { agentInfo } from './agentinfo'
import { modeOf, palette } from './creatures'

type Test = Parameters<TestBody>
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const THEMES = ['auto', 'dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi'] as const

const teammate = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status: 'running' })
const pane = (requestId: 'village' | 'agent-view' | 'board') =>
  ({
    plugin: 'village',
    component: 'Pane',
    requestId,
    surface: 'terminal',
    props: { title: 'Village', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  }) as const
const setTheme = ($: Test[0], value: string) => $.config.set({ key: 'theme', value } as never)
const row = (value: string) => ({ key: 'theme', label: 'Theme', kind: 'choice', value, provider: { plugin: 'engine', tier: 'core' }, isLocked: false }) as never

// The creature is the second one in the list, so its colour is index 1 of the set. Its task is done and unchecked, so it sits in CHECKING.
async function village(on: Test[1], $: Test[0], theme: { value: string }) {
  const list = [teammate('impl-1'), { id: 'scout', description: 'find callers', type: 'Explore', status: 'running', parentId: 'impl-1' } as AgentInfo]
  mock.clock(on)
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('config.list', () => ({ value: [row(theme.value)] }))
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('config.set', (_, e) => ({ value: e.value }))
  on('agent.list', () => ({ value: list }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('tool.call', (_, e) => ({ result: e.tool === 'TaskCreate' ? { task: { id: e.subject, subject: e.subject } } : e.tool === 'TaskUpdate' ? { success: true } : {} }))
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'lead' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'in_progress', agentId: 'impl-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed', agentId: 'impl-1' })
}

for (const theme of THEMES) {
  test(`with the theme ${theme} the village draws the ${modeOf(theme)} set on the board, the CHECKING title, the apprentices and the villagers`, async ($, on) => {
    await village(on, $, { value: theme })
    const { creatures, checking } = palette(modeOf(theme))

    const ui = await $.ui.mount(pane('village'))
    expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe(creatures[1])
    expect((await ui.find({ type: 'Text', text: /^CHECKING 1/ }))?.props.color).toBe(checking)
    expect((await ui.find({ type: 'Text', text: /^▄█▄$/ }))?.props.color).toBe(creatures[1])
    expect((await ui.find({ type: 'Text', text: /^find callers$/ }))?.props.color).toBe(creatures[1])
    expect((await ui.find({ type: 'Text', text: /^ ▄██████▄ \n/ }))?.props.color).toBe(creatures[1])
    await ui.unmount()
    const tab = await $.ui.mount(pane('board'))
    expect((await tab.find({ type: 'Text', text: /^CHECKING 1/ }))?.props.color).toBe(checking)
    await tab.unmount()
  })
}

test('a /theme change redraws the village in the new set without a reload', async ($, on) => {
  const theme = { value: 'dark' }
  await village(on, $, theme)

  const ui = await $.ui.mount(pane('village'))
  expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe(palette('vivid').creatures[1])
  theme.value = 'light'
  await setTheme($, 'light')
  expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe(palette('deep').creatures[1])
  await setTheme($, 'dark-ansi')
  expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe(palette('mid').creatures[1])
  await ui.unmount()
})

test('the harvest card names its owners, and a verified owner reads its tick, in the theme set', async ($, on) => {
  await village(on, $, { value: 'dark' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', metadata: { verified: 'ok' } })
  const { creatures } = palette('vivid')

  const ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /Harvest home/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^impl-1$/ }))?.props.color).toBe(creatures[1])
  const ticks = (await ui.findAll({ type: 'Text', text: /✓ a$/ })).filter(n => n.props.color)
  expect(ticks.map(n => n.props.color)).toEqual([creatures[1]])
  await ui.unmount()
})

test('the agent view header reads the theme set', async ($, on) => {
  await village(on, $, { value: 'light' })
  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const { creatures } = palette('deep')

  const ui = await $.ui.mount(pane('agent-view'))
  expect((await ui.find({ type: 'Text', text: /^▄██████▄|^▀▀█▀▀▀▀█▀▀|^██ ██ ██/ }))?.props.color).toBe(creatures[1])
  await ui.unmount()
})
