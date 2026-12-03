import type { AgentInfo, SessionMessage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { agentInfo } from './agentinfo'
import { ART, face, grow } from './creatures'

const RUN = { origin: { kind: 'plugin', name: 'village' }, presentation: { isFullscreen: false, columns: 80 } } as const
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

const agent = (status: AgentInfo['status']): AgentInfo => agentInfo({
  id: 'impl-1',
  teammateId: 'impl-1@team',
  name: 'impl-1',
  description: 'impl-1',
  type: 'teammate',
  status,
})

const pane = {
  plugin: 'village',
  component: 'Pane',
  requestId: 'village',
  surface: 'terminal',
  props: { title: 'Village', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const
const wide = { ...pane, props: { ...pane.props, bodyColumns: 100 } } as const
// 45 rows seat the harvest tree, which only sits beside creatures drawn at 2x.
const tall = { ...wide, props: { ...wide.props, scroll: { offset: 0, bodyRows: 45 } } } as const

function engine(on: Parameters<TestBody>[1], roster: { list: AgentInfo[] }, isPlaced = true, during?: () => Promise<void>) {
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  const timers = { started: 0 }
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'frame') timers.started++

    return next(e)
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  const panes: { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }[] = []
  on('ui.open', (_, e) => {
    if (isPlaced) panes.push({ id: e.id, title: e.id, isShown: true, isFocused: false, isPlaced: true })

    return { value: isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'narrow' } }
  })
  on('ui.panes', () => ({ value: panes }))
  on('ui.close', (_, e) => {
    const at = panes.findIndex(p => p.id === e.id)
    if (at >= 0) panes.splice(at, 1)

    return { value: undefined }
  })
  on('agent.list', () => ({ value: roster.list }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', () => ({ value: undefined }))
  on('env.set', () => ({ value: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('ui.log', () => ({ value: undefined }))
  on('tool.call', async (_, e) => {
    await during?.()

    return { result: e.tool === 'TaskCreate' ? { task: { id: e.subject, subject: e.subject } } : e.tool === 'TaskUpdate' ? { success: true } : {} }
  })

  return Object.assign(timers, { panes })
}

test('a running agent animates only while the village is placed, and still mode stops it', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [agent('running')] }
  const timers = engine(on, roster)
  await $.session.start(START)

  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /✻ / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /•/ })).toBeDefined()
  await clock.advance(300)
  expect(await ui.find({ type: 'Text', text: /\* / })).toBeDefined()
  expect(timers.started).toBeGreaterThan(0)

  expect((await $.command.run({ ...RUN, command: 'village', args: 'still' })).text).toBe('Static mode on.')
  const before = timers.started
  await clock.advance(5000)
  expect(timers.started).toBe(before)
  expect(await ui.find({ type: 'Text', text: /[✻*+·] / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^ *[••] *$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /thinking/ })).toBeDefined()
  await ui.unmount()
})

test('two running agents with different ids show different frames on the same tick', async ($, on) => {
  const clock = mock.clock(on)
  const second = { ...agent('running'), id: 'impl-2', teammateId: 'impl-2@team', name: 'impl-2', description: 'impl-2' }
  engine(on, { list: [agent('running'), second] })
  await $.session.start(START)
  await clock.advance(0)

  // impl-1 and impl-2 hash to different phases, so they draw different notes and spinner glyphs.
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /^•  $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ • $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^✻ / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\* / })).toBeDefined()
  await ui.unmount()
})

