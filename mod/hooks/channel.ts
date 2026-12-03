import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Agent, Channel, ChannelTexts, ClosedMeeting, Face, Reaction, Tally, Team } from '../types'
import { getConfig } from './config'
import { ENDED, LEAD, emptyTeam, ownerOf } from './model'
import { ensureIgnore, stateRoot } from './paths'

const model = atom({ plugin: 'village', key: 'model' } as const, emptyTeam())
const channelPosts = atom({ plugin: 'village', key: 'channelPosts' } as const, {} as Record<string, ChannelTexts>)
const closedMeetings = atom({ plugin: 'village', key: 'closedMeetings' } as const, [] as ClosedMeeting[])
// The topic of the last meeting closed, which the village recaps until it is hidden.
const recap = atom({ plugin: 'village', key: 'recap' } as const, null as string | null)
const viewing = atom({ plugin: 'village', key: 'viewing' } as const, null as string | null)
const villageShown = atom({ plugin: 'village', key: 'villageShown' } as const, false)

export const MEETING = 'meeting'
const KEPT = 5

export const MEET = 'mcp__village__meet'
export const POST = 'mcp__village__post'
export const DECIDE = 'mcp__village__decide'
export const REACT = 'mcp__village__react'
const TOOLS = /^mcp__village__(meet|post|react|decide)$/
const REACTIONS: readonly Reaction[] = ['+1', '-1', '?']

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err))
const hasLeft = (agent: Agent | undefined) => !agent || !!agent.left || ENDED.has(agent.status)
const nameOf = (team: Team, id: string) => team.agents[id]?.name ?? id
export const faceOf = (team: Team, id: string): Face => ({ name: nameOf(team, id), creature: team.agents[id]?.creature ?? 0, colour: team.agents[id]?.colour ?? 0 })
export const meetingOf = (team: Team, id: string) => Object.values(team.channels ?? {}).find(channel => channel.members.includes(id))?.topic
const roundOf = (channel: Channel) => channel.round ?? 1
const roundsOf = (channel: Channel) => channel.rounds ?? 1
const isComplete = (channel: Channel) => !channel.seats?.length && channel.members.length > 0 && channel.members.every(id => channel.posted.includes(id))
// A round before the last that is complete gives way to the next, with nobody in it posted or hearing yet and its relay due.
const advanced = (channel: Channel): Channel =>
  isComplete(channel) && roundOf(channel) < roundsOf(channel) ? { ...channel, round: roundOf(channel) + 1, posted: [], hearing: [], heard: [], delivered: [], relay: true } : channel
// The channel with only these seats open, and no seats key once none are.
function withSeats(channel: Channel, seats: string[]): Channel {
  const { seats: _, ...rest } = channel

  return seats.length ? { ...rest, seats } : rest
}
const inRound = (texts: ChannelTexts, round: number) => texts.posts.filter(post => (post.round ?? 1) === round)

// The first words of each round's message, which tell a member's turn that began with it.
const heading = (chair: string, topic: string, round: number, rounds: number) => `Meeting with ${chair} on ${topic}${rounds > 1 ? `, round ${round} of ${rounds}` : ''}:`

export const opening = (chair: string, topic: string, question: string, rounds = 1) =>
  `${heading(chair, topic, 1, rounds)} ${question}\n\nBefore you carry on with other work, post your position in one line with the ${POST} tool (topic "${topic}"). Load it with ToolSearch first if it isn't loaded. Then end your turn. Don't message ${chair} about it, because ${rounds > 1 ? `once every position is in you are sent them all for a second round, and then ${chair} gets both rounds together and will send you the decision` : `${chair} gets every position together in one message and will send you the decision`}.`

export const relay = (chair: string, topic: string, question: string, posts: string) =>
  `${heading(chair, topic, 2, 2)} ${question}\n\nEvery post from round 1:\n${posts}\n\nRead them. React to any post that isn't yours with the ${REACT} tool (topic "${topic}", the post's number, and +1 to agree, -1 to disagree or ? to doubt it). Then post your response with the ${POST} tool: what you concede, what you rebut and why, and your final position. Load the tools with ToolSearch first if they aren't loaded. Then end your turn. Don't message ${chair} about it, because ${chair} gets both rounds together in one message and will send you the decision.`

export const decided = (topic: string, decision: string) => `Decided on ${topic}: ${decision}\n\nCarry on. No reply needed.`

export const closed = (topic: string) => `Meeting ${topic} closed with no decision. Carry on with your work. No reply needed.`

export const tallyOf = (texts: ChannelTexts, number: number): Tally => {
  const tally: Tally = {}
  for (const r of texts.reactions ?? []) if (r.post === number) tally[r.reaction] = (tally[r.reaction] ?? 0) + 1

  return tally
}

// Each reaction a post has, as `+1 ×2`, in a fixed order.
export const tallied = (tally: Tally | undefined) => REACTIONS.filter(r => tally?.[r]).map(r => ({ reaction: r, text: `${r} ×${tally![r]}` }))

