import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Agent, Team } from '../types'
import { agentInfo } from './agentinfo'
import { ART, EYES, MOODS, grow, palette } from './creatures'
import { clock, emptyTeam, risen } from './model'
import { DECIDE, MEET, POST } from './channel'
import { columns, digest } from './village'

const RUN = { origin: { kind: 'plugin', name: 'village' }, presentation: { isFullscreen: false, columns: 80 } } as const
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

const teammate = (id: string): AgentInfo => agentInfo({
  id,
  teammateId: `${id}@team`,
  name: id,
  description: id,
  type: 'teammate',
  status: 'running',
})

type Node = { type?: string; children?: unknown[] } | undefined
const countButtons = (n: Node): number =>
  (n?.type === 'Button' ? 1 : 0) + (n?.children ?? []).reduce<number>((sum, c) => sum + (typeof c === 'string' ? 0 : countButtons(c as Node)), 0)

// 20 rows keeps a dock at 1x, since the villager row grows only when the pane has the rows for it.
const pane = (bodyColumns: number, bodyRows = 20, placement: 'dock' | 'inline' = 'dock') =>
  ({
    plugin: 'village',
    component: 'Pane',
    requestId: 'village',
    surface: 'terminal',
    props: { title: 'Village', isFocused: false, bodyColumns, placement, scroll: { offset: 0, bodyRows }, view: {} },
  }) as const

const MID = palette('mid').creatures

let listed = 0
let envSet: Record<string, string | undefined> = {}
let teamsFlag: string | undefined

function engine(on: Parameters<TestBody>[1], list: AgentInfo[], isPlaced = true, tools: string[] | undefined = ['TaskCreate']) {
  listed = 0
  envSet = {}
  teamsFlag = undefined
  on('tool.list', () => {
    listed++
    if (!tools) throw new Error('no list')

    return { value: tools.map(name => ({ name })) as never }
  })
  const opened: string[] = []
  const placed = new Set<string>()
  const calls: string[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  on('ui.open', (_, e) => {
    opened.push(e.id)
    calls.push(`open ${e.id}`)
    if (isPlaced) placed.add(e.id)

    return { value: isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'narrow' } }
  })
  on('ui.close', (_, e) => {
    calls.push(`close ${e.id}`)
    placed.delete(e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...placed].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })),
  }))
  on('agent.list', () => ({ value: list }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', () => ({ value: teamsFlag }))
  on('env.set', (_, e) => {
    envSet[e.name] = e.value

    return { value: {} }
  })
  on('tool.call', (_, e) => ({
    result:
      e.tool === 'TaskCreate' ? { task: { id: e.subject, subject: e.subject } } : e.tool === 'TaskUpdate' ? { success: true } : {},
  }))

  return Object.assign(opened, { placed, calls })
}

test('the village opens by itself on the first teammate and toggles with /village', async ($, on) => {
  mock.clock(on)
  const opened = engine(on, [teammate('impl-1')])
  await $.session.start(START)
  expect(opened).toEqual(['village'])

  const hide = await $.command.run({ ...RUN, command: 'village', args: '' })
  expect(hide.text).toBe('Village hidden.')
  const show = await $.command.run({ ...RUN, command: 'village', args: '' })
  expect(show.text).toBe('Village shown.')

  const watch = await $.command.run({ ...RUN, command: 'village', args: 'watch impl-1' })
  expect(watch.text).toBe('Watching impl-1.')
  expect(opened.at(-1)).toBe('agent-view')
})

test('the village opens when the first teammate appears through the roster after the start', async ($, on) => {
  const clock = mock.clock(on)
  const list: AgentInfo[] = []
  const opened = engine(on, list)
  await $.session.start(START)
  expect(opened).toEqual([])

  list.push(teammate('impl-1'))
  await clock.advance(1000)
  expect(opened).toEqual(['village'])
})

test('ten teammates wrap in 80 columns, and long names and subjects are cut', async ($, on) => {
  mock.clock(on)
  const list = Array.from({ length: 10 }, (_, i) => teammate(`teammate-with-a-long-name-${i}`))
  engine(on, list)
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a very long task subject that cannot fit in a column', description: '' })

  const ui = await $.ui.mount(pane(80))
  for (const a of list) expect(await ui.find({ key: a.id })).toBeDefined()
  const perRow: number[] = []
  for (let i = 0; i < 3; i++) perRow.push(countButtons(await ui.find({ key: `row-${i}` })))
  expect(perRow).toEqual([5, 5, 1])
  expect(await ui.find({ key: 'row-3' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^teammate-wit…$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /a very long task subject that cannot fit in a column/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /· a very.*…/ })).toBeDefined()
  await ui.unmount()
})

test("a card leaves room for a wide owner name by its columns", async ($, on) => {
  mock.clock(on)
  engine(on, [{ ...teammate('t1'), name: '日本語' }])
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'abcdefghijkl', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'abcdefghijkl', owner: '日本語' })

  // At 46 columns the empty columns take 26, so the 20-column card holds "· ", the subject, a space and the 6-column owner.
  const ui = await $.ui.mount(pane(46))
  expect(await ui.find({ type: 'Text', text: /^· abcdefghi… / })).toBeDefined()
  await ui.unmount()
})

test('the empty board lists what is set up, each with a mark and a word', async ($, on) => {
  mock.clock(on)
  engine(on, [])
  teamsFlag = '1'
  await $.session.start(START)

  const ui = await $.ui.mount(pane(60))
  expect(await ui.find({ type: 'Text', text: 'No tasks yet. They appear when the lead creates them.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓ agent teams on' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✓ task tools on' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✗ lead rules off. /village lead adds a CHECKING step.' })).toBeDefined()
  await ui.unmount()
  await (await $.ui.mount(pane(60))).unmount()
  expect(listed).toBe(1)
})

test('the empty board marks agent teams and task tools off, each with its fix', async ($, on) => {
  mock.clock(on)
  engine(on, [], true, ['Bash'])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(60))
  expect(await ui.find({ type: 'Text', text: '✗ agent teams off. /village setup turns them on.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✗ task tools off, so no tasks can appear.' })).toBeDefined()
  await ui.unmount()
})

test('the empty board marks lead rules on once it is switched on', async ($, on) => {
  mock.clock(on)
  engine(on, [])
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  await $.session.start(START)
  await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })

  const ui = await $.ui.mount(pane(60))
  expect(await ui.find({ type: 'Text', text: '✓ lead rules on' })).toBeDefined()
  await ui.unmount()
})

test('session start turns the task tools on through the environment', async ($, on) => {
  mock.clock(on)
  engine(on, [], true, [])
  await $.session.start(START)

  expect(envSet.CLAUDE_CODE_ENABLE_TODO_TOOLS).toBe('1')
})

test('the empty board assumes the task tools are on when listing tools fails', async ($, on) => {
  mock.clock(on)
  engine(on, [], true, undefined)
  await $.session.start(START)

  const ui = await $.ui.mount(pane(100))
  expect(await ui.find({ type: 'Text', text: '✓ task tools on' })).toBeDefined()
  await ui.unmount()
})

test('a column shows four cards then "+n more"', async ($, on) => {
  mock.clock(on)
  engine(on, [])
  await $.session.start(START)
  for (const subject of ['a', 'b', 'c', 'd', 'e', 'f']) await $.tool.call({ tool: 'TaskCreate', subject, description: '' })

  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /\+2 more/ })).toBeDefined()
  await ui.unmount()
})

