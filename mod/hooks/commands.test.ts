import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Test = Parameters<TestBody>

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const

function engine(on: Test[1], files: Record<string, string>) {
  mock.env(on, {})
  mock.clock(on)
  on('session.root', () => ({ value: '/main' }))
  on('session.repo', () => ({ value: { root: '/main' } as never }))
  on('fs.exists', (_, e) => ({ value: e.path in files || Object.keys(files).some(p => p.startsWith(`${e.path}/`)) }))
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: 'p'.repeat(40) }
    if (!(e.path in files)) throw new Error('missing')

    return { value: files[e.path]! }
  })
  on('fs.list', (_, e) => {
    const prefix = e.path === '/main' ? '/main/' : `${e.path}/`
    const names = new Set(Object.keys(files).filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length).split('/')[0]!))

    return { value: [...names].map(name => ({ name, kind: `${prefix}${name}` in files ? 'file' : 'dir', size: 0, mtimeMs: 0 })) as never }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [] }))
}

const run = ($: Test[0], args: string) => $.command.run({ command: 'village', args, origin: { kind: 'composer' }, presentation: PRESENTATION })

test('audit-docs prints the audit of the main checkout and writes nothing', async ($, on) => {
  const writes: string[] = []
  engine(on, { '/main/CLAUDE.md': 'See `docs/gone.md`.\n', '/main/docs/other.md': '' })
  on('fs.write', (_, e) => {
    writes.push(e.path)

    return { value: undefined }
  })
  await $.session.start(START)
  const result = await run($, 'audit-docs')

  expect(result).toMatchObject({ text: expect.stringContaining('CLAUDE.md: docs/gone.md') })
  expect(writes).toEqual([])
})

test('stats ends with the always-on context line, with or without a run log', async ($, on) => {
  engine(on, { '/main/CLAUDE.md': 'x'.repeat(400), '/main/.village/RUNLOG.md': '' })
  await $.session.start(START)
  const withLog = await run($, 'stats')
  const text = (withLog as { text: string }).text.split('\n').at(-1)

  expect(text).toMatch(/^always-on context: ~\d+ tokens \(instruction files ~100, lead rules ~\d+ while leadRules\)$/)
  expect(((await run($, 'stats /nowhere')) as { text: string }).text).toContain('always-on context: ~')
})