function numbered(team: Team, texts: ChannelTexts, round?: number, relayed = false) {
  return texts.posts.flatMap((post, i) => {
    if ((round !== undefined && (post.round ?? 1) !== round) || (relayed && post.late)) return []
    const counts = tallied(tallyOf(texts, i + 1)).map(t => t.text)

    const late = post.late ? ` (sent after round ${post.round} closed, so the others never saw it)` : ''

    return [`#${i + 1} ${nameOf(team, post.from)}: ${post.text}${counts.length ? ` (${counts.join(', ')})` : ''}${late}`]
  })
}

export function summary(team: Team, channel: Channel, texts: ChannelTexts) {
  const round = roundOf(channel)
  const rounds = roundsOf(channel)
  const posted = inRound(texts, round)
  const silent = texts.invited.filter(id => !posted.some(post => post.from === id)).map(id => nameOf(team, id))
  const positions = new Set(posted.map(post => post.from)).size
  const after = rounds > 1 ? ` after round ${round}` : ''
  const opening = silent.length ? `Meeting on ${channel.topic}: ${positions} of ${texts.invited.length} positions are in${after}.` : `Meeting on ${channel.topic}: every position is in${after}.`
  const posts = rounds > 1 ? Array.from({ length: round }, (_, r) => [`Round ${r + 1}`, ...numbered(team, texts, r + 1)]).flat() : numbered(team, texts)

  return [
    opening,
    `Question: ${texts.question}`,
    ...posts,
    ...(silent.length ? [`No answer${rounds > 1 ? ` in round ${round}` : ''} from ${silent.join(', ')}.`] : []),
    `Decide with ${DECIDE} (topic "${channel.topic}"). It sends your decision to each attendee and closes the meeting.`,
  ].join('\n')
}

// An agent's meeting mark follows the open channels, so its status reads meeting exactly while it is a member.
function withMarks(team: Team): Team {
  const members = new Set(Object.values(team.channels ?? {}).flatMap(channel => channel.members))
  const agents = Object.values(team.agents).map(agent => {
    if (members.has(agent.id) === !!agent.meeting) return agent
    const { meeting: _, ...rest } = agent

    return members.has(agent.id) ? { ...agent, meeting: true as const } : rest
  })

  return { ...team, agents: Object.fromEntries(agents.map(agent => [agent.id, agent])) }
}

function setChannel(team: Team, topic: string, channel: Channel | undefined): Team {
  const { [topic]: _, ...others } = team.channels ?? {}

  return withMarks({ ...team, channels: channel ? { ...others, [topic]: channel } : others })
}

// Shows the meeting's pane and brings it forward, as a creature click does for the agent view. A shown village draws the meeting itself.
export async function openMeeting($: EngineInterface, topic: string) {
  await update($, viewing, () => topic)
  if (await read($, villageShown)) return
  await $.ui.close({ id: MEETING })
  await $.ui.open({ id: MEETING, title: 'Meeting' })
}

// The /village meeting command. It opens the pane even with the village shown, since the village draws only the open meeting or the last recap.
export async function showMeeting($: EngineInterface, wanted: string) {
  const team = await read($, model)
  const open = Object.keys(team.channels ?? {})
  const all = [...(await read($, closedMeetings)).map(c => c.topic).filter(t => !open.includes(t)), ...open]
  // A reused topic is kept once per closing, and the pane shows the last.
  const topics = all.filter((t, i) => all.lastIndexOf(t) === i)
  if (topics.length === 0) return 'No meetings yet.'
  const topic = wanted ? topics.find(t => t.toLowerCase() === wanted.toLowerCase()) : topics[topics.length - 1]
  if (!topic) return `No meeting on "${wanted}". Meetings: ${topics.join(', ')}.`
  await update($, viewing, () => topic)
  await $.ui.close({ id: MEETING })
  await $.ui.open({ id: MEETING, title: 'Meeting' })

  return `Meeting ${topic} shown.`
}

// Keeps a closing meeting's texts and faces for the meeting view, since the channel and its posts are about to go.
async function archive($: EngineInterface, team: Team, channel: Channel, decision?: string) {
  const { topic } = channel
  const texts = (await read($, channelPosts))[topic]
  if (!texts) return
  const kept: ClosedMeeting = {
    topic,
    question: texts.question,
    chair: nameOf(team, channel.chair),
    members: texts.invited.map(id => faceOf(team, id)),
    posts: texts.posts.map((post, i) => {
      const tally = tallyOf(texts, i + 1)

      return { from: nameOf(team, post.from), text: post.text, ...(post.round && { round: post.round }), ...(Object.keys(tally).length && { tally }), ...(post.late && { late: post.late }) }
    }),
    ...(decision !== undefined && { decision }),
    ...(channel.rounds && { round: roundOf(channel), rounds: channel.rounds }),
  }
  await update($, closedMeetings, all => [...all, kept].slice(-KEPT))
  await update($, recap, () => topic)
}