test("a card keeps its owner's name, in grey, after the owner leaves", async ($, on) => {
  const clock = mock.clock(on)
  const list = [teammate('impl-1')]
  engine(on, list)
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'in_progress' })
  list[0] = { ...list[0]!, status: 'killed' }
  await clock.advance(1000)
  await clock.advance(11_000)

  const ui = await $.ui.mount(pane(80))
  expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe('inactive')
  expect((await ui.find({ type: 'Text', text: /^ gone$/ }))?.props.color).toBe('error')
  await ui.unmount()
})

test("a card shows its owner's name in the owner's colour while the owner is here", async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'in_progress' })

  const ui = await $.ui.mount(pane(80))
  expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe(MID[1])
  await ui.unmount()
})

const artOf = (design: number, scale: 1 | 2) => (scale === 2 ? grow(ART[design]!) : [...ART[design]!]).join('\n')

test('a dock with the rows draws the villagers at 2x, spread over the pane', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1'), teammate('impl-2')])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(100, 45))
  for (const design of [1, 2]) expect(await ui.find({ type: 'Text', text: new RegExp(`^${artOf(design, 2)}$`) })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: new RegExp(`^${artOf(1, 1)}$`) })).toBeUndefined()
  await ui.unmount()
})

test('an inline pane, or a dock without the rows, keeps the villagers at 1x', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1'), teammate('impl-2')])
  await $.session.start(START)

  for (const props of [pane(100, 45, 'inline'), pane(100, 22)]) {
    const ui = await $.ui.mount(props)
    expect(await ui.find({ type: 'Text', text: new RegExp(`^${artOf(1, 1)}$`) })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: new RegExp(`^${artOf(1, 2)}$`) })).toBeUndefined()
    await ui.unmount()
  }
})

test('a column shows four cards inline and up to eight in a tall dock', async ($, on) => {
  mock.clock(on)
  engine(on, [])
  await $.session.start(START)
  for (let i = 0; i < 10; i++) await $.tool.call({ tool: 'TaskCreate', subject: `t${i}`, description: '' })

  const inline = await $.ui.mount(pane(100, 45, 'inline'))
  expect(await inline.find({ type: 'Text', text: /\+6 more/ })).toBeDefined()
  await inline.unmount()
  const dock = await $.ui.mount(pane(100, 45))
  expect(await dock.find({ type: 'Text', text: /\+2 more/ })).toBeDefined()
  expect(await dock.find({ type: 'Text', text: /^· t7 ?$/ })).toBeDefined()
  await dock.unmount()
})

test('an auto-open that is not placed leaves villagePlaced false, and the command reports why', async ($, on) => {
  mock.clock(on)
  const opened = engine(on, [teammate('impl-1')], false)
  await $.session.start(START)
  expect(opened).toEqual(['village'])

  // A hide would answer "Village hidden." if villagePlaced had been set.
  expect((await $.command.run({ ...RUN, command: 'village', args: '' })).text).toBe("The village can't be placed: narrow")
})

test('unknown subcommands are named instead of toggling, and watch asks for a name', async ($, on) => {
  mock.clock(on)
  engine(on, [])
  await $.session.start(START)

  expect((await $.command.run({ ...RUN, command: 'village', args: 'wacth x' })).text).toMatch(/Unknown subcommand "wacth"/)
  expect((await $.command.run({ ...RUN, command: 'village', args: 'Watch x' })).text).toMatch(/Unknown subcommand "Watch"/)
  const help = (await $.command.run({ ...RUN, command: 'village', args: 'x' })).text
  for (const sub of ['watch <name>', 'sound', 'mute', 'still', 'lead', 'handover']) expect(help).toContain(`/village ${sub}`)
  expect((await $.command.run({ ...RUN, command: 'village', args: 'watch' })).text).toBe('Usage: /village watch <name>')
})

test('the roster tick sets villagePlaced from the engine panes and clears it when the pane closes', async ($, on) => {
  const clock = mock.clock(on)
  const opened = engine(on, [], false)
  await $.session.start(START)

  // The pane is placed later, as when the terminal widens. A hide would answer "Village hidden." once the flag is set.
  opened.placed.add('village')
  await clock.advance(1000)
  expect((await $.command.run({ ...RUN, command: 'village', args: '' })).text).toBe('Village hidden.')

  opened.placed.delete('village')
  await clock.advance(1000)
  expect((await $.command.run({ ...RUN, command: 'village', args: '' })).text).toBe("The village can't be placed: narrow")
})

test('only the name is a plain Button, so the art keeps its colour under the pointer', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(80))
  const button = await ui.find({ type: 'Button', key: 'impl-1' })
  expect(button?.props.plain).toBe(true)
  expect(button?.children).toHaveLength(1)
  expect(await ui.find({ type: 'Button', text: /▄|█|▀/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', text: /impl-1/ })).toBeDefined()
  await ui.unmount()
})

test('each creature click reopens the agent view pane, so it comes back to the front', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [teammate('impl-1'), teammate('impl-2')])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(80))
  await ui.press({ key: 'impl-1' })
  await ui.press({ key: 'impl-2' })
  await ui.unmount()
  expect(seen.calls.slice(-4)).toEqual(['close agent-view', 'open agent-view', 'close agent-view', 'open agent-view'])
})

test('a status word is drawn in the default foreground, not dim', async ($, on) => {
  mock.clock(on)
  engine(on, [{ ...teammate('impl-1'), status: 'idle' }])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(80))
  const word = await ui.find({ type: 'Text', text: /resting/ })
  expect(word?.props.color).toBeUndefined()
  expect(word?.props.dimColor).toBeFalsy()
  await ui.unmount()
})

test('a failed teammate shows its ✗ word in red and not dim', async ($, on) => {
  mock.clock(on)
  engine(on, [{ ...teammate('impl-1'), status: 'failed' }])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(80))
  const word = await ui.find({ type: 'Text', text: /✗ failed/ })
  expect(word?.props).toMatchObject({ color: 'error' })
  expect(word?.props.dimColor).toBeFalsy()
  await ui.unmount()
})

test('a failed teammate is drawn in grey with red x eyes, and a resting lead has lids', async ($, on) => {
  mock.clock(on)
  engine(on, [{ ...teammate('impl-1'), status: 'failed' }])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(80))
  const body = await ui.find({ type: 'Text', text: /^ ▄██████▄ \n ██x██x██ \n▀▀█▀▀▀▀█▀▀$/ })
  expect(body?.props).toMatchObject({ color: 'inactive' })
  const eyes = await ui.findAll({ type: 'Text', text: /^x$/ })
  expect(eyes.map(eye => eye.props.color)).toEqual(['error', 'error'])
  expect(await ui.find({ type: 'Text', text: /^  ██████  \n  █▀██▀█  \n/ })).toBeDefined()
  await ui.unmount()
})

test('a resting teammate whose task waits in CHECKING looks toward the lead and reads handed in', async ($, on) => {
  const clock = mock.clock(on)
  const list = [teammate('impl-1')]
  engine(on, list)
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  await $.session.start(START)
  await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'in_progress', agentId: 'impl-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed', agentId: 'impl-1' })
  list[0] = { ...list[0]!, status: 'idle' }
  await clock.advance(1000)

  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /^ ▄██████▄ \n ██▐██▐██ \n▀▀█▀▀▀▀█▀▀$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^handed in$/ })).toBeDefined()
  await ui.unmount()
})

