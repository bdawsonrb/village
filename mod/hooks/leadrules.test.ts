import type { AgentInfo, MatchedHook, On, PromptOrigin } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Team } from '../types'
import { agentInfo } from './agentinfo'
import { ticker } from './band'
import { CLEARED, OFF, SUPERSEDES, protocolPieces, registerLeadRules, rulesFor, rulesNote } from './leadrules'
import { DEFAULTS } from './config'
import { ART, EYES, face, fit, grow } from './creatures'
import { runTree } from './harvest'
import { columns } from './village'
import { ALL_DONE } from './tones'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const
const REFUSAL = 'only the lead verifies a task'
type Test = Parameters<TestBody>
type Row = { id: string; subject: string; status: 'pending' | 'in_progress' | 'completed' }

// Stands in for the engine and reads the model back as last written, since a test's `$` has no state noun.
function engine(on: Test[1], seeded: Row[] = [], env: Record<string, string> = {}) {
  mock.env(on, env)
  on('session.root', () => ({ value: '/work' }))
  const seen = { team: undefined as Team | undefined, logged: [] as string[], written: [] as [string, string][], played: 0, ran: [] as string[], error: '', refuse: '', roster: [] as AgentInfo[], rosterFails: false, usage: { usd: 1.5 } as { usd: number } | undefined, usageFails: false, hold: undefined as Promise<void> | undefined, config: undefined as string | undefined, runs: undefined as string[] | undefined, listFails: false, listed: [] as string[], nextId: undefined as string | undefined, repo: undefined as { root: string; remote: null; internal: boolean; name: null } | undefined, protocol: '', noRecord: false, routing: undefined as string | undefined }
  on('session.repo', () => ({ value: seen.repo ?? null }))
  on('session.usage', () => {
    if (seen.usageFails) throw new Error('no usage')

    return { value: { cost: seen.usage } as never }
  })
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team
    // A module from before the rules record never wrote it.
    if (seen.noRecord && e.plugin === 'village' && e.key === 'rulesSent') return next({ ...e, value: null })

    return next(e)
  })
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)

    return { value: undefined }
  })
  on('fs.write', (_, e) => {
    if (seen.refuse && e.path.endsWith(seen.refuse)) throw new Error('read-only folder')
    // The state files' writes land under the stubbed session root and are not what these tests count.
    if (/^\/work\/\.village\/[A-Z]+\.md$/.test(e.path)) return { value: undefined }
    seen.written.push([e.path, e.text])

    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: seen.written.some(([path]) => path === e.path) || (e.path.endsWith('.village/runs') && seen.runs !== undefined) }))
  on('fs.list', (_, e) => {
    seen.listed.push(e.path)
    if (seen.listFails || !seen.runs) throw new Error('no such folder')

    return { value: seen.runs.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) }
  })
  on('fs.read', (_, e) => {
    if (e.path.includes('/protocol/')) {
      const piece = e.path.split('/protocol/')[1]

      return { value: piece === 'models-one.md' ? 'Every agent runs on <model>.' : `piece ${piece} at <plugin root>${seen.protocol}` }
    }
    if (e.path.endsWith('village-routing.md')) {
      if (seen.routing === undefined) throw new Error('no such file')

      return { value: seen.routing }
    }
    if (!e.path.endsWith('.claude/village.json') || seen.config === undefined) throw new Error('no such file')

    return { value: seen.config }
  })
  on('audio.play', (_, e) => {
    if (e.clip.base64 === ALL_DONE.base64) seen.played++

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.register', (_, e) => ({ value: { agent: `village:${e.name}` } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__village__${e.name}` } }))
  on('agent.list', () => {
    if (seen.rosterFails) throw new Error('no roster')

    return { value: seen.roster }
  })
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('tool.call', async (_, e) => {
    if (e.tool === 'AskUserQuestion') await seen.hold
    seen.ran.push(e.tool)
    if (e.tool === 'TaskCreate') return { result: { task: { id: seen.nextId ?? e.subject, subject: e.subject } } }
    if (e.tool === 'TaskUpdate' && seen.error) return { result: { success: false, taskId: e.taskId, updatedFields: [], error: seen.error } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } }
    if (e.tool === 'TaskList') return { result: { tasks: seeded } }

    return { result: {} }
  })

  return seen
}

const toggleLead = ($: Test[0], origin: PromptOrigin = { kind: 'composer' }) =>
  $.command.run({ command: 'village', args: 'lead', origin, presentation: PRESENTATION })
const create = ($: Test[0], subject: string) => $.tool.call({ tool: 'TaskCreate', subject, description: '' })
const set = ($: Test[0], taskId: string, patch: { status?: Row['status'] | 'deleted'; owner?: string; metadata?: {} }, agentId?: string) =>
  $.tool.call({ tool: 'TaskUpdate', taskId, ...patch, ...(agentId && { agentId }) })
const verify = ($: Test[0], taskId: string, evidence: string | null) => set($, taskId, { metadata: { verified: evidence } })
const board = (seen: { team?: Team }) => {
  const cols = columns(seen.team!)

  return { checking: cols.checking.map(c => c.text), done: cols.done.map(c => c.text) }
}
const CONFIG = '.claude/village.json'
const TITLES = [
  'Project instructions come first.',
  'Plan in batches.',
  'Pick the model for the task.',
  'Name agents from the pool.',
  'Shut teammates down by message.',
  'Teammates ask you first.',
  'Know what new work is for.',
  'Check every task before closing it.',
  "Replace, don't correct, an agent that has gone wrong.",
  'Meet when work collides.',
  'Keep your context lean.',
  'Write down what you decide.',
]
const STRIKES = TITLES[8]!
const MEETINGS = TITLES[9]!
const LEAN = TITLES[10]!
const without = (...gone: string[]) => TITLES.filter(t => !gone.includes(t))
const lines = (text: string) => text.split('\n').flatMap(line => (/^\d+\. /.test(line) ? [line] : []))
const titles = (text: string) => lines(text).map(line => /^\d+\. (.+?\.) /.exec(line)![1]!)
const numbers = (text: string) => lines(text).map(line => Number(/^(\d+)\./.exec(line)![1]))
type Session = ReturnType<typeof mock.session>
const rowTexts = (session: Session) => session.appended().flatMap(row => row.message.content.flatMap(b => (b.type === 'text' ? [String(b.text)] : [])))
const spawn = ($: Test[0], input: object) =>
  $.agent.spawn({ tool_use_id: 'x', prompt: 'p', description: 'Fix the parser', subagentType: 'implementer', parentModel: 'opus', background: false, fork: false, ...input } as Parameters<typeof $.agent.spawn>[0])

test('the switch sends the rules to the lead once, again after a compaction, and answers only the person', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  const history = { rules: false }
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({
    value: [{ role: 'user' as const, content: [{ type: 'text' as const, text: history.rules ? `<system-reminder>\n${String(session.appended()[0]?.message.content.find(b => b.type === 'text')?.text)}\n</system-reminder>` : 'hi' }] }],
  }))
  const measure = () => $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  const sent = () => session.appended().flatMap(row => row.message.content.flatMap(b => (b.type === 'text' ? [String(b.text).split('\n')[0]] : [])))
  await $.session.start(START)
  await measure()
  expect(sent()).toEqual([])

  expect((await toggleLead($)).text).toBe('Lead rules on.')
  expect(sent()).toEqual(['# Village rules'])
  expect(session.appended().every(row => row.agentId === undefined)).toBe(true)
  history.rules = true
  await measure()
  await $.session.start(START)
  expect(sent()).toEqual(['# Village rules'])

  history.rules = false
  await measure()
  expect(sent()).toEqual(['# Village rules', SUPERSEDES])

  await toggleLead($, { kind: 'plugin', name: 'village' })
  await toggleLead($, { kind: 'sdk' })
  expect(seen.team!.leadRules).toBe(true)

  await toggleLead($, { kind: 'bridge' })
  await measure()
  expect(sent()).toEqual(['# Village rules', SUPERSEDES, OFF])
  expect(seen.logged).toEqual(['lead rules on', 'watchdog re-armed after a reload, every 10 minutes', 'lead rules restored', 'lead rules off'])
})

test('rules that change while the lead holds them come as one note of the changed sections, not a second copy', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  const history = { kept: true }
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({
    value: history.kept ? rowTexts(session).map(text => ({ role: 'user' as const, content: [{ type: 'text' as const, text: `<system-reminder>\n${text}\n</system-reminder>` }] })) : [],
  }))
  const measure = () => $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  seen.protocol = '\nAnswer lower findings later.'
  await $.session.start(START)
  await toggleLead($)
  await measure()
  expect(rowTexts(session)).toHaveLength(1)

  seen.protocol = '\nAnswer lower findings before the PR merges.'
  await $.session.start(START)
  await measure()
  await measure()
  const rows = rowTexts(session)
  expect(rows).toHaveLength(2)
  expect(rows[1]).not.toContain('# Village rules')
  expect(rows[1]).toContain('From team.md:\n\npiece team.md at /')
  expect(rows[1]).toContain('Answer lower findings before the PR merges.')
  expect(rows[1]).not.toContain('Answer lower findings later.')
  expect(rows[1]).not.toContain('Plan in batches.')

  seen.protocol += '\nAnswer every finding.'
  await measure()
  await measure()
  expect(rowTexts(session)).toHaveLength(3)
  expect(rowTexts(session)[2]).toContain('Answer lower findings before the PR merges.\nAnswer every finding.')

  history.kept = false
  await measure()
  expect(rowTexts(session)).toHaveLength(4)
  expect(rowTexts(session)[3]!.split('\n')[0]).toBe(SUPERSEDES)
  expect(rowTexts(session)[3]).toContain('# Village rules')
  expect(rowTexts(session)[3]).toContain('Answer every finding.')
  expect(seen.logged.filter(l => /^lead rules (changed|restored)/.test(l))).toEqual(['lead rules changed: note sent', 'lead rules changed: note sent', 'lead rules restored'])
})

