import type { AgentInfo, SessionCompactResult } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Team } from '../types'

const START = {
  cwd: '/repo',
  surface: 'terminal',
  isInteractive: true,
} as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const
const BY_PERSON = {
  origin: { kind: 'composer' },
  presentation: PRESENTATION,
  command: 'village',
  args: 'handover',
} as const
// 2026-10-23T09:30:00Z
const NOW = 1792747800000
type Test = Parameters<TestBody>

function engine(on: Test[1], compacted: SessionCompactResult | Error | (SessionCompactResult | Error)[], files: Record<string, string> = {}) {
  const session = mock.session(on)
  const seen = {
    forkFails: false,
    clock: mock.clock(on, { now: NOW }),
    written: {} as Record<string, string>,
    logged: [] as string[],
    forks: [] as string[],
    compacts: [] as (string | undefined)[],
    submitted: [] as string[],
    // How many rows had been appended to the lead's conversation as each prompt was submitted.
    rowsAtSubmit: [] as number[],
    leadDuringFork: '',
    repoRoot: undefined as string | undefined,
    team: undefined as Team | undefined,
  }
  // A test's `$` has no state noun, so we read the model back as last written.
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team

    return next(e)
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('agent.list', () => ({ value: [] as AgentInfo[] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: e.subject.split(' ')[0]!, subject: e.subject } } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } }

    return { result: {} }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_, e) => {
    seen.submitted.push(e.text)
    seen.rowsAtSubmit.push(session.appended().length)

    return { text: e.text }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  // The lead's conversation holds the rows appended since the last compaction.
  let kept = 0
  on('session.messages', () => ({
    value: session.appended().slice(kept).map(row => ({ role: 'user' as const, content: row.message.content.flatMap(b => (b.type === 'text' ? [{ type: 'text' as const, text: String(b.text) }] : [])) })),
  }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.repo', () => ({ value: seen.repoRoot ? { root: seen.repoRoot, remote: null, internal: false, name: null } : null }))
  on('fs.exists', (_, e) => ({ value: e.path in files }))
  on('fs.read', (_, e) => {
    // A missing routing file rejects, as the engine's read does.
    if (e.path.endsWith('village-routing.md')) throw new Error('no such file')

    return { value: files[e.path] ?? files[Object.keys(files).find(key => e.path.endsWith(`/${key}`)) ?? '']! }
  })
  on('fs.write', (_, e) => {
    seen.written[e.path] = e.text

    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)

    return { value: undefined }
  })
  on('model.fork', (_, e) => {
    seen.forks.push(e.prompt)
    const lead = seen.team!.agents.lead!
    seen.leadDuringFork = `${lead.status} ${lead.activity}`
    if (seen.forkFails) return { value: { isAnswered: false as const, reason: 'empty-reply' as const, usage: { input_tokens: 1, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }

    return {
      value: {
        isAnswered: true,
        text: '## Open work\nE3, held by e3.',
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    }
  })
  on('session.compact', (_, e) => {
    seen.compacts.push(e.instructions)
    const result = Array.isArray(compacted) ? compacted[seen.compacts.length - 1]! : compacted
    if (result instanceof Error) throw result
    if (!('skip' in result)) kept = session.appended().length

    return result
  })

  return seen
}

const COMPACTED: SessionCompactResult = {
  messages: [{ role: 'user', text: 'summary', toolUses: [] }],
}
const BRIEFING = '/repo/.village/handover-2026-10-23T09-30-00Z.md'
const IGNORE = '/repo/.village/.gitignore'

test('a person-run handover writes the briefing, logs its path and compacts with it', async ($, on) => {
  const seen = engine(on, COMPACTED, {
    '/repo/PLAN.md': '# Plan\n- [ ] E3',
    '/repo/RUNLOG.md': 'line 1\nline 2\n',
  })
  await $.session.start(START)
  const lead = seen.team!.agents.lead

  const out = await $.command.run(BY_PERSON)
  await seen.clock.advance(0)

  expect(seen.forks).toHaveLength(1)
  expect(seen.forks[0]).not.toContain('E3')
  expect(seen.forks[0]).not.toContain('PLAN.md')
  expect(seen.leadDuringFork).toBe('running handing over')
  expect(seen.written).toEqual({ [IGNORE]: '*\n', [BRIEFING]: expect.stringContaining('E3, held by e3.') })
  expect(seen.logged).toContain(`handover briefing written to ${BRIEFING}`)
  expect(seen.compacts).toHaveLength(1)
  expect(seen.compacts[0]).toContain('E3, held by e3.')
  expect(out.text).toContain(BRIEFING)
  expect(seen.team!.agents.lead).toEqual(lead)
  expect(seen.submitted).toEqual([expect.stringContaining(BRIEFING)])
  expect(seen.submitted[0]).toContain('Open work')
  expect(seen.rowsAtSubmit).toEqual([0])
})

test('the briefing lists the open board tasks with owner and column, and omits the section when there are none', async ($, on) => {
  const seen = engine(on, COMPACTED)
  await $.session.start(START)
  await $.command.run(BY_PERSON)
  await seen.clock.advance(0)

  expect(seen.written[BRIEFING]).not.toContain('Open tasks on the board')

  await $.tool.call({ tool: 'TaskCreate', subject: '7 Fix the village', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '7', status: 'in_progress', owner: 'fletcher' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: '8 Add\n## Anything else docs', description: '' })
  await $.tool.call({ tool: 'TaskCreate', subject: '9 Old work', description: '' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '9', status: 'completed' } as never)
  await $.command.run(BY_PERSON)
  await seen.clock.advance(0)

  const briefing = seen.written[BRIEFING]!
  expect(briefing).toContain('## Open tasks on the board\n- #7 7 Fix the village (fletcher, DOING)\n- #8 8 Add ## Anything else docs (no owner, TO DO)\n')
  expect(briefing).not.toContain('Old work')
  expect(seen.compacts.at(-1)).toContain('Open tasks on the board')
})

test('a handover not run by a person is refused and does nothing', async ($, on) => {
  const seen = engine(on, COMPACTED)
  await $.session.start(START)

  for (const kind of ['plugin', 'sdk', 'peer'] as const) {
    const origin = kind === 'plugin' ? { kind, name: 'other' } : { kind }
    const out = await $.command.run({ ...BY_PERSON, origin })
    expect(out.text).toContain('person')
  }
  expect(seen.forks).toEqual([])
  expect(seen.written).toEqual({})
  expect(seen.compacts).toEqual([])
})

test('a handover from the bridge runs', async ($, on) => {
  const seen = engine(on, COMPACTED)
  await $.session.start(START)

  await $.command.run({ ...BY_PERSON, origin: { kind: 'bridge' } })
  await seen.clock.advance(0)

  expect(seen.compacts).toHaveLength(1)
})

test('a skipped compaction is logged, keeps the briefing and leaves the model as it was', async ($, on) => {
  const seen = engine(on, { skip: 'another plugin said no' })
  await $.session.start(START)
  const before = seen.team

  const out = await $.command.run(BY_PERSON)
  await seen.clock.advance(0)

  expect(Object.keys(seen.written)).toContain(BRIEFING)
  expect(seen.logged.at(-1)).toContain('another plugin said no')
  expect(seen.logged.at(-1)).toContain(BRIEFING)
  expect(out.text).toContain(BRIEFING)
  expect(seen.team).toEqual(before)
  expect(seen.submitted).toEqual([])
})

test('a compaction refused because a turn started is logged and leaves the lead to that turn', async ($, on) => {
  const seen = engine(on, new Error('a turn is running'))
  await $.session.start(START)

  await $.command.run(BY_PERSON)
  await $.turn.start({ text: 'next', turnId: 't1' })
  await seen.clock.advance(0)

  expect(Object.keys(seen.written)).toContain(BRIEFING)
  expect(seen.logged.at(-1)).toContain('did not compact')
  expect(seen.logged.at(-1)).toContain(BRIEFING)
  expect(seen.team!.agents.lead).toMatchObject({ status: 'running', activity: 'thinking' })
  expect(seen.submitted).toEqual([])
})

test('an existing .village/.gitignore is left alone', async ($, on) => {
  const seen = engine(on, COMPACTED, { [IGNORE]: 'handover-*\n' })
  await $.session.start(START)

  await $.command.run(BY_PERSON)

  expect(Object.keys(seen.written)).toEqual([BRIEFING])
})

const toggleLead = ($: Test[0]) => $.command.run({ ...BY_PERSON, args: 'lead' })
const measure = ($: Test[0], percent: number) => $.session.measure({ context: { window: 200_000, percent }, rateLimits: [], changed: ['context'] })
const turnEnd = ($: Test[0], agentId?: string) =>
  $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', ...(agentId !== undefined && { agentId }) })
const settle = async (seen: { clock: { advance: (ms: number) => Promise<unknown> } }) => {
  await seen.clock.advance(0)
  await seen.clock.advance(0)
}

test('with repo state the successor reads the plan at the root and the run log under .village', async ($, on) => {
  const seen = engine(on, COMPACTED, { '.claude/village.json': '{"state":"repo"}' })
  await $.session.start(START)
  await toggleLead($)
  await $.command.run(BY_PERSON)
  await settle(seen)

  expect(seen.submitted[0]).toContain('/repo/PLAN.md and the last 50 lines of /repo/.village/RUNLOG.md')
})

test('while leadRules, the lead hands over at the turn end after its context crosses 60%, once per crossing', async ($, on) => {
  const seen = engine(on, COMPACTED)
  await $.session.start(START)
  await toggleLead($)

  await measure($, 59)
  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toEqual([])

  await measure($, 61)
  expect(seen.logged).toContain('handover: context 61%, handing over at turn end')
  await turnEnd($, 'teammate-1')
  await settle(seen)
  expect(seen.compacts).toEqual([])
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't', reason: 'aborted' })
  await settle(seen)
  expect(seen.compacts).toEqual([])

  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toHaveLength(1)
  expect(seen.compacts[0]).toContain('E3, held by e3.')
  expect(seen.submitted).toEqual([expect.stringContaining('The hand-over is done.')])
  expect(seen.submitted[0]).toMatch(/PLAN\.md and the last 50 lines of .*RUNLOG\.md/)
  expect(seen.rowsAtSubmit).toEqual([2])

  await measure($, 63)
  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toHaveLength(1)

  await measure($, 20)
  await measure($, 60)
  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toHaveLength(2)
})

test('a manual hand-over after a crossing takes its place, so the next turn end compacts nothing more', async ($, on) => {
  const seen = engine(on, COMPACTED)
  await $.session.start(START)
  await toggleLead($)
  await measure($, 10)
  await measure($, 65)

  await $.command.run(BY_PERSON)
  await settle(seen)
  expect(seen.compacts).toHaveLength(1)

  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toHaveLength(1)
})

test('with lead rules off, a crossing hands nothing over', async ($, on) => {
  const seen = engine(on, COMPACTED)
  await $.session.start(START)

  await measure($, 10)
  await measure($, 70)
  await turnEnd($)
  await settle(seen)

  expect(seen.forks).toEqual([])
  expect(seen.compacts).toEqual([])
  expect(seen.logged.filter(l => l.startsWith('handover'))).toEqual([])
})

test('a compaction refused because a turn started is tried again when that turn ends', async ($, on) => {
  const seen = engine(on, [new Error('a turn is running'), COMPACTED])
  await $.session.start(START)
  await toggleLead($)
  await measure($, 65)

  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toHaveLength(1)
  expect(seen.logged.at(-1)).toContain('did not compact')
  expect(seen.submitted).toEqual([])

  await turnEnd($)
  await settle(seen)
  expect(seen.compacts).toHaveLength(2)
  expect(seen.submitted).toHaveLength(1)
})

test('an automatic hand-over whose briefing fails to write compacts nothing and says why', async ($, on) => {
  const seen = engine(on, COMPACTED)
  seen.forkFails = true
  await $.session.start(START)
  await toggleLead($)
  await measure($, 65)

  await turnEnd($)
  await settle(seen)

  expect(seen.compacts).toEqual([])
  expect(seen.logged.at(-1)).toBe('handover stopped with no briefing written (empty-reply)')
})

test('a handover from a worktree writes the briefing and its .gitignore under the main checkout', async ($, on) => {
  const seen = engine(on, COMPACTED)
  seen.repoRoot = '/main'
  await $.session.start(START)
  await $.command.run(BY_PERSON)
  expect(Object.keys(seen.written)).toEqual(['/main/.village/.gitignore', '/main/.village/handover-2026-10-23T09-30-00Z.md'])
})
