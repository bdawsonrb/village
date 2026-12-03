import type { AgentInfo, PromptOrigin } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { UNNAMED_NOTE, clashNote, ownerNote, spawnNote } from './spawncheck'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const
type Test = Parameters<TestBody>

// A spawn described as 'claim' runs until the test releases it, so the test can change the board while that spawn runs.
let claimed: { entered: () => void; release: Promise<void> } | undefined

// Stands in for the engine. Task calls answer as the engine does, a call described as 'fail' errors, and every other call returns an empty result.
function engine(on: Test[1]) {
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  mock.clock(on)
  mock.session(on)
  on('ui.log', () => ({ value: undefined }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    throw new Error('no such file')
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.list', () => ({ value: [] as AgentInfo[] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.spawn', () => ({ model: 'm' }))
  on('tool.call', async (_, e) => {
    if ('description' in e && e.description === 'fail') return { isError: true, result: 'failed', text: 'failed' }
    if ('description' in e && e.description === 'claim' && claimed) {
      claimed.entered()
      await claimed.release
    }
    if (e.tool === 'TaskCreate') return { result: { task: { id: e.subject, subject: e.subject } } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } }

    return { result: {} }
  })
}

const toggleLead = ($: Test[0], origin: PromptOrigin = { kind: 'composer' }) =>
  $.command.run({ command: 'village', args: 'lead', origin, presentation: PRESENTATION })
const start = async ($: Test[0], on: Test[1], leadRules = true) => {
  engine(on)
  await $.session.start(START)
  if (leadRules) await toggleLead($)
}
const agent = ($: Test[0], input: object) => $.tool.call({ tool: 'Agent', description: 'x', prompt: 'x', ...input } as never)
// Makes a task and sets its owner, the way the lead does before it spawns a teammate.
const own = async ($: Test[0], name: string) => {
  await $.tool.call({ tool: 'TaskCreate', subject: name, description: '' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: name, owner: name } as never)
}

test('an unnamed implementer spawn from the lead gets the one-shot note, with or without the plugin prefix', async ($, on) => {
  await start($, on)
  const plain = await agent($, { subagent_type: 'implementer' })
  const prefixed = await agent($, { subagent_type: 'village:implementer' })

  expect(plain.context).toEqual([UNNAMED_NOTE])
  expect(prefixed.context).toEqual([UNNAMED_NOTE])
  expect(plain.deny).toBeUndefined()
})

test('a named implementer, an unnamed code-reviewer and an unnamed Explore get no note', async ($, on) => {
  await start($, on)
  await own($, 'fletcher')

  expect((await agent($, { subagent_type: 'implementer', name: 'fletcher' })).context).toBeUndefined()
  expect((await agent($, { subagent_type: 'code-reviewer' })).context).toBeUndefined()
  expect((await agent($, { subagent_type: 'Explore' })).context).toBeUndefined()
})

test('a name sharing its first 4 letters with an earlier name gets a clash note, case-insensitively', async ($, on) => {
  await start($, on)
  await agent($, { subagent_type: 'implementer', name: 'fletcher' })
  await own($, 'fletter')
  const fletter = await agent($, { subagent_type: 'implementer', name: 'fletter' })
  await own($, 'Fletcher2')
  const clash = await agent($, { subagent_type: 'implementer', name: 'Fletcher2' })

  expect(fletter.context).toEqual([clashNote('fletter', 'fletcher')])
  expect(clash.context).toEqual([clashNote('fletcher2', 'fletcher')])
  expect(fletter.deny).toBeUndefined()
})

test('the owner note says to set the owner before the next spawn, not now', () => {
  const note = ownerNote('cooper')

  expect(note).toContain('before spawning next time')
  expect(note).toContain('If this agent')
  expect(note).not.toContain('set the owner on its task')
})

test('a name that clashes and has no owned task gets the clash note, then the owner note', async ($, on) => {
  await start($, on)
  await own($, 'fletcher')
  await agent($, { subagent_type: 'implementer', name: 'fletcher' })

  expect((await agent($, { subagent_type: 'implementer', name: 'fletter' })).context).toEqual([clashNote('fletter', 'fletcher'), ownerNote('fletter')])
})

test('a name whose only owned task is done and verified gets an owner note', async ($, on) => {
  await start($, on)
  await own($, 'cooper')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'cooper', status: 'completed', metadata: { verified: 'checked' } } as never)

  expect((await agent($, { subagent_type: 'implementer', name: 'cooper' })).context).toEqual([ownerNote('cooper')])
})

test('a name whose owned task is waiting in CHECKING still counts as owned', async ($, on) => {
  await start($, on)
  await own($, 'cooper')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'cooper', status: 'completed' } as never)

  expect((await agent($, { subagent_type: 'implementer', name: 'cooper' })).context).toBeUndefined()
})

test('a respawn under an owned name gets no note', async ($, on) => {
  await start($, on)
  await own($, 'fletcher')
  await agent($, { subagent_type: 'implementer', name: 'fletcher' })

  expect((await agent($, { subagent_type: 'implementer', name: 'fletcher' })).context).toBeUndefined()
})