async function close($: EngineInterface, team: Team, channel: Channel, decision?: string) {
  const { topic } = channel
  await archive($, team, channel, decision)
  await update($, model, t => setChannel(t, topic, undefined))
  await update($, channelPosts, ({ [topic]: _, ...others }) => others)
}

// A dropped prompt never reached the lead, so the text is saved for the person to forward by hand, since the lead never reads the log.
// A file keeps the text's line breaks and length, which a log entry does not.
async function askLead($: EngineInterface, topic: string, text: string) {
  const sent = await $.prompt.submit({ text }).catch(err => $.ui.log(`${topic}: lead not told: ${reasonOf(err)}`))
  if (sent?.drop === undefined) return
  const why = `${topic}: lead not told (${sent.drop || 'no reason given'})`
  try {
    const root = await stateRoot($)
    const path = `${root}/.village/undelivered/${topic.replace(/[^\w-]/g, '-')}-${await $.clock.now()}.md`
    await ensureIgnore($, `${root}/.village`)
    await $.fs.write(path, text)
    $.ui.log(`${why}. Forward the text in ${path} by hand`)
  } catch (err) {
    $.ui.log(`${why}, and the text could not be saved: ${reasonOf(err)}`)
  }
}

// The lead is told from a timer, because a hook that awaits a prompt it submits inside a turn hangs.
// A message a teammate chair can't be sent goes to the lead to pass on, since the lead's own SendMessage is judged as its own action.
async function tellChair($: EngineInterface, team: Team, channel: Channel, text: string) {
  const { topic, chair } = channel
  if (chair === LEAD) return askLead($, topic, text)
  const name = nameOf(team, chair)
  const sent = await $.session.send({ to: name, text }).catch((err: unknown) => ({ isDelivered: false as const, reason: reasonOf(err) }))
  if (sent.isDelivered) return
  $.ui.log(`${topic}: summary not sent: ${sent.reason}`)
  await askLead($, topic, `The mod could not send ${name} this message about ${topic} (${sent.reason}). Send it to ${name} word for word:\n\n${text}`)
}

function wake($: EngineInterface, team: Team, channel: Channel) {
  $.clock.after(0, async () => {
    const texts = (await read($, channelPosts))[channel.topic]
    if (!texts) return
    await tellChair($, team, channel, summary(team, channel, texts))
  })
}

// Sends each member every post from the round before. The relay mark is cleared in the write that claims the send, so the timer and the roster tick never both send it.
// The roster tick sends a relay whose timer a reload cancelled.
// A refused send is not the member leaving, so the member stays in and the lead is given the message to pass on, since auto mode refuses every send the mod makes from a timer.
async function relayRound($: EngineInterface, topic: string) {
  let claimed: Channel | undefined
  const team = await update($, model, t => {
    claimed = undefined
    const open = t.channels?.[topic]
    if (!open?.relay) return t
    claimed = open
    const { relay: _, ...rest } = open

    return setChannel(t, topic, rest)
  })
  const texts = (await read($, channelPosts))[topic]
  if (!claimed || !texts) return
  const channel: Channel = claimed
  const round = roundOf(channel)
  $.ui.log(`${topic} · round ${round} of ${roundsOf(channel)}`)
  const text = relay(nameOf(team, channel.chair), topic, texts.question, numbered(team, texts, round - 1, true).join('\n'))
  const { missed, reason } = await send($, team, channel.members, text)
  if (!missed.length) return
  const names = missed.map(id => nameOf(team, id)).join(', ')
  $.ui.log(`${topic}: round ${round} not delivered to ${names}`)
  const told = `The mod could not send round ${round} of ${topic} to ${names} (${reason}). Send each of them this text word for word, keeping its first line, since the mod tracks the round by it:\n\n${text}`
  await askLead($, topic, told)
}

// From a timer, so the post that closed the round answers first.
function openRound($: EngineInterface, topic: string) {
  $.clock.after(0, () => relayRound($, topic))
}