// Opens a meeting of the given teammates on the village's engine. The mod answers the meeting tools itself.
async function meet(on: Parameters<TestBody>[1], $: Parameters<TestBody>[0], ids: string[]) {
  const clock = mock.clock(on)
  engine(on, ids.map(teammate))
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  mock.session(on)
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('session.send', () => ({ isDelivered: true }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  await $.session.start(START)
  await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  await clock.advance(1000)
  await $.tool.call({ tool: MEET, topic: 't', question: 'q', attendees: ids })
}

test('in a meeting the speaker draws solid squares, an attendee that posted draws dim ones, and eyes turn toward the speaker', async ($, on) => {
  await meet(on, $, ['a', 'b', 'c'])
  const ui = await $.ui.mount(pane(80))
  expect(await ui.findAll({ type: 'Text', text: /^ +[▀▄]+$/ })).toHaveLength(0)

  await $.tool.call({ tool: POST, topic: 't', text: 'one', agentId: 'a' })
  await $.tool.call({ tool: POST, topic: 't', text: 'two', agentId: 'b' })
  const speaker = await ui.find({ type: 'Text', text: /^ {6}▀▀$/ })
  expect(speaker?.props).toMatchObject({ color: 'text' })
  expect((await ui.find({ type: 'Text', text: /^ {6}▄$/ }))?.props).toMatchObject({ dimColor: true })
  // A creature's body is one Text, so each look counts once. a looks right at b, b looks left at its nearest attendee a, and c, which has not posted and so has no squares, looks left at b.
  expect(await ui.findAll({ type: 'Text', text: /▌/ })).toHaveLength(1)
  expect(await ui.findAll({ type: 'Text', text: /▐/ })).toHaveLength(2)
  await ui.unmount()
})

test('an open meeting takes its rows from the board in a tall dock, so its question stays in view', async ($, on) => {
  await meet(on, $, ['a', 'b'])
  for (let i = 0; i < 10; i++) await $.tool.call({ tool: 'TaskCreate', subject: `t${i}`, description: '' })

  const ui = await $.ui.mount(pane(80, 40))
  expect(await ui.find({ type: 'Text', text: /^· t7 ?$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Q  q$/ })).toBeDefined()
  await ui.unmount()
})

test('when the meeting is decided the squares and the look go', async ($, on) => {
  await meet(on, $, ['a', 'b'])
  await $.tool.call({ tool: POST, topic: 't', text: 'one', agentId: 'a' })
  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /^ {6}▀▀$/ })).toBeDefined()

  await $.tool.call({ tool: DECIDE, topic: 't', decision: 'go' })
  expect(await ui.findAll({ type: 'Text', text: /^ {6}[▀▄]+$/ })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Text', text: /[▌▐]/ })).toHaveLength(0)
  await ui.unmount()
})

test('a decided meeting with long posts keeps its decision on screen, trimming the oldest posts first', async ($, on) => {
  await meet(on, $, ['a', 'b', 'c'])
  const long = (w: string) => Array.from({ length: 12 }, (_, i) => `${w}${i}`).join('\n')
  await $.tool.call({ tool: POST, topic: 't', text: long('x'), agentId: 'a' })
  await $.tool.call({ tool: POST, topic: 't', text: long('y'), agentId: 'b' })
  await $.tool.call({ tool: POST, topic: 't', text: long('z'), agentId: 'c' })
  await $.tool.call({ tool: DECIDE, topic: 't', decision: 'go' })

  const ui = await $.ui.mount(pane(80, 40))
  expect(await ui.find({ type: 'Text', text: /^go$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Q  q$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^x0\n/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /earlier posts? hidden/ })).toBeDefined()
  await ui.unmount()
})

test('a single post too long for the meeting rows is cut short, and the decision stays', async ($, on) => {
  await meet(on, $, ['a'])
  await $.tool.call({ tool: POST, topic: 't', text: 'w '.repeat(300), agentId: 'a' })
  await $.tool.call({ tool: DECIDE, topic: 't', decision: 'go' })

  const ui = await $.ui.mount(pane(80, 40))
  expect(await ui.find({ type: 'Text', text: /^go$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^(w )+.{0,3}$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^(w ){250}/ })).toBeUndefined()
  await ui.unmount()
})

test('a decision taller than the meeting rows is cut short and still shows', async ($, on) => {
  await meet(on, $, ['a', 'b'])
  await $.tool.call({ tool: POST, topic: 't', text: 'one', agentId: 'a' })
  await $.tool.call({ tool: POST, topic: 't', text: 'two', agentId: 'b' })
  await $.tool.call({ tool: DECIDE, topic: 't', decision: Array.from({ length: 12 }, (_, i) => `d${i} ${'x'.repeat(70)}`).join('\n') })

  const ui = await $.ui.mount(pane(80, 40))
  expect(await ui.find({ type: 'Text', text: /^d0 x+\n/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /d11/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /\n…$/ })).toBeDefined()
  await ui.unmount()
})

test('a six-line decision fits whole and no hidden-posts line draws when no row is left for posts', async ($, on) => {
  await meet(on, $, ['a', 'b'])
  await $.tool.call({ tool: POST, topic: 't', text: 'one', agentId: 'a' })
  await $.tool.call({ tool: POST, topic: 't', text: 'two', agentId: 'b' })
  await $.tool.call({ tool: DECIDE, topic: 't', decision: 'd1\nd2\nd3\nd4\nd5\nd6' })

  const ui = await $.ui.mount(pane(80, 40))
  expect(await ui.find({ type: 'Text', text: /^d1\nd2\nd3\nd4\nd5\nd6$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /earlier posts? hidden/ })).toBeUndefined()
  await ui.unmount()
})

async function ownerGone(on: Parameters<TestBody>[1], $: Parameters<TestBody>[0], status: AgentInfo['status'], taskStatus: 'in_progress' | 'completed') {
  const clock = mock.clock(on)
  const list = [teammate('impl-1')]
  engine(on, list)
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'in_progress' })
  if (taskStatus !== 'in_progress') await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: taskStatus })
  list[0] = { ...list[0]!, status }
  await clock.advance(1000)

  return { clock, list }
}

const marked = async (ui: { find: (q: { type: string; text: RegExp }) => Promise<unknown> }) =>
  (await ui.find({ type: 'Text', text: /gone/ })) !== undefined

for (const status of ['killed', 'failed'] as const) {
  test(`an in-progress card whose owner is ${status} is marked owner gone`, async ($, on) => {
    await ownerGone(on, $, status, 'in_progress')
    const ui = await $.ui.mount(pane(80))
    expect(await marked(ui)).toBe(true)
    expect((await ui.find({ type: 'Text', text: /^ gone/ }))?.props.color).toBe('error')
    await ui.unmount()
  })
}

test('an in-progress card whose owner has left is marked, a completed one is not', async ($, on) => {
  const { clock } = await ownerGone(on, $, 'killed', 'in_progress')
  await clock.advance(11_000)
  let ui = await $.ui.mount(pane(80))
  expect(await marked(ui)).toBe(true)
  await ui.unmount()
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', status: 'completed' })
  ui = await $.ui.mount(pane(80))
  expect(await marked(ui)).toBe(false)
  await ui.unmount()
})

test('a respawn under the same name clears the mark', async ($, on) => {
  const { clock, list } = await ownerGone(on, $, 'killed', 'in_progress')
  list.push({ ...teammate('impl-2'), name: 'impl-1' })
  await clock.advance(1000)
  const ui = await $.ui.mount(pane(80))
  expect(await marked(ui)).toBe(false)
  await ui.unmount()
})

test('a card follows the newest teammate of its owner name, whether or not it is gone', () => {
  const agent = (id: string, status: Agent['status'], left?: true): Agent => ({ id, kind: 'teammate', name: 'impl-1', status, activity: '', ...(left && { left }) })
  const team: Team = {
    ...emptyTeam(),
    agents: { ...emptyTeam().agents, old: agent('old', 'killed', true), next: agent('next', 'failed') },
    tasks: { a: { id: 'a', subject: 'a', owner: 'impl-1', state: 'doing' } },
  }

  expect(columns(team).doing[0]).toMatchObject({ owner: { id: 'next' }, gone: true })
})

