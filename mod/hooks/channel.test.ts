import type { AgentInfo, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { ChannelTexts, ClosedMeeting, Team } from '../types'
import { agentInfo } from './agentinfo'
import { DECIDE, MEET, POST, REACT, decided, opening, relay } from './channel'
import { palette } from './creatures'
import { statusWord } from './model'
import { REPEAT_WINDOW_MS } from './team'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const PRESENTATION = { isFullscreen: false, columns: 80 } as const
const QUESTION = 'Who changes parse()?'
const CLOSED = 'Meeting parser closed with no decision. Carry on with your work. No reply needed.'

const teammate = (id: string): AgentInfo => agentInfo({ id, teammateId: `${id}@team`, name: id, description: id, type: 'teammate', status: 'running' })
const subagent = (id: string, parentId: string): AgentInfo => agentInfo({ id, parentId, description: `${id} task`, type: 'Explore', status: 'running' })

// Stands in for the engine and reads the model and the posts back as last written, since a test's `$` has no state noun.
function engine(on: On, config?: string) {
  mock.env(on, {})
  on('session.root', () => ({ value: '/' }))
  on('session.repo', () => ({ value: null }))
  mock.session(on)
  const seen = {
    clock: mock.clock(on),
    roster: [teammate('fletcher'), teammate('glazier'), teammate('joiner'), subagent('scout', 'fletcher')],
    team: undefined as Team | undefined,
    posts: {} as Record<string, ChannelTexts>,
    closed: [] as ClosedMeeting[],
    calls: [] as string[],
    sent: [] as { to: string; text: string }[],
    submitted: [] as string[],
    logged: [] as string[],
    registered: [] as { name: string; isDeferred?: boolean }[],
    unreachable: '',
    throwing: '',
    dropping: false,
    written: [] as { path: string; text: string }[],
    refused: [] as string[],
    panes: [] as { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }[],
  }
  on('state.set', (_, e, next) => {
    if (e.plugin === 'village' && e.key === 'model') seen.team = e.value as Team
    if (e.plugin === 'village' && e.key === 'channelPosts') seen.posts = e.value as Record<string, ChannelTexts>
    if (e.plugin === 'village' && e.key === 'closedMeetings') seen.closed = e.value as ClosedMeeting[]

    return next(e)
  })
  on('ui.log', (_, e) => {
    seen.logged.push(e.text)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('tool.register', (_, e) => {
    seen.registered.push({ name: e.name, isDeferred: e.isDeferred })

    return { value: { tool: `mcp__village__${e.name}` } }
  })
  on('fs.read', (_, e) => {
    if (/\/protocol\/[\w-]+\.md$/.test(e.path)) return { value: '' }
    if (!e.path.endsWith('.claude/village.json') || config === undefined) throw new Error('no such file')

    return { value: config }
  })
  on('fs.write', (_, e) => {
    seen.written.push({ path: e.path, text: e.text })

    return { value: undefined }
  })
  on('fs.exists', () => ({ value: false }))
  on('agent.list', () => ({ value: seen.roster }))
  on('ui.panes', () => ({ value: seen.panes }))
  on('ui.open', (_, e) => {
    seen.calls.push(`open ${e.id}`)

    return { value: { isPlaced: true as const } }
  })
  on('ui.close', (_, e) => {
    seen.calls.push(`close ${e.id}`)

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
  on('session.send', (_, e) => {
    if (e.to === seen.unreachable) {
      seen.refused.push(e.to)

      return { isDelivered: false, reason: 'nobody by that name' }
    }
    if (e.to === seen.throwing) throw new Error('classifier gave no verdict')
    seen.sent.push({ to: e.to, text: e.text })

    return { isDelivered: true }
  })
  on('prompt.submit', (_, e) => {
    if (seen.dropping) return { drop: 'a turn is running' }
    seen.submitted.push(e.text)

    return { text: e.text }
  })
  on('session.receive', (_, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))

  return seen
}

async function ruled($: Engine, on: On, config?: string) {
  const seen = engine(on, config)
  await $.session.start(START)
  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })

  return seen
}

// The channel tools are registered at run time, so the generated tool types don't name them.
const call = ($: Engine, tool: string, input: Record<string, unknown>, agentId?: string) =>
  $.tool.call({ tool, ...input, ...(agentId && { agentId }) } as never) as Promise<{ deny?: string; result?: unknown }>
const meet = ($: Engine, attendees: string[], agentId?: string) => call($, MEET, { topic: 'parser', question: QUESTION, attendees }, agentId)
const post = ($: Engine, agentId: string | undefined, text: string, topic = 'parser') => call($, POST, { topic, text }, agentId)
const decide = ($: Engine, decision: string, agentId?: string) => call($, DECIDE, { topic: 'parser', decision }, agentId)
const react = ($: Engine, agentId: string | undefined, number: number, reaction = '+1') => call($, REACT, { topic: 'parser', post: number, reaction }, agentId)
const SEATS = ['weaver', 'miller', 'baker']
const council = ($: Engine, seats: string[], agentId?: string) => call($, MEET, { topic: 'parser', question: QUESTION, seats, rounds: 2 }, agentId)
const word = (seen: { team?: Team }, id: string) => statusWord(seen.team!.agents[id]!)
const from = (name: string) => ({ kind: 'peer' as const, teammate: name, isVerified: true })
const finish = ($: Engine, agentId: string) => $.turn.complete({ turnId: 't1', agentId, answer: '', durationMs: 0, isAborted: false } as never)
const idleText = (name: string) => JSON.stringify({ type: 'idle_notification', from: name, timestamp: '2026-10-23T10:00:00Z', idleReason: 'available', result: 'Posted #1 to parser.' })

test('a meeting sends each attendee the question once, reads meeting for both, and messages nobody else', async ($, on) => {
  const seen = await ruled($, on)

  expect((await meet($, ['fletcher', 'glazier'])).result).toContain('open with fletcher, glazier')
  expect(seen.sent).toEqual([
    { to: 'fletcher', text: opening('lead', 'parser', QUESTION) },
    { to: 'glazier', text: opening('lead', 'parser', QUESTION) },
  ])
  expect(seen.submitted).toEqual([])
  expect([word(seen, 'fletcher'), word(seen, 'glazier')]).toEqual(['meeting', 'meeting'])
  expect(word(seen, 'joiner')).not.toBe('meeting')
  expect(seen.team!.channels!.parser).toEqual({ topic: 'parser', chair: 'lead', members: ['fletcher', 'glazier'], posted: [], heard: [], hearing: [] })
})

test('an unknown attendee, the lead or a subagent fails the call with nothing sent', async ($, on) => {
  const seen = await ruled($, on)

  expect((await meet($, ['fletcher', 'nobody'])).deny).toBe('nobody is not a teammate on the roster')
  expect((await meet($, ['fletcher', 'lead'])).deny).toBe('the lead never attends a meeting')
  expect((await meet($, ['fletcher', 'scout'])).deny).toBe('scout is not a teammate on the roster')
  expect((await meet($, [])).deny).toBe('name at least one teammate to attend')
  expect(seen.sent).toEqual([])
  expect(seen.team!.channels?.parser).toBeUndefined()
})

test('posts wake nobody until the last attendee posts, and then the lead gets one message with every position', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])

  expect((await post($, 'fletcher', 'fletcher changes it\nsince it owns the lexer')).result).toContain('Posted #1 to parser.')
  await post($, 'fletcher', 'glazier reviews')
  await seen.clock.settle()
  expect(seen.submitted).toEqual([])
  expect(seen.sent).toHaveLength(2)
  expect(seen.logged.filter(line => line.startsWith('parser ·'))).toEqual(['parser · fletcher: fletcher changes it'])

  await seen.clock.advance(500)
  await post($, 'glazier', 'fletcher should')
  expect(seen.team!.channels!.parser).toMatchObject({ posted: ['fletcher', 'glazier'], last: { from: 'glazier', at: 500 } })
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain(`Question: ${QUESTION}`)
  expect(seen.submitted[0]).toContain('#1 fletcher: fletcher changes it\nsince it owns the lexer\n#2 fletcher: glazier reviews\n#3 glazier: fletcher should')
  expect(seen.sent).toHaveLength(2)
  expect(seen.logged).toContain('parser · glazier: fletcher should')
})