// Drops members, and frees the named seats of teammates that left or never posted, whose ids are named as no answer.
// A channel left with no members and no open seats closes undecided, and one whose remaining members have now all posted moves on to its next round or wakes its chair.
async function leave($: EngineInterface, topic: string, gone: string[], freed: { name: string; id: string }[] = []) {
  if (freed.length) await update($, channelPosts, all => all[topic] ? { ...all, [topic]: { ...all[topic]!, invited: [...new Set([...all[topic]!.invited, ...freed.map(f => f.id)])] } } : all)
  let before = undefined as Channel | undefined
  const team = await update($, model, t => {
    before = t.channels?.[topic]
    if (!before) return t
    const members = before.members.filter(id => !gone.includes(id))
    const posted = before.posted.filter(id => !gone.includes(id))
    const seats = (before.seats ?? []).filter(name => !freed.some(f => f.name === name))

    return setChannel(t, topic, members.length || seats.length ? advanced(withSeats({ ...before, members, posted }, seats)) : undefined)
  })
  if (!before) return
  const closing = before
  const after = team.channels?.[topic]
  if (!after) {
    await archive($, team, closing)
    const posts = (await read($, channelPosts))[topic]?.posts.length ?? 0
    await update($, channelPosts, ({ [topic]: _, ...others }) => others)
    $.ui.log(`${topic} closed undecided`)
    const text = posts ? `Meeting on ${topic} closed with no decision.` : `Meeting on ${topic} closed: no positions came in.`
    $.clock.after(0, () => tellChair($, team, closing, text))
  } else if (roundOf(after) > roundOf(before)) openRound($, topic)
  else if (!isComplete(before) && isComplete(after)) wake($, team, after)
}

// Returns the members not reached, and the reason the last of them gave.
async function send($: EngineInterface, team: Team, ids: string[], text: string) {
  const missed: string[] = []
  let reason: string | undefined
  for (const id of ids) {
    const sent = await $.session.send({ to: nameOf(team, id), text }).catch((err: unknown) => ({ isDelivered: false as const, reason: reasonOf(err) }))
    if (!sent.isDelivered) {
      missed.push(id)
      reason = sent.reason
    }
  }

  return { missed, reason }
}

// Closes a channel with no decision, and tells the members still in it to carry on.
async function closeUndecided($: EngineInterface, team: Team, channel: Channel) {
  await close($, team, channel)
  $.ui.log(`${channel.topic} closed undecided`)
  await send($, team, channel.members.filter(id => !hasLeft(team.agents[id])), closed(channel.topic))
}

// A turn that begins with the opening, or the message that opens a later round, is the member hearing it. The member counts as heard once that turn completes, so a report from earlier work that arrives first is not its answer.
// A seat's teammate is briefed by whoever spawned it, not the mod, so any turn it begins after the channel opened counts.
// A teammate that was already live may be busy with other work, so none of its turns count, and only its post or its leaving settles the seat.
export async function hear($: EngineInterface, id: string, text: string) {
  const team = await read($, model)
  for (const channel of Object.values(team.channels ?? {})) {
    if (channel.hearing.includes(id) || channel.heard.includes(id)) continue
    const seat = await seatFor($, team, channel, id)
    if (seat && channel.present?.includes(id)) continue
    if (!seat && (!channel.members.includes(id) || channel.posted.includes(id))) continue
    if (!seat && !text.includes(heading(nameOf(team, channel.chair), channel.topic, roundOf(channel), roundsOf(channel)))) continue
    await update($, model, t => {
      const open = t.channels?.[channel.topic]

      return open ? setChannel(t, channel.topic, { ...open, hearing: [...open.hearing, id] }) : t
    })
  }
}

// Marks a member that the round's message was delivered to, so its next post answers that round even if the message landed in a running turn.
// It doesn't count as hearing, since a busy member may read the message only in its next turn, and the idle report of the turn it lands in is not its answer.
export async function delivered($: EngineInterface, id: string, text: string) {
  const team = await read($, model)
  for (const channel of Object.values(team.channels ?? {})) {
    if (roundOf(channel) < 2 || !channel.members.includes(id) || channel.posted.includes(id) || channel.delivered?.includes(id)) continue
    if (!text.includes(heading(nameOf(team, channel.chair), channel.topic, roundOf(channel), roundsOf(channel)))) continue
    await update($, model, t => {
      const open = t.channels?.[channel.topic]

      return open ? setChannel(t, channel.topic, { ...open, delivered: [...(open.delivered ?? []), id] }) : t
    })
  }
}

// Moves a member from hearing to heard when the turn that began with the opening completes.
export async function heardOpening($: EngineInterface, id: string) {
  const team = await read($, model)
  for (const channel of Object.values(team.channels ?? {})) {
    if (!channel.hearing.includes(id)) continue
    await update($, model, t => {
      const open = t.channels?.[channel.topic]

      return open ? setChannel(t, channel.topic, { ...open, hearing: open.hearing.filter(x => x !== id), heard: [...open.heard, id] }) : t
    })
  }
}

// The teammate named for an open seat, by agent id.
const seatOf = (team: Team, channel: Channel, id: string) => team.agents[id]?.kind === 'teammate' && channel.seats?.includes(team.agents[id]!.name) ? team.agents[id]!.name : undefined

// As seatOf, but a teammate spawned since the last roster tick is found on the live roster, since its first turn starts at once.
async function seatFor($: EngineInterface, team: Team, channel: Channel, id: string) {
  const known = seatOf(team, channel, id)
  if (known || !channel.seats?.length || team.agents[id]?.kind === 'teammate') return known
  const info = (await $.agent.list()).find(agent => agent.id === id && agent.teammateId)

  return info?.name && channel.seats.includes(info.name) ? info.name : undefined
}

