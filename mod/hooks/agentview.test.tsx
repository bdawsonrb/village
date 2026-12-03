import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { agentInfo } from './agentinfo'
import { entries } from './agentview'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const RUN = { origin: { kind: 'plugin', name: 'village' }, presentation: { isFullscreen: false, columns: 80 } } as const

const teammate = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status: 'running' })

const pane = {
  plugin: 'village',
  component: 'Pane',
  requestId: 'agent-view',
  surface: 'terminal',
  props: { title: 'Agent view', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('entries keeps the last 50, one line each', () => {
  const msgs = Array.from({ length: 60 }, (_, i) => ({ role: 'assistant' as const, text: `m${i}\nmore`, toolUses: [] }))
  const out = entries(msgs)
  expect(out).toHaveLength(50)
  expect(out[0]).toBe('• m10 more')
})

test('entries names each tool call', () => {
  const msgs = [{ role: 'assistant' as const, text: '', toolUses: [{ tool_use_id: 't1', tool: 'Bash', input: {} }] }]
  expect(entries(msgs)).toEqual(['· Bash'])
})

test('a teammate message reads as its sender and summary, and the prompts the engine joins on top show once', () => {
  const user = (summary: string, body: string) => ({
    role: 'user' as const,
    text: `<teammate-message teammate_id="team-lead" summary="${summary}">\n${body}\n</teammate-message>`,
    toolUses: [],
  })
  const said = (text: string) => ({ role: 'assistant' as const, text, toolUses: [] })
  const first = user('Spawn weaver', 'Reply ready.')
  const second = user('Ask again', 'Reply again.')
  expect(entries([first, second, first, said('ready'), second, said('again')])).toEqual(['› lead: Spawn weaver', '• ready', '› lead: Ask again', '• again'])
  expect(entries([first, first])).toEqual(['› lead: Spawn weaver'])
  const plain = { role: 'user' as const, text: '<teammate-message teammate_id="weaver" color="blue">\nDone, PR up.\nMore detail.\n</teammate-message>', toolUses: [] }
  expect(entries([plain])).toEqual(['› weaver: Done, PR up.'])
  const bare = { role: 'user' as const, text: '<teammate-message summary="">\nHello.\n</teammate-message>', toolUses: [] }
  expect(entries([bare])).toEqual(['› agent: Hello.'])
})

test('picking another agent switches the agent view', async ($, on) => {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [teammate('impl-1'), teammate('impl-2')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', (_, e) => ({
    value: [{ role: 'assistant', text: `hello from ${(e as { agentId?: string }).agentId}`, toolUses: [] }],
  }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /hello from impl-1/ })).toBeDefined()

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-2' })
  expect(await ui.find({ type: 'Text', text: /hello from impl-2/ })).toBeDefined()
  await ui.unmount()
})

test('watching the lead asks for the main conversation', async ($, on) => {
  mock.clock(on)
  const asked: unknown[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', (_, e) => {
    asked.push(e)

    return { value: [] }
  })
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch lead' })
  const ui = await $.ui.mount(pane)
  await ui.find({ type: 'Text', text: /No entries yet/ })
  expect(asked.length).toBeGreaterThan(0)
  for (const a of asked) expect((a as { agentId?: string }).agentId).toBeUndefined()
  await ui.unmount()
})

test('a watched agent finishing a turn redraws the pane with the new reply', async ($, on) => {
  mock.clock(on)
  let reply = 'first'
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [{ role: 'assistant', text: reply, toolUses: [] }] }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /first/ })).toBeDefined()

  reply = 'second'
  await $.turn.complete({ answer: 'second', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'impl-1', reason: 'answer' })
  expect(await ui.find({ type: 'Text', text: /second/ })).toBeDefined()
  await ui.unmount()
})

test('the header shows the model that answered the watched agent latest turn', async ($, on) => {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount(pane)

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'impl-1', reason: 'answer', usage: { model: 'claude-sonnet-5-5' } } as never)
  expect(await ui.find({ type: 'Text', text: /claude-sonnet-5-5/ })).toBeDefined()
  await ui.unmount()
})

test('a watched failed teammate shows its ✗ word in red', async ($, on) => {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [{ ...teammate('impl-1'), status: 'failed' as const }] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount(pane)
  const word = await ui.find({ type: 'Text', text: /✗ failed/ })
  expect(word?.props).toMatchObject({ color: 'error' })
  expect(word?.props.dimColor).toBeFalsy()
  await ui.unmount()
})

