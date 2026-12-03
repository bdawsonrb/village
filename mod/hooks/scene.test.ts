import type { AgentInfo } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Team } from '../types'
import { finishesBatch } from './model'
import { SCENES } from './scenes'

type Test = Parameters<TestBody>
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 }, command: 'village' } as const
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

function engine(on: Test[1], env: Record<string, string>) {
  mock.env(on, env)
  const seen = { team: undefined as Team | undefined, logged: [] as string[], written: [] as string[] }
  // A test's `$` has no state noun, so we read the model back as last written.
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team

    return next(e)
  })
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)

    return { value: undefined }
  })
  on('fs.write', (_, e) => {
    seen.written.push(e.path)

    return { value: undefined }
  })
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  on('session.usage', () => ({ value: {} as never }))
  on('fs.exists', () => ({ value: true }))
  on('fs.list', () => ({ value: [] }))
  on('fs.read', (_, e) => ({ value: e.path.includes('/protocol/') ? 'x' : '{}' }))
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [] as AgentInfo[] }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('tool.call', (_, e) => ({ result: e.tool === 'TaskCreate' ? { task: { id: '9', subject: 'live' } } : e.tool === 'TaskList' ? { tasks: [] } : {} }))

  return seen
}

const names = (team: Team | undefined) => Object.values(team?.agents ?? {}).map(a => a.name)

test('scene is an unknown subcommand without VILLAGE_DEV', async ($, on) => {
  mock.clock(on)
  engine(on, {})
  await $.session.start(START)
  expect((await $.command.run({ ...RUN, args: 'scene tree-pair' })).text).toMatch(/^Unknown subcommand "scene"/)
})

test('a scene loads, holds off live writes, steps and lets go', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { VILLAGE_DEV: '1' })
  await $.session.start(START)
  expect((await $.command.run({ ...RUN, args: 'scene tree-pair' })).text).toContain('step 1 of 2')
  expect(names(seen.team)).toEqual(['lead', 'weaver', 'miller'])

  await $.tool.call({ tool: 'TaskCreate', subject: 'live', description: '' })
  expect(seen.team?.tasks['9']).toBeUndefined()
  expect(seen.team?.agents.a1?.activity).toBe('editing village.tsx')

  expect((await $.command.run({ ...RUN, args: 'scene next' })).text).toContain('step 2 of 2')
  expect(seen.team?.run?.end).toBeDefined()

  await $.command.run({ ...RUN, args: 'scene off' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'live', description: '' })
  expect(names(seen.team)).toEqual(['lead'])
  expect(seen.team?.tasks['9']?.subject).toBe('live')
})

test('scene off adds nothing to the digest when the board is seeded again', async ($, on) => {
  mock.clock(on)
  let typed: unknown
  on('state.set', { plugin: 'village', key: 'typed' }, (_, e, next) => {
    typed = e.value

    return next(e)
  })
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: [{ id: '1', subject: 'old', status: 'completed' }] } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  engine(on, { VILLAGE_DEV: '1' })
  await $.session.start(START)
  await $.command.run({ ...RUN, args: 'scene tree-pair' })
  await $.prompt.submit({ text: 'off next', wait: false, origin: { kind: 'composer' } })
  await $.command.run({ ...RUN, args: 'scene off' })
  expect(typed).toEqual({ at: 0, done: 0, strikes: 0, asked: 0 })
})

test('a scene writes no run summary, logs no verified or summary lines and sends no rules to the lead', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { VILLAGE_DEV: '1' })
  const session = mock.session(on)
  on('session.messages', () => ({ value: [] }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start(START)
  await $.command.run({ ...RUN, args: 'scene tree-pair' })
  await $.command.run({ ...RUN, args: 'scene next' })
  await $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  expect(seen.team?.run?.end).toBeDefined()
  expect(seen.written.filter(path => path.includes('runs/'))).toEqual([])
  expect(seen.logged.filter(line => /^(verified|All done|run summary|harvest)/.test(line))).toEqual([])
  expect(session.appended()).toEqual([])
})

test('every starter scene steps through to its last step', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, { VILLAGE_DEV: '1' })
  await $.session.start(START)
  for (const name of Object.keys(SCENES)) {
    await $.command.run({ ...RUN, args: `scene ${name}` })
    for (let i = 1; i < SCENES[name]!.length; i++) await $.command.run({ ...RUN, args: 'scene next' })
    expect(seen.team).toEqual(SCENES[name]!.at(-1)!.team)
  }
})

test('a scene still on after a reload keeps holding, silencing the rules and the timers', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, { VILLAGE_DEV: '1' })
  const session = mock.session(on)
  const step = SCENES['apprentice-stall']![0]!
  // The state outlives a reload, so a previous load's scene is already set when this one starts.
  on('state.get', { plugin: 'village', key: 'scene' }, () => ({ value: { value: { name: 'apprentice-stall', step: 0, shown: step }, version: 1 } }))
  on('session.messages', () => ({ value: [] }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start(START)
  await clock.advance(3000)
  await $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  expect(seen.team).toEqual(step.team)
  expect(session.appended()).toEqual([])
})

test('a scene that steps from working to the harvest finishes a batch, as a real run does', () => {
  for (const name of ['tree-pair', 'tree-four']) {
    const [working, done] = SCENES[name]!
    expect(finishesBatch(working!.team, done!.team)).toBe(true)
  }
})

test('a scene with needs-you items raises no notification', async ($, on) => {
  mock.clock(on)
  const pushed: string[] = []
  on('ui.notify', (_, e) => {
    pushed.push(e.text)

    return { value: { isSent: false, reason: 'no-channel' } }
  })
  const seen = engine(on, { VILLAGE_DEV: '1' })
  await $.session.start(START)
  await $.command.run({ ...RUN, args: 'scene apprentice-stall' })
  expect(seen.team?.needsYou.length).toBeGreaterThan(0)
  expect(pushed).toEqual([])
  expect(seen.logged.filter(line => line.startsWith('NEEDS_YOU'))).toEqual([])
})