// Drops a member that heard its meeting and then idled without posting, so the rest can complete it, and frees a seat whose teammate did the same.
// Returns the topic it left, if any.
export async function noAnswer($: EngineInterface, team: Team, id: string) {
  const channel = Object.values(team.channels ?? {}).find(open => open.heard.includes(id) && ((open.members.includes(id) && !open.posted.includes(id)) || seatOf(team, open, id)))
  if (!channel) return undefined
  const seat = seatOf(team, channel, id)
  await (seat ? leave($, channel.topic, [], [{ name: seat, id }]) : leave($, channel.topic, [id]))

  return channel.topic
}

// Returns the topic of an open meeting that this member posted to within the window, so only the report from its posting turn is held.
export async function postedLately($: EngineInterface, team: Team, id: string, now: number, window: number) {
  const all = await read($, channelPosts)

  return Object.values(team.channels ?? {}).find(open => all[open.topic]?.posts.some(post => post.from === id && now - post.at < window))?.topic
}

// Runs on each roster tick, so a member that fails, is stopped or leaves drops out, and so does a seat whose teammate left before posting.
// A teammate chair that leaves takes its meeting with it, since nobody else may decide. A relay a reload cancelled is sent here.
export async function dropLeavers($: EngineInterface) {
  const team = await read($, model)
  for (const channel of Object.values(team.channels ?? {})) {
    if (channel.chair !== LEAD && hasLeft(team.agents[channel.chair])) {
      await closeUndecided($, team, channel)
      const { opener } = channel
      if (opener && (opener === LEAD || !hasLeft(team.agents[opener]))) {
        const text = `Meeting on ${channel.topic} closed with no decision, because its chair ${nameOf(team, channel.chair)} left. Its posts are kept in the meeting view.`
        $.clock.after(0, () => tellChair($, team, { ...channel, chair: opener }, text))
      }
      continue
    }
    if (channel.relay) await relayRound($, channel.topic)
    const gone = channel.members.filter(id => hasLeft(team.agents[id]))
    // A seat is freed once every teammate of its name has left, so a respawn under the name can still take it. One that had left before the channel opened doesn't count.
    const freed = (channel.seats ?? []).flatMap(name => {
      const named = Object.values(team.agents).filter(agent => agent.kind === 'teammate' && agent.name === name && !channel.stale?.includes(agent.id))

      return named.length && named.every(hasLeft) ? [{ name, id: named[named.length - 1]!.id }] : []
    })
    if (gone.length || freed.length) await leave($, channel.topic, gone, freed)
  }
}

// Called when lead rules are switched off, since no meeting can be decided while it is off.
export async function closeAll($: EngineInterface) {
  const team = await read($, model)
  for (const channel of Object.values(team.channels ?? {})) {
    await closeUndecided($, team, channel)
    if (channel.chair === LEAD || !hasLeft(team.agents[channel.chair])) {
      $.clock.after(0, () => tellChair($, team, channel, `Meeting on ${channel.topic} closed: lead rules were switched off.`))
    }
  }
}

type Shape = { attendees?: unknown; seats?: unknown; rounds?: unknown; chair?: unknown }

// The live teammate an opener names to chair, found on the live roster if it was spawned, or respawned under a name that left, since the last roster tick.
// It keeps the roster's own name, since the round messages are matched on it exactly.
async function chairNamed($: EngineInterface, team: Team, name: string) {
  const agent = ownerOf(team, name)
  if (agent?.kind === 'teammate' && !hasLeft(agent)) return { id: agent.id, name: agent.name }
  if (agent && agent.kind !== 'teammate') return undefined
  const info = (await $.agent.list()).find(info => info.teammateId && info.name?.toLowerCase() === name.toLowerCase() && !ENDED.has(info.status))

  return info?.name ? { id: info.id, name: info.name } : undefined
}