test('a narrow pane cuts the subject and keeps the gone mark', async ($, on) => {
  await ownerGone(on, $, 'killed', 'in_progress')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', subject: 'a very long task subject that cannot fit' })
  const ui = await $.ui.mount(pane(60))
  expect(await marked(ui)).toBe(true)
  await ui.unmount()
})

test('a reopened card shows its count and keeps the owner name', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a very long subject here', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a very long subject here', status: 'in_progress', owner: 'impl-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a very long subject here', status: 'completed' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a very long subject here', status: 'in_progress' })

  const ui = await $.ui.mount(pane(40))
  expect(await ui.find({ type: 'Text', text: /↺1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /impl-1/ })).toBeDefined()
  await ui.unmount()
})

test('the last-moved card leads with ▸ in place of ·, and the others keep ·', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'first', description: '' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'second', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'second', status: 'in_progress' })

  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /▸ second/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /· first/ })).toBeDefined()
  await ui.unmount()
})

test('empty columns shrink to their title and the others share the rest, at 80 and at 40 columns', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Propose and build visual flair', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'Propose and build visual flair', owner: 'impl-1', status: 'in_progress' })

  const widths = async (cols: number) => {
    const ui = await $.ui.mount(pane(cols))
    const found = []
    for (const key of ['todo', 'needs', 'doing', 'done']) found.push((await ui.find({ key: `col-${key}` }))?.props.width)
    const card = (await ui.find({ type: 'Text', text: /^▸ Prop/ }))?.text
    const title = (await ui.find({ type: 'Text', text: /^NEEDS YO/ }))?.text
    await ui.unmount()

    return { found, card, title }
  }
  expect(await widths(80)).toEqual({ found: [8, 12, 53, 7], card: '▸ Propose and build visual flair impl-1', title: 'NEEDS YOU 0' })
  expect(await widths(40)).toEqual({ found: [8, 10, 15, 7], card: '▸ Prop… impl-1', title: 'NEEDS YO…' })
})

test('names are bold in their colour, the lead reads • lead, the spinner takes the colour, and a dim rule splits board from villagers', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'a', description: '' })

  const ui = await $.ui.mount(pane(60))
  expect((await ui.find({ type: 'Text', text: /^impl-1$/ }))?.props).toMatchObject({ bold: true })
  expect((await ui.find({ type: 'Text', text: /^• lead$/ }))?.props).toMatchObject({ bold: true })
  expect((await ui.find({ type: 'Text', text: /^[✻*+·]$/ }))?.props.color).toBe(MID[1])
  expect((await ui.find({ type: 'Text', text: /^─ \d+ of \d+ done ─+ ?$/ }))?.props).toMatchObject({ dimColor: true })
  await ui.unmount()
})

// `ui.render` returns the tree as the hook drew it, with each Box's `hover` beside its props, which a mounted drawing hides.
type El = { type?: string; props: Record<string, unknown>; hover?: unknown; children?: (El | string)[] }
const kids = (n: El | undefined) => (n?.children ?? []).filter((c): c is El => typeof c !== 'string')
const walk = (n: El): El[] => [n, ...kids(n).flatMap(walk)]
const cellsOf = async ($: Parameters<TestBody>[0], props: ReturnType<typeof pane>) =>
  walk((await $.ui.render(props as never)) as El).filter(n => String(n.props.key).startsWith('cell-'))
const hidden = (cell: El | undefined) => kids(cell).filter(c => c.type === 'Box' && c.props.display === 'none')

// Five teammates and the lead give all six designs, and 200 columns seat them in one row.
const sixVillagers = ['a', 'b', 'c', 'd', 'e'].map(teammate)

for (const [scale, rows] of [[1, 20], [2, 45]] as const) {
  test(`every creature has a sparkle and two happy eyes that reveal on hover at ${scale}x`, async ($, on) => {
    mock.clock(on)
    engine(on, sixVillagers)
    await $.session.start(START)

    const cells = await cellsOf($, pane(200, rows))
    expect(cells).toHaveLength(6)
    for (const cell of cells) {
      const [sparkle, left, right] = hidden(cell)
      const pad = kids(cell).find(c => c.props.paddingLeft !== undefined)!.props.paddingLeft as number
      expect(hidden(cell)).toHaveLength(3)
      for (const box of [sparkle, left, right]) {
        expect(box!.props).toMatchObject({ position: 'absolute', display: 'none' })
        expect(box!.hover).toEqual({ display: 'flex' })
      }
      expect(sparkle!.props).toMatchObject({ top: 0, left: pad + (scale === 2 ? 8 : 3) })
      expect([left!.props.top, right!.props.top]).toEqual(scale === 2 ? [3, 3] : [2, 2])
      expect(EYES.map(([a, b]) => [a * scale, b * scale])).toContainEqual([(left!.props.left as number) - pad, (right!.props.left as number) - pad])
      expect(kids(left)[0]!.children).toEqual([scale === 2 ? MOODS.bow.two.join('\n') : MOODS.bow.one])
    }
  })
}

test('the hover reveal stays in still mode, and a creature click still opens the agent view', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'still' })

  expect(hidden((await cellsOf($, pane(80))).find(c => c.props.key === 'cell-impl-1'))).toHaveLength(3)
  const ui = await $.ui.mount(pane(80))
  await ui.press({ key: 'impl-1' })
  await ui.unmount()
  expect(seen.calls.slice(-2)).toEqual(['close agent-view', 'open agent-view'])
})

test('a failed creature has no happy face to reveal', async ($, on) => {
  mock.clock(on)
  engine(on, [{ ...teammate('impl-1'), status: 'failed' }])
  await $.session.start(START)

  const cells = await cellsOf($, pane(80))
  expect(hidden(cells.find(c => c.props.key === 'cell-impl-1'))).toHaveLength(0)
  expect(hidden(cells.find(c => c.props.key === 'cell-lead'))).toHaveLength(3)
})

const subagent = (id: string, description: string, parentId?: string, status: AgentInfo['status'] = 'running'): AgentInfo => agentInfo({ id, description, type: 'Explore', status, parentId })
const keysOf = async ($: Parameters<TestBody>[0], props: ReturnType<typeof pane>, prefix: string) =>
  walk((await $.ui.render(props as never)) as El).map(n => String(n.props.key)).filter(k => k.startsWith(prefix))

test("a docked pane draws a subagent under the villagers as a figure in its parent's colour, with its purpose and parent", async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1'), subagent('s1', 'find callers', 'impl-1')])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /^─ apprentices ─{86}$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^▄█▄$/ }))?.props.color).toBe(MID[1])
  expect((await ui.find({ type: 'Text', text: /^find callers$/ }))?.props).toMatchObject({ bold: true, color: MID[1] })
  expect(await ui.find({ type: 'Text', text: /^▀ ▀$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /impl-1 · thinking/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /∙ 1 sub/ })).toBeUndefined()
  await ui.unmount()
})