test('a note carries each changed section whole under its piece and headings, and none when sections move', () => {
  const rules = (review: string, codex: string) => rulesFor(DEFAULTS, '/repo', `From review.md:\n\n${review}\n\nFrom codex.md:\n\n${codex}`)
  const HEAD =
    'The Village rules changed. Each section below replaces only the text directly under its last heading in the rules above. The file and headings before that only say where it sits, and everything else stays in force.'
  expect(rulesNote(rules('a', 'b'), rules('a', 'b\n\n'))).toBe('')
  expect(rulesNote(rules('Answer.\nWait.', 'Run.'), rules('Answer.', 'Run.\nWait.'))).toBe(`${HEAD}\n\nFrom review.md:\n\nAnswer.\n\nFrom codex.md:\n\nRun.\nWait.`)
  const steps = (body: string) => rules('a', `## Setup\n\n${body}\n\n## Holder\n\n- Run gates.`)
  expect(rulesNote(steps('1. Pull.\n2. Branch.'), steps('1. Pull.\n2. Check.\n3. Branch.'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n## Setup\n\n1. Pull.\n2. Check.\n3. Branch.`)
  expect(rulesNote(steps('Pull.\nPush.'), steps('Push.\nPull.'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n## Setup\n\nPush.\nPull.`)
  const fenced = (cmd: string) => rules('a', `## Calling\n\n\`\`\`\n# a comment\n${cmd}\n\`\`\`\n\nFrom the top.`)
  expect(rulesNote(fenced('run'), fenced('go'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n## Calling\n\n\`\`\`\n# a comment\ngo\n\`\`\`\n\nFrom the top.`)
  expect(rulesNote(rules('a', '```\nFrom Codex:\n```\n- Wait.'), rules('a', '```\nFrom Codex:\n```'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n\`\`\`\nFrom Codex:\n\`\`\``)
  expect(rulesNote(rules('a', '## Reviews\n\n### Unavailable\n\n- Say so.\n\n## Holder'), rules('a', '## Reviews\n\n## Holder\n\n### Unavailable\n\n- Say so.'))).toBeUndefined()
  expect(rulesNote(rules('a', '## One\n\nx'), rules('a', '## One\n\nx\n\n## Two\n\ny'))).toBeUndefined()
  expect(rulesNote(rules('a', '## Checks\n\nx\n\n## Checks\n\ny'), rules('a', '## Checks\n\nx\n\n## Checks\n\nz'))).toBeUndefined()
  const tilde = (cmd: string) => rules('a', `## Calling\n\n~~~sh\n# a comment\n${cmd}\n~~~`)
  expect(rulesNote(tilde('run'), tilde('go'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n## Calling\n\n~~~sh\n# a comment\ngo\n~~~`)
  const indented = (cmd: string) => rules('a', `## Calling\n\n  \`\`\`\n  # a comment\n  ${cmd}\n  \`\`\``)
  expect(rulesNote(indented('run'), indented('go'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n## Calling\n\n  \`\`\`\n  # a comment\n  go\n  \`\`\``)
  const block = (cmd: string) => rules('a', `## Calling\n\n    ${cmd}\n    wait`)
  expect(rulesNote(block('run'), block('go'))).toBe(`${HEAD}\n\nFrom codex.md:\n\n## Calling\n\n    go\n    wait`)
  expect(rulesNote(rules('a', 'b'), rulesFor({ ...DEFAULTS, meetings: false }, '/repo', 'From review.md:\n\na\n\nFrom codex.md:\n\nb'))).toContain('# Village rules')
})

test('rules the lead holds with no record, as after the reload that first ships the record, are not sent again', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  seen.noRecord = true
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: rowTexts(session).map(text => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] })) }))
  const measure = () => $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  seen.protocol = '\nAnswer later.'
  await $.session.start(START)
  await toggleLead($)
  seen.noRecord = false
  await measure()
  expect(rowTexts(session)).toHaveLength(1)

  seen.protocol = '\nAnswer now.'
  await measure()
  expect(rowTexts(session)).toHaveLength(2)
  expect(rowTexts(session)[1]).toMatch(/^The Village rules changed\./)
})

test('an edit that only adds or drops blank lines between sections sends nothing', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: rowTexts(session).map(text => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] })) }))
  const measure = () => $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  seen.protocol = '\nPull.'
  await $.session.start(START)
  await toggleLead($)
  seen.protocol = '\nPull.\n\n'
  await measure()
  await measure()
  expect(rowTexts(session)).toHaveLength(1)
  expect(seen.logged.filter(l => /^lead rules (changed|restored)/.test(l))).toEqual([])
})

test('a change no note can show, such as a section that moves, sends the whole row again', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: rowTexts(session).map(text => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] })) }))
  seen.protocol = '\n## Setup\nPull.'
  await $.session.start(START)
  await toggleLead($)
  seen.protocol = '\n## Branches\nPull.'
  await $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  expect(rowTexts(session)).toHaveLength(2)
  expect(rowTexts(session)[1]!.split('\n')[0]).toBe(SUPERSEDES)
  expect(rowTexts(session)[1]).toContain('## Branches\nPull.')
})

test('rules a compaction dropped that cannot be re-sent are logged as not delivered', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: [] }))
  on('session.append', () => ({ deny: 'turn running' }))
  await $.session.start(START)
  await toggleLead($)
  await $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  expect(seen.logged).toEqual(['lead rules on', 'lead rules not sent: turn running', 'lead rules not delivered: turn running'])
})

test('rules that stay undeliverable are logged as not delivered once', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: [] }))
  on('session.append', () => ({ deny: 'turn running' }))
  await $.session.start(START)
  await toggleLead($)
  for (const percent of [10, 11]) {
    await $.session.measure({ context: { window: 200_000, percent }, rateLimits: [], changed: ['context'] })
    await clock.advance(1000)
  }
  expect(seen.logged.filter(l => l.includes('not delivered'))).toHaveLength(1)
})

test("a teammate's completed task waits in CHECKING until the lead verifies it", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')

  await set($, 'hero', { status: 'completed' }, 'impl-1')
  expect(board(seen)).toEqual({ checking: ['hero'], done: [] })

  await verify($, 'hero', '12 of 12 tests pass')
  expect(board(seen)).toEqual({ checking: [], done: ['hero'] })
  expect(seen.team!.tasks.hero!.verified).toEqual({ evidence: '12 of 12 tests pass' })
  expect(seen.logged.filter(line => !line.includes('played') && !line.startsWith('run summary written') && !line.startsWith('done-check off'))).toEqual(['lead rules on', 'verified hero: 12 of 12 tests pass', 'All done: 1 of 1 checked, <1 min, 0 workers, asked you never'])
})

test('a teammate setting verified, or null, is refused and the task stays put', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  seen.ran.length = 0

  for (const verified of ['done', null]) {
    expect((await set($, 'hero', { metadata: { verified } }, 'impl-1')).deny).toBe(REFUSAL)
    expect((await $.tool.call({ tool: 'TaskCreate', subject: 'x', description: '', metadata: { verified }, agentId: 'impl-1' })).deny).toBe(REFUSAL)
  }
  expect(seen.ran).toEqual([])
  expect(board(seen)).toEqual({ checking: ['hero'], done: [] })
})

test('a reopened task, or one the lead unverifies, goes back through CHECKING', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', metadata: { verified: 'review approved' } })
  expect(board(seen)).toEqual({ checking: [], done: ['hero'] })

  await set($, 'hero', { status: 'in_progress' })
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  expect(board(seen)).toEqual({ checking: ['hero'], done: [] })

  await verify($, 'hero', 'checked again')
  await verify($, 'hero', null)
  expect(board(seen)).toEqual({ checking: ['hero'], done: [] })
})

test('a task counts each time it goes from done back to not done', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed' })
  await set($, 'hero', { status: 'in_progress' })
  await set($, 'hero', { status: 'in_progress' })
  await set($, 'hero', { status: 'completed' })
  await set($, 'hero', { status: 'pending' })
  expect(seen.team?.tasks.hero?.reopened).toBe(2)
  expect(columns(seen.team!).todo[0]?.reopened).toBe(2)
})

test('a TaskList re-seed of a reused id does not count as a reopen', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = [{ id: 'old', subject: 'old', status: 'completed' }]
  const seen = engine(on, rows)
  await $.session.start(START)
  rows[0] = { id: 'old', subject: 'new', status: 'pending' }
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team?.tasks.old?.state).toBe('todo')
  expect(seen.team?.tasks.old?.reopened).toBeUndefined()
})

test('verified on an unfinished task is ignored', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'in_progress' })
  await verify($, 'hero', 'too early')
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  expect(board(seen)).toEqual({ checking: ['hero'], done: [] })
})

test('a seeded completed task is DONE, and a CHECKING task stays there over a reload', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = [{ id: 'old', subject: 'old', status: 'completed' }]
  const seen = engine(on, rows)
  await $.session.start(START)
  await toggleLead($)
  expect(board(seen)).toEqual({ checking: [], done: ['old'] })

  await create($, 'hero')
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  rows.push({ id: 'hero', subject: 'hero', status: 'completed' })
  await $.session.start(START)
  expect(board(seen)).toEqual({ checking: ['hero'], done: ['old'] })
})

test('with lead rules off a completed task is DONE, and stays DONE when it is switched on', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  expect(columns(seen.team!).checking).toEqual([])
  expect(columns(seen.team!).done.map(c => c.text)).toEqual(['hero'])

  await toggleLead($)
  expect(board(seen)).toEqual({ checking: [], done: ['hero'] })
})

test('the count and the chime wait for verification', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'sound', origin: { kind: 'composer' }, presentation: PRESENTATION })
  await toggleLead($)
  for (const id of ['a', 'b', 'c']) await create($, id)
  for (const id of ['a', 'b', 'c']) await set($, id, { status: 'completed' }, 'impl-1')
  await verify($, 'a', 'ok')
  expect(ticker(seen.team!, true, 80)[0]!.text).toContain('1 of 3')

  await verify($, 'b', 'ok')
  expect(seen.played).toBe(0)
  await verify($, 'c', 'ok')
  expect(seen.played).toBe(1)
})

test('verifying a task the engine has already cleared still moves it to DONE, and the chime plays on the last one', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'sound', origin: { kind: 'composer' }, presentation: PRESENTATION })
  await toggleLead($)
  for (const id of ['a', 'b']) await create($, id)
  for (const id of ['a', 'b']) await set($, id, { status: 'completed' }, 'impl-1')
  await verify($, 'a', 'ok')
  seen.error = 'Task not found'

  const ran = await verify($, 'b', 'tests pass')
  expect(ran.result).toMatchObject({ success: true })
  expect(ran.context?.[0]).toBe(CLEARED)
  expect(board(seen)).toEqual({ checking: [], done: ['a', 'b'] })
  expect(seen.logged).toContain('verified b: tests pass')
  expect(seen.played).toBe(1)
})

test('a verify for a task the model does not hold changes nothing', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  seen.error = 'Task not found'
  const before = JSON.stringify(seen.team)

  const ran = await verify($, 'zzz', 'ok')
  expect(ran.result).toMatchObject({ success: false })
  expect(JSON.stringify(seen.team)).toBe(before)
})

test('on a cleared task, other errors, an unverify and a reopen pass through unchanged', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed' }, 'impl-1')
  await verify($, 'a', 'ok')
  const before = JSON.stringify(seen.team)

  seen.error = 'Task not found'
  for (const ran of [await verify($, 'a', null), await set($, 'a', { status: 'in_progress', metadata: { verified: 'x' } })]) {
    expect(ran.result).toMatchObject({ success: false })
  }
  seen.error = 'disk full'
  await set($, 'a', { status: 'pending' })
  expect((await verify($, 'b', 'ok')).result).toMatchObject({ success: false })
  expect(board(seen)).toEqual({ checking: [], done: ['a'] })
  expect(JSON.stringify(seen.team!.tasks.a)).toBe(JSON.stringify(JSON.parse(before).tasks.a))
  await create($, 'b')
  await set($, 'b', { status: 'completed' }, 'impl-1')
  expect((await verify($, 'b', 'ok')).result).toMatchObject({ success: false, error: 'disk full' })
  expect(seen.logged.filter(l => l.startsWith('verify failed'))).toEqual(['verify failed: b: disk full', 'verify failed: b: disk full'])
})