test("an attendee's message to the lead is delivered as usual and isn't a position", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])

  expect(await $.session.receive({ origin: from('fletcher'), text: 'I think fletcher should' })).toEqual({ text: 'I think fletcher should' })
  expect(seen.team!.channels!.parser!.posted).toEqual([])
})

test('a post from a non-member, or to a channel that is not open, is refused', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])

  expect((await post($, 'joiner', 'me too')).deny).toBe('not in parser')
  expect((await post($, undefined, 'lead view')).deny).toBe('not in parser')
  expect((await post($, 'fletcher', 'hello', 'lexer')).deny).toBe('no open channel lexer')
  expect(seen.posts.parser!.posts).toEqual([])
})

test('a post that lands after the chair closes the meeting is refused, not thrown', async ($, on) => {
  let racing = false
  // The post has read the open channel. The chair's decision closes it before the post writes its text.
  on('state.get', { plugin: 'village', key: 'channelPosts' }, async (_, e, next) => {
    if (racing) {
      racing = false
      await decide($, 'Go with fletcher')
    }

    return next(e)
  })
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  racing = true

  expect((await post($, 'fletcher', 'fletcher changes it')).deny).toBe('no open channel parser')
  expect(seen.posts.parser).toBeUndefined()
})

test('decide sends each attendee the decision, clears meeting, logs it and drops the channel', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')

  expect((await decide($, 'fletcher changes it, glazier reviews', 'fletcher')).deny).toBe('only lead decides parser')
  expect((await decide($, 'fletcher changes it, glazier reviews')).result).toBe('Decided parser, sent to fletcher, glazier.')
  expect(seen.sent.slice(2)).toEqual([
    { to: 'fletcher', text: decided('parser', 'fletcher changes it, glazier reviews') },
    { to: 'glazier', text: decided('parser', 'fletcher changes it, glazier reviews') },
  ])
  expect(seen.logged).toContain('decided parser: fletcher changes it, glazier reviews')
  expect([word(seen, 'fletcher'), word(seen, 'glazier')]).not.toContain('meeting')
  expect(seen.team!.channels?.parser).toBeUndefined()
  expect(seen.posts.parser).toBeUndefined()
})

test('a decision no member can be sent wakes the lead once with the text and the names, and the meeting still closes', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  seen.unreachable = 'fletcher'
  seen.throwing = 'glazier'
  const before = seen.submitted.length

  const result = (await decide($, 'fletcher changes it')).result as string
  await seen.clock.settle()
  expect(result).toBe('Decided parser. fletcher, glazier could not be reached. The lead was asked to forward the decision to them.')
  expect(seen.submitted).toHaveLength(before + 1)
  expect(seen.submitted.at(-1)).toBe(`The mod could not send the decision on parser to fletcher, glazier (no implementation for session.send). Send each of them this text word for word:\n\n${decided('parser', 'fletcher changes it')}`)
  expect(seen.team!.channels?.parser).toBeUndefined()
})

test('a forward to the lead that is dropped is logged with the meeting and the text to pass on by hand', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  seen.unreachable = 'fletcher'
  seen.dropping = true

  await decide($, 'fletcher changes it')
  await seen.clock.settle()
  const [saved] = seen.written.filter(w => w.path.includes('/undelivered/'))
  expect(saved!.path).toMatch(/^\/\.village\/undelivered\/parser-\d+\.md$/)
  expect(saved!.text).toBe(`The mod could not send the decision on parser to fletcher (nobody by that name). Send each of them this text word for word:\n\n${decided('parser', 'fletcher changes it')}`)
  expect(seen.logged.some(line => /^parser: lead not told \(a turn is running\)\. Forward the text in \/+\.village\/undelivered\/parser-\d+\.md by hand$/.test(line))).toBe(true)
})

test('a summary to the lead chair that is dropped is saved to a file to pass on by hand', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  seen.dropping = true
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()

  const saved = seen.written.find(w => w.path.includes('/undelivered/'))
  expect(saved?.text).toContain('#1 fletcher: mine\n#2 glazier: theirs')
  expect(seen.logged.some(line => line.startsWith('parser: lead not told (a turn is running)'))).toBe(true)
})

test('deciding with one position in logs how many were in', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  await decide($, 'fletcher changes it')
  expect(seen.logged).toContain('decided parser with 1 of 2 positions: fletcher changes it')
})

test('an attendee that leaves drops out, the summary goes once the rest have posted, and the last leaving closes it undecided', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  seen.roster = [teammate('fletcher'), teammate('joiner')]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher'])
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('#1 fletcher: mine\nNo answer from glazier.')

  seen.roster = [teammate('joiner')]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.logged).toContain('parser closed undecided')
  expect(seen.team!.channels?.parser).toBeUndefined()
  expect(seen.posts.parser).toBeUndefined()
  expect(seen.submitted).toHaveLength(2)
  expect(seen.submitted[1]).toBe('Meeting on parser closed with no decision.')
})

test('an attendee the mod cannot reach is named and left out', async ($, on) => {
  const seen = await ruled($, on)
  seen.unreachable = 'glazier'

  expect((await meet($, ['fletcher', 'glazier'])).result).toContain('open with fletcher. glazier could not be reached.')
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher'])
})

test('a reload keeps an open meeting and its posts', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  await $.session.start(START)
  expect(seen.team!.channels!.parser!.posted).toEqual(['fletcher'])
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()
  expect(seen.submitted[0]).toContain('#1 fletcher: mine\n#2 glazier: theirs')
})

test("a teammate's meeting is chaired by that teammate, whose summary arrives as a message", async ($, on) => {
  const seen = await ruled($, on)

  await meet($, ['glazier', 'joiner'], 'fletcher')
  expect(seen.sent[0]).toEqual({ to: 'glazier', text: opening('fletcher', 'parser', QUESTION) })
  await post($, 'glazier', 'mine')
  await post($, 'joiner', 'theirs')
  await seen.clock.settle()
  expect(seen.submitted).toEqual([])
  expect(seen.sent[2]!.to).toBe('fletcher')
  expect(seen.sent[2]!.text).toContain('#1 glazier: mine\n#2 joiner: theirs')

  expect((await decide($, 'glazier does it')).deny).toBe('only fletcher decides parser')
  expect((await decide($, 'glazier does it', 'fletcher')).result).toBe('Decided parser, sent to glazier, joiner.')
})

test("a subagent's meeting is refused", async ($, on) => {
  const seen = await ruled($, on)

  expect((await meet($, ['glazier'], 'scout')).deny).toBe('only the lead or a teammate opens a channel')
  expect(seen.sent).toEqual([])
})