async function meet($: EngineInterface, opener: string, topic: string, question: string, { attendees, seats, rounds = 1, chair: chosen }: Shape) {
  if (!topic || !question) return { deny: 'a meeting needs a topic and a question' }
  const team = await read($, model)
  if (opener !== LEAD && team.agents[opener]?.kind !== 'teammate') return { deny: 'only the lead or a teammate opens a channel' }
  const picked = chosen === undefined ? { id: opener, name: nameOf(team, opener) } : await chairNamed($, team, String(chosen).trim())
  if (!picked) return { deny: `${String(chosen).trim()} is not a teammate on the roster, so it cannot chair` }
  const { id: chair, name: chairName } = picked
  // The summary goes to the chair, so the opener is told who decides when that is someone else.
  const decider = chair === opener ? undefined : chairName
  const opened = decider ? { opener } : {}
  if (team.channels?.[topic]) return { deny: `${topic} is already open` }
  if (rounds !== 1 && rounds !== 2) return { deny: 'rounds is 1 or 2' }
  if (attendees !== undefined && seats !== undefined) return { deny: 'give attendees or seats, not both' }
  if (attendees === undefined && seats === undefined) return { deny: 'give attendees or seats' }
  const rounded = rounds === 2 ? { round: 1, rounds: 2 as const } : {}
  if (seats !== undefined) {
    const named = Array.isArray(seats) ? [...new Set(seats.map(String).map(s => s.trim()).filter(Boolean))] : []
    if (!named.length) return { deny: 'seats is a list of teammate names' }
    for (const name of named) {
      const agent = ownerOf(team, name)
      if (agent?.id === LEAD) return { deny: 'the lead never takes a seat' }
      if (agent?.id === chair || name === chairName) return { deny: 'the chair never takes a seat in its own meeting' }
    }
    await update($, channelPosts, all => ({ ...all, [topic]: { question, invited: [], posts: [] } }))
    const stale = Object.values(team.agents).filter(agent => agent.kind === 'teammate' && named.includes(agent.name) && hasLeft(agent)).map(agent => agent.id)
    const present = (await $.agent.list()).filter(info => info.teammateId && info.name && named.includes(info.name) && !ENDED.has(info.status)).map(info => info.id)
    await update($, model, t => setChannel(t, topic, { topic, chair, members: [], posted: [], hearing: [], heard: [], seats: named, ...(stale.length && { stale }), ...(present.length && { present }), ...opened, ...rounded }))
    await openMeeting($, topic)
    const second = ' Once every seat has posted, each is sent the others\' posts for round 2,'
    const next = decider
      ? `${rounds === 2 ? `${second} and ${decider} gets both rounds` : ` ${decider} gets every post`} together in one message and decides with ${DECIDE}.`
      : `${rounds === 2 ? `${second} and the rounds reach you together in one message.` : ' Every post reaches you together in one message.'} Then call ${DECIDE} with your decision.`

    return { result: `Meeting ${topic} is open with seats for ${named.join(', ')}${decider ? `, chaired by ${decider}` : ''}. Brief each to post its case with ${POST} (topic "${topic}") and then end its turn. Each takes its seat with its first post.${next}` }
  }
  const names = Array.isArray(attendees) ? attendees.map(String) : []
  if (!names.length) return { deny: 'name at least one teammate to attend' }
  const members: string[] = []
  for (const name of names) {
    const agent = ownerOf(team, name)
    if (agent?.id === LEAD) return { deny: 'the lead never attends a meeting' }
    if (agent?.id === chair) return { deny: 'the chair never attends its own meeting' }
    if (agent?.kind !== 'teammate' || hasLeft(agent)) return { deny: `${name} is not a teammate on the roster` }
    if (!members.includes(agent.id)) members.push(agent.id)
  }

  // The channel is written before anyone is messaged, so an attendee that posts at once finds it open.
  await update($, channelPosts, all => ({ ...all, [topic]: { question, invited: members, posts: [] } }))
  await update($, model, t => setChannel(t, topic, { topic, chair, members, posted: [], hearing: [], heard: [], ...opened, ...rounded }))
  await openMeeting($, topic)
  const { missed } = await send($, team, members, opening(chairName, topic, question, rounds))
  if (missed.length) await leave($, topic, missed)
  const reached = members.filter(id => !missed.includes(id)).map(id => nameOf(team, id))
  const lost = missed.length ? ` ${missed.map(id => nameOf(team, id)).join(', ')} could not be reached.` : ''
  if (!reached.length) return { result: `Nobody could be reached, so ${topic} is closed.${lost}` }

  const reach = rounds === 2 ? 'after a second round, with both rounds together in one message' : 'together in one message'

  const then = decider ? `${decider} decides with ${DECIDE}` : `call ${DECIDE} with your decision`

  return { result: `Meeting ${topic} is open with ${reached.join(', ')}.${lost} Their positions will reach ${decider ?? 'you'} ${reach}. Then ${then}.` }
}

// The round a member's post answers. A post after a later round's message reached the member answers that round, so another post from before it stays with the round before.
const answering = (channel: Channel, id: string) => {
  const round = roundOf(channel)

  return round > 1 && ![channel.hearing, channel.heard, channel.delivered ?? []].some(ids => ids.includes(id)) ? round - 1 : round
}

