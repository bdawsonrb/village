import { expect, mock, test } from 'claude-code/testing'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const limit = (kind: string, percentUsed: number, resetsAt = '2026-11-23T18:00:00Z') => ({ kind, percentUsed, resetsAt })

test('a window logs once per level it first crosses, and again once its reset time changes', async ($, on) => {
  mock.clock(on)
  const logged: string[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('fs.read', (_, e) => ({ value: e.path.includes('/protocol/') ? 'x' : '{}' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('ui.log', (_, e) => {
    if (e.text.startsWith('usage:')) logged.push(e.text)

    return { value: undefined }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start(START)
  const measure = (rateLimits: ReturnType<typeof limit>[]) => $.session.measure({ context: { window: 1000 }, rateLimits, changed: ['rateLimits'] } as never)

  await measure([])
  await measure([limit('five_hour', 40)])
  expect(logged).toEqual([])

  await measure([limit('five_hour', 72), limit('seven_day', 10)])
  expect(logged).toEqual(['usage: five_hour at 72% (past 70%), resets 2026-11-23T18:00:00Z'])

  await measure([limit('five_hour', 73)])
  expect(logged).toHaveLength(1)

  await measure([limit('five_hour', 60)])
  await measure([limit('five_hour', 72)])
  expect(logged).toHaveLength(1)

  await measure([])
  await measure([limit('five_hour', 72)])
  expect(logged).toHaveLength(1)

  await measure([limit('five_hour', 96)])
  expect(logged).toHaveLength(2)

  await measure([limit('five_hour', 55, '2026-11-23T23:00:00Z')])
  expect(logged).toHaveLength(3)
  expect(logged[2]).toContain('past 50%')
})

test('a window of any kind the engine reports is logged, such as a gateway spend limit', async ($, on) => {
  mock.clock(on)
  const logged: string[] = []
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('fs.read', (_, e) => ({ value: e.path.includes('/protocol/') ? 'x' : '{}' }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('ui.log', (_, e) => {
    if (e.text.startsWith('usage:')) logged.push(e.text)

    return { value: undefined }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start(START)
  await $.session.measure({ context: { window: 1000 }, rateLimits: [limit('spend_limit', 99)], changed: ['rateLimits'] } as never)
  expect(logged).toEqual(['usage: spend_limit at 99% (past 95%), resets 2026-11-23T18:00:00Z'])
})