test("a member's idle report is held while its meeting is open, and for a window after the decision", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ consumed: 'held idle report from fletcher (in meeting parser)' })
  expect(seen.logged).toContain('held idle report from fletcher (in meeting parser): Posted #1 to parser.')
  expect(await $.session.receive({ origin: from('joiner'), text: idleText('joiner') })).toEqual({ text: idleText('joiner') })

  await decide($, 'fletcher changes it')
  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ consumed: 'held idle report from fletcher (decided parser)' })
  expect(seen.logged).toContain('held idle report from fletcher (decided parser): Posted #1 to parser.')

  await seen.clock.advance(REPEAT_WINDOW_MS)
  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ text: idleText('fletcher') })
})

test("a member's later idle reports are delivered once the window since its post has passed, with the meeting still open", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  await seen.clock.advance(REPEAT_WINDOW_MS)
  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ text: idleText('fletcher') })
})

test("a respawned teammate's idle report is judged by the new agent, not its departed namesake", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await decide($, 'fletcher changes it')

  seen.roster = [{ ...teammate('fletcher'), status: 'completed' }, teammate('glazier'), teammate('joiner'), { ...teammate('fletcher-2'), name: 'fletcher' }]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ text: idleText('fletcher') })
})

test('with lead rules off each tool says so, sends nothing and changes no status', async ($, on) => {
  const seen = engine(on)
  await $.session.start(START)

  for (const ran of [await meet($, ['fletcher']), await post($, 'fletcher', 'mine'), await react($, 'fletcher', 1), await decide($, 'done')]) expect(ran.deny).toBe('lead rules are off')
  expect(seen.sent).toEqual([])
  expect(word(seen, 'fletcher')).not.toBe('meeting')
})

test('with meetings switched off each tool says so and sends nothing', async ($, on) => {
  const seen = await ruled($, on, JSON.stringify({ lead: { meetings: false } }))

  for (const ran of [await meet($, ['fletcher']), await post($, 'fletcher', 'mine'), await react($, 'fletcher', 1), await decide($, 'done')]) {
    expect(ran.deny).toBe('meetings are switched off in .claude/village.json')
  }
  expect(seen.sent).toEqual([])
})

test("a teammate chair that leaves closes its meeting undecided, and its members' idle reports are delivered again", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['glazier', 'joiner'], 'fletcher')
  await post($, 'glazier', 'mine')

  seen.roster = [{ ...teammate('fletcher'), status: 'completed' }, teammate('glazier'), teammate('joiner')]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.logged).toContain('parser closed undecided')
  expect(seen.team!.channels?.parser).toBeUndefined()
  expect(seen.posts.parser).toBeUndefined()
  expect(seen.sent.slice(2)).toEqual([
    { to: 'glazier', text: CLOSED },
    { to: 'joiner', text: CLOSED },
  ])
  expect(await $.session.receive({ origin: from('glazier'), text: idleText('glazier') })).toEqual({ text: idleText('glazier') })
})

test("a member that has not posted yet has its idle report delivered", async ($, on) => {
  await ruled($, on)
  await meet($, ['fletcher', 'glazier'])

  expect(await $.session.receive({ origin: from('glazier'), text: idleText('glazier') })).toEqual({ text: idleText('glazier') })
})

test('switching lead rules off closes each open meeting undecided and tells its members', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })
  expect(seen.logged).toContain('parser closed undecided')
  expect(seen.team!.channels?.parser).toBeUndefined()
  expect(seen.posts.parser).toBeUndefined()
  expect(seen.sent.slice(2)).toEqual([
    { to: 'fletcher', text: CLOSED },
    { to: 'glazier', text: CLOSED },
  ])
})

test('a summary the chair cannot be sent is logged', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['glazier', 'joiner'], 'fletcher')
  await post($, 'glazier', 'mine')

  seen.unreachable = 'fletcher'
  await post($, 'joiner', 'theirs')
  await seen.clock.settle()
  expect(seen.logged).toContain('parser: summary not sent: nobody by that name')
})

test("with lead rules switched off mid-meeting, a member's idle report is delivered", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])

  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })
  expect(seen.team!.leadRules).toBeUndefined()
  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ text: idleText('fletcher') })
})

test('a member that heard the opening and ends its turn without posting counts as no answer, and the summary names it', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier', 'joiner'])
  await $.turn.start({ text: opening('lead', 'parser', QUESTION), turnId: 't1', agentId: 'joiner' })
  await finish($, 'joiner')

  expect(await $.session.receive({ origin: from('joiner'), text: idleText('joiner') })).toEqual({ consumed: 'held idle report from joiner (no answer in parser)' })
  expect(seen.logged).toContain('held idle report from joiner (no answer in parser): Posted #1 to parser.')
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher', 'glazier'])

  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toMatch(/^Meeting on parser: 2 of 3 positions are in\./)
  expect(seen.submitted[0]).toContain('#1 fletcher: mine\n#2 glazier: theirs\nNo answer from joiner.')
})

test('a member whose turn wraps the opening counts as having heard it', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await $.turn.start({ text: `Earlier work finished.\n\n${opening('lead', 'parser', QUESTION)}`, turnId: 't1', agentId: 'glazier' })
  await finish($, 'glazier')

  expect(await $.session.receive({ origin: from('glazier'), text: idleText('glazier') })).toEqual({ consumed: 'held idle report from glazier (no answer in parser)' })
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher'])
})

test('a member that heard and then posted is held as usual, and a late post from a member dropped as no answer is refused', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier', 'joiner'])
  await $.turn.start({ text: opening('lead', 'parser', QUESTION), turnId: 't1', agentId: 'fletcher' })
  await post($, 'fletcher', 'mine')

  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ consumed: 'held idle report from fletcher (in meeting parser)' })
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher', 'glazier', 'joiner'])

  await $.turn.start({ text: opening('lead', 'parser', QUESTION), turnId: 't2', agentId: 'joiner' })
  await finish($, 'joiner')
  await $.session.receive({ origin: from('joiner'), text: idleText('joiner') })
  expect((await post($, 'joiner', 'late')).deny).toBe('not in parser')
})

test('a member that ends its turn without posting after the others have posted is counted as no answer', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier', 'joiner'])
  await $.turn.start({ text: opening('lead', 'parser', QUESTION), turnId: 't1', agentId: 'joiner' })
  await finish($, 'joiner')
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()
  expect(seen.submitted).toEqual([])

  expect(await $.session.receive({ origin: from('joiner'), text: idleText('joiner') })).toEqual({ consumed: 'held idle report from joiner (no answer in parser)' })
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('No answer from joiner.')
})

test("a busy member's report from earlier work, arriving before its meeting turn completes, is delivered and it stays in the meeting", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await $.turn.start({ text: opening('lead', 'parser', QUESTION), turnId: 't1', agentId: 'fletcher' })

  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ text: idleText('fletcher') })
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher', 'glazier'])
})

test('a meeting whose only attendee is silent tells the lead that no positions came in', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher'])
  await $.turn.start({ text: opening('lead', 'parser', QUESTION), turnId: 't1', agentId: 'fletcher' })
  await finish($, 'fletcher')

  expect(await $.session.receive({ origin: from('fletcher'), text: idleText('fletcher') })).toEqual({ consumed: 'held idle report from fletcher (no answer in parser)' })
  await seen.clock.settle()
  expect(seen.submitted).toEqual(['Meeting on parser closed: no positions came in.'])
})

test('a meeting whose only attendee is silent tells a teammate chair that no positions came in', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['glazier'], 'fletcher')
  await $.turn.start({ text: opening('fletcher', 'parser', QUESTION), turnId: 't1', agentId: 'glazier' })
  await finish($, 'glazier')

  expect(await $.session.receive({ origin: from('glazier'), text: idleText('glazier') })).toEqual({ consumed: 'held idle report from glazier (no answer in parser)' })
  await seen.clock.settle()
  expect(seen.sent.slice(1)).toEqual([{ to: 'fletcher', text: 'Meeting on parser closed: no positions came in.' }])
})