async function post($: EngineInterface, from: string, topic: string, text: string) {
  if (!text) return { deny: 'a post needs text' }
  const team = await read($, model)
  const channel = team.channels?.[topic]
  if (!channel) return { deny: `no open channel ${topic}` }
  const member = channel.members.includes(from)
  const seat = member ? undefined : await seatFor($, team, channel, from)
  if (!member && !seat) return { deny: channel.seats ? `not in ${topic}, and its seats are for ${channel.seats.join(', ')}` : `not in ${topic}` }
  // A seat is only open in round 1.
  const round = member ? answering(channel, from) : 1
  const now = await $.clock.now()
  // The text is written before the post counts, so a round never completes without the text of every post it counts. A decision can close the channel after the read above, so the write leaves a closed topic alone.
  const texts = await update($, channelPosts, all => {
    const kept = all[topic]
    if (!kept) return all
    const late = round < roundOf(channel) && { late: true as const }
    const invited = kept.invited.includes(from) ? kept.invited : [...kept.invited, from]

    return { ...all, [topic]: { ...kept, invited, posts: [...kept.posts, { from, text, at: now, ...(channel.rounds && { round }), ...late }] } }
  })
  if (!texts[topic]) return { deny: `no open channel ${topic}` }
  // A member's first post in the round, and a seat, are taken inside the write, so two posts at once can't both count as first.
  let first = false
  const after = await update($, model, t => {
    first = false
    let open = t.channels?.[topic]
    if (!open) return t
    if (seat && !open.members.includes(from) && open.seats?.includes(seat)) {
      open = withSeats({ ...open, members: [...open.members, from] }, open.seats.filter(name => name !== seat))
    }
    if (!open.members.includes(from)) return t
    first = round === roundOf(open) && !open.posted.includes(from)

    return setChannel(t, topic, advanced({ ...open, posted: first ? [...open.posted, from] : open.posted, last: { from, at: now } }))
  })
  const open = after.channels?.[topic]
  if (!open) return { deny: `no open channel ${topic}` }
  if (!open.members.includes(from)) {
    // Its seat was freed while the post was on its way, so the post is taken back before anyone reads it.
    const mine = (post: { from: string; at: number; text: string }) => post.from === from && post.at === now && post.text === text
    await update($, channelPosts, all => {
      const kept = all[topic]
      if (!kept) return all

      return { ...all, [topic]: { ...kept, invited: seat ? kept.invited.filter(id => id !== from) : kept.invited, posts: kept.posts.filter(post => !mine(post)) } }
    })

    return { deny: `not in ${topic}` }
  }
  if (first) $.ui.log(`${topic} · ${nameOf(team, from)}: ${text.split('\n')[0]}`)
  if (first && roundOf(open) > round) openRound($, topic)
  else if (first && isComplete(open)) wake($, after, open)
  const n = texts[topic]!.posts.length
  if (round < roundOf(channel)) return { result: `Posted #${n} to ${topic}, kept with round ${round}. Round ${round + 1} has opened, so end your turn now and its message reaches you.` }
  const next = round < roundsOf(open) ? `Round ${round + 1} opens once every member has posted, and you are sent every post from round ${round} then.` : `${nameOf(team, channel.chair)} will send you the decision.`

  return { result: `Posted #${n} to ${topic}. End your turn now. ${next}` }
}

async function react($: EngineInterface, from: string, topic: string, number: unknown, reaction: string) {
  const team = await read($, model)
  const channel = team.channels?.[topic]
  if (!channel) return { deny: `no open channel ${topic}` }
  if (!channel.members.includes(from)) return { deny: `not in ${topic}` }
  if (!REACTIONS.includes(reaction as Reaction)) return { deny: 'a reaction is +1, -1 or ?' }
  if (roundOf(channel) < 2) return { deny: 'reactions open in round 2' }
  // The chair's summary went out when the last round completed, so a later reaction would never reach it.
  if (isComplete(channel)) return { deny: `every response in ${topic} is in, so reactions are closed` }
  const n = Number(number)
  let refused: string | undefined
  // The repeat check reads inside the write, so the same reaction sent twice at once counts once.
  const texts = await update($, channelPosts, all => {
    const kept = all[topic]
    if (!kept) return all
    const target = Number.isInteger(n) ? kept.posts[n - 1] : undefined
    refused = !target
      ? `no post #${number} in ${topic}`
      : target.from === from
        ? `#${n} is your own post`
        : (target.round ?? 1) >= roundOf(channel)
          ? `#${n} is from this round`
          : kept.reactions?.some(r => r.from === from && r.post === n && r.reaction === reaction)
            ? `you already reacted ${reaction} to #${n}`
            : undefined
    if (refused) return all

    return { ...all, [topic]: { ...kept, reactions: [...(kept.reactions ?? []), { from, post: n, reaction: reaction as Reaction }] } }
  })
  if (!texts[topic]) return { deny: `no open channel ${topic}` }
  if (refused) return { deny: refused }

  return { result: `Reacted ${reaction} to #${n} in ${topic}.` }
}