test('a quiet subagent reads the quiet word and its last move in warning, and a finished one reads done', async ($, on) => {
  mock.clock(on)
  const list = [teammate('impl-1'), subagent('s1', 'find callers', 'impl-1')]
  engine(on, list)
  const at = new Date(2026, 10, 24, 2, 14).getTime()
  let quiet: number | undefined = at
  on('state.set', { plugin: 'village', key: 'model' }, (_, e, next) => {
    const team = e.value as import('../types').Team
    const sub = team.agents.s1

    return next(sub ? { ...e, value: { ...team, agents: { ...team.agents, s1: { ...sub, quiet } } } } : e)
  })
  await $.session.start(START)

  let ui = await $.ui.mount(pane(100, 45))
  expect((await ui.find({ type: 'Text', text: /^quiet 02:14$/ }))?.props).toMatchObject({ color: 'warning' })
  expect(await ui.find({ type: 'Text', text: /impl-1 · thinking/ })).toBeUndefined()
  await ui.unmount()

  list[1] = { ...list[1]!, status: 'completed' }
  await $.session.start(START)
  ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /^quiet/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /✓ done/ })).toBeDefined()
  await ui.unmount()
})

test('apprentices figures run in parent seat order, then spawn order', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('a'), teammate('b'), subagent('s1', 'one', 'b'), subagent('s2', 'two'), subagent('s3', 'three', 'a'), subagent('s4', 'four')])
  await $.session.start(START)

  expect(await keysOf($, pane(100, 45), 'apprentice-')).toEqual(['apprentice-s2', 'apprentice-s4', 'apprentice-s3', 'apprentice-s1'])
})

test('the apprentice row holds two lines, and the last cell counts the figures left out', async ($, on) => {
  mock.clock(on)
  engine(on, Array.from({ length: 10 }, (_, i) => subagent(`s${i}`, `scout ${i}`)))
  await $.session.start(START)

  // 100 columns hold 4 cells a line, so 8 cells give 7 figures and the count.
  const props = pane(100, 45)
  expect(await keysOf($, props, 'apprentice-')).toHaveLength(7)
  expect(await keysOf($, props, 'apprenticerow-')).toHaveLength(2)
  const ui = await $.ui.mount(props)
  expect((await ui.find({ type: 'Text', text: /^\+3 more$/ }))?.props).toMatchObject({ dimColor: true })
  await ui.unmount()
})

test('an inline pane keeps the sub count under the parent and has no apprentices', async ($, on) => {
  mock.clock(on)
  engine(on, [subagent('s1', 'one'), subagent('s2', 'two')])
  await $.session.start(START)

  for (const props of [pane(100, 45, 'inline')]) {
    const ui = await $.ui.mount(props)
    expect(await ui.find({ type: 'Text', text: /∙∙ 2 sub/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^─ apprentices/ })).toBeUndefined()
    await ui.unmount()
  }
  const dock = await $.ui.mount(pane(100, 45))
  expect(await dock.find({ type: 'Text', text: /∙∙ 2 sub/ })).toBeUndefined()
  await dock.unmount()
})

test('a finished subagent bows, reads done through the linger, and then leaves the apprentice row', async ($, on) => {
  const clock = mock.clock(on)
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  // The village opens, and so the bow runs, only once a teammate exists.
  const list = [teammate('impl-1'), subagent('s1', 'find callers', 'impl-1')]
  engine(on, list)
  await $.session.start(START)
  list[1] = { ...list[1]!, status: 'completed' }
  await clock.advance(1250)

  // The bow drops the figure a row, so the top row is blank and the feet are gone.
  let ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /^▄█▄$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▀ ▀$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /✓ done/ })).toBeDefined()
  await ui.unmount()

  await clock.advance(5000)
  ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /^▀ ▀$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✓ done/ })).toBeDefined()
  await ui.unmount()

  await clock.advance(6000)
  ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /find callers/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^─ apprentices/ })).toBeUndefined()
  await ui.unmount()
})

test('a subagent spawning leaves the villagers at 2x, and the apprentice row costs no rows until then', async ($, on) => {
  const clock = mock.clock(on)
  const list = [teammate('impl-1'), teammate('impl-2')]
  engine(on, list)
  await $.session.start(START)

  const big = new RegExp(`^${artOf(1, 2)}$`)
  let ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: big })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^─ apprentices/ })).toBeUndefined()
  await ui.unmount()

  list.push(subagent('s1', 'find callers', 'impl-1'))
  await clock.advance(1000)
  ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: big })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^─ apprentices/ })).toBeDefined()
  await ui.unmount()
})

test('an apprentice figure is a button that opens its agent view', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [subagent('s1', 'find callers')])
  await $.session.start(START)

  const ui = await $.ui.mount(pane(100, 45))
  await ui.press({ key: 's1' })
  await ui.unmount()
  expect(seen.calls.slice(-2)).toEqual(['close agent-view', 'open agent-view'])
})

// Guests share the apprentice row's cells and overflow budget with ordinary subagents.
test('a Codex guest draws its hat beside unchanged subagent art and shares the overflow count', async ($, on) => {
  mock.clock(on)
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('session.cwd', () => ({ value: '/' }))
  let guestId = ''
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'codexGuests') guestId = (e.value as { id: string }[])[0]?.id ?? ''
    return next(e)
  })
  engine(on, [teammate('a'), ...Array.from({ length: 8 }, (_, i) => subagent(`s${i}`, `scout ${i}`, 'a'))])
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'bin/codex review', tool_use_id: 'guest' } as never)

  // Lead seat comes first, putting the guest before a's eight subagents.
  expect(await keysOf($, pane(100, 45), 'apprentice-')).toEqual([`apprentice-${guestId}`, ...Array.from({ length: 6 }, (_, i) => `apprentice-s${i}`)])
  const ui = await $.ui.mount(pane(100, 45))
  expect((await ui.find({ type: 'Text', text: /^▐█▌$/ }))?.props.color).toBe('#968E77')
  expect(await ui.find({ type: 'Text', text: /^▀▀▀$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▄█▄$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^▀ ▀$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\+2 more$/ })).toBeDefined()
  expect(await keysOf($, pane(100, 45), 'apprenticerow-')).toHaveLength(2)
  await ui.unmount()
  for (const props of [pane(100, 45, 'inline'), pane(27, 45)]) {
    const small = await $.ui.mount(props)
    expect(await small.find({ type: 'Text', text: /^▐█▌$/ })).toBeUndefined()
    await small.unmount()
  }
})

test('the guest uses deeper ivory on a light theme and reserves room for its usage', async ($, on) => {
  mock.clock(on)
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('session.cwd', () => ({ value: '/' }))
  on('config.list', () => ({ value: [{ key: 'theme', value: 'light' }] as never }))
  engine(on, [])
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'bin/codex review' })
  const ui = await $.ui.mount(pane(28, 45))
  expect((await ui.find({ type: 'Text', text: /^▐█▌$/ }))?.props.color).toBe('#A89F86')
  expect(await ui.find({ type: 'Text', text: /lead · done/ })).toBeDefined()
  await ui.unmount()
})