test('switching lead rules off tells a lead chair that its meeting closed', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])

  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })
  await seen.clock.settle()
  expect(seen.submitted.at(-1)).toBe('Meeting on parser closed: lead rules were switched off.')
})

test('switching lead rules off tells a teammate chair that its meeting closed', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['glazier'], 'fletcher')

  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })
  await seen.clock.settle()
  expect(seen.sent.filter(message => message.to === 'fletcher')).toEqual([{ to: 'fletcher', text: 'Meeting on parser closed: lead rules were switched off.' }])
})

test("a member that has not heard the opening has its idle report delivered and stays in the meeting", async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier', 'joiner'])

  expect(await $.session.receive({ origin: from('joiner'), text: idleText('joiner') })).toEqual({ text: idleText('joiner') })
  expect(seen.team!.channels!.parser!.members).toEqual(['fletcher', 'glazier', 'joiner'])
})

test('the four tools are registered deferred', async ($, on) => {
  const seen = engine(on)
  await $.session.start(START)

  expect(seen.registered).toEqual([
    { name: 'meet', isDeferred: true },
    { name: 'post', isDeferred: true },
    { name: 'react', isDeferred: true },
    { name: 'decide', isDeferred: true },
  ])
})

const pane = (id: 'meeting' | 'village') =>
  ({
    plugin: 'village',
    component: 'Pane',
    requestId: id,
    surface: 'terminal',
    props: { title: id, isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

const onTopic = ($: Engine, tool: string, topic: string, input: Record<string, unknown>) => call($, tool, { topic, ...input })

// The lead rules open the village on its first teammate, so the fallback tests hide it first. The command toggles it.
const toggleVillage = ($: Engine) => $.command.run({ command: 'village', args: '', origin: { kind: 'composer' }, presentation: PRESENTATION })

test('a meeting opens its pane by itself', async ($, on) => {
  const seen = await ruled($, on)
  await toggleVillage($)
  await meet($, ['fletcher', 'glazier'])

  expect(seen.calls.slice(-2)).toEqual(['close meeting', 'open meeting'])
})

test('a meeting opens its tab while the village is placed behind another tab', async ($, on) => {
  const seen = await ruled($, on)
  seen.panes = [{ id: 'village', title: 'Village', isShown: false, isFocused: false, isPlaced: true }]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  seen.calls.length = 0

  await meet($, ['fletcher', 'glazier'])
  expect(seen.calls.slice(-2)).toEqual(['close meeting', 'open meeting'])
})

test('a meeting opens no tab while the village is placed', async ($, on) => {
  const seen = await ruled($, on)
  seen.calls.length = 0

  await meet($, ['fletcher', 'glazier'])
  expect(seen.calls).not.toContain('open meeting')
  expect(seen.calls).not.toContain('close meeting')
})

test('an open meeting draws under the villagers while the village is placed', async ($, on) => {
  await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')

  const ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /Q  Who changes parse\(\)\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^mine$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^waiting on glazier$/ })).toBeDefined()
  await ui.unmount()
})

test('the village recaps the last closed meeting until the village is hidden or a meeting opens', async ($, on) => {
  await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await decide($, 'fletcher changes it')

  let ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /Q  Who changes parse\(\)\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^fletcher changes it$/ })).toBeDefined()
  await ui.unmount()

  await toggleVillage($)
  await toggleVillage($)
  ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /Q  / })).toBeUndefined()
  await ui.unmount()

  await onTopic($, MEET, 'lexer', { question: 'Who owns the lexer?', attendees: ['joiner'] })
  ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /Q  Who owns the lexer\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^fletcher changes it$/ })).toBeUndefined()
  await ui.unmount()
})

const runMeeting = ($: Engine, args = '') => $.command.run({ command: 'village', args: `meeting ${args}`.trim(), origin: { kind: 'composer' }, presentation: PRESENTATION })

test('/village meeting says so when there are no meetings', async ($, on) => {
  const seen = await ruled($, on)
  seen.calls.length = 0

  expect(await runMeeting($)).toEqual({ text: 'No meetings yet.' })
  expect(seen.calls).not.toContain('open meeting')
})

test('/village meeting opens the pane on the latest meeting even with the village shown', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await decide($, 'fletcher changes it')
  await onTopic($, MEET, 'lexer', { question: 'Who owns the lexer?', attendees: ['joiner'] })
  await onTopic($, DECIDE, 'lexer', { decision: 'joiner owns it' })
  seen.calls.length = 0

  expect(await runMeeting($)).toEqual({ text: 'Meeting lexer shown.' })
  expect(seen.calls.slice(-2)).toEqual(['close meeting', 'open meeting'])
  const ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /Q  Who owns the lexer\?/ })).toBeDefined()
  await ui.unmount()
})

test('/village meeting <topic> opens an older meeting, and an unknown topic lists them', async ($, on) => {
  await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await decide($, 'fletcher changes it')
  await onTopic($, MEET, 'lexer', { question: 'Who owns the lexer?', attendees: ['joiner'] })
  await onTopic($, DECIDE, 'lexer', { decision: 'joiner owns it' })

  expect(await runMeeting($, 'Parser')).toEqual({ text: 'Meeting parser shown.' })
  const ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /Q  Who changes parse\(\)\?/ })).toBeDefined()
  await ui.unmount()
  expect(await runMeeting($, 'nope')).toEqual({ text: 'No meeting on "nope". Meetings: parser, lexer.' })
})

test('/village meeting lists a reused topic once', async ($, on) => {
  await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await decide($, 'first')
  await meet($, ['fletcher', 'glazier'])
  await decide($, 'second')
  await onTopic($, MEET, 'lexer', { question: 'Who owns the lexer?', attendees: ['joiner'] })
  await onTopic($, DECIDE, 'lexer', { decision: 'joiner owns it' })

  expect(await runMeeting($, 'nope')).toEqual({ text: 'No meeting on "nope". Meetings: parser, lexer.' })
})

test('two open meetings on the village flip with the chip buttons', async ($, on) => {
  await ruled($, on)
  await meet($, ['fletcher'])
  await onTopic($, MEET, 'lexer', { question: 'Who owns the lexer?', attendees: ['joiner'] })

  const ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /Q  Who owns the lexer\?/ })).toBeDefined()
  await ui.press({ key: 'chip-0' })
  expect(await ui.find({ type: 'Text', text: /Q  Who changes parse\(\)\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Q  Who owns the lexer\?/ })).toBeUndefined()
  await ui.unmount()
})

test('pressing a creature that reads meeting reopens the meeting, and any other creature opens its agent view', async ($, on) => {
  const seen = await ruled($, on)
  await toggleVillage($)
  await meet($, ['fletcher', 'glazier'])
  seen.calls.length = 0

  const ui = await $.ui.mount(pane('village'))
  await ui.press({ key: 'fletcher' })
  expect(seen.calls).toEqual(['close meeting', 'open meeting'])
  await ui.press({ key: 'joiner' })
  expect(seen.calls.slice(2)).toEqual(['close agent-view', 'open agent-view'])
  await ui.unmount()
})