test('the header shows the purpose dim after the name', async ($, on) => {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [{ ...teammate('fletcher'), description: 'builds names' }] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch fletcher' })
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /builds names/ })).toBeDefined()
  await ui.unmount()
})

test('talk to <name> puts the watched teammate in the main view', async ($, on) => {
  mock.clock(on)
  const views: unknown[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.view', (_, e) => (views.push(e), { value: {} }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Button', key: 'swap', text: 'talk to impl-1' })).toBeDefined()
  await ui.press({ key: 'swap' })
  expect(views).toEqual([{ agentId: 'impl-1' }])
  await ui.unmount()
})

test('while viewing the watched teammate, back to lead returns the main view', async ($, on) => {
  mock.clock(on)
  const views: unknown[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.view', (_, e) => (views.push(e), { value: {} }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, view: { agentId: 'impl-1' } } })
  expect(await ui.find({ type: 'Button', key: 'swap', text: 'back to lead' })).toBeDefined()
  await ui.press({ key: 'swap' })
  expect(views).toEqual([{}])
  await ui.unmount()
})

test('watching the lead in the main view offers no talk button', async ($, on) => {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch lead' })
  const ui = await $.ui.mount(pane)
  await ui.find({ type: 'Text', text: /No entries yet/ })
  expect(await ui.find({ type: 'Button', key: 'swap' })).toBeUndefined()
  await ui.unmount()
})

test('watching one teammate while another is in view offers talk to the watched one', async ($, on) => {
  mock.clock(on)
  const views: unknown[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.view', (_, e) => (views.push(e), { value: {} }))
  on('agent.list', () => ({ value: [teammate('impl-1'), teammate('impl-2')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, view: { agentId: 'impl-2' } } })
  expect(await ui.find({ type: 'Button', key: 'swap', text: 'talk to impl-1' })).toBeDefined()
  await ui.press({ key: 'swap' })
  expect(views).toEqual([{ agentId: 'impl-1' }])
  await ui.unmount()
})

test('a refused view shows the reason as a toast', async ($, on) => {
  mock.clock(on)
  const toasts: unknown[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.view', () => ({ value: { deny: 'x' } }))
  on('ui.toast', (_, e) => (toasts.push(e), { value: undefined }))
  on('agent.list', () => ({ value: [teammate('impl-1')] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)

  await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  const ui = await $.ui.mount(pane)
  await ui.press({ key: 'swap' })
  expect(toasts).toMatchObject([{ text: 'x' }])
  await ui.unmount()
})

const usage = { model: 'claude-sonnet-5-5', input_tokens: 400_000, output_tokens: 100_000, cache_read_input_tokens: 700_000, cache_creation_input_tokens: 0 }

test('the header shows the agent tokens through its last turn, and nothing for an agent with no attempt', async ($, on) => {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [{ ...teammate('a1'), name: 'impl' }, { ...teammate('a2'), name: 'scout' }] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: { agentId: 'a1' } }))
  await $.session.start(START)
  await $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  await $.command.run({ ...RUN, command: 'village', args: 'watch impl' })
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /No entries yet/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tokens/ })).toBeUndefined()

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'a1', reason: 'answer', usage } as never)
  expect(await ui.find({ type: 'Text', text: /tokens 1\.2M through last turn/ })).toBeDefined()

  await $.command.run({ ...RUN, command: 'village', args: 'watch scout' })
  expect(await ui.find({ type: 'Text', text: /tokens/ })).toBeUndefined()
  await ui.unmount()
})

test('a respawned agent shows its own tokens, not the replaced spawn', async ($, on) => {
  mock.clock(on)
  let spawns = 0
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [{ ...teammate('a2'), name: 'impl' }] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.messages', () => ({ value: [] }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: { agentId: `a${++spawns}` } }))
  await $.session.start(START)
  const spawn = () => $.tool.call({ tool: 'Agent', name: 'impl', model: 'haiku', effort: 'low', prompt: 'p', description: 'd' })
  const turn = (agentId: string, input_tokens: number) => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', agentId, reason: 'answer', usage: { ...usage, input_tokens, output_tokens: 0, cache_read_input_tokens: 0 } } as never)
  await spawn()
  await turn('a1', 400_000)
  await spawn()
  await $.command.run({ ...RUN, command: 'village', args: 'watch impl' })
  const ui = await $.ui.mount(pane)
  await turn('a2', 5_000)
  await turn('a1', 400_000)
  expect(await ui.find({ type: 'Text', text: /tokens 5K through last turn/ })).toBeDefined()
  await ui.unmount()
})