for (const theme of ['auto', 'dark-ansi', 'light-ansi']) {
  test(`the guest holds 3:1 contrast on white with theme ${theme}`, async ($, on) => {
    mock.clock(on)
    on('session.root', () => ({ value: '/' }))
    on('session.repo', () => ({ value: null }))
    on('fs.exists', () => ({ value: true }))
    on('session.cwd', () => ({ value: '/' }))
    on('config.list', () => ({ value: [{ key: 'theme', value: theme }] as never }))
    engine(on, [])
    await $.session.start(START)
    await $.tool.call({ tool: 'Bash', command: 'bin/codex review' })
    const ui = await $.ui.mount(pane(28, 45))
    const colour = (await ui.find({ type: 'Text', text: /^▐█▌$/ }))?.props.color as string
    const channels = [1, 3, 5].map(i => {
      const value = parseInt(colour.slice(i, i + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    const luminance = 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
    expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(3)
    await ui.unmount()
  })
}


for (const [activity, word] of [
  ['thinking', 'think'], ['running a command', 'run'], ['editing', 'edit'],
  ['writing', 'write'], ['starting', 'start'], ['done', 'done'], ['failed', 'failed'], ['stopped', 'stop'],
] as const) {
  test(`a guest shows ${word} beside a ten-character parent and usage beside its label`, async ($, on) => {
    mock.clock(on)
    on('session.root', () => ({ value: '/' }))
    on('session.repo', () => ({ value: null }))
    on('fs.exists', () => ({ value: true }))
    on('state.set', { plugin: 'village', key: 'codexGuests' }, (_, e, next) => next({ ...e, value: [{ id: 'guest', parentId: 'abcdefghij', label: 'review', activity, percent: 12, startedAt: 0 }] }))
    engine(on, [teammate('abcdefghij')])
    await $.session.start(START)
    const ui = await $.ui.mount(pane(48, 45))
    expect(await ui.find({ type: 'Text', text: /review · 5h 12%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: new RegExp(`abcdefghij · ${word}$`) })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /running a command/ })).toBeUndefined()
    await ui.unmount()
  })
}

const board = (bodyColumns: number) => ({ ...pane(bodyColumns), requestId: 'board' }) as const

type Row = [string, string | undefined, 'pending' | 'in_progress' | 'completed', string?]

// Starts a session with lead rules on or off, and the tasks given as [id, owner, status, evidence].
async function tasked(on: Parameters<TestBody>[1], $: Parameters<TestBody>[0], leadRules: boolean, tasks: Row[]) {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  await $.session.start(START)
  if (leadRules) await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  // The engine clears its list when every task is completed, so all are created before any is updated.
  for (const [id] of tasks) await $.tool.call({ tool: 'TaskCreate', subject: id, description: '' })
  for (const [id, owner, status, verified] of tasks) {
    if (status !== 'pending') await $.tool.call({ tool: 'TaskUpdate', taskId: id, ...(owner && { owner }), status, agentId: 'impl-1' })
    if (verified) await $.tool.call({ tool: 'TaskUpdate', taskId: id, status: 'completed', metadata: { verified } })
  }
}

const MIX: Row[] = [
  ['b1', 'impl-1', 'completed', 'review approved'],
  ['b2', 'impl-1', 'in_progress'],
  ['b3', 'impl-1', 'completed'],
  ['b4', undefined, 'pending'],
]

test('the board tab counts what progress counts, and shows checking only while lead rules are on', async ($, on) => {
  await tasked(on, $, true, MIX)
  const ui = await $.ui.mount(board(60))
  expect(await ui.find({ type: 'Text', text: /^1 of 4 done · 1 doing · 1 checking$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^CHECKING 1$/ })).toBeDefined()
  await ui.unmount()
})

test('with lead rules off the board tab has no checking group', async ($, on) => {
  await tasked(on, $, false, MIX)
  const ui = await $.ui.mount(board(60))
  expect(await ui.find({ type: 'Text', text: /^2 of 4 done · 1 doing$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /CHECKING/ })).toBeUndefined()
  await ui.unmount()
})

test('a done card shows its evidence on a dim line, and a card without evidence shows none', async ($, on) => {
  await tasked(on, $, true, [['b1', 'impl-1', 'completed', 'tests pass'], ['b2', 'impl-1', 'completed', ''], ['b3', undefined, 'pending']])
  const ui = await $.ui.mount(board(60))
  expect((await ui.find({ type: 'Text', text: /^  tests pass$/ }))?.props).toMatchObject({ dimColor: true })
  expect(await ui.findAll({ type: 'Text', text: /^  / })).toHaveLength(1)
  await ui.unmount()
})

test('the board tab leads the last-moved card with ▸ and the others with ·', async ($, on) => {
  await tasked(on, $, false, [['b1', undefined, 'pending'], ['b2', 'impl-1', 'in_progress']])
  const ui = await $.ui.mount(board(60))
  expect(await ui.find({ type: 'Text', text: /^▸ b2/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^· b1/ })).toBeDefined()
  await ui.unmount()
})

test('the board tab lists done newest first and wraps a long subject whole, with the owner in its colour', async ($, on) => {
  const long = 'a very long subject that would never fit a dock column and must wrap in full'
  await tasked(on, $, false, [['b1', 'impl-1', 'completed'], ['b2', 'impl-1', 'completed'], [long, 'impl-1', 'in_progress']])
  const ui = await $.ui.mount(board(40))
  const texts = (await ui.findAll({ type: 'Text', text: /^[·▸] / })).map(t => t.text)
  expect(texts[0]).toContain(long)
  expect(texts[1]).toContain('b2')
  expect(texts[2]).toContain('b1')
  expect((await ui.find({ type: 'Text', text: /^ impl-1$/ }))?.props.color).toBe(MID[1])
  await ui.unmount()
})

test('with no tasks the board tab says so and the rule reads 0 of 0 done', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  const ui = await $.ui.mount(board(60))
  expect(await ui.find({ type: 'Text', text: /^no tasks yet$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^[A-Z ]+ \d$/ })).toBeUndefined()
  await ui.unmount()
  const village = await $.ui.mount(pane(60))
  expect(await village.find({ type: 'Text', text: /^─ 0 of 0 done ─+ ?$/ })).toBeDefined()
  await village.unmount()
})

test('the village rule carries the count and a board button, and DONE draws only its header', async ($, on) => {
  await tasked(on, $, false, [['b1', 'impl-1', 'completed'], ['b2', 'impl-1', 'in_progress']])
  const ui = await $.ui.mount(pane(60))
  const rule = await ui.find({ type: 'Text', text: /^─ 1 of 2 done ─+ ?$/ })
  expect(rule?.text).toHaveLength(60 - 'board'.length - 2)
  expect(await ui.find({ type: 'Button', text: /^board$/ })).toBeDefined()
  expect((await ui.find({ key: 'col-done' }))?.props.width).toBe('DONE 1'.length + 1)
  expect(await ui.find({ type: 'Text', text: /^· b1/ })).toBeUndefined()
  await ui.unmount()
})

test('the rule counts what finished since the person last typed, and a loop firing does not reset it', async ($, on) => {
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await tasked(on, $, false, [['b1', 'impl-1', 'in_progress'], ['b2', 'impl-1', 'in_progress']])
  await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } })
  const ui = await $.ui.mount(pane(60))
  expect(await ui.find({ type: 'Text', text: /^─ 0 of 2 done ─+ ?$/ })).toBeDefined()

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'b1', status: 'completed', agentId: 'impl-1' })
  await $.prompt.submit({ text: 'tick', wait: false, origin: { kind: 'scheduled-trigger' } })
  // The mocked clock starts at 0, so the stamp reads 0 as a local time.
  expect(await ui.find({ type: 'Text', text: new RegExp(`^─ 1 of 2 done · \\+1 ✓ since ${clock(0)} ─+ $`) })).toBeDefined()

  await $.prompt.submit({ text: 'thanks', wait: false, origin: { kind: 'bridge' } })
  expect(await ui.find({ type: 'Text', text: /^─ 1 of 2 done ─+ ?$/ })).toBeDefined()
  await ui.unmount()
})

test('the digest drops before the done count when the rule is too narrow for it', async ($, on) => {
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await tasked(on, $, false, [['b1', 'impl-1', 'in_progress'], ['b2', 'impl-1', 'in_progress']])
  await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'b1', status: 'completed', agentId: 'impl-1' })
  const ui = await $.ui.mount(pane(40))
  expect(await ui.find({ type: 'Text', text: /^─ 1 of 2 done ─+ ?$/ })).toBeDefined()
  await ui.unmount()
})