test('an open meeting shows its question, each post in its sender colour, and who it is waiting on', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier', 'joiner'])
  await post($, 'fletcher', 'I change it, it owns the lexer')

  const ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /Q  Who changes parse\(\)\?/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^I change it, it owns the lexer$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^fletcher$/ }))?.props.color).toBe(palette('mid').creatures[seen.team!.agents.fletcher!.colour!])
  expect(await ui.find({ type: 'Text', text: /^waiting on glazier, joiner$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /no answer/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^open$/ })).toBeDefined()
  await ui.unmount()
})

test('an attendee that dropped reads as no answer, and is no longer waited on', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')
  seen.roster = [teammate('fletcher'), teammate('joiner')]
  await seen.clock.advance(1000)
  await seen.clock.settle()

  const ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /^no answer from glazier$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /waiting on/ })).toBeUndefined()
  await ui.unmount()
})

test('a decided meeting stays readable with its decision, and one closed undecided says so', async ($, on) => {
  const seen = await ruled($, on)
  await meet($, ['fletcher', 'glazier'])
  await post($, 'fletcher', 'mine')
  await decide($, 'fletcher changes it')

  expect(seen.closed).toHaveLength(1)
  expect(seen.closed[0]).toMatchObject({ topic: 'parser', question: QUESTION, chair: 'lead', posts: [{ from: 'fletcher', text: 'mine' }], decision: 'fletcher changes it' })
  expect(seen.closed[0]!.members.map(m => m.name)).toEqual(['fletcher', 'glazier'])
  expect(seen.team!.channels?.parser).toBeUndefined()
  let ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /^decided$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^fletcher changes it$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^no answer from glazier$/ })).toBeDefined()
  await ui.unmount()

  await onTopic($, MEET, 'lexer', { question: 'Who owns the lexer?', attendees: ['joiner'] })
  await $.command.run({ command: 'village', args: 'lead', origin: { kind: 'composer' }, presentation: PRESENTATION })
  expect(seen.closed.map(m => m.topic)).toEqual(['parser', 'lexer'])
  expect('decision' in seen.closed[1]!).toBe(false)
  ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /^closed, no decision$/ })).toBeDefined()
  await ui.unmount()
})

test('the history keeps the last 5 closed meetings, and a button flips the view between them', async ($, on) => {
  const seen = await ruled($, on)
  for (let i = 0; i < 7; i++) {
    await onTopic($, MEET, `t${i}`, { question: `Question ${i}?`, attendees: ['fletcher'] })
    await onTopic($, DECIDE, `t${i}`, { decision: `Decision ${i}` })
  }
  expect(seen.closed.map(m => m.topic)).toEqual(['t2', 't3', 't4', 't5', 't6'])

  const ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /^Decision 6$/ })).toBeDefined()
  await ui.press({ key: 'chip-0' })
  expect(await ui.find({ type: 'Text', text: /^Decision 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Decision 6$/ })).toBeUndefined()
  await ui.unmount()
})

test('the view says so when no meeting has been called', async ($, on) => {
  await ruled($, on)

  const ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /No meeting yet/ })).toBeDefined()
  await ui.unmount()
})

// A council: fletcher chairs, weaver, miller and baker hold its seats, and joiner is another teammate.
async function seated($: Engine, on: On) {
  const seen = await ruled($, on)
  seen.roster = [teammate('fletcher'), teammate('joiner'), ...SEATS.map(teammate)]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  seen.sent.length = 0

  return seen
}

// Each member's turn begins with the last message the mod sent it, as the engine starts it.
const hear = async ($: Engine, seen: ReturnType<typeof engine>, ids: string[]) => {
  for (const id of ids) await $.turn.start({ text: seen.sent.findLast(m => m.to === id)!.text, turnId: `r2-${id}`, agentId: id })
}

// The council's round 1, after which each member is hearing the round-2 message.
const roundOne = ($: Engine, seen: ReturnType<typeof engine>) => roundOneTo($, seen, SEATS)
// Round 1, with only the named members hearing round 2.
const roundOneTo = async ($: Engine, seen: ReturnType<typeof engine>, reached: string[]) => {
  for (const [id, text] of [['weaver', 'build it'], ['miller', 'shrink it'], ['baker', 'hold it']] as const) await post($, id, text)
  await seen.clock.settle()
  await hear($, seen, reached)
}

test('a channel with seats messages nobody when it opens, and only the named teammates take the seats', async ($, on) => {
  const seen = await seated($, on)

  expect((await council($, SEATS, 'fletcher')).result).toContain('Meeting parser is open with seats for weaver, miller, baker.')
  expect(seen.sent).toEqual([])
  expect(seen.team!.channels!.parser).toMatchObject({ chair: 'fletcher', members: [], seats: SEATS, round: 1, rounds: 2 })

  expect((await post($, 'joiner', 'me too')).deny).toBe('not in parser, and its seats are for weaver, miller, baker')
  await post($, 'weaver', 'build it')
  expect(seen.team!.channels!.parser).toMatchObject({ members: ['weaver'], seats: ['miller', 'baker'], posted: ['weaver'] })
  expect(word(seen, 'weaver')).toBe('meeting')
})

test('a seat whose teammate fails before posting is freed, so the round completes and names it as no answer', async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS })
  await post($, 'weaver', 'build it')
  await post($, 'miller', 'shrink it')

  seen.roster = seen.roster.map(agent => (agent.id === 'baker' ? { ...agent, status: 'failed' as const } : agent))
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.team!.channels!.parser!.seats).toBeUndefined()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('2 of 3 positions are in')
  expect(seen.submitted[0]).toContain('No answer from baker.')
})

test('a seat whose teammate, spawned after the meeting opened, ends a turn without posting is freed and held as no answer', async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['weaver', 'gong'] })
  seen.roster = [...seen.roster, teammate('gong')]
  await seen.clock.advance(1000)
  await post($, 'weaver', 'build it')
  await $.turn.start({ text: 'Your brief: post your case to parser.', turnId: 't1', agentId: 'gong' })
  await finish($, 'gong')

  expect(await $.session.receive({ origin: from('gong'), text: idleText('gong') })).toEqual({ consumed: 'held idle report from gong (no answer in parser)' })
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('No answer from gong.')
})

test('a seat named for a teammate already live keeps its seat through an unrelated turn, and only its post or its leaving fills or frees it', async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['weaver', 'baker'] })
  await post($, 'weaver', 'build it')
  await $.turn.start({ text: 'Your reviewer found two issues.', turnId: 't1', agentId: 'baker' })
  await finish($, 'baker')

  expect(await $.session.receive({ origin: from('baker'), text: idleText('baker') })).toEqual({ text: idleText('baker') })
  expect(seen.team!.channels!.parser!.seats).toEqual(['baker'])
  expect((await post($, 'baker', 'hold it')).result).toContain('Posted #2 to parser.')
  await seen.clock.settle()
  expect(seen.submitted[0]).toContain('every position is in')
})

test('a seat teammate spawned since the last roster tick is known from the live roster', async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['gong', 'potter'] })
  seen.roster = [...seen.roster, teammate('gong'), teammate('potter')]

  await $.turn.start({ text: 'Your brief: post your case to parser.', turnId: 't1', agentId: 'gong' })
  await finish($, 'gong')
  expect((await post($, 'potter', 'build it')).result).toContain('Posted #1 to parser.')
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(await $.session.receive({ origin: from('gong'), text: idleText('gong') })).toEqual({ consumed: 'held idle report from gong (no answer in parser)' })
  await seen.clock.settle()
  expect(seen.submitted[0]).toContain('No answer from gong.')
})

test("an idle report from a seat teammate's earlier work leaves its seat open", async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['weaver', 'baker'] })

  expect(await $.session.receive({ origin: from('baker'), text: idleText('baker') })).toEqual({ text: idleText('baker') })
  expect(seen.team!.channels!.parser!.seats).toEqual(['weaver', 'baker'])
})