test('a lead asking the person reads you: in yellow under a yellow !, with text-colour pupils, and stops moving, with the lead rules off', async ($, on) => {
  const clock = mock.clock(on)
  const seen: { ticks?: number; mark?: unknown; line?: unknown; spinning?: unknown; eyes?: unknown } = {}
  const timers = engine(on, { list: [agent('idle')] }, true, async () => {
    const ui = await $.ui.mount(pane)
    const before = timers.started
    await clock.advance(900)
    seen.ticks = timers.started - before
    seen.mark = (await ui.find({ type: 'Text', text: /^!$/ }))?.props.color
    seen.line = (await ui.find({ type: 'Text', text: /^you: Pick$/ }))?.props.color
    seen.spinning = await ui.find({ type: 'Text', text: /^[✻*+·] you:/ })
    seen.eyes = (await ui.findAll({ type: 'Text', text: /^●$/ })).map(eye => eye.props.color)
    await ui.unmount()
  })
  await $.session.start(START)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await clock.advance(300)
  expect(timers.started).toBeGreaterThan(0)

  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which?', header: 'Pick', options: [], multiSelect: false }] })
  expect(seen).toEqual({ ticks: 0, mark: 'warning', line: 'warning', spinning: undefined, eyes: ['text', 'text'] })
})

test('no frame is drawn when nothing runs', async ($, on) => {
  const clock = mock.clock(on)
  const timers = engine(on, { list: [agent('idle')] })
  await $.session.start(START)
  await clock.advance(5000)
  expect(timers.started).toBe(0)
})

test('a teammate going from idle to running through the roster starts motion', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [agent('idle')] }
  const timers = engine(on, roster)
  await $.session.start(START)
  await clock.advance(2000)
  expect(timers.started).toBe(0)

  roster.list = [agent('running')]
  await clock.advance(2000)
  expect(timers.started).toBeGreaterThan(0)
})

test('hiding the village stops the timer', async ($, on) => {
  const clock = mock.clock(on)
  const timers = engine(on, { list: [agent('running')] })
  await $.session.start(START)
  await clock.advance(1000)
  expect(timers.started).toBeGreaterThan(0)

  await $.command.run({ ...RUN, command: 'village', args: '' })
  const before = timers.started
  await clock.advance(5000)
  expect(timers.started).toBe(before)
})

test('a pane placed after the terminal widens starts motion with the model unchanged', async ($, on) => {
  const clock = mock.clock(on)
  const timers = engine(on, { list: [agent('running')] }, false)
  await $.session.start(START)
  await clock.advance(2000)
  expect(timers.started).toBe(0)

  timers.panes.push({ id: 'village', title: 'Village', isShown: true, isFocused: false, isPlaced: true })
  await clock.advance(2000)
  expect(timers.started).toBeGreaterThan(0)
})

test('a bow at 2x drops the creature two rows', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [agent('running')] }
  engine(on, roster)
  await $.session.start(START)
  await $.tool.call({ tool: 'SendMessage', to: 'team-lead', message: { type: 'shutdown_response', request_id: 'r1', approve: true }, agentId: 'impl-1' })
  await clock.advance(250)

  const bowing = await $.ui.mount({ ...pane, props: { ...pane.props, scroll: { offset: 0, bodyRows: 45 } } })
  const rows = face(grow(ART[1]!), 1, 2, 'bow').slice(0, 4).map(row => row.map(seg => seg.text).join('')).join('\n')
  expect(await bowing.find({ type: 'Text', text: new RegExp(`^\n\n${rows}$`) })).toBeDefined()
  await bowing.unmount()
})

test('a teammate that approves its shutdown bows', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [agent('running')] }
  engine(on, roster)
  await $.session.start(START)
  await $.tool.call({ tool: 'SendMessage', to: 'team-lead', message: { type: 'shutdown_response', request_id: 'r1', approve: true }, agentId: 'impl-1' })
  await clock.advance(250)

  const bowing = await $.ui.mount(pane)
  expect(await bowing.find({ type: 'Text', text: /^\n ▄██████▄ \n ██\^██\^██ $/ })).toBeDefined()
  await bowing.unmount()
})