test('the team-idle item counts the tasks still unchecked while leadRules', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await create($, 'b')
  await set($, 'a', { status: 'completed', owner: 'impl-1' })
  await set($, 'b', { status: 'completed', owner: 'impl-1' })
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't0', reason: 'answer' })
  expect(seen.team!.needsYou.map(n => n.text)).toEqual(['2 unchecked · team is waiting for you'])
  expect(fit(seen.team!.needsYou[0]!.text, 14)).toBe('2 unchecked ·…')
})

test('a task created with an id the engine reused after clearing starts fresh', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed', metadata: { verified: 'ok' } })
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1' })

  await create($, 'a')
  expect(seen.team!.tasks.a).toEqual({ id: 'a', subject: 'a', state: 'todo' })
})

test('a reused id moves its old unverified task aside, so it stays in CHECKING', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'completed', agentId: 'impl-1' })

  await create($, 'a')
  expect(seen.team!.tasks.a).toEqual({ id: 'a', subject: 'a', state: 'todo' })
  expect(seen.team!.tasks['a~1']).toMatchObject({ id: 'a~1', subject: 'a', owner: 'impl-1', state: 'done' })
  expect(board(seen)).toEqual({ checking: ['a'], done: [] })
})

test('a TaskList row that reuses the id of an unchecked task moves the old one aside', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = []
  const seen = engine(on, rows)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed', owner: 'impl-1' }, 'impl-1')

  rows.push({ id: 'a', subject: 'next', status: 'pending' })
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks.a).toEqual({ id: 'a', subject: 'next', state: 'todo' })
  expect(seen.team!.tasks['a~1']).toMatchObject({ id: 'a~1', subject: 'a', owner: 'impl-1', state: 'done' })
  expect(board(seen)).toEqual({ checking: ['a'], done: [] })
})

test('a TaskList row with the same subject moves the task without an archive copy or a reopen count', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = []
  const seen = engine(on, rows)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed', owner: 'impl-1' }, 'impl-1')

  rows.push({ id: 'a', subject: 'a', status: 'in_progress' })
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks['a~1']).toBeUndefined()
  expect(seen.team!.tasks.a).toMatchObject({ id: 'a', subject: 'a', state: 'doing' })
  expect(seen.team!.tasks.a?.reopened).toBeUndefined()
})

test('a reused id arriving done with a new subject does not inherit the old reopen count', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = []
  const seen = engine(on, rows)
  await $.session.start(START)
  await create($, 'a')
  await set($, 'a', { status: 'completed' })
  await set($, 'a', { status: 'in_progress' })
  await set($, 'a', { status: 'completed' })
  expect(seen.team!.tasks.a?.reopened).toBe(1)
  rows.push({ id: 'a', subject: 'next', status: 'completed' })
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks.a?.reopened).toBeUndefined()
})

test('a reused id keeps the old reopen count off the new task', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = []
  const seen = engine(on, rows)
  await $.session.start(START)
  await toggleLead($)
  for (const evidence of [undefined, 'checked']) {
    const id = evidence ? 'b' : 'a'
    await create($, id)
    await set($, id, { status: 'completed' })
    await set($, id, { status: 'in_progress' })
    await set($, id, { status: 'completed', ...(evidence && { metadata: { verified: evidence } }) })
    rows.push({ id, subject: 'next', status: 'pending' })
  }
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks['a~1']?.reopened).toBe(1)
  expect(seen.team!.tasks.a?.reopened).toBeUndefined()
  expect(seen.team!.tasks.b?.reopened).toBeUndefined()
})

test("a late verify on a reused id reaches the archived task and leaves the new one alone", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed' }, 'impl-1')
  await create($, 'a')

  await verify($, 'a', 'checked late')
  expect(seen.team!.tasks.a).toEqual({ id: 'a', subject: 'a', state: 'todo' })
  expect(seen.team!.tasks['a~1']!.verified).toEqual({ evidence: 'checked late' })
  expect(seen.logged).toContain('verified a: checked late')
  expect(board(seen)).toEqual({ checking: [], done: ['a'] })
})

const pane = (bodyColumns: number, bodyRows = 20) =>
  ({
    plugin: 'village',
    component: 'Pane',
    requestId: 'village',
    surface: 'terminal',
    props: { title: 'Village', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows }, view: {} },
  }) as const
const texts = async ($: Test[0], cols: number) => {
  const ui = await $.ui.mount(pane(cols))
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found.map(n => n.children.join('')).join('\n')
}

test('wide subjects on the card are measured in columns, so they fit whole and the owners line up', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  for (const subject of ['ab', '日本語']) await create($, subject)
  for (const subject of ['ab', '日本語']) {
    await set($, subject, { status: 'completed', owner: 'impl-1' })
    await verify($, subject, 'ok')
  }

  const card = (await texts($, 80)).split('\n').filter(l => l.startsWith('✓'))
  expect(card).toEqual(['✓ ab     [object Object]', '✓ 日本語 [object Object]'])
})

test('a subject too long for the card is cut with an ellipsis, not dropped', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'Confirm the harvest test exists')
  await set($, 'Confirm the harvest test exists', { status: 'completed', owner: 'impl-1' })
  await verify($, 'Confirm the harvest test exists', 'ok')

  const card = (await texts($, 69)).split('\n').filter(l => l.startsWith('✓'))
  expect(card).toEqual(['✓ Confirm the harvest test ex… [object Object]'])
})

test('an empty subject leaves just the owner on the card', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, '')
  await set($, '', { status: 'completed', owner: 'impl-1' })
  await verify($, '', 'ok')

  const card = (await texts($, 80)).split('\n').filter(l => l.startsWith('✓'))
  expect(card).toEqual(['✓ [object Object]'])
})

test('a task with no owner shows nobody on the card', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed' })
  await verify($, 'hero', 'ok')

  const ui = await $.ui.mount(pane(80))
  expect(await ui.find({ type: 'Text', text: 'nobody' })).toBeDefined()
  await ui.unmount()
})

test('a card too narrow for any subject drops the subject column but keeps the owner', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'Confirm the harvest test exists')
  await set($, 'Confirm the harvest test exists', { status: 'completed', owner: 'impl-1' })
  await verify($, 'Confirm the harvest test exists', 'ok')

  const card = (await texts($, 42)).split('\n').filter(l => l.startsWith('✓'))
  expect(card).toEqual(['✓ [object Object]'])
})

test('the last verification shows the harvest bow card with the counts, and a new task brings the board back', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await create($, 'copy')
  await clock.advance(18 * 60_000)
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await set($, 'copy', { status: 'completed', owner: 'impl-2' })
  await verify($, 'hero', 'ok')
  expect(await texts($, 80)).toContain('TO DO')
  expect(seen.logged.filter(l => l.startsWith('All done'))).toEqual([])
  await verify($, 'copy', 'ok')

  const card = await texts($, 80)
  expect(card).toContain('• Harvest home · 2 of 2')
  expect(card).toContain('both checked')
  expect(card).toMatch(/18 min/)
  expect(card).not.toMatch(/failed|dropped|still open/)
  expect(seen.logged.filter(l => l.startsWith('All done'))).toEqual(['All done: 2 of 2 checked, 18 min, 2 workers, asked you never'])

  await create($, 'more')
  expect(await texts($, 80)).toContain('TO DO')
})

test('the harvest writes the run summary once, logs its path, and the card button copies it', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: undefined } as never
  })
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await clock.advance(5 * 60_000)
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  expect(seen.written.filter(([path]) => path.includes('/runs/'))).toEqual([])
  await verify($, 'hero', '3 of 3 tests pass  ')

  expect(seen.written.map(([path]) => path)).toEqual([expect.stringMatching(/gitignore$/), expect.stringMatching(/runs/)])
  const [path, text] = seen.written[1]!
  expect(path).toMatch(/\.village\/runs\/\d{4}-\d\d-\d\d-\d{6}\.md$/)
  expect(text).toContain('Duration: 5 min')
  expect(text).toContain('- hero (impl-1): 3 of 3 tests pass\n')
  expect(text).toMatch(/\n$/)
  expect(text).not.toMatch(/ \n/)
  expect(seen.logged.filter(l => l.startsWith('run summary written: '))).toHaveLength(1)
  expect(copied).toEqual([])

  const ui = await $.ui.mount(pane(80))
  await ui.press({ key: 'copy-summary' })
  await ui.unmount()
  expect(copied).toEqual([text])
})

async function oneRun($: Test[0]) {
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
}

test('the harvest logs the teammates still alive after the summary', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.roster = [
    agentInfo({ id: 'a1', teammateId: 'smith@t', name: 'smith', status: 'idle', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'a2', teammateId: 'baker@t', name: 'baker', status: 'running', type: 'teammate', description: 'x' }),
  ]
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual(['harvest: still alive: smith (idle), baker (running)'])
  const summary = seen.logged.findIndex(l => l.startsWith('All done:'))
  expect(seen.logged[summary + 1]).toBe('harvest: still alive: smith (idle), baker (running)')
})

test('a pane teammate is logged as unchecked instead of alive', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.roster = [agentInfo({ id: 'baker@t', teammateId: 'baker@t', name: 'baker', status: 'idle', type: 'teammate', description: 'x' })]
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual(['harvest: unchecked in panes: baker (idle)'])
})

test('the harvest leaves a failed pane teammate out of the unchecked line', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.roster = [
    agentInfo({ id: 'smith@t', teammateId: 'smith@t', name: 'smith', status: 'failed', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'baker@t', teammateId: 'baker@t', name: 'baker', status: 'idle', type: 'teammate', description: 'x' }),
  ]
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual(['harvest: unchecked in panes: baker (idle)'])
})

test('a mixed roster logs live in-process and unchecked pane teammates separately', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.roster = [
    agentInfo({ id: 'baker@t', teammateId: 'baker@t', name: 'baker', status: 'idle', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'a1', teammateId: 'smith@t', name: 'smith', status: 'running', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'a2', teammateId: 'tanner@t', name: 'tanner', status: 'completed', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'a3', name: 'scout', status: 'running', type: 'Explore', description: 'x' }),
  ]
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual([
    'harvest: still alive: smith (running)',
    'harvest: unchecked in panes: baker (idle)',
  ])
})

test('the harvest leaves failed, killed and completed teammates out of the log', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.roster = [
    agentInfo({ id: 'a1', teammateId: 'smith@t', name: 'smith', status: 'failed', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'a2', teammateId: 'baker@t', name: 'baker', status: 'killed', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'a3', teammateId: 'tanner@t', name: 'tanner', status: 'completed', type: 'teammate', description: 'x' }),
  ]
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual([])
})

test('the harvest skips the roster log when the roster is empty', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual([])
})

test('the harvest leaves a running subagent without a teammate ID out of the log', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.roster = [agentInfo({ id: 'a1', name: 'smith', status: 'running', type: 'Explore', description: 'x' })]
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual([])
})

test('a reopened run logs its live teammates once', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  seen.roster = [agentInfo({ id: 'a1', teammateId: 'smith@t', name: 'smith', status: 'idle', type: 'teammate', description: 'x' })]
  await oneRun($)
  await clock.advance(1000)
  await set($, 'hero', { status: 'in_progress' })
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  await verify($, 'hero', 'again')
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual(['harvest: still alive: smith (idle)'])
})