test('the digest keeps counting across a new run, which clears the done tasks', async ($, on) => {
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await tasked(on, $, true, [['t1', 'impl-1', 'completed', 'ok'], ['t2', 'impl-1', 'in_progress'], ['t3', 'impl-1', 'in_progress']])
  await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } })
  for (const id of ['t2', 't3']) {
    await $.tool.call({ tool: 'TaskUpdate', taskId: id, status: 'completed', agentId: 'impl-1' })
    await $.tool.call({ tool: 'TaskUpdate', taskId: id, status: 'completed', metadata: { verified: 'ok' } })
  }
  for (const id of ['t4', 't5']) await $.tool.call({ tool: 'TaskCreate', subject: id, description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 't4', status: 'completed', agentId: 'impl-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 't4', status: 'completed', metadata: { verified: 'ok' } })
  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: new RegExp(`^─ 1 of 2 done · \\+3 ✓ since ${clock(0)} ─+ $`) })).toBeDefined()
  await ui.unmount()
})

test('the digest names each count that rose, and nothing when none did', () => {
  expect(digest({ at: 0, done: 1, strikes: 1, asked: 1 })).toBe(`+1 ✓ 1 strike 1 asked since ${clock(0)}`)
  expect(digest({ at: 0, done: 0, strikes: 2, asked: 0 })).toBe(`2 strikes since ${clock(0)}`)
  expect(digest({ at: 0, done: 0, strikes: 0, asked: 0 })).toBe('')
  expect(digest(null)).toBe('')
})

test('a write counts newly done tasks, added strikes and new questions, and a new run its own questions', () => {
  const prev = emptyTeam()
  prev.tasks = { a: { id: 'a', subject: 'a', state: 'done' }, b: { id: 'b', subject: 'b', state: 'doing', strikes: 1 } }
  prev.run = { start: 0, needs: 1, dropped: 0, failed: 0, tasks: [], asked: [{ at: 0, name: 'lead', text: 'q' }] }
  const next = { ...prev, tasks: { ...prev.tasks, b: { id: 'b', subject: 'b', state: 'done' as const, strikes: 2 } }, run: { ...prev.run, asked: [...prev.run.asked!, { at: 1, name: 'lead', text: 'r' }] } }
  expect(risen(prev, next)).toEqual({ done: 1, strikes: 1, asked: 1 })
  expect(risen(prev, prev)).toEqual({ done: 0, strikes: 0, asked: 0 })
  const fresh = { ...emptyTeam(), run: { start: 5, needs: 1, dropped: 0, failed: 0, tasks: [], asked: [{ at: 5, name: 'lead', text: 's' }] } }
  expect(risen(prev, fresh)).toEqual({ done: 0, strikes: 0, asked: 1 })
})

test('the harvest card does not hide the board tab, and the rule still draws under it', async ($, on) => {
  await tasked(on, $, true, [['a', 'impl-1', 'completed', 'tests pass']])
  const village = await $.ui.mount(pane(60))
  expect(await village.find({ type: 'Text', text: /^─ 1 of 1 done ─+ ?$/ })).toBeDefined()
  expect(await village.find({ type: 'Button', text: /^board$/ })).toBeDefined()
  expect(await village.find({ key: 'col-done' })).toBeUndefined()
  await village.unmount()
  const ui = await $.ui.mount(board(60))
  expect(await ui.find({ type: 'Text', text: /^  tests pass$/ })).toBeDefined()
  await ui.unmount()
})

test('the harvest card shows Codex as a guest with its gauge when it took part in the run', async ($, on) => {
  on('state.set', { plugin: 'village', key: 'codexUse' }, (_, e, next) => next({ ...e, value: { calls: [{ at: 0, label: 'review' }, { at: 0, label: 'task' }], five: 15, week: 40, readAt: 0 } }))
  on('session.cwd', () => ({ value: '/' }))
  await tasked(on, $, true, [['a', 'impl-1', 'completed', 'tests pass']])
  await $.tool.call({ tool: 'Bash', command: 'bin/codex review' })
  const ui = await $.ui.mount(pane(80, 45))
  expect(await ui.find({ type: 'Text', text: /^▐█▌$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ 2 · review, task$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ 15%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ 40%$/ })).toBeDefined()
  await ui.unmount()
})

test('the gauges read ? when the last usage reading is from before the run', async ($, on) => {
  on('state.set', { plugin: 'village', key: 'codexUse' }, (_, e, next) => next({ ...e, value: { calls: [{ at: 0, label: 'review' }], five: 90, week: 40, readAt: -5 } }))
  on('session.cwd', () => ({ value: '/' }))
  await tasked(on, $, true, [['a', 'impl-1', 'completed', 'tests pass']])
  await $.tool.call({ tool: 'Bash', command: 'bin/codex review' })
  const ui = await $.ui.mount(pane(80, 45))
  expect(await ui.find({ type: 'Text', text: /^ \?$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ 90%$/ })).toBeUndefined()
  await ui.unmount()
})

test('the harvest card has no Codex strip when Codex took no part in the run', async ($, on) => {
  await tasked(on, $, true, [['a', 'impl-1', 'completed', 'tests pass']])
  const ui = await $.ui.mount(pane(80, 45))
  expect(await ui.find({ type: 'Text', text: /^DONE 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /guest/ })).toBeUndefined()
  await ui.unmount()
})

test('/village board and the village button both close the tab and open it again', async ($, on) => {
  const seen = engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.command.run({ ...RUN, command: 'village', args: 'board' })
  expect(seen.calls.slice(-2)).toEqual(['close board', 'open board'])
  const ui = await $.ui.mount(pane(60))
  await ui.press({ key: 'board' })
  await ui.unmount()
  expect(seen.calls.slice(-4)).toEqual(['close board', 'open board', 'close board', 'open board'])
})

test('the village draws one column fewer with the lead rules off', async ($, on) => {
  await tasked(on, $, true, MIX)
  const on1 = await $.ui.mount(pane(60))
  expect(await on1.find({ key: 'col-checking' })).toBeDefined()
  await on1.unmount()
  await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  const off = await $.ui.mount(pane(60))
  expect(await off.find({ key: 'col-checking' })).toBeUndefined()
  await off.unmount()
})

const view = (args: string) => ({ ...RUN, command: 'village', args: `view ${args}`.trim() })

test('/village view sets a named view, a bare view cycles, and an unknown name changes nothing', async ($, on) => {
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  expect((await $.command.run(view(''))).text).toBe('View: compact.')
  expect((await $.command.run(view(''))).text).toBe('View: simple.')
  expect((await $.command.run(view(''))).text).toBe('View: full.')
  expect((await $.command.run(view('simple'))).text).toBe('View: simple.')
  expect((await $.command.run(view('wide'))).text).toBe('Usage: /village view [full|compact|simple]')
  expect((await $.command.run(view(''))).text).toBe('View: full.')
})

test('the simple view draws one row per agent with its task, and the needs-you item above the rule', async ($, on) => {
  mock.clock(on)
  // The item is open only while the question is, so the call is held for the render.
  let answer = () => {}
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise<{ result: object }>(resolve => (answer = () => resolve({ result: {} }))))
  engine(on, [teammate('impl-1')])
  on('ui.log', () => ({ value: undefined }))
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Fix it', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'Fix it', owner: 'impl-1', status: 'in_progress' })
  const asked = $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which colour for the hero?', header: 'Colour', options: [], multiSelect: false }], tool_use_id: 'q1' } as never)
  const village = await $.ui.mount(pane(80))
  expect(await village.find({ key: 'row-0' })).toBeDefined()
  await village.unmount()

  await $.command.run(view('simple'))
  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ key: 'row-0' })).toBeUndefined()
  expect(await ui.find({ key: 'row-impl-1' })).toBeDefined()
  expect(await ui.find({ key: 'row-lead' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Fix it/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^! lead: Which colour for the hero\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /0 of 1 done · doing 1/ })).toBeDefined()
  await ui.unmount()
  answer()
  await asked
})