test('a seat named after a teammate that had already left waits for the new teammate of that name', async ($, on) => {
  const seen = await seated($, on)
  seen.roster = [...seen.roster, { ...teammate('gong-1'), name: 'gong', status: 'completed' as const }]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['gong'] })
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.team!.channels!.parser!.seats).toEqual(['gong'])

  seen.roster = [...seen.roster, { ...teammate('gong-2'), name: 'gong' }]
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect((await post($, 'gong-2', 'build it')).result).toContain('Posted #1 to parser.')
  await seen.clock.settle()
  expect(seen.submitted[0]).toContain('every position is in')
})

test('a seat named for a teammate not yet spawned waits for it', async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['weaver', 'gong'] })
  await post($, 'weaver', 'build it')
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.team!.channels!.parser!.seats).toEqual(['gong'])

  seen.roster = [...seen.roster, teammate('gong')]
  await seen.clock.advance(1000)
  await post($, 'gong', 'shrink it')
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('every position is in')
})

test('the lead opens a council chaired by a teammate, which alone gets the summary and decides', async ($, on) => {
  const seen = await seated($, on)

  const opened = await call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS, rounds: 2, chair: 'fletcher' })
  expect(opened.result).toContain('Meeting parser is open with seats for weaver, miller, baker, chaired by fletcher.')
  expect(opened.result).toContain(`fletcher gets both rounds together in one message and decides with ${DECIDE}.`)
  expect(seen.team!.channels!.parser).toMatchObject({ chair: 'fletcher', members: [], seats: SEATS })
  expect(seen.sent).toEqual([])

  await roundOne($, seen)
  expect(seen.sent.map(m => m.text)).toEqual(SEATS.map(() => relay('fletcher', 'parser', QUESTION, '#1 weaver: build it\n#2 miller: shrink it\n#3 baker: hold it')))
  seen.sent.length = 0
  for (const id of SEATS) await post($, id, 'build it small')
  await seen.clock.settle()
  expect(seen.submitted).toEqual([])
  expect(seen.sent.map(m => m.to)).toEqual(['fletcher'])

  expect((await decide($, 'build it small')).deny).toBe('only fletcher decides parser')
  expect((await decide($, 'build it small', 'fletcher')).result).toBe('Decided parser, sent to weaver, miller, baker.')
})

test('a named chair that leaves closes the meeting undecided and tells the lead that opened it', async ($, on) => {
  const seen = await seated($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS, rounds: 2, chair: 'fletcher' })
  await post($, 'weaver', 'build it')

  seen.roster = seen.roster.map(agent => (agent.id === 'fletcher' ? { ...agent, status: 'failed' as const } : agent))
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.team!.channels?.parser).toBeUndefined()
  expect(seen.submitted).toEqual(['Meeting on parser closed with no decision, because its chair fletcher left. Its posts are kept in the meeting view.'])
})

test('a chair spawned since the last roster tick is known from the live roster', async ($, on) => {
  const seen = await seated($, on)
  seen.roster = [...seen.roster, teammate('gong')]

  expect((await call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS, rounds: 2, chair: 'gong' })).result).toContain('chaired by gong')
  expect(seen.team!.channels!.parser!.chair).toBe('gong')
})

test("a chair named in another case is called by its roster name, so its attendees hear the opening", async ($, on) => {
  const seen = await seated($, on)

  expect((await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['weaver'], chair: 'Joiner' })).result).toContain('reach joiner')
  expect(seen.sent).toEqual([{ to: 'weaver', text: opening('joiner', 'parser', QUESTION) }])
})

test('a chair respawned under the name of one that left is found on the live roster', async ($, on) => {
  const seen = await seated($, on)
  seen.roster = [...seen.roster, { ...teammate('gong-1'), name: 'gong', status: 'completed' as const }]
  await seen.clock.advance(1000)
  seen.roster = [...seen.roster, { ...teammate('gong-2'), name: 'gong' }]

  expect((await call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS, rounds: 2, chair: 'gong' })).result).toContain('chaired by gong')
  expect(seen.team!.channels!.parser!.chair).toBe('gong-2')
})

test('a named chair must be a teammate on the roster that holds no seat', async ($, on) => {
  const seen = await seated($, on)
  seen.roster = [...seen.roster, subagent('scout', 'fletcher')]
  await seen.clock.advance(1000)
  const open = (chair: string) => call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS, rounds: 2, chair })

  expect((await open('nobody')).deny).toBe('nobody is not a teammate on the roster, so it cannot chair')
  expect((await open('scout')).deny).toBe('scout is not a teammate on the roster, so it cannot chair')
  expect((await call($, MEET, { topic: 'parser', question: QUESTION, seats: SEATS, rounds: 2, chair: 'lead' }, 'joiner')).deny).toBe('lead is not a teammate on the roster, so it cannot chair')
  expect((await open('weaver')).deny).toBe('the chair never takes a seat in its own meeting')
  expect(seen.team!.channels?.parser).toBeUndefined()
  expect((await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['joiner'], chair: 'joiner' })).deny).toBe('the chair never attends its own meeting')
})

test('a relay still due after a reload is sent on the next roster tick, once', async ($, on) => {
  let reloaded = false
  let relayed: () => boolean = () => false
  // A reload cancels the relay's timer and keeps the model, so the stored channel reads as due until the relay goes out.
  on('state.get', { plugin: 'village', key: 'model' }, async (_, e, next) => {
    const got = (await next(e)) as { value: { value: Team; version: number } }
    const parser = got.value?.value?.channels?.parser
    if (reloaded && relayed()) reloaded = false
    if (!reloaded || !parser) return got

    return { ...got, value: { ...got.value, value: { ...got.value.value, channels: { parser: { ...parser, relay: true as const } } } } }
  })
  const seen = await seated($, on)
  relayed = () => seen.sent.length > 0
  await council($, SEATS, 'fletcher')
  await roundOne($, seen)
  seen.sent.length = 0

  reloaded = true
  await seen.clock.advance(1000)
  await seen.clock.settle()
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.sent.map(m => m.to)).toEqual(SEATS)
  expect(seen.sent[0]!.text).toContain('#1 weaver: build it')
  expect(seen.team!.channels!.parser!.relay).toBeUndefined()
})

test('the last seat closes round 1, and each member is sent the round-1 posts numbered while the chair is sent nothing', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await post($, 'weaver', 'build it')
  await post($, 'miller', 'shrink it')
  await seen.clock.settle()
  expect(seen.sent).toEqual([])

  await post($, 'baker', 'hold it')
  await seen.clock.settle()
  const text = relay('fletcher', 'parser', QUESTION, '#1 weaver: build it\n#2 miller: shrink it\n#3 baker: hold it')
  expect(seen.sent).toEqual(['weaver', 'miller', 'baker'].map(to => ({ to, text })))
  expect(seen.team!.channels!.parser).toMatchObject({ round: 2, posted: [], members: ['weaver', 'miller', 'baker'] })
  expect(seen.team!.channels!.parser!.seats).toBeUndefined()
})