async function decide($: EngineInterface, chair: string, topic: string, decision: string) {
  if (!decision) return { deny: 'a decision needs text' }
  const team = await read($, model)
  const channel = team.channels?.[topic]
  if (!channel) return { deny: `no open channel ${topic}` }
  if (channel.chair !== chair) return { deny: `only ${nameOf(team, channel.chair)} decides ${topic}` }
  const texts = (await read($, channelPosts))[topic]
  const at = await $.clock.now()
  await close($, team, channel, decision)
  // Recorded before the sends, so a member's report that follows its decision is held.
  await update($, model, t => ({ ...t, decided: { ...t.decided, ...Object.fromEntries(channel.members.map(id => [id, { topic, at }])) } }))
  const text = decided(topic, decision)
  const { missed, reason } = await send($, team, channel.members, text)
  const positions = new Set(texts && inRound(texts, roundOf(channel)).map(p => p.from)).size
  const invited = (texts?.invited.length ?? channel.members.length) + (channel.seats?.length ?? 0)
  $.ui.log(positions < invited ? `decided ${topic} with ${positions} of ${invited} positions: ${decision}` : `decided ${topic}: ${decision}`)
  const reached = channel.members.filter(id => !missed.includes(id)).map(id => nameOf(team, id))
  const names = missed.map(id => nameOf(team, id)).join(', ')
  const lost = missed.length ? ` ${names} could not be reached. The lead was asked to forward the decision to ${missed.length > 1 ? 'them' : 'it'}.` : ''
  if (missed.length) {
    $.ui.log(`${topic}: decision not delivered to ${names}`)
    const told = `The mod could not send the decision on ${topic} to ${names} (${reason}). Send each of them this text word for word:\n\n${text}`
    $.clock.after(0, () => askLead($, topic, told))
  }

  return { result: `Decided ${topic}${reached.length ? `, sent to ${reached.join(', ')}` : ''}.${lost}` }
}

const topic = { type: 'string', description: 'A few words naming what is being settled, unique among open meetings' }

// Registered at every session start, since a tool can't be unregistered. Each answers that it is off while lead rules or meetings are.
export async function registerChannelTools($: EngineInterface) {
  await $.tool.register({
    name: 'meet',
    description: `Open a meeting: put one question to teammates you name, or to named seats that teammates take with their first post. Each posts its position with ${POST}, and every position reaches the chair (you, unless you name one) together in one message. With two rounds, each member is first sent round 1's posts to react to and answer. The chair then calls ${DECIDE}. Only the lead or a teammate opens one, and only teammates attend.`,
    inputSchema: {
      type: 'object',
      properties: {
        topic,
        question: { type: 'string' },
        attendees: { type: 'array', items: { type: 'string' }, description: 'Teammate names, each sent the question now. Give this or seats.' },
        seats: { type: 'array', items: { type: 'string' }, description: 'Names of teammates, such as ones you will spawn for it, briefed by you to post. Each takes its seat with its first post, and nobody is sent the question. Give this or attendees.' },
        rounds: { type: 'integer', enum: [1, 2], description: 'Round 1 is blind. Round 2 sends each member every round-1 post. Defaults to 1.' },
        chair: { type: 'string', description: 'A teammate on the roster to chair it instead of you, such as a council gatekeeper. It gets the positions and decides.' },
      },
      required: ['topic', 'question'],
    },
    isDeferred: true,
  })
  await $.tool.register({
    name: 'post',
    description: 'Post your position to a meeting you were asked to attend or spawned to take a seat in. It wakes nobody, and the chair gets every position together once all are in.',
    inputSchema: { type: 'object', properties: { topic, text: { type: 'string' } }, required: ['topic', 'text'] },
    isDeferred: true,
  })
  await $.tool.register({
    name: 'react',
    description: 'React to a post from an earlier round of a meeting you attend: +1 to agree, -1 to disagree, ? to doubt it. It wakes nobody, and the chair sees the counts.',
    inputSchema: {
      type: 'object',
      properties: { topic, post: { type: 'integer', description: 'The post number, as in #2' }, reaction: { type: 'string', enum: [...REACTIONS] } },
      required: ['topic', 'post', 'reaction'],
    },
    isDeferred: true,
  })
  await $.tool.register({
    name: 'decide',
    description: 'Decide a meeting you chair: sends the decision to each attendee and closes the meeting.',
    inputSchema: { type: 'object', properties: { topic, decision: { type: 'string' } }, required: ['topic', 'decision'] },
    isDeferred: true,
  })
}

export function registerChannel(on: On) {
  on('tool.call', { tool: TOOLS }, async ($, e) => {
    const call = e as unknown as Shape & { tool: string; agentId?: string; topic?: unknown; question?: unknown; text?: unknown; post?: unknown; reaction?: unknown; decision?: unknown }
    if (!(await read($, model)).leadRules) return { deny: 'lead rules are off' }
    if (!(await getConfig($)).meetings) return { deny: 'meetings are switched off in .claude/village.json' }
    const caller = call.agentId ?? LEAD
    const topic = String(call.topic ?? '').trim()
    if (call.tool === MEET) return meet($, caller, topic, String(call.question ?? '').trim(), call)
    if (call.tool === POST) return post($, caller, topic, String(call.text ?? '').trim())
    if (call.tool === REACT) return react($, caller, topic, call.post, String(call.reaction ?? '').trim())

    return decide($, caller, topic, String(call.decision ?? '').trim())
  })
}