test('the simple view keeps an open needs-you line above the harvest card', async ($, on) => {
  let answer = () => {}
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise<{ result: object }>(resolve => (answer = () => resolve({ result: {} }))))
  await tasked(on, $, true, [['a', 'impl-1', 'completed', 'tests pass']])
  const asked = $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Merge it now?', header: 'Merge', options: [], multiSelect: false }], tool_use_id: 'q1' } as never)
  await $.command.run(view('simple'))
  const ui = await $.ui.mount(pane(80, 45))
  expect(await ui.find({ type: 'Text', text: /^DONE 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^! lead: Merge it now\?/ })).toBeDefined()
  await ui.unmount()
  answer()
  await asked
})

test('the simple view keeps a row for a teammate that left with its task in progress, marked gone', async ($, on) => {
  const list = [teammate('impl-1'), teammate('impl-2')]
  const clock = mock.clock(on)
  engine(on, list)
  on('ui.log', () => ({ value: undefined }))
  await $.session.start(START)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Fix it', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'Fix it', owner: 'impl-1', status: 'in_progress' })
  await $.command.run(view('simple'))
  list[0] = { ...list[0]!, status: 'killed' as never }
  await clock.advance(1000)
  list.splice(0, 1)
  await clock.advance(60_000)
  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ key: 'row-impl-1' })).toBeDefined()
  const names = await ui.findAll({ type: 'Text', text: /^impl-\d$/ })
  expect(names.map(n => n.children?.[0])).toEqual(['impl-1', 'impl-2'])
  expect(await ui.find({ type: 'Text', text: / gone$/ })).toBeDefined()
  await ui.unmount()
})

test('the simple view shows a teammate its own latest input and output tokens', async ($, on) => {
  mock.clock(on)
  on('tool.call', { tool: 'Agent' }, () => ({ result: { agentId: 'impl-1' } }))
  engine(on, [teammate('impl-1')])
  on('ui.log', () => ({ value: undefined }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await $.tool.call({ tool: 'Agent', name: 'impl-1', prompt: 'go', description: 'impl-1', subagent_type: 'implementer', model: 'sonnet' } as never)
  const usage = { model: 'm', input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0 }
  await $.turn.complete({ agentId: 'impl-1', reason: 'answer', usage, durationMs: 1 } as never)
  await $.command.run(view('simple'))
  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /^1\.5K$/ })).toBeDefined()
  await ui.unmount()
})

test('the simple view reads quiet and its minutes for a teammate the watchdog finds silent', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on)
  engine(on, [teammate('impl-1')])
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start(START)
  await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Fix it', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'Fix it', owner: 'impl-1', status: 'in_progress' })
  await clock.advance(600_000)
  await clock.advance(600_000)
  await $.command.run(view('simple'))
  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /^quiet 20m/ })).toBeDefined()
  await ui.unmount()
})

test('the simple view stops reading quiet once the teammate no longer holds an in-progress task', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on)
  engine(on, [teammate('impl-1')])
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('fs.exists', () => ({ value: true }))
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start(START)
  await $.command.run({ ...RUN, origin: { kind: 'composer' }, command: 'village', args: 'lead' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Fix it', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'Fix it', owner: 'impl-1', status: 'in_progress' })
  await clock.advance(600_000)
  await clock.advance(600_000)
  await $.command.run(view('simple'))
  let ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /^quiet 20m/ })).toBeDefined()
  await ui.unmount()

  await $.tool.call({ tool: 'TaskUpdate', taskId: 'Fix it', status: 'completed' })
  ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: /^quiet/ })).toBeUndefined()
  await ui.unmount()
})

test('as the simple view narrows the try mark shortens to ×n, and is dropped only when gone needs the room', async ($, on) => {
  on('state.set', { plugin: 'village', key: 'model' }, (_, e, next) => {
    const team = e.value as Team
    const task = team.tasks.a

    return next(task ? { ...e, value: { ...team, tasks: { ...team.tasks, a: { ...task, strikes: 1 } } } } : e)
  })
  await ownerGone(on, $, 'killed', 'in_progress')
  await $.command.run(view('simple'))
  const wide = await $.ui.mount(pane(80))
  expect(await wide.find({ type: 'Text', text: /^ try 2$/ })).toBeDefined()
  expect(await wide.find({ type: 'Text', text: /^ gone$/ })).toBeDefined()
  await wide.unmount()
  const narrow = await $.ui.mount(pane(26))
  expect(await narrow.find({ type: 'Text', text: /^ gone$/ })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /^ ×2$/ })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /try/ })).toBeUndefined()
  await narrow.unmount()
  const narrowest = await $.ui.mount(pane(21))
  expect(await narrowest.find({ type: 'Text', text: /^ gone$/ })).toBeDefined()
  expect(await narrowest.find({ type: 'Text', text: /try|×/ })).toBeUndefined()
  await narrowest.unmount()
})

test('under 28 columns the village draws the simple view whatever the setting, and from 28 it follows the setting', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  const narrow = await $.ui.mount(pane(27, 45))
  expect(await narrow.find({ key: 'row-0' })).toBeUndefined()
  expect(await narrow.find({ key: 'row-impl-1' })).toBeDefined()
  await narrow.unmount()
  const wide = await $.ui.mount(pane(28, 45))
  expect(await wide.find({ key: 'row-0' })).toBeDefined()
  expect(await wide.find({ key: 'row-impl-1' })).toBeUndefined()
  await wide.unmount()
})

test('the compact view draws a docked villager row at 1x, with the sub count under the parent in place of the apprentices', async ($, on) => {
  mock.clock(on)
  engine(on, [teammate('impl-1'), subagent('s1', 'find callers', 'impl-1')])
  await $.session.start(START)
  await $.command.run(view('compact'))

  const ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /^─ apprentices/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /∙ 1 sub/ })).toBeDefined()
  expect(await ui.find({ key: 'row-0' })).toBeDefined()
  await ui.unmount()
})

test('the compact view animates unless still is on', async ($, on) => {
  const clock = mock.clock(on)
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  await $.command.run(view('compact'))
  const ui = await $.ui.mount(pane(100, 45))
  expect(await ui.find({ type: 'Text', text: /✻ / })).toBeDefined()
  await clock.advance(300)
  expect(await ui.find({ type: 'Text', text: /\* / })).toBeDefined()
  await $.command.run({ ...RUN, command: 'village', args: 'still' })
  await clock.advance(300)
  expect(await ui.find({ type: 'Text', text: /[✻*+·] / })).toBeUndefined()
  await ui.unmount()
})

test('a roster forced by a narrow pane reads no animation frame, and a creature village does', async ($, on) => {
  mock.clock(on)
  let frames = 0
  on('state.get', { plugin: 'village', key: 'frame' }, (_, e, next) => {
    frames++

    return next(e)
  })
  engine(on, [teammate('impl-1')])
  await $.session.start(START)
  const narrow = await $.ui.mount(pane(27, 45))
  expect(frames).toBe(0)
  await narrow.unmount()
  const wide = await $.ui.mount(pane(100, 45))
  expect(frames).toBeGreaterThan(0)
  await wide.unmount()
})