test('a fresh lead does not repeat the roster logs for a reopened run', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  seen.roster = [
    agentInfo({ id: 'a1', teammateId: 'smith@t', name: 'smith', status: 'running', type: 'teammate', description: 'x' }),
    agentInfo({ id: 'baker@t', teammateId: 'baker@t', name: 'baker', status: 'idle', type: 'teammate', description: 'x' }),
  ]
  let reloaded = false
  const reloadedLines: string[] = []
  const modelMatcher = { plugin: 'village', key: 'model' } as const
  // Run a fresh lead's model hook on the reopened run's writes.
  registerLeadRules(((event: string, _matcher: unknown, hook?: MatchedHook<'state.set', typeof modelMatcher>) => {
    if (event === 'state.set' && hook) {
      return on('state.set', modelMatcher, ($, e, next) => reloaded ? hook({
        ...$,
        agent: { ...$.agent, list: async () => seen.roster },
        ui: { ...$.ui, log: text => { reloadedLines.push(text) } },
      }, e, next) : next(e))
    }

    return { catch: () => {} }
  }) as On)

  await oneRun($)
  const firstLines = seen.logged.filter(l => l.startsWith('harvest:'))
  expect(firstLines.length).toBeGreaterThan(0)
  await clock.advance(1000)
  await set($, 'hero', { status: 'in_progress' })
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  reloaded = true
  await verify($, 'hero', 'again')
  expect(reloadedLines.some(l => l.startsWith('All done:'))).toBe(true)
  expect(reloadedLines.filter(l => l.startsWith('harvest:'))).toEqual([])
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual(firstLines)
})

test('a failed roster read skips the harvest log and still writes the run summary', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.rosterFails = true
  await oneRun($)
  expect(seen.logged.filter(l => l.startsWith('harvest:'))).toEqual([])
  expect(seen.written.at(-1)?.[0]).toMatch(/\.village\/runs\/.*\.md$/)
})

test('the written run summary puts the session cost after the duration', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await oneRun($)
  expect(seen.written.at(-1)?.[1]).toMatch(/\nDuration: [^\n]+\nCost: \$1\.50 \(session total\)\n/)
})

test('a reopened run refreshes its cost even when the run summary rewrite fails', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  await oneRun($)
  expect(seen.team!.run!.cost).toBe(1.5)
  seen.refuse = seen.team!.run!.path!
  seen.usage = { usd: 2.75 }

  for (const [evidence, cost] of [['second check', 2.75], ['third check', undefined]] as const) {
    seen.usageFails = cost === undefined
    await clock.advance(60_000)
    await set($, 'hero', { status: 'in_progress' })
    await set($, 'hero', { status: 'completed' }, 'impl-1')
    await verify($, 'hero', evidence)
    expect(seen.logged.at(-1)).toMatch(/^run summary not written: /)
    expect(seen.team!.run!.cost).toBe(cost)
  }
})

test('a failed usage read still writes and logs the run summary with no cost line', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.usageFails = true
  await oneRun($)
  const [path, text] = seen.written.at(-1)!
  expect(path).toMatch(/\.village\/runs\/.*\.md$/)
  expect(text).not.toContain('\nCost:')
  expect(seen.logged.filter(l => l.startsWith('run summary written: '))).toHaveLength(1)
})

test('the written run summary leaves out the cost when the host has no ledger', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.usage = undefined
  await oneRun($)
  expect(seen.written.at(-1)![1]).not.toContain('\nCost:')
})

const earlier = (n: number, extra: string[] = []) => [...Array.from({ length: n }, (_, i) => `run-${i}.md`), ...extra]

test('the first run in a project with no runs folder reads first harvest, and the run summary header carries the number', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: undefined } as never
  })
  await oneRun($)
  expect(seen.team!.run!.number).toBe(1)
  expect(await texts($, 80)).toContain('first harvest ★')
  const text = seen.written[1]![1]
  expect(text).toMatch(/^# Run summary no\. 1: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\n/)
  const ui = await $.ui.mount(pane(80))
  await ui.press({ key: 'copy-summary' })
  await ui.unmount()
  expect(copied).toEqual([text])
})

test('a milestone run reads harvest no. N with a star', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.runs = earlier(24)
  await oneRun($)
  expect(seen.team!.run!.number).toBe(25)
  expect(await texts($, 80)).toContain('harvest no. 25 ★')
  expect(seen.written[1]![1]).toMatch(/^# Run summary no\. 25: /)
})

test('a run reopened after the harvest and verified again keeps its number', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  seen.runs = earlier(3)
  await oneRun($)
  seen.runs.push('run-3.md')
  await clock.advance(1000)
  await set($, 'hero', { status: 'in_progress' })
  await set($, 'hero', { status: 'completed' }, 'impl-1')
  await verify($, 'hero', 'again')
  expect(seen.team!.run!.number).toBe(4)
  expect(seen.written.at(-1)![1]).toMatch(/^# Run summary no\. 4: /)
  expect(new Set(seen.written.map(([path]) => path).filter(path => path.includes('/runs/'))).size).toBe(1)
})

test('a plain run reads harvest no. N with no star, and only .md files are counted', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.runs = earlier(6, ['notes.txt'])
  await oneRun($)
  const card = await texts($, 80)
  expect(card).toContain('harvest no. 7')
  expect(card).not.toContain('★')
})

test('a runs folder that cannot be listed still shows the card and writes the run summary, without a number', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.runs = []
  seen.listFails = true
  await oneRun($)
  expect(seen.team!.run!.number).toBeUndefined()
  const card = await texts($, 80)
  expect(card).toContain('• Harvest home · 1 of 1')
  expect(card).not.toMatch(/harvest no|first harvest/)
  expect(seen.written[1]![1]).toMatch(/^# Run summary: \d{4}/)
  expect(seen.logged.filter(l => l.startsWith('run summary written: '))).toHaveLength(1)
})

test('the card is framed in success from 60 columns, and plain below', async ($, on) => {
  mock.clock(on)
  engine(on)
  await oneRun($)
  const frames = async (cols: number) => {
    const ui = await $.ui.mount(pane(cols))
    const boxes = await ui.findAll({ type: 'Box' })
    await ui.unmount()

    return boxes.filter(b => b.props.borderStyle === 'round').map(b => b.props.borderColor)
  }
  expect(await frames(100)).toEqual(['success'])
  expect(await frames(60)).toEqual(['success'])
  expect(await frames(59)).toEqual([])
  expect(await texts($, 60)).toMatch(/THE RUN/)
  expect(await texts($, 60)).toContain('first harvest ★')
})

test('the run summary keeps .village out of the repo with a .gitignore, once', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  expect(seen.written[0]![0]).toMatch(/\/\.village\/\.gitignore$/)
  expect(seen.written[0]![1]).toBe('*\n')

  await create($, 'more')
  await set($, 'more', { status: 'completed', owner: 'impl-1' })
  await verify($, 'more', 'ok')
  expect(seen.written.filter(([path]) => path.endsWith('.gitignore'))).toHaveLength(1)
})

test('the run summary, its numbering and its .gitignore sit under the main checkout, not the session root', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.repo = { root: '/main', remote: null, internal: false, name: null }
  seen.runs = ['2026-01-01-000000.md']
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  expect(seen.written.map(([path]) => path).filter(path => !/\/[A-Z]+\.md$/.test(path))).toEqual(['/main/.village/.gitignore', expect.stringMatching(/^\/main\/\.village\/runs\/.*\.md$/)])
  expect(seen.listed).toEqual(['/main/.village/runs'])
  expect(seen.written.find(([path]) => path.includes('/runs/'))![1]).toContain('# Run summary no. 2')
})

test('a .gitignore that cannot be written still logs that the run summary was not written', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.refuse = '.gitignore'
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  expect(seen.logged.filter(l => l.startsWith('run summary not written: '))).toHaveLength(1)
})

test('the run summary names a worker that left the village before the harvest, and the button copies what was written', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: undefined } as never
  })
  const worker = (status: AgentInfo['status']): AgentInfo => agentInfo({ id: 'impl-1', teammateId: 'impl-1@team', name: 'impl-1', description: 'builds the hero', type: 'teammate', status })
  seen.roster = [worker('running')]
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  seen.roster = [worker('completed')]
  await clock.advance(30_000)
  expect(seen.team!.agents['impl-1']?.left).toBe(true)
  await verify($, 'hero', 'ok')

  const text = seen.written[1]![1]
  expect(text).toContain('- impl-1: builds the hero')
  expect(text).toContain('- hero (impl-1): ok')
  const ui = await $.ui.mount(pane(80))
  await ui.press({ key: 'copy-summary' })
  await ui.unmount()
  expect(copied).toEqual([text])
})

test('a deleted task adds dropped to the card, a narrow card keeps THE RUN, and a team-idle item does not count as asking you', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('turn.complete', () => ({ text: '' }))
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await create($, 'gone')
  await set($, 'gone', { status: 'deleted' })
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't0', reason: 'answer' })
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })

  const wide = await texts($, 80)
  expect(wide).toMatch(/dropped/)
  expect(wide).toMatch(/asked you\s+never/)
  expect(wide).not.toMatch(/still open/)
  expect(wide).toContain('impl-1')
  expect(wide).toContain('hero')
  const narrow = await texts($, 34)
  expect(narrow).toContain('THE RUN')
  expect(narrow).not.toContain('hero')
  expect(seen.team!.run!.dropped).toBe(1)
})

test('a run that ends normally reads asked you never, with no team-idle item for the turn that ended it', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  on('turn.complete', () => ({ text: '' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })

  expect(seen.team!.needsYou).toEqual([])
  const card = await texts($, 80)
  expect(card).toMatch(/asked you\s+never/)
  expect(card).not.toMatch(/still open/)

  await clock.advance(60_000)
  await $.turn.start({ text: 'thanks', turnId: 't2' })
  await $.turn.complete({ answer: 'done', durationMs: 1_000, isAborted: false, turnId: 't2', reason: 'answer' })
  expect(seen.team!.needsYou.map(n => n.text)).toEqual(['team is waiting for you'])
})

test('a reload shows the card again and plays no second chime', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'sound', origin: { kind: 'composer' }, presentation: PRESENTATION })
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  expect(seen.played).toBe(1)

  await $.session.start(START)
  expect(await texts($, 80)).toContain('• Harvest home · 1 of 1')
  expect(seen.played).toBe(1)
})

test('a one-task card reads 1 checked', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')

  const card = await texts($, 80)
  expect(card).toContain('1 checked')
  expect(card).not.toContain('all one')
})

test('a task finished while lead rules are off is not counted as checked, on the card, in the log or in the run summary', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await create($, 'copy')
  await toggleLead($)
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await toggleLead($)
  await set($, 'copy', { status: 'completed', owner: 'impl-2' })
  await verify($, 'copy', 'ok')

  expect(await texts($, 80)).toContain('1 of 2 checked')
  expect(seen.logged).toContain('All done: 1 of 2 checked, <1 min, 2 workers, asked you never')
  const summaryText = seen.written.at(-1)![1]
  expect(summaryText).toContain('- hero (impl-1) (no check recorded)')
  expect(summaryText).toContain('- copy (impl-2): ok')
})