test('a finished agent bows for a few frames and then the timer stops', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [agent('running')] }
  const timers = engine(on, roster)
  await $.session.start(START)
  roster.list = [agent('completed')]
  await clock.advance(1250)

  // The bow drops the creature a line, so its feet are missing.
  const bowing = await $.ui.mount(pane)
  expect(await bowing.find({ type: 'Text', text: /^\n ▄██████▄ \n ██\^██\^██ $/ })).toBeDefined()
  await bowing.unmount()

  await clock.advance(4000)
  const bowed = timers.started
  expect(bowed).toBeGreaterThan(0)
  await clock.advance(10000)
  expect(timers.started).toBe(bowed)

  // A completed teammate leaves once its linger is over.
  const gone = await $.ui.mount(pane)
  expect(await gone.find({ type: 'Text', text: /impl-1/ })).toBeUndefined()
  await gone.unmount()
})

test('a finished batch bows all the villagers under sparkles, and static mode draws neither', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [agent('idle')] })
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed' })
  await clock.advance(300)

  const ui = await $.ui.mount(pane)
  expect(await ui.findAll({ type: 'Text', text: /⋆/ })).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^\n  ██████  \n  █\^██\^█  $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\n ▄██████▄ \n ██\^██\^██ $/ })).toBeDefined()
  await clock.advance(5000)
  expect(await ui.find({ type: 'Text', text: /⋆/ })).toBeUndefined()

  // A teammate approving its shutdown on the all-done board bows alone, without sparkles.
  await $.tool.call({ tool: 'SendMessage', to: 'team-lead', message: { type: 'shutdown_response', request_id: 'r1', approve: true }, agentId: 'impl-1' })
  await clock.advance(300)
  expect(await ui.find({ type: 'Text', text: /^\n ▄██████▄ \n ██\^██\^██ $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /⋆/ })).toBeUndefined()
  await clock.advance(5000)

  await $.command.run({ ...RUN, command: 'village', args: 'still' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'b', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'b', status: 'completed' })
  await clock.advance(300)
  expect(await ui.find({ type: 'Text', text: /⋆/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^  ██████  \n/ })).toBeDefined()
  await ui.unmount()
})

test('a finished batch bows the villagers as a wave from the left, sparkling over each seat that is down, and all rise together', async ($, on) => {
  const clock = mock.clock(on)
  const second = { ...agent('idle'), id: 'impl-2', teammateId: 'impl-2@team', name: 'impl-2', description: 'impl-2' }
  engine(on, { list: [agent('idle'), second] })
  await $.session.start(START)
  await clock.advance(1000)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed' })

  const ui = await $.ui.mount(pane)
  const bowed = async () => {
    // The wave goes left to right, so the first n art blocks, each starting with the bow's blank row, are the ones down.
    const down = (await ui.findAll({ type: 'Text', text: /^\n/ })).length

    return [0, 1, 2].map(i => i < down)
  }
  const sparkles = async () => (await ui.findAll({ type: 'Text', text: /⋆/ })).length
  expect([await bowed(), await sparkles()]).toEqual([[true, false, false], 1])
  await clock.advance(300)
  expect([await bowed(), await sparkles()]).toEqual([[true, true, false], 2])
  await clock.advance(1200)
  expect([await bowed(), await sparkles()]).toEqual([[true, true, true], 3])
  await clock.advance(300)
  expect([await bowed(), await sparkles()]).toEqual([[false, false, false], 0])
  await ui.unmount()
})

test('the harvest tree grows over the all-villagers bow, then stays whole, and static mode draws it whole', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [agent('idle')] })
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'lead', origin: { kind: 'composer' } })
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', metadata: { verified: 'ok' } })

  const ui = await $.ui.mount(tall)
  const leaves = async () => (await ui.findAll({ type: 'Text', text: /^&+$/ })).reduce((sum, t) => sum + t.children.join('').length, 0)
  const seen = [await leaves()]
  for (let i = 0; i < 6; i++) {
    await clock.advance(300)
    seen.push(await leaves())
  }
  expect(seen[0]).toBe(0)
  expect(seen).toEqual([...seen].sort((a, b) => a - b))
  expect(seen[3]).toBeLessThan(seen[6]!)
  expect(seen[6]).toBeGreaterThan(0)
  expect(seen[5]).toBe(seen[6])

  await $.command.run({ ...RUN, command: 'village', args: 'still' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'b', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'b', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'b', metadata: { verified: 'ok' } })
  expect(await leaves()).toBeGreaterThan(0)
  await ui.unmount()
})

