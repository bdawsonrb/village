import { expect, mock, test } from 'claude-code/testing'
import type { AgentSpec } from 'claude-code'
import type { TestBody } from 'claude-code/testing'

type Test = Parameters<TestBody>

function engine($: Test[0], on: Test[1], config?: object) {
  mock.clock(on)
  const registered: AgentSpec[] = []
  on('ui.log', () => ({ value: undefined }))
  on('audio.play', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.close', () => ({ value: undefined }))
  on('session.messages', () => ({ value: [] }))
  on('tool.call', () => ({ result: {} }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('village.json')) {
      if (!config) throw new Error('no such file')
      return { value: JSON.stringify(config) }
    }

    const file = e.path.split('/').at(-1)!

    if (file === 'codex.md') return { value: 'base of codex.md <plugin root>/bin/codex {{codex}}\n' }

    return { value: file.includes('codex') ? `base of ${file} {{codex}}\n` : `base of ${file}\n` }
  })
  on('agent.register', (_, e) => {
    registered.push(e)
    return { value: { agent: `village:${e.name}` } }
  })

  return registered
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const register = ($: Test[0], _on: Test[1]) => $.session.start(START)

test('both agent types are registered with their own prompt and no Codex section while review.codex is off', async ($, on) => {
  const registered = engine($, on)
  await register($, on)

  expect(registered.map(spec => spec.name)).toEqual(['implementer', 'code-reviewer'])
  expect(registered[0]!.prompt).toBe('base of implementer.md\n')
  expect(registered[1]!.prompt).toBe('base of code-reviewer.md\n')
})

test('review.codex adds each type its Codex section, and the implementer also carries codex.md, with the wrapper path filled in', async ($, on) => {
  const registered = engine($, on, { review: { codex: true } })
  await register($, on)

  expect(registered.map(spec => spec.prompt.replace(/\S*\/bin\/codex/g, '<codex>'))).toEqual([
    'base of implementer.md\nbase of implementer-codex.md <codex>\nbase of codex.md <codex> <codex>\n',
    'base of code-reviewer.md\nbase of code-reviewer-codex.md <codex>\n',
  ])
})

test('no registered prompt keeps a placeholder', async ($, on) => {
  const registered = engine($, on, { review: { codex: true } })
  await register($, on)

  expect(registered.map(spec => spec.name)).toEqual(['implementer', 'code-reviewer'])
  for (const { prompt } of registered) {
    expect(prompt).not.toContain('{{protocol}}')
    expect(prompt).not.toContain('{{codex}}')
    expect(prompt).not.toContain('<plugin root>')
  }
})

test('a reload registers the same two names again, so the engine replaces them', async ($, on) => {
  const registered = engine($, on)
  await register($, on)
  await register($, on)

  expect(new Set(registered.map(spec => spec.name))).toEqual(new Set(['implementer', 'code-reviewer']))
  expect(registered.length).toBe(4)
})

test('agent models default to sonnet and opus without config', async ($, on) => {
  const registered = engine($, on)
  await register($, on)

  expect(registered.map(spec => spec.model)).toEqual(['sonnet', 'opus'])
})

test('haiku-first registers a haiku implementer and an opus reviewer', async ($, on) => {
  const registered = engine($, on, { models: 'haiku-first' })
  await register($, on)

  expect(registered.map(spec => spec.model)).toEqual(['haiku', 'opus'])
})

test('opus registers both agent types with opus', async ($, on) => {
  const registered = engine($, on, { models: 'opus' })
  await register($, on)

  expect(registered.map(spec => spec.model)).toEqual(['opus', 'opus'])
})

test('a full model ID applies to both agent types', async ($, on) => {
  const registered = engine($, on, { models: 'claude-sonnet-5-5' })
  await register($, on)

  expect(registered.map(spec => spec.model)).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5-5'])
})

test('custom registers a sonnet implementer and an opus reviewer', async ($, on) => {
  const registered = engine($, on, { models: 'custom' })
  await register($, on)

  expect(registered.map(spec => spec.model)).toEqual(['sonnet', 'opus'])
})