test('a respawn under a name with no owned task gets the owner note', async ($, on) => {
  await start($, on)
  await agent($, { subagent_type: 'implementer', name: 'fletcher' })

  expect((await agent($, { subagent_type: 'implementer', name: 'fletcher' })).context).toEqual([ownerNote('fletcher')])
})

test('names that differ in their first 4 letters, or are shorter than 4, do not clash', async ($, on) => {
  await start($, on)
  await own($, 'gong')
  await agent($, { subagent_type: 'implementer', name: 'fletcher' })
  await agent($, { subagent_type: 'implementer', name: 'adagio' })
  await agent($, { subagent_type: 'implementer', name: 'go' })

  expect((await agent($, { subagent_type: 'implementer', name: 'gong' })).context).toBeUndefined()
})

test('a spawn that errors does not reserve its name', async ($, on) => {
  await start($, on)
  await own($, 'fletter')
  await agent($, { subagent_type: 'implementer', name: 'fletcher', description: 'fail' })

  expect((await agent($, { subagent_type: 'implementer', name: 'fletter' })).context).toBeUndefined()
})

test('no note while lead rules are off, and notes once it is on', async ($, on) => {
  await start($, on, false)

  expect((await agent($, { subagent_type: 'implementer' })).context).toBeUndefined()

  await toggleLead($)

  expect((await agent($, { subagent_type: 'implementer' })).context).toEqual([UNNAMED_NOTE])
})

test('a name spawned while lead rules are off still counts once it is on', async ($, on) => {
  await start($, on, false)
  await agent($, { subagent_type: 'implementer', name: 'fletcher' })
  await toggleLead($)
  await own($, 'fletter')

  expect((await agent($, { subagent_type: 'implementer', name: 'fletter' })).context).toEqual([clashNote('fletter', 'fletcher')])
})

test("a teammate's Agent call gets no note", async ($, on) => {
  await start($, on)

  expect((await agent($, { subagent_type: 'implementer', agentId: 'impl-1' })).context).toBeUndefined()
})

test("a named spawn gets an owner note unless a task is owned by that name, and so does a respawn with no owned task", async ($, on) => {
  await start($, on)
  await own($, 'cooper')

  expect((await agent($, { subagent_type: 'implementer', name: 'cooper' })).context).toBeUndefined()
  expect((await agent($, { subagent_type: 'implementer', name: 'baker' })).context).toEqual([ownerNote('baker')])
  expect((await agent($, { subagent_type: 'implementer', name: 'baker' })).context).toEqual([ownerNote('baker')])
})

test('a task the spawned agent takes while it runs does not count as owned for that spawn', async ($, on) => {
  await start($, on)
  await $.tool.call({ tool: 'TaskCreate', subject: 'build', description: '' } as never)
  let entered = () => {}
  let release = () => {}
  const running = new Promise<void>(resolve => {
    entered = resolve
  })
  claimed = { entered: () => entered(), release: new Promise<void>(resolve => (release = resolve)) }

  const spawn = agent($, { subagent_type: 'implementer', name: 'baker', description: 'claim' })
  await running
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'build', owner: 'baker' } as never)
  release()
  claimed = undefined

  expect((await spawn).context).toEqual([ownerNote('baker')])
})

test('spawnNote gives the one-shot note for unnamed implementers, and clash and owner notes, clash first, for names', () => {
  expect(spawnNote('implementer', undefined, new Set(), new Set())).toEqual([UNNAMED_NOTE])
  expect(spawnNote('village:implementer', '', new Set(), new Set())).toEqual([UNNAMED_NOTE])
  expect(spawnNote('code-reviewer', undefined, new Set(), new Set())).toEqual([])
  expect(spawnNote('implementer', 'fletter', new Set(['fletcher']), new Set(['fletter']))).toEqual([clashNote('fletter', 'fletcher')])
  expect(spawnNote('implementer', 'fletter', new Set(['fletcher']), new Set())).toEqual([clashNote('fletter', 'fletcher'), ownerNote('fletter')])
  expect(spawnNote('implementer', 'fletcher', new Set(['fletcher']), new Set())).toEqual([ownerNote('fletcher')])
  expect(spawnNote('implementer', 'Fletcher', new Set(['fletcher']), new Set(['fletcher']))).toEqual([])
  expect(spawnNote('implementer', 'adagio', new Set(['fletcher']), new Set(['adagio']))).toEqual([])
  expect(spawnNote('implementer', 'cooper', new Set(), new Set())).toEqual([ownerNote('cooper')])
  expect(spawnNote('implementer', 'cooper', new Set(), new Set(['cooper']))).toEqual([])
  expect(spawnNote('implementer', 'Cooper', new Set(), new Set(['cooper']))).toEqual([])
  expect(spawnNote('implementer', 'cooper', new Set(['cooper']), new Set())).toEqual([ownerNote('cooper')])
  expect(spawnNote('implementer', 'cooper', new Set(['cooper']), new Set(['cooper']))).toEqual([])
})