test('a teammate failing mid-run adds failed 1 to the card, even when a respawn redoes its task', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  const teammate = (id: string, status: AgentInfo['status']): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status })
  const before = teammate('before', 'failed')
  seen.roster = [before, teammate('impl-1', 'running')]
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'in_progress', owner: 'impl-1' })
  seen.roster = [before, teammate('impl-1', 'failed')]
  await clock.advance(1000)
  seen.roster = [before, teammate('impl-1', 'failed'), { ...teammate('impl-1b', 'running'), name: 'impl-1' }]
  await clock.advance(1000)
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')

  expect(await texts($, 80)).toMatch(/failed\s+1/)
})

test('a run starts on a board seeded with only finished tasks, and counts only its own tasks', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on, [{ id: 'old', subject: 'old', status: 'completed' }])
  await $.session.start(START)
  await toggleLead($)
  await clock.advance(60_000)
  await create($, 'hero')
  await clock.advance(120_000)
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')

  expect(await texts($, 80)).toContain('• Harvest home · 1 of 1')
  expect(seen.logged).toContain('All done: 1 of 1 checked, 2 min, 1 worker, asked you never')
})

test("a new batch drops the last batch's finished tasks, and keeps one left unverified", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  for (const id of ['a', 'b', 'c', 'd']) {
    await create($, id)
    await set($, id, { status: 'completed', metadata: { verified: 'ok' } })
  }

  await create($, 'next')
  expect(ticker(seen.team!, true, 80)[0]!.text).toContain('0 of 1')
  expect(board(seen).done).toEqual([])

  // Switched off, lead rules count an unverified task as done, so a new batch starts with it still unchecked.
  await set($, 'next', { status: 'completed' })
  await toggleLead($)
  await create($, 'later')
  expect(ticker(seen.team!, true, 80)[0]!.text).toContain('1 of 2')
  expect(board(seen).done).toEqual(['next'])
})

test('a second task made mid-run does not reset the start', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await clock.advance(5 * 60_000)
  await create($, 'b')
  await clock.advance(5 * 60_000)
  for (const id of ['a', 'b']) {
    await set($, id, { status: 'completed', owner: 'impl-1' })
    await verify($, id, 'ok')
  }

  expect(seen.logged).toContain('All done: 2 of 2 checked, 10 min, 1 worker, asked you never')
})

test('with the card showing the all-done cue logs no status line, only the harvest summary', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')

  expect(seen.logged.filter(l => l.includes('ALL_DONE'))).toEqual([])
  expect(seen.logged.filter(l => l.startsWith('All done'))).toHaveLength(1)
})

test('leadRules with no run still logs the all-done status line', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [{ id: 'hero', subject: 'hero', status: 'pending' }])
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'sound', origin: { kind: 'composer' }, presentation: PRESENTATION })
  await toggleLead($)
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')

  expect(seen.team!.run).toBeUndefined()
  expect(seen.logged.filter(l => l.startsWith('played ALL_DONE · '))).toHaveLength(1)
})

test('a run that ended with lead rules off shows no card when it is switched on',async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await toggleLead($)

  expect(await texts($, 80)).not.toContain('All done')
  expect(seen.team!.run!.end).toBeUndefined()
})

test('a question after the run ends leaves the card and the log agreeing', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  let release = () => {}
  seen.hold = new Promise<void>(resolve => (release = resolve))
  const asked = $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'q?', header: 'h', options: [], multiSelect: false }] } as never)
  for (let i = 0; i < 500 && seen.team!.needsYou.length === 0; i++) await Promise.resolve()

  expect(seen.team!.needsYou.length).toBeGreaterThan(0)
  const card = await texts($, 80)
  release()
  await asked
  expect(card).toMatch(/asked you\s+never/)
  expect(card).not.toMatch(/still open/)
})

test('an archived copy of a reused id joins the run', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed', owner: 'impl-1' })
  await create($, 'a')
  await verify($, 'a', 'late')
  await set($, 'a', { status: 'completed', owner: 'impl-1' })
  await verify($, 'a', 'ok')

  expect(seen.team!.run!.tasks).toEqual(['a', 'a~1'])
  expect(seen.logged).toContain('All done: 2 of 2 checked, <1 min, 1 worker, asked you never')
})

test('a run whose only task was deleted shows no card', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [{ id: 'old', subject: 'old', status: 'completed' }])
  await $.session.start(START)
  await toggleLead($)
  await create($, 'gone')
  await set($, 'gone', { status: 'deleted' })

  expect(await texts($, 80)).not.toContain('All done')
  expect(seen.logged.some(l => l.startsWith('All done'))).toBe(false)
})

test('with no config file the rules row holds the twelve rules, numbered once, and only the switch is logged', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  await $.session.start(START)
  await toggleLead($)
  const row = rowTexts(session)[0]!
  expect(titles(row)).toEqual(TITLES)
  expect(numbers(row)).toEqual(TITLES.map((_, i) => i + 1))
  expect(seen.logged).toEqual(['lead rules on'])
})

test('the model rule puts the reason in the spawn prompt and keeps the description to the purpose', async ($, on) => {
  mock.clock(on)
  engine(on)
  const session = mock.session(on)
  await $.session.start(START)
  await toggleLead($)
  const row = rowTexts(session)[0]!
  expect(row).toContain('in the spawn prompt, and keep the description')
  expect(row).not.toContain("spawn's description")
})

test('each switch that is off drops exactly its rule, and switching lead rules off and on re-reads the file', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  await $.session.start(START)
  const cases: [object, string[]][] = [
    [{ meetings: false }, without(MEETINGS)],
    [{ strikes: false }, without(STRIKES)],
    [{ lean: { reads: 0, reportLines: 0 } }, without(LEAN)],
    [{ lean: false }, without(LEAN)],
    [{ lean: { reads: 0 } }, TITLES],
    [{ contract: false }, TITLES],
    [{ meetings: false, strikes: false, lean: false, contract: false }, without(MEETINGS, STRIKES, LEAN)],
    [{}, TITLES],
  ]
  for (const [lead, expected] of cases) {
    seen.config = JSON.stringify({ lead })
    await toggleLead($)
    const row = rowTexts(session).pop()!
    expect(titles(row)).toEqual(expected)
    expect(numbers(row)).toEqual(expected.map((_, i) => i + 1))
    await toggleLead($)
  }
})

test('a config file that does not parse, or a wrong-typed key, logs a line per problem and the row keeps the defaults', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  await $.session.start(START)
  seen.config = '{nope'
  await toggleLead($)
  expect(titles(rowTexts(session).pop()!)).toEqual(TITLES)
  expect(seen.logged).toEqual(['lead rules on', `${CONFIG} does not parse, using the defaults`])

  await toggleLead($)
  seen.logged.length = 0
  seen.config = JSON.stringify({ lead: { meetings: 'no', lean: { reads: 'three' } } })
  await toggleLead($)
  expect(titles(rowTexts(session).pop()!)).toEqual(TITLES)
  expect(seen.logged).toEqual([
    'lead rules on',
    `${CONFIG}: lead.meetings must be true or false, using true`,
    `${CONFIG}: lead.lean.reads must be a whole number of 0 or more, using 3`,
  ])
})

test('a compaction restores the same row, and a session start re-reads the file', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const session = mock.session(on)
  const history = { rows: [] as string[] }
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: history.rows.map(text => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] })) }))
  const measure = () => $.session.measure({ context: { window: 200_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  await $.session.start(START)
  await toggleLead($)
  const first = rowTexts(session)[0]!
  expect(titles(first)).toEqual(TITLES)

  history.rows = [`<system-reminder>\n${first}\n</system-reminder>`]
  await measure()
  expect(rowTexts(session)).toEqual([first])

  history.rows = []
  await measure()
  expect(rowTexts(session)).toEqual([first, `${SUPERSEDES}\n\n${first}`])

  seen.config = JSON.stringify({ lead: { meetings: false } })
  await $.session.start(START)
  await measure()
  expect(rowTexts(session)).toHaveLength(3)
  expect(titles(rowTexts(session)[2]!)).toEqual(without(MEETINGS))
})

test('a spawn from the lead while leadRules logs its name, the model next resolved and its description', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  const resolved = { model: 'resolved-id' }
  on('agent.spawn', () => ({ model: resolved.model }))
  await $.session.start(START)
  const spawned = () => seen.logged.filter(l => l.startsWith('spawned'))
  await spawn($, { name: 'fletcher', model: 'sonnet' })
  expect(spawned()).toEqual([])

  await toggleLead($)
  await spawn($, { name: 'fletcher', model: 'sonnet' })
  resolved.model = 'agent-definition-model'
  await spawn($, { name: 'adagio' })
  await spawn($, {})
  expect(spawned()).toEqual([
    'spawned fletcher on resolved-id: Fix the parser',
    'spawned adagio on agent-definition-model: Fix the parser',
    'spawned implementer on agent-definition-model: Fix the parser',
  ])

  await spawn($, { name: 'x', parentAgentId: 'impl-1' })
  await spawn($, { name: 'x', fork: true })
  await spawn($, { name: 'x', workflow: { runId: 'wf_1', agentIndex: 1 } })
  await spawn($, { name: 'x', resume: { agentId: 'a1' } })
  expect(spawned()).toHaveLength(3)

  await toggleLead($)
  await spawn($, { name: 'fletcher' })
  expect(spawned()).toHaveLength(3)
})

test('a denied spawn logs nothing', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('agent.spawn', () => ({ deny: 'no' }))
  await $.session.start(START)
  await toggleLead($)
  await spawn($, { name: 'fletcher' })
  expect(seen.logged.filter(l => l.startsWith('spawned'))).toEqual([])
})

const SUBAGENT = 'ran as a subagent, not a teammate'
test('a named spawn that runs as a subagent says agent teams are off, once per load', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('agent.spawn', () => ({ model: 'sonnet' }))
  await $.session.start(START)
  const notes = () => seen.logged.filter(l => l.includes(SUBAGENT))
  await spawn($, { name: 'fletcher' })
  expect(notes()).toEqual(['fletcher ran as a subagent, not a teammate: agent teams are off. /village setup turns them on (restart needed).'])
  await spawn($, { name: 'adagio' })
  expect(notes()).toHaveLength(1)
})

test('the subagent note is left out while agent teams are on', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [], { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' })
  on('agent.spawn', () => ({ model: 'sonnet' }))
  await $.session.start(START)
  await spawn($, { name: 'fletcher' })
  expect(seen.logged.filter(l => l.includes(SUBAGENT))).toEqual([])
})

const OFF_NOTE = 'lead rules are off, so finished tasks skip CHECKING'
test('the first teammate spawn with lead rules off reminds the person once, when a config file exists', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('agent.spawn', () => ({ model: 'sonnet' }))
  seen.config = '{}'
  await $.session.start(START)
  const reminders = () => seen.logged.filter(l => l.includes(OFF_NOTE))
  await spawn($, { name: 'fletcher', isTeammate: true })
  expect(reminders()).toEqual(['lead rules are off, so finished tasks skip CHECKING. /village lead turns it on.'])
  await spawn($, { name: 'adagio', isTeammate: true })
  expect(reminders()).toHaveLength(1)
})