test('round 2 posts reach nobody until the last, which sends the chair one summary of both rounds', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await roundOne($, seen)
  await seen.clock.settle()
  seen.sent.length = 0

  expect((await post($, 'weaver', 'still build it')).result).toContain('Posted #4 to parser.')
  await post($, 'miller', 'build it small')
  await seen.clock.settle()
  expect(seen.sent).toEqual([])
  await post($, 'baker', 'fine, build it small')
  await seen.clock.settle()
  expect(seen.sent).toHaveLength(1)
  expect(seen.sent[0]!.to).toBe('fletcher')
  expect(seen.sent[0]!.text).toContain('Round 1\n#1 weaver: build it\n#2 miller: shrink it\n#3 baker: hold it\nRound 2\n#4 weaver: still build it\n#5 miller: build it small\n#6 baker: fine, build it small')
})

test('a member that fails in round 2 drops out and the summary names it as no answer', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await roundOne($, seen)
  await post($, 'weaver', 'still build it')
  await post($, 'miller', 'build it small')

  seen.roster = seen.roster.map(agent => (agent.id === 'baker' ? { ...agent, status: 'failed' as const } : agent))
  await seen.clock.advance(1000)
  await seen.clock.settle()
  const told = seen.sent.filter(m => m.to === 'fletcher')
  expect(told).toHaveLength(1)
  expect(told[0]!.text).toMatch(/^Meeting on parser: 2 of 3 positions are in after round 2\./)
  expect(told[0]!.text).toContain('No answer in round 2 from baker.')
})

test('a round-2 message that is refused or throws keeps the members and the meeting, and hands the lead the message once', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  seen.unreachable = 'miller'
  seen.throwing = 'baker'
  for (const [id, text] of [['weaver', 'build it'], ['miller', 'shrink it'], ['baker', 'hold it']] as const) await post($, id, text)
  await seen.clock.settle()
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.sent.map(m => m.to)).toEqual(['weaver'])
  expect(seen.refused).toEqual(['miller'])
  expect(seen.team!.channels!.parser).toMatchObject({ round: 2, members: SEATS })
  expect(seen.logged).toContain('parser: round 2 not delivered to miller, baker')
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toMatch(/^The mod could not send round 2 of parser to miller, baker \(no implementation for session\.send\)\. Send each of them this text word for word, keeping its first line, since the mod tracks the round by it:/)
  expect(seen.submitted[0]).toContain(relay('fletcher', 'parser', QUESTION, '#1 weaver: build it\n#2 miller: shrink it\n#3 baker: hold it'))
})

test('a round-2 message reworded before a member begins its turn does not count as the member hearing it', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await roundOneTo($, seen, ['weaver', 'miller'])
  const sent = seen.sent.findLast(m => m.to === 'baker')!.text
  const reworded = sent.replace('Meeting with fletcher on parser, round 2 of 2:', 'Fletcher sums up parser:')
  expect(reworded).not.toBe(sent)
  await $.turn.start({ text: reworded, turnId: 'r2-baker', agentId: 'baker' })
  expect(seen.team!.channels!.parser).toMatchObject({ hearing: ['weaver', 'miller'] })
})

test('a member round 2 missed that leaves drops out, and the meeting goes on without it', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  seen.unreachable = 'baker'
  await roundOneTo($, seen, ['weaver', 'miller'])
  await post($, 'weaver', 'still build it')
  await post($, 'miller', 'build it small')

  seen.roster = seen.roster.map(agent => (agent.id === 'baker' ? { ...agent, status: 'failed' as const } : agent))
  await seen.clock.advance(1000)
  await seen.clock.settle()
  expect(seen.team!.channels!.parser).toMatchObject({ members: ['weaver', 'miller'] })
  expect(seen.team!.channels!.parser!.relay).toBeUndefined()
  expect(seen.sent.filter(m => m.to === 'fletcher')).toHaveLength(1)
})

test("a summary a teammate chair can't be sent reaches the lead to pass on", async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await roundOne($, seen)
  seen.throwing = 'fletcher'
  for (const id of SEATS) await post($, id, 'build it small')
  await seen.clock.settle()
  // A hook that throws is skipped, so the send fails as if nothing answered it.
  expect(seen.logged).toContain('parser: summary not sent: no implementation for session.send')
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toMatch(/^The mod could not send fletcher this message about parser \(no implementation for session\.send\)\. Send it to fletcher word for word:\n\nMeeting on parser: every position is in after round 2\./)
  expect(seen.team!.channels!.parser).toBeDefined()
})

test('meet refuses both attendees and seats, neither, bad seats and a third round', async ($, on) => {
  const seen = await ruled($, on)

  expect((await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher'], seats: 2 })).deny).toBe('give attendees or seats, not both')
  expect((await call($, MEET, { topic: 'parser', question: QUESTION })).deny).toBe('give attendees or seats')
  expect((await call($, MEET, { topic: 'parser', question: QUESTION, seats: [] })).deny).toBe('seats is a list of teammate names')
  expect((await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['weaver', 'lead'] })).deny).toBe('the lead never takes a seat')
  expect((await call($, MEET, { topic: 'parser', question: QUESTION, seats: ['weaver', 'fletcher'] }, 'fletcher')).deny).toBe('the chair never takes a seat in its own meeting')
  expect((await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher'], rounds: 3 })).deny).toBe('rounds is 1 or 2')
  expect(seen.sent).toEqual([])
})

test('a two-round meeting with attendees says so when it opens, and a member silent in round 2 counts as no answer', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier'], rounds: 2 })
  expect(seen.sent[0]).toEqual({ to: 'fletcher', text: opening('lead', 'parser', QUESTION, 2) })
  expect(seen.sent[0]!.text).toContain('round 1 of 2')
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()
  expect(seen.submitted).toEqual([])
  expect(seen.sent.slice(2).map(m => m.to)).toEqual(['fletcher', 'glazier'])

  await $.turn.start({ text: seen.sent[3]!.text, turnId: 't2', agentId: 'glazier' })
  await finish($, 'glazier')
  expect(await $.session.receive({ origin: from('glazier'), text: idleText('glazier') })).toEqual({ consumed: 'held idle report from glazier (no answer in parser)' })
  await hear($, seen, ['fletcher'])
  await post($, 'fletcher', 'still mine')
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('No answer in round 2 from glazier.')
})

async function roundTwo($: Engine, on: On) {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier', 'joiner'], rounds: 2 })
  for (const id of ['fletcher', 'glazier', 'joiner']) await post($, id, `${id} round 1`)
  await seen.clock.settle()
  await hear($, seen, ['fletcher', 'glazier', 'joiner'])
  seen.sent.length = 0

  return seen
}

test('a reaction in round 2 adds to its post and wakes nobody', async ($, on) => {
  const seen = await roundTwo($, on)
  await seen.clock.advance(700)

  expect((await react($, 'fletcher', 2)).result).toBe('Reacted +1 to #2 in parser.')
  await react($, 'joiner', 2)
  await react($, 'joiner', 1, '?')
  await seen.clock.settle()
  expect(seen.sent).toEqual([])
  expect(seen.submitted).toEqual([])
  expect(seen.posts.parser!.reactions).toEqual([
    { from: 'fletcher', post: 2, reaction: '+1' },
    { from: 'joiner', post: 2, reaction: '+1' },
    { from: 'joiner', post: 1, reaction: '?' },
  ])

  for (const id of ['fletcher', 'glazier', 'joiner']) await post($, id, `${id} round 2`)
  await seen.clock.settle()
  expect(seen.submitted[0]).toContain('#1 fletcher: fletcher round 1 (? ×1)\n#2 glazier: glazier round 1 (+1 ×2)\n#3 joiner: joiner round 1\n')
})

test('a reaction is refused in round 1, on an unknown, own or same-round post, from a non-member, when repeated, or when not +1, -1 or ?', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier', 'joiner'], rounds: 2 })
  await post($, 'fletcher', 'mine')
  expect((await react($, 'glazier', 1)).deny).toBe('reactions open in round 2')
  await post($, 'glazier', 'theirs')
  await post($, 'joiner', 'other')
  await seen.clock.settle()
  await hear($, seen, ['joiner'])
  await post($, 'joiner', 'round 2 view')

  expect((await react($, 'fletcher', 9)).deny).toBe('no post #9 in parser')
  expect((await react($, 'fletcher', 1)).deny).toBe('#1 is your own post')
  expect((await react($, 'fletcher', 4)).deny).toBe('#4 is from this round')
  expect((await react($, undefined, 2)).deny).toBe('not in parser')
  expect((await react($, 'fletcher', 2, 'yes')).deny).toBe('a reaction is +1, -1 or ?')
  await react($, 'fletcher', 2)
  expect((await react($, 'fletcher', 2)).deny).toBe('you already reacted +1 to #2')
  expect((await react($, 'fletcher', 2, '-1')).result).toBe('Reacted -1 to #2 in parser.')
  expect(seen.posts.parser!.reactions).toHaveLength(2)
})