// The seat's own box is the widest left padding on the village, so it moves with the slide.
const seatPad = async (ui: { findAll: (q: { type: 'Box' }) => Promise<{ props: Record<string, unknown> }[]> }) =>
  Math.max(0, ...(await ui.findAll({ type: 'Box' })).map(b => Number(b.props.paddingLeft ?? 0)))

test('a new teammate slides in from the right over three frames and settles in its seat', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [] as AgentInfo[] }
  engine(on, roster)
  await $.session.start(START)
  await clock.advance(1000)

  const ui = await $.ui.mount(pane)
  roster.list = [agent('idle')]
  await clock.advance(1000)
  const seen = [await seatPad(ui)]
  for (let i = 0; i < 4; i++) {
    await clock.advance(300)
    seen.push(await seatPad(ui))
  }
  const settled = seen[4]!
  expect(seen.map(n => n - settled)).toEqual([4, 2, 1, 0, 0])
  await ui.unmount()
})

test('nothing slides in under still mode', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [] as AgentInfo[] }
  engine(on, roster)
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'still' })
  await clock.advance(1000)
  const ui = await $.ui.mount(pane)
  roster.list = [agent('idle')]
  await clock.advance(1000)
  const first = await seatPad(ui)
  await clock.advance(2000)
  expect(await seatPad(ui)).toBe(first)
  await ui.unmount()
})

test('a subagent promoted to teammate slides in', async ($, on) => {
  const clock = mock.clock(on)
  const sub = { ...agent('running'), teammateId: undefined } as AgentInfo
  const roster = { list: [sub] }
  engine(on, roster)
  await $.session.start(START)
  await clock.advance(1000)
  const ui = await $.ui.mount(pane)
  roster.list = [agent('running')]
  await clock.advance(1100)
  const first = await seatPad(ui)
  await clock.advance(1500)
  expect(first - (await seatPad(ui))).toBeGreaterThan(0)
  await ui.unmount()
})

test('a teammate already on the roster at the first write does not slide', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [agent('running')] })
  await $.session.start(START)
  const ui = await $.ui.mount(pane)
  const first = await seatPad(ui)
  await clock.advance(1500)
  expect(await seatPad(ui)).toBe(first)
  await ui.unmount()
})

const SUMMARY: SessionMessage = { role: 'user', text: 'summary', toolUses: [] }

const handOver = async ($: Parameters<TestBody>[0], clock: ReturnType<typeof mock.clock>) => {
  await $.command.run({ ...RUN, command: 'village', args: 'handover', origin: { kind: 'composer' } })
  await clock.advance(0)
}