test('the teammate reminder is left out with the lead rules on', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('agent.spawn', () => ({ model: 'sonnet' }))
  seen.config = '{}'
  await $.session.start(START)
  await toggleLead($)
  await spawn($, { name: 'fletcher', isTeammate: true })
  expect(seen.logged.filter(l => l.includes(OFF_NOTE))).toEqual([])
})

test('the teammate reminder is left out with no config file', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('agent.spawn', () => ({ model: 'sonnet' }))
  await $.session.start(START)
  await spawn($, { name: 'fletcher', isTeammate: true })
  expect(seen.logged.filter(l => l.includes(OFF_NOTE))).toEqual([])
})

test('the subagent note is left out for an unnamed, teammate, nested, resumed or workflow spawn', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  on('agent.spawn', () => ({ model: 'sonnet' }))
  await $.session.start(START)
  await spawn($, {})
  await spawn($, { name: 'fletcher', isTeammate: true })
  await spawn($, { name: 'fletcher', parentAgentId: 'impl-1' })
  await spawn($, { name: 'fletcher', resume: { agentId: 'a1' } })
  await spawn($, { name: 'fletcher', workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(seen.logged.filter(l => l.includes(SUBAGENT))).toEqual([])
})

const STRIKE_REFUSAL = 'only the lead records a strike'
const strike = ($: Test[0], taskId: string, reason: unknown, agentId?: string) => set($, taskId, { metadata: { strike: reason } }, agentId)
// The card's own row, found by its subject, as the person reads it.
const card = async ($: Test[0], cols: number, subject: RegExp) => {
  const ui = await $.ui.mount(pane(cols))
  const found = await ui.find({ type: 'Text', text: subject })
  await ui.unmount()

  return found?.text
}

const IMPL: AgentInfo = agentInfo({ id: 'impl-1', teammateId: 'impl-1@team', name: 'impl-1', description: 'impl-1', type: 'teammate', status: 'running' })

test('the lead\'s strike adds one each time and logs its reason, and the card reads try n+1', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  seen.roster.push(IMPL)
  await $.session.start(START)
  await clock.advance(1000)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'in_progress', owner: 'impl-1' })
  expect(await card($, 80, /^[▸·] hero/)).not.toContain('try')

  await strike($, 'hero', 'misread the spec')
  expect(seen.team!.tasks.hero).toMatchObject({ strikes: 1, struck: 'misread the spec' })
  expect(seen.logged).toContain('strike on hero: misread the spec')
  expect(columns(seen.team!).doing[0]).toMatchObject({ strikes: 1 })
  expect(await card($, 80, /^[▸·] hero/)).toContain('impl-1 try 2')

  await strike($, 'hero', 'same failure again')
  expect(seen.team!.tasks.hero!.strikes).toBe(2)
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toEqual(['strike on hero: misread the spec', 'strike on hero: same failure again'])
  expect(await card($, 80, /^[▸·] hero/)).toContain('try 3')

  for (const reason of [null, 7, { a: 1 }]) await strike($, 'hero', reason)
  await set($, 'hero', { owner: 'impl-2' })
  expect(seen.team!.tasks.hero!.strikes).toBe(2)
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toHaveLength(2)
})

test("a teammate's strike key is refused on TaskUpdate and TaskCreate, and no count changes", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  seen.ran.length = 0

  expect((await strike($, 'hero', 'my own fault', 'impl-1')).deny).toBe(STRIKE_REFUSAL)
  expect((await $.tool.call({ tool: 'TaskCreate', subject: 'x', description: '', metadata: { strike: 'x' }, agentId: 'impl-1' })).deny).toBe(STRIKE_REFUSAL)
  expect(seen.ran).toEqual([])
  expect(seen.team!.tasks.hero!.strikes).toBeUndefined()
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toEqual([])

  await set($, 'hero', { metadata: { note: 'fine' } }, 'impl-1')
  expect(seen.ran).toEqual(['TaskUpdate'])
})

test("the lead's TaskCreate with a strike key counts nothing", async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await $.tool.call({ tool: 'TaskCreate', subject: 'hero', description: '', metadata: { strike: 'x' } })
  expect(seen.team!.tasks.hero!.strikes).toBeUndefined()
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toEqual([])
})

test('a strike the engine rejects, or on a task the model does not hold, counts nothing', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  seen.error = 'task not found'
  await strike($, 'hero', 'x')
  seen.error = ''
  await strike($, 'ghost', 'x')
  expect(seen.team!.tasks.hero!.strikes).toBeUndefined()
  expect(seen.team!.tasks.ghost?.strikes).toBeUndefined()
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toEqual([])
})

test('a narrow card cuts the subject before the owner name and keeps try n+1', async ($, on) => {
  const clock = mock.clock(on)
  const seen = engine(on)
  seen.roster.push(IMPL)
  await $.session.start(START)
  await clock.advance(1000)
  await toggleLead($)
  await create($, 'a very long subject that cannot fit')
  await set($, 'a very long subject that cannot fit', { status: 'in_progress', owner: 'impl-1' })
  await strike($, 'a very long subject that cannot fit', 'x')

  for (const cols of [80, 50]) {
    const text = (await card($, cols, /^[▸·] /))!
    expect(text).toContain('impl-1 try 2')
    expect(text).not.toContain('cannot fit')
  }
})

test('a reused id starts with no strikes, and an archived unchecked task keeps its own', async ($, on) => {
  mock.clock(on)
  const rows: Row[] = []
  const seen = engine(on, rows)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await strike($, 'a', 'x')
  await create($, 'a')
  expect(seen.team!.tasks.a!.strikes).toBeUndefined()

  await create($, 'b')
  await strike($, 'b', 'y')
  await set($, 'b', { status: 'completed', owner: 'impl-1' }, 'impl-1')
  rows.push({ id: 'b', subject: 'next', status: 'pending' })
  await $.tool.call({ tool: 'TaskList' })
  expect(seen.team!.tasks.b!.strikes).toBeUndefined()
  expect(seen.team!.tasks['b~1']!.strikes).toBe(1)
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toEqual(['strike on a: x', 'strike on b: y'])
})

test('a run with strikes adds retried n to the harvest card, and one without adds nothing', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await create($, 'copy')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await set($, 'copy', { status: 'completed', owner: 'impl-2' })
  await verify($, 'hero', 'ok')
  await verify($, 'copy', 'ok')
  expect(await texts($, 80)).not.toContain('retried')

  await create($, 'more')
  await create($, 'last')
  await strike($, 'more', 'x')
  await strike($, 'more', 'y')
  await strike($, 'last', 'z')
  for (const subject of ['more', 'last']) {
    await set($, subject, { status: 'completed', owner: 'impl-1' })
    await verify($, subject, 'ok')
  }
  const wide = await texts($, 80)
  expect(wide).toMatch(/• Harvest home · 2 of 2/)
  expect(wide).toMatch(/retried\s+3/)
  expect(await texts($, 34)).toMatch(/retried\s+3/)
  expect(seen.team!.tasks.more!.strikes).toBe(2)
})

test('with strikes off or lead rules off, a strike key is an ordinary metadata key', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await create($, 'hero')
  // Lead rules are off with the default config, so the strike is ordinary and only the lead's is in reach.
  expect((await strike($, 'hero', 'x', 'impl-1')).deny).toBeUndefined()
  await strike($, 'hero', 'x')
  expect(seen.team!.tasks.hero!.strikes).toBeUndefined()

  // Lead rules are on with strikes off, so the same keys go through and count nothing.
  seen.config = JSON.stringify({ lead: { strikes: false } })
  await toggleLead($)
  seen.ran.length = 0
  expect((await strike($, 'hero', 'x', 'impl-1')).deny).toBeUndefined()
  await strike($, 'hero', 'x')
  expect(seen.ran).toEqual(['TaskUpdate', 'TaskUpdate'])
  expect(seen.team!.tasks.hero!.strikes).toBeUndefined()
  expect(seen.logged.filter(l => l.startsWith('strike on'))).toEqual([])
  await set($, 'hero', { status: 'in_progress', owner: 'impl-1' })
  expect(await card($, 80, /^[▸·] hero/)).not.toContain('try')
})

type El = { type?: string; props?: Record<string, unknown>; children?: (El | string)[] }
const walk = (n: El | string): El[] => (typeof n === 'string' ? [] : [n, ...(n.children ?? []).flat(Infinity as 1).filter(c => c && typeof c === 'object').flatMap(walk)])
const flat = (n: El | string): string => (typeof n === 'string' ? n : (n.children ?? []).flat(Infinity as 1).filter(Boolean).map(flat).join(''))
const drawn = async ($: Test[0], cols: number, rows: number, placement: 'dock' | 'inline' = 'dock') => {
  const props = pane(cols, rows)

  return walk((await $.ui.render({ ...props, props: { ...props.props, placement } } as never)) as El)
}
const seatsOf = async ($: Test[0], cols: number, rows: number) =>
  (await drawn($, cols, rows)).map(n => String(n.props?.key)).filter(k => k.startsWith('cell-')).map(k => k.slice(5))
const mate = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status: 'idle' })

// Runs one task to the harvest with the lead and `mates` more teammates on the village.
async function harvestWith($: Test[0], on: Test[1], mates: number) {
  const clock = mock.clock(on)
  const seen = engine(on)
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  seen.roster = Array.from({ length: mates }, (_, i) => mate(`m${i}`))
  await $.session.start(START)
  await clock.advance(1000)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'm0' })
  await verify($, 'hero', 'ok')

  return { seen, clock }
}