test('on the village, the line standing in for hidden posts carries their reactions', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await roundOne($, seen)
  await seen.clock.settle()
  await react($, 'miller', 1)
  await react($, 'baker', 1)
  await react($, 'weaver', 3, '?')
  await post($, 'weaver', 'still build it, and here is why at some length so the post takes rows')

  const ui = await $.ui.mount(pane('village'))
  expect(await ui.find({ type: 'Text', text: /^\d earlier posts hidden$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ {2}\+1 ×2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ {2}\? ×1$/ })).toBeDefined()
  await ui.unmount()
})

test('an open two-round meeting shows its round, each round, the tallies and the open seats', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await post($, 'weaver', 'build it')

  let ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /round 1 of 2/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^waiting on miller, baker$/ })).toBeDefined()
  await ui.unmount()

  await post($, 'miller', 'shrink it')
  await post($, 'baker', 'hold it')
  await seen.clock.settle()
  await react($, 'miller', 1)
  await react($, 'baker', 1)
  await react($, 'baker', 2, '-1')
  await hear($, seen, ['baker'])
  await post($, 'baker', 'fine')
  ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /round 2 of 2/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^round 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^round 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ {2}\+1 ×2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ {2}-1 ×1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^waiting on weaver, miller$/ })).toBeDefined()
  await ui.unmount()

  await decide($, 'build it small', 'fletcher')
  expect(seen.closed.at(-1)).toMatchObject({
    round: 2,
    rounds: 2,
    posts: [{ from: 'weaver', round: 1, tally: { '+1': 2 } }, { from: 'miller', round: 1, tally: { '-1': 1 } }, { from: 'baker', round: 1 }, { from: 'baker', round: 2 }],
  })
  ui = await $.ui.mount(pane('meeting'))
  expect(await ui.find({ type: 'Text', text: /^round 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^no answer from weaver, miller$/ })).toBeDefined()
  await ui.unmount()
})

test('a post from a turn that began before round 2 opened stays with round 1 and does not count as a response', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher'], rounds: 2 })
  await post($, 'fletcher', 'mine')
  await seen.clock.settle()

  expect((await post($, 'fletcher', 'and one more thing')).result).toBe('Posted #2 to parser, kept with round 1. Round 2 has opened, so end your turn now and its message reaches you.')
  await seen.clock.settle()
  expect(seen.submitted).toEqual([])
  expect(seen.posts.parser!.posts[1]).toMatchObject({ round: 1, late: true })
  expect(seen.team!.channels!.parser!.posted).toEqual([])

  await hear($, seen, ['fletcher'])
  await post($, 'fletcher', 'final answer')
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('Round 1\n#1 fletcher: mine\n#2 fletcher: and one more thing (sent after round 1 closed, so the others never saw it)\nRound 2\n#3 fletcher: final answer')
})

test('the meeting view labels each round once and marks a late post, open and closed', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier'], rounds: 2 })
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()
  await hear($, seen, ['fletcher'])
  await post($, 'fletcher', 'still mine')
  await post($, 'glazier', 'one more thing')

  const texts = async () => {
    const ui = await $.ui.mount(pane('meeting'))
    const found = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()

    return found
  }
  for (const found of [await texts(), (await decide($, 'build it'), await texts())]) {
    expect(found.filter(t => t === 'round 1')).toHaveLength(1)
    expect(found.filter(t => t === 'round 2')).toHaveLength(1)
    expect(found.filter(t => t === '  late')).toHaveLength(1)
  }
})

test('a member still in the turn that closed round 1 gets the relay delivered into it, so its next post answers round 2', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier'], rounds: 2 })
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()

  await $.session.receive({ origin: { kind: 'peer', teammate: 'team-lead', isVerified: true }, text: seen.sent.findLast(m => m.to === 'glazier')!.text, agentId: 'glazier' } as never)
  expect((await post($, 'glazier', 'still theirs')).result).toContain('Posted #3 to parser. End your turn now.')
  await finish($, 'glazier')
  await hear($, seen, ['fletcher'])
  await post($, 'fletcher', 'still mine')
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('Round 2\n#3 glazier: still theirs\n#4 fletcher: still mine')
})

test('the idle report of the turn that closed round 1 is not a no answer when the relay was queued during it, and the next turn answers round 2', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier'], rounds: 2 })
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await seen.clock.settle()

  await $.session.receive({ origin: { kind: 'peer', teammate: 'team-lead', isVerified: true }, text: seen.sent.findLast(m => m.to === 'glazier')!.text, agentId: 'glazier' } as never)
  await finish($, 'glazier')
  const report = (await $.session.receive({ origin: from('glazier'), text: idleText('glazier') })) as { consumed?: string }
  expect(report.consumed ?? '').not.toContain('no answer')
  expect(seen.team!.channels!.parser!.members).toContain('glazier')

  await hear($, seen, ['glazier', 'fletcher'])
  await post($, 'glazier', 'still theirs')
  await post($, 'fletcher', 'still mine')
  await seen.clock.settle()
  expect(seen.submitted).toHaveLength(1)
  expect(seen.submitted[0]).toContain('Round 2\n#3 glazier: still theirs\n#4 fletcher: still mine')
})

test('a late round-1 post written before the relay goes out is left out of it', async ($, on) => {
  const seen = await ruled($, on)
  await call($, MEET, { topic: 'parser', question: QUESTION, attendees: ['fletcher', 'glazier'], rounds: 2 })
  await post($, 'fletcher', 'mine')
  await post($, 'glazier', 'theirs')
  await post($, 'glazier', 'one more thing')
  await seen.clock.settle()

  expect(seen.sent.slice(2).map(m => m.text)).toEqual([0, 1].map(() => relay('lead', 'parser', QUESTION, '#1 fletcher: mine\n#2 glazier: theirs')))
})

test('reactions close once every response is in, since the chair already has its summary', async ($, on) => {
  const seen = await roundTwo($, on)
  for (const id of ['fletcher', 'glazier', 'joiner']) await post($, id, `${id} round 2`)

  expect((await react($, 'fletcher', 2)).deny).toBe('every response in parser is in, so reactions are closed')
  expect(seen.posts.parser!.reactions ?? []).toEqual([])
})

test('deciding a seated channel early counts its open seats as missing positions', async ($, on) => {
  const seen = await seated($, on)
  await council($, SEATS, 'fletcher')
  await post($, 'weaver', 'build it')

  await decide($, 'build it', 'fletcher')
  expect(seen.logged).toContain('decided parser with 1 of 3 positions: build it')
})