// What a hand-over needs from the engine: the briefing fork, a file to write it to and a compaction to land.
function handoverMocks(on: Parameters<TestBody>[1]) {
  on('model.fork', () => ({ value: { isAnswered: true as const, text: '## Open work\nnone', usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }))
  on('fs.write', () => ({ value: undefined }))
  on('session.compact', () => ({ messages: [SUMMARY] }))
  on('session.messages', () => ({ value: [] }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.complete', () => ({ text: '' }))
}

test('a fresh lead bows alone under sparkles when a hand-over compacts, and static mode draws nothing', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [agent('idle')] })
  handoverMocks(on)
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'lead', origin: { kind: 'composer' } })
  await clock.advance(1000)

  const ui = await $.ui.mount(pane)
  const down = async () => (await ui.findAll({ type: 'Text', text: /^\n/ })).length
  const sparkles = async () => (await ui.findAll({ type: 'Text', text: /⋆/ })).length

  // A plain compaction is no hand-over, so it brings no fresh lead.
  await $.session.compact({ trigger: 'manual', messages: [SUMMARY] })
  await clock.advance(300)
  expect([await down(), await sparkles()]).toEqual([0, 0])

  await handOver($, clock)
  await clock.advance(300)
  expect([await down(), await sparkles()]).toEqual([1, 1])
  // The bowing lead's eyes are lids, where a finished teammate's would be happy.
  const lead = await ui.find({ type: 'Text', text: /^\n/ })
  expect(lead?.text).toContain('█▀██▀█')
  expect(lead?.text).not.toContain('^')
  await clock.advance(5000)
  expect([await down(), await sparkles()]).toEqual([0, 0])

  await $.command.run({ ...RUN, command: 'village', args: 'still' })
  await handOver($, clock)
  await clock.advance(300)
  expect([await down(), await sparkles()]).toEqual([0, 0])
  await ui.unmount()
})

test('a lone lead with every task done bows in with lids, not as the harvest bow', async ($, on) => {
  const clock = mock.clock(on)
  const roster = { list: [agent('idle')] }
  engine(on, roster)
  handoverMocks(on)
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'lead', origin: { kind: 'composer' } })
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', metadata: { verified: 'ok' } })
  roster.list = []
  await clock.advance(30000)

  const ui = await $.ui.mount(tall)
  await handOver($, clock)
  await clock.advance(300)
  const sparks = await ui.findAll({ type: 'Text', text: /⋆/ })
  expect(sparks).toHaveLength(1)
  const bowed = await ui.findAll({ type: 'Text', text: /^\n/ })
  expect(bowed).toHaveLength(1)
  // The harvest bow's happy eyes are two-row `╱╲` sockets at this size.
  expect(bowed[0]?.text).not.toContain('╱╲')
  await ui.unmount()
})

test('a batch that finishes during the fresh bow still gets its harvest bow', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, { list: [agent('idle')] })
  handoverMocks(on)
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'lead', origin: { kind: 'composer' } })
  await clock.advance(1000)
  const ui = await $.ui.mount(pane)

  await handOver($, clock)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', metadata: { verified: 'ok' } })
  await clock.advance(300)
  expect(await ui.findAll({ type: 'Text', text: /⋆/ })).toHaveLength(2)
  await ui.unmount()
})

test('a lead asking the person does not drop into the fresh bow', async ($, on) => {
  const clock = mock.clock(on)
  const seen: { sparkles?: number; down?: number } = {}
  engine(on, { list: [agent('idle')] }, true, async () => {
    const ui = await $.ui.mount(pane)
    await handOver($, clock)
    await clock.advance(300)
    seen.sparkles = (await ui.findAll({ type: 'Text', text: /⋆/ })).length
    seen.down = (await ui.findAll({ type: 'Text', text: /^\n/ })).length
    await ui.unmount()
  })
  handoverMocks(on)
  await $.session.start(START)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which?', header: 'Pick', options: [], multiSelect: false }] })
  expect(seen).toEqual({ sparkles: 0, down: 0 })
})

test('the simple view stops motion like still, and the village animates again once it is left', async ($, on) => {
  const clock = mock.clock(on)
  const timers = engine(on, { list: [agent('running')] })
  await $.session.start(START)
  const ui = await $.ui.mount(pane)
  await clock.advance(300)
  expect(timers.started).toBeGreaterThan(0)

  expect((await $.command.run({ ...RUN, command: 'village', args: 'view simple' })).text).toBe('View: simple.')
  const before = timers.started
  await clock.advance(5000)
  expect(timers.started).toBe(before)

  await $.command.run({ ...RUN, command: 'village', args: 'view full' })
  await clock.advance(5000)
  expect(timers.started).toBeGreaterThan(before)
  await ui.unmount()
})