test('the run tree sits on the village, not on the card, with leaves in success and the rest dim, and the run summary embeds the same tree', async ($, on) => {
  const { seen } = await harvestWith($, on, 0)

  const found = await drawn($, 100, 45)
  const treeCell = found.find(n => n.props?.key === 'cell-tree')!
  expect(treeCell).toBeDefined()
  const card = found.find(n => n.props?.borderStyle === 'round')!
  expect(flat(card)).not.toContain('&')
  expect(flat(card)).toContain('THE RUN')
  const leaves = walk(treeCell).filter(n => n.type === 'Text' && /^&+$/.test(flat(n)))
  expect(leaves.map(flat)).toEqual(runTree(seen.team!).flatMap(row => row.match(/&+/g) ?? []))
  expect(leaves.length).toBeGreaterThan(0)
  for (const leaf of leaves) expect(leaf.props?.color).toBe('success')
  expect(walk(treeCell).find(n => /\\_____\//.test(flat(n)) && n.type === 'Text')?.props?.dimColor).toBe(true)
  expect(seen.written[1]![1]).toContain(`## Tree\n\`\`\`\n${runTree(seen.team!).join('\n')}\n\`\`\`\n`)
})

for (const [mates, cols, seats, perRow] of [
  [0, 100, ['lead', 'tree'], [2]],
  [1, 100, ['lead', 'tree', 'm0'], [3]],
  [3, 130, ['lead', 'm0', 'tree', 'm1', 'm2'], [5]],
  [4, 130, ['lead', 'm0', 'tree', 'm1', 'm2', 'm3'], [5, 1]],
] as const) {
  test(`the tree seats in the middle of the first row with ${mates + 1} in the villagers`, async ($, on) => {
    await harvestWith($, on, mates)
    expect(await seatsOf($, cols, 45)).toEqual(seats)
    const rowsOf = (await drawn($, cols, 45)).filter(n => String(n.props?.key).startsWith('row-'))
    expect(rowsOf.map(r => (r.children ?? []).length)).toEqual(perRow)
  })
}

test('the tree stays in the middle as teammates leave, and ends beside the lead alone', async ($, on) => {
  const { seen, clock } = await harvestWith($, on, 3)
  expect(await seatsOf($, 130, 45)).toEqual(['lead', 'm0', 'tree', 'm1', 'm2'])

  seen.roster = [mate('m0')]
  await clock.advance(12_000)
  expect(await seatsOf($, 130, 45)).toEqual(['lead', 'tree', 'm0'])
  seen.roster = []
  await clock.advance(12_000)
  expect(await seatsOf($, 130, 45)).toEqual(['lead', 'tree'])
})

test('the tree is left off, and the villagers kept, in a pane too short for its seat, at 1x, and inline', async ($, on) => {
  await harvestWith($, on, 4)
  const villagers = ['lead', 'm0', 'm1', 'm2', 'm3']
  // Five creatures and the tree take two lines at 2x, which needs 37 rows.
  expect(await seatsOf($, 130, 37)).toContain('tree')
  expect(await seatsOf($, 130, 36)).toEqual(villagers)
  expect(await seatsOf($, 130, 20)).toEqual(villagers)
  expect(await seatsOf($, 100, 45)).not.toContain('tree')
  expect((await drawn($, 130, 45, 'inline')).map(n => String(n.props?.key))).not.toContain('cell-tree')
})

test('the tree goes when the card goes, at the next task or with the lead rules off', async ($, on) => {
  await harvestWith($, on, 0)
  expect(await seatsOf($, 100, 45)).toContain('tree')

  await create($, 'more')
  expect(await seatsOf($, 100, 45)).not.toContain('tree')
})

test('the tree is whole in still mode, and creatures turn their eyes toward it while it shows', async ($, on) => {
  const { seen } = await harvestWith($, on, 0)
  await $.command.run({ command: 'village', args: 'still', origin: { kind: 'composer' }, presentation: PRESENTATION })
  const lead = async () => flat((await drawn($, 100, 45)).find(n => n.props?.key === 'cell-lead')!)
  const looking = face(grow(ART[0]!), 0, 2, 'right').map(r => r.map(s => s.text).join('')).join('\n')
  expect(await lead()).toContain(looking)
  expect(flat((await drawn($, 100, 45)).find(n => n.props?.key === 'cell-tree')!)).toContain(runTree(seen.team!)[0]!.trim())

  await create($, 'more')
  expect(await lead()).not.toContain(looking)
})

test('the hover happy eyes cover the whole hole a creature looking at the seated tree moved', async ($, on) => {
  await harvestWith($, on, 3)
  const lead = (await drawn($, 130, 45)).find(n => n.props?.key === 'cell-lead')!
  const pad = walk(lead)[1]!.props!.paddingLeft as number
  const [eyeA, eyeB] = walk(lead).filter(n => n.props?.display === 'none').slice(1)
  // The lead sits left of the tree, so it looks right and its hole moves a column right.
  expect(eyeA!.props!.left).toBe(pad + EYES[0]![0] * 2)
  expect(eyeB!.props!.left).toBe(pad + EYES[0]![1] * 2)

  // Paint each hover box onto the looking face, then check the hole reads as the eye and its fill is untouched.
  const rows = face(grow(ART[0]!), 0, 2, 'right').slice(2, 4).map(r => r.map(s => s.text).join('').split(''))
  for (const box of [eyeA!, eyeB!]) flat(box).split('\n').forEach((line, i) => [...line].forEach((ch, k) => (rows[i]![(box.props!.left as number) - pad + k] = ch)))
  for (const eye of EYES[0]!) {
    expect(rows[0]!.slice(eye * 2, eye * 2 + 3).join('')).toBe('█╱╲')
    expect(rows[1]!.slice(eye * 2, eye * 2 + 3).join('')).toBe('███')
  }
})

test('a failed teammate keeps its failed eyes at the harvest, not the look toward the tree', async ($, on) => {
  const { seen, clock } = await harvestWith($, on, 2)
  seen.roster = [{ ...mate('m0'), status: 'failed' }, mate('m1')]
  await clock.advance(12_000)
  const cell = async (id: string) => flat((await drawn($, 130, 45)).find(n => n.props?.key === `cell-${id}`)!)
  const design = seen.team!.agents.m0!.creature ?? 0
  const failed = face(grow(ART[design]!), design, 2, 'failed').map(r => r.map(s => s.text).join('')).join('\n')
  expect(await cell('m0')).toContain(failed)
})

const stateLine = (text: string) => text.split('\n').find(line => line.startsWith('State files:'))!

test('a council in the config adds the council piece while meetings are on, with its seats filled in', async () => {
  const council = { seats: { architect: 'What the code allows', simplifier: 'The smallest form' } }
  expect(protocolPieces({ ...DEFAULTS, council })).toEqual(['team.md', 'models-standard.md', 'review.md', 'council.md'])
  expect(protocolPieces({ ...DEFAULTS, council, meetings: false })).toEqual(['team.md', 'models-standard.md', 'review.md'])

  const rules = rulesFor({ ...DEFAULTS, council }, '/repo', 'From council.md:\n\nSeats:\n\n<council seats>\n\nEnd.')
  expect(rules).toContain('Seats:\n\n- **architect**: What the code allows\n- **simplifier**: The smallest form\n\nEnd.')
  expect(rules).not.toContain('<council seats>')
})

test('the config selects the protocol pieces, and the state line names the paths', async () => {
  const config = { ...DEFAULTS, review: { codex: false, bots: [] }, unattended: 'off' as const }
  expect(protocolPieces(config)).toEqual(['team.md', 'models-standard.md', 'review.md'])
  expect(protocolPieces({ ...config, review: { codex: true, bots: [] }, unattended: 'integration-branch' })).toEqual(['team.md', 'models-standard.md', 'review.md', 'codex.md', 'unattended-integration.md'])
  expect(rulesFor(config, '/repo', '').match(/^\d+\. /gm)).toHaveLength(rulesFor(DEFAULTS, '/repo', '').match(/^\d+\. /gm)!.length)

  const local = stateLine(rulesFor({ ...config, state: 'local' }, '/repo', ''))
  expect(local).toContain('plan /repo/.village/PLAN.md')
  expect(local).toContain('reviews /repo/.village/REVIEWS.md')
  expect(stateLine(rulesFor({ ...config, state: 'repo' }, '/repo', ''))).toContain('run log /repo/RUNLOG.md')
})

test('the protocol pieces go into the rules row, so the lead reads no file outside the project', async ($, on) => {
  mock.clock(on)
  engine(on)
  const session = mock.session(on)
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)
  await toggleLead($)
  const row = rowTexts(session).join('')
  expect(row).toContain('From team.md:\n\npiece team.md at ')
  expect(row).toContain('From review.md:\n\npiece review.md at ')
  expect(row).not.toContain('piece codex.md')
  expect(row).not.toContain('piece unattended-integration.md')
  expect(row).not.toContain('<plugin root>')
  expect(row).not.toContain('/protocol/')
})

test('the rules name the pool and shut teammates down by shutdown_request, not TaskStop', async () => {
  const rules = rulesFor(DEFAULTS, '/repo', '')
  expect(rules).toContain('name pool')
  expect(rules).toContain('{"type": "shutdown_request"}')
  expect(rules).toContain('never TaskStop')
})

test('the state line says to skip strikes when they are off', async () => {
  const line = (strikes: boolean) => stateLine(rulesFor({ ...DEFAULTS, strikes }, '/repo', ''))
  expect(line(false)).toContain('Strikes are switched off')
  expect(line(true)).not.toContain('Strikes are switched off')
})

test('the state line names review bots only when set, and never merge', async () => {
  const line = (config: Partial<typeof DEFAULTS>) => stateLine(rulesFor({ ...DEFAULTS, ...config }, '/repo', ''))
  expect(line({})).not.toContain('Review bots')
  expect(line({ merge: 'lead' })).not.toContain('merge')
  expect(line({ review: { codex: false, bots: ['coderabbit', 'copilot'] } })).toContain('Review bots on PRs: coderabbit, copilot.')
})

test('the settings line says which models, merge, prs and approvals are in force', async () => {
  const settings = (config: Partial<typeof DEFAULTS>) => rulesFor({ ...DEFAULTS, ...config }, '/repo', '').split('\n').find(line => line.startsWith('Settings: '))!
  expect(settings({})).toBe(
    "Settings: models standard, merge user, prs ask, approvals dialog. Ask the person before every merge, into main or any other branch. The pair reviews the pushed branch before any PR opens, and you ask the person before each PR opens. The mod raises the person's permission dialog when you open, edit, close or merge a PR, or create, edit, close or comment on an issue, or post a PR comment or review. Where these settings say to ask the person, that dialog is the ask, so run the command and let them answer it rather than asking in chat first. The mod refuses these from teammates, so briefs tell implementers to push, write the PR title and description to a file in their worktree, and report, and you open the PR.",
  )
  expect(settings({ merge: 'lead' })).toContain('Merge a PR yourself once you judge the work done, main included.')
  expect(settings({ merge: 'lead' })).not.toContain('Ask the person before every merge')
  expect(settings({ prs: 'auto', approvals: 'rules' })).toBe('Settings: models standard, merge user, prs auto, approvals rules. Ask the person before every merge, into main or any other branch. Briefs tell implementers to open their own PR.')
  expect(settings({ prs: 'ask', approvals: 'rules' })).toContain('Briefs tell implementers to push, write the PR title and description to a file in their worktree, and report, not to open the PR.')
  expect(settings({ prs: 'ask', approvals: 'rules' })).not.toContain('mod raises')
})

test('each models setting picks its protocol piece, and custom has none', async () => {
  const pieces = (models: string) => protocolPieces({ ...DEFAULTS, models })
  expect(pieces('haiku-first')).toEqual(['team.md', 'models-haiku-first.md', 'review.md'])
  expect(pieces('opus')).toEqual(['team.md', 'models-one.md', 'review.md'])
  expect(pieces('claude-opus-5-5')).toEqual(['team.md', 'models-one.md', 'review.md'])
  expect(pieces('custom')).toEqual(['team.md', 'review.md'])
})

test('the rules name the session override, the routing file and fable', async () => {
  const rules = rulesFor(DEFAULTS, '/repo', '')
  expect(rules).toContain('Anything the person tells you in this session overrides the settings and protocol below for the rest of the session.')
  expect(rules).toContain('When the person describes how models should be picked, write it into .claude/village-routing.md with your Write or Edit tool and show them the change.')
  expect(rules).toContain('suggest switching models to custom.')
  expect(rules).toContain('No ladder climbs to fable.')
})

// The rules row the lead gets when lead rules switch on under a config file and a routing file.
async function rulesSent($: Test[0], on: Test[1], config: object | undefined, routing?: string) {
  mock.clock(on)
  const seen = engine(on)
  seen.config = config === undefined ? undefined : JSON.stringify(config)
  seen.routing = routing
  const session = mock.session(on)
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)
  await toggleLead($)

  return rowTexts(session).join('')
}

test('a routing file follows the models piece, and says its rules win over it', async ($, on) => {
  const row = await rulesSent($, on, undefined, 'Renames go to haiku.')
  expect(row).toContain("The person's own model routing rules. Where they differ from models-standard.md above, these win.\n\nRenames go to haiku.")
  expect(row.indexOf('From models-standard.md:')).toBeLessThan(row.indexOf('From .claude/village-routing.md:'))
  expect(row.indexOf('From .claude/village-routing.md:')).toBeLessThan(row.indexOf('From review.md:'))
})

test('custom with a routing file has that file as its only model rules', async ($, on) => {
  const row = await rulesSent($, on, { models: 'custom' }, 'Opus for every review.')
  expect(row).not.toContain('From models-')
  expect(row).toContain("The person's own model routing rules, the only ones in force, since models is custom.\n\nOpus for every review.")
  expect(row.indexOf('From team.md:')).toBeLessThan(row.indexOf('From .claude/village-routing.md:'))
  expect(row.indexOf('From .claude/village-routing.md:')).toBeLessThan(row.indexOf('From review.md:'))
})

test('custom with no routing file loads the standard models piece and a note to seed the file', async ($, on) => {
  const row = await rulesSent($, on, { models: 'custom' })
  expect(row).toContain('From models-standard.md:\n\npiece models-standard.md at ')
  expect(row).toContain('From .claude/village-routing.md:\n\nmodels is custom, but .claude/village-routing.md is missing, so the standard preset above applies. Ask the person how models should be picked and which preset is closest, write the file from that preset with your Write tool, edited as they describe, and show them.')
})

test('a blank routing file counts as missing', async ($, on) => {
  const row = await rulesSent($, on, { models: 'custom' }, ' \n')
  expect(row).toContain('From models-standard.md:\n\npiece models-standard.md at ')
  expect(row).toContain('models is custom, but .claude/village-routing.md is missing')
})

test('a preset with no routing file has no routing section', async ($, on) => {
  const row = await rulesSent($, on, undefined)
  expect(row).toContain('From models-standard.md:')
  expect(row).not.toContain('From .claude/village-routing.md:')
})

test('models set to one model fills it into the models piece', async ($, on) => {
  const row = await rulesSent($, on, { models: 'opus' })
  expect(row).toContain('Every agent runs on opus.')
  expect(row).not.toContain('<model>')
})

test('a spawn that names no model gets the one model from models, and a named model is kept', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.config = JSON.stringify({ models: 'opus' })
  const models: (string | undefined)[] = []
  on('agent.spawn', (_, e) => {
    models.push(e.model)

    return { model: e.model ?? 'agent-definition-model' }
  })
  await $.session.start(START)
  await spawn($, { name: 'fletcher' })
  await spawn($, { name: 'adagio', model: 'sonnet' })
  await spawn($, { name: 'fletcher', resume: { agentId: 'a1' } })
  expect(models).toEqual(['opus', 'sonnet', undefined])
})

test('a spawn that names no model is left alone under the standard preset', async ($, on) => {
  mock.clock(on)
  engine(on)
  const models: (string | undefined)[] = []
  on('agent.spawn', (_, e) => {
    models.push(e.model)

    return { model: e.model ?? 'agent-definition-model' }
  })
  await $.session.start(START)
  await spawn($, { name: 'fletcher' })
  expect(models).toEqual([undefined])
})

test('the rules name the main checkout from session.repo, not a worktree root', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.repo = { root: '/main', remote: null, internal: false, name: null }
  const session = mock.session(on)
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)
  await toggleLead($)
  expect(session.appended().flatMap(row => row.message.content.map(b => String(b.text))).join('')).toContain('plan /main/.village/PLAN.md')
  expect(seen.written).toContainEqual(['/main/.village/.gitignore', '*\n'])
})

test('leadRules with local state creates the four state files', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.repo = { root: '/main', remote: null, internal: false, name: null }
  mock.session(on)
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)
  await toggleLead($)
  for (const file of ['PLAN', 'DECISIONS', 'RUNLOG', 'REVIEWS']) expect(seen.written).toContainEqual([`/main/.village/${file}.md`, ''])
})

test('leadRules with repo state creates no state files', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.repo = { root: '/main', remote: null, internal: false, name: null }
  seen.config = JSON.stringify({ state: 'repo' })
  mock.session(on)
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)
  await toggleLead($)
  expect(seen.written.filter(([path]) => path.endsWith('.md'))).toEqual([])
})

test('rules are still sent when the local state folder cannot be marked ignored', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.repo = { root: '/main', remote: null, internal: false, name: null }
  seen.refuse = '.gitignore'
  const session = mock.session(on)
  on('session.messages', () => ({ value: [] }))
  await $.session.start(START)
  await toggleLead($)
  expect(session.appended()).toHaveLength(1)
  expect(seen.logged).toContain('could not create .village')
  expect(seen.written.filter(([path]) => path.endsWith('.md'))).toEqual([])
})

const ranContext = (ran: { context?: readonly string[] }) => (ran.context ?? []).join('\n')

test('a TaskList after the engine cleared its list names each unverified card once', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  for (const id of ['a', 'b']) await create($, id)
  for (const id of ['a', 'b']) await set($, id, { status: 'completed' }, 'impl-1')
  await verify($, 'a', 'ok')

  const first = await $.tool.call({ tool: 'TaskList' })
  expect(ranContext(first)).toContain('#b "b"')
  expect(ranContext(first)).toContain('metadata.verified')
  expect(ranContext(first)).not.toContain('"a"')
  const second = await $.tool.call({ tool: 'TaskList' })
  expect(second.context ?? []).toEqual([])
  expect(seen.team!.tasks['b']!.verified).toBeUndefined()
})

test('the TaskList reminder is left out with lead rules off and for a card the list still shows', async ($, on) => {
  mock.clock(on)
  const seen = engine(on, [{ id: 'b', subject: 'b', status: 'completed' }])
  await $.session.start(START)
  for (const id of ['a', 'b']) await create($, id)
  for (const id of ['a', 'b']) await set($, id, { status: 'completed' }, 'impl-1')
  expect((await $.tool.call({ tool: 'TaskList' })).context ?? []).toEqual([])

  await toggleLead($)
  await set($, 'b', { status: 'in_progress' })
  await set($, 'b', { status: 'completed' }, 'impl-1')
  expect(seen.team!.tasks['b']!.verified).toBeUndefined()
  expect((await $.tool.call({ tool: 'TaskList' })).context ?? []).toEqual([])
})

test('a card that leaves done and finishes unverified again is named again', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed' }, 'impl-1')
  expect(ranContext(await $.tool.call({ tool: 'TaskList' }))).toContain('#a')
  await set($, 'a', { status: 'in_progress' })
  await set($, 'a', { status: 'completed' }, 'impl-1')
  expect(ranContext(await $.tool.call({ tool: 'TaskList' }))).toContain('#a')
})

test('a card that reuses the id of a reminded card is named again', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'first')
  await set($, 'first', { status: 'completed' }, 'impl-1')
  expect(ranContext(await $.tool.call({ tool: 'TaskList' }))).toContain('"first"')

  seen.nextId = 'first'
  await create($, 'second')
  await set($, 'first', { status: 'completed' }, 'impl-1')
  expect(ranContext(await $.tool.call({ tool: 'TaskList' }))).toContain('"second"')
})

test('a deleted unverified card is not named', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await set($, 'a', { status: 'completed' }, 'impl-1')
  await set($, 'a', { status: 'deleted' })
  expect((await $.tool.call({ tool: 'TaskList' })).context ?? []).toEqual([])
})

test('a verify the engine could not find also names the other unverified cards', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  for (const id of ['a', 'b']) await create($, id)
  for (const id of ['a', 'b']) await set($, id, { status: 'completed' }, 'impl-1')
  seen.error = 'Task not found'

  const ran = await verify($, 'a', 'tests pass')
  expect(ran.context?.[0]).toBe(CLEARED)
  expect(ranContext(ran)).toContain('"b"')
})

test('the run keeps the session cost from when it began, beside the cost at the harvest', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  seen.usage = { usd: 4 }
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  expect(seen.team!.run!.costStart).toBe(1.5)
  expect(seen.team!.run!.cost).toBe(4)
})

test('a run keeps no cost at its start when that read failed, and does not read it again', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  seen.usageFails = true
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  expect(seen.team!.run!.costStart).toBeNull()
  seen.usageFails = false
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await verify($, 'hero', 'ok')
  expect(seen.team!.run!.costStart).toBeNull()
  expect(seen.team!.run!.cost).toBe(1.5)
})

test('metadata.pr stores a pull request number from a number or a "#N" string, and null clears it', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', metadata: { verified: 'ok', pr: 12 } })
  expect(seen.team!.tasks.hero!.pr).toBe(12)

  await set($, 'hero', { metadata: { pr: '#13' } })
  expect(seen.team!.tasks.hero!.pr).toBe(13)

  for (const pr of ['x', 0, -1, 1.5, true]) await set($, 'hero', { metadata: { pr } })
  expect(seen.team!.tasks.hero!.pr).toBe(13)

  await set($, 'hero', { metadata: { pr: null } })
  expect(seen.team!.tasks.hero!.pr).toBeUndefined()
})

test('metadata.pr refuses a URL and other strings, and a reopened task keeps its pr', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', metadata: { verified: 'ok', pr: 5 } })

  for (const pr of ['https://github.com/o/r/pull/9', '0x10', '1e1', ' 12 ']) await set($, 'hero', { metadata: { pr } })
  expect(seen.team!.tasks.hero!.pr).toBe(5)

  await set($, 'hero', { status: 'in_progress' })
  expect(seen.team!.tasks.hero!.pr).toBe(5)
})

test('a verify with a pr on a reused id puts both on the old unchecked task', async ($, on) => {
  mock.clock(on)
  const seen = engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'a')
  await $.tool.call({ tool: 'TaskUpdate', taskId: 'a', owner: 'impl-1', status: 'completed', agentId: 'impl-1' })
  await create($, 'a')

  await set($, 'a', { metadata: { verified: 'ok', pr: 7 } })
  expect(seen.team!.tasks['a~1']).toMatchObject({ verified: { evidence: 'ok' }, pr: 7 })
  expect(seen.team!.tasks.a!.pr).toBeUndefined()
})

test('a card too narrow for the PR tag keeps the owner and drops the tag, and a wide one shows both', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start(START)
  await toggleLead($)
  await create($, 'hero')
  await set($, 'hero', { status: 'completed', owner: 'impl-1' })
  await set($, 'hero', { metadata: { verified: 'ok', pr: 313 } })

  const rows = async (cols: number) => (await texts($, cols)).split('\n').filter(l => l.startsWith('✓'))
  expect(await rows(42)).toEqual(['✓ [object Object]'])
  expect((await rows(80))[0]).toMatch(/\[object Object\]\[object Object\]$/)
})
