import type { Agent, Team } from '../types'
import type { Mood } from './creatures'
import { LEAD, isDone, ownerOf, patchAgent, statusWord } from './model'

const SQUARES = 8
export const WARN_AT = 60

// The lead's context in 8 squares, one per 12.5% rounded down, yellow from 60%. From there the filled squares change shape so the warning reads without colour.
export function squares(percent: number): { text: string; color?: string } {
  const filled = Math.min(SQUARES, Math.floor(percent / (100 / SQUARES)))
  const warn = percent >= WARN_AT
  const text = (warn ? '▣' : '■').repeat(filled) + '□'.repeat(SQUARES - filled)

  return warn ? { text, color: 'warning' } : { text }
}

// An agent with an open needs-you item is waiting on the person, so the village stops its motion and marks it.
// Subagents have no cell of their own, so their items mark the parent. A lead's subagent may carry no parentId.
export const awaitsYou = (team: Team, agent: Agent) =>
  team.needsYou.some(n => {
    const from = team.agents[n.agentId]

    return n.agentId === agent.id || (from?.kind === 'subagent' && (from.parentId ?? LEAD) === agent.id)
  })

// A teammate resting while the lead checks its finished task.
export const handedIn = (team: Team, agent: Agent) =>
  !!team.leadRules &&
  agent.kind !== 'lead' &&
  agent.status === 'idle' &&
  Object.values(team.tasks).some(t => t.state === 'done' && !isDone(team, t) && ownerOf(team, t.owner)?.id === agent.id)

// What an agent's status line reads in place of its usual word, or nothing to keep it. With lead rules off only the lead's question shows. No colour means the default foreground.
export function ruledStatus(team: Team, agent: Agent, creatures: readonly string[]): { text: string; color?: string } | undefined {
  if (agent.question !== undefined && awaitsYou(team, agent)) return { text: `you: ${agent.question}`, color: 'warning' }
  if (!team.leadRules) return undefined
  if (agent.kind !== 'lead') {
    if (handedIn(team, agent)) return { text: 'handed in' }
    const ticked = agent.checked && agent.status !== 'failed' && Object.values(team.tasks).some(t => t.subject === agent.checked && ownerOf(team, t.owner)?.id === agent.id)

    return ticked ? { text: `✓ ${agent.checked}`, color: creatures[agent.colour ?? 0] } : undefined
  }
  if (agent.status === 'running' && Object.values(team.tasks).some(t => t.state === 'done' && !isDone(team, t))) return { text: 'checking' }

  return team.context === undefined ? undefined : squares(team.context)
}

export const isGone = (a: Agent) => a.status === 'killed' || a.status === 'failed' || !!a.left

export type RosterRow = {
  word: string
  // The status word's colour key, or none for the default foreground.
  color?: string
  task?: string
  tokens?: number
  quiet: boolean
  // The attempt number of its open task, from the second try on.
  tries?: number
  gone: boolean
  // The agent has left or stopped with a task still in progress, the card the board marks `gone`.
  orphan: boolean
}

// What a row for one agent shows. The status line under a creature and a roster row both read it.
// Tokens and quiet come from the caller, since the model holds neither.
export function rosterRow(team: Team, agent: Agent, extras: { creatures: readonly string[]; tokens?: number; quiet?: boolean }): RosterRow {
  const ruled = ruledStatus(team, agent, extras.creatures)
  const doing = Object.values(team.tasks).find(t => t.state === 'doing' && ownerOf(team, t.owner)?.id === agent.id)

  return {
    word: ruled?.text ?? statusWord(agent),
    color: agent.status === 'failed' ? 'error' : ruled?.color,
    task: doing?.subject,
    tokens: extras.tokens,
    quiet: !!extras.quiet && !!doing,
    tries: doing?.strikes ? doing.strikes + 1 : undefined,
    gone: isGone(agent),
    orphan: !!doing && isGone(agent),
  }
}

// The owner of a task just verified reads ✓ <subject> until it starts another task, goes back to work, or the verification is taken back.
export function noteOwners(before: Team, team: Team): Team {
  for (const task of Object.values(team.tasks)) {
    const was = before.tasks[task.id]
    const owner = ownerOf(team, task.owner)
    if (!was || !owner) continue
    const unverified = was.verified && !task.verified && owner.checked === task.subject
    if ((task.state === 'doing' && was.state !== 'doing') || unverified) team = patchAgent(team, owner.id, { checked: undefined })
    else if (team.leadRules && task.verified && !was.verified) team = patchAgent(team, owner.id, { checked: task.subject })
  }

  return team
}

// A running agent blinks for one frame in this many.
export const BLINK_EVERY = 20

export type Look = Extract<Mood, 'left' | 'right' | 'up'>

// Which way a seat looks to face a target seat, with seats running row by row. A negative target is no one in the village.
export function lookToward(seat: number, target: number, perRow: number): Look | undefined {
  if (target < 0) return undefined
  const dc = (target % perRow) - (seat % perRow)
  if (dc) return dc < 0 ? 'left' : 'right'

  return Math.floor(target / perRow) < Math.floor(seat / perRow) ? 'up' : undefined
}

// The mood of an agent's eyes. Failed beats asking you, then a bow, then a look, then lids on a resting or arriving agent, then a blink on a moving one.
export function mood(team: Team, agent: Agent, moving: boolean, at: number, bowing: boolean, look?: Look): Mood {
  if (agent.status === 'failed') return 'failed'
  if (awaitsYou(team, agent)) return 'asks'
  if (bowing) return 'bow'
  if (look) return look
  if (agent.status === 'idle' || agent.status === 'pending') return 'lids'

  return moving && at % BLINK_EVERY === 0 ? 'blink' : 'open'
}

// How an agent in an open meeting shows it: the squares it draws (the latest poster speaks, and others that have posted listen) and where its eyes turn.
// The speaker looks to the nearest other attendee by seat, and each other attendee looks to the speaker. Attendees not in the village are skipped, so nobody looks at an empty seat.
export function converse(team: Team, agent: Agent, inVillage: readonly string[], perRow: number): { speech?: 'speaker' | 'listener'; look?: Look } | undefined {
  const channel = Object.values(team.channels ?? {}).find(c => c.members.includes(agent.id))
  if (!channel) return undefined
  const speaker = channel.last && channel.members.includes(channel.last.from) ? channel.last.from : undefined
  if (!speaker) return {}
  const seat = inVillage.indexOf(agent.id)
  const near = channel.members.map(id => inVillage.indexOf(id)).filter(s => s >= 0 && s !== seat).sort((a, b) => Math.abs(a - seat) - Math.abs(b - seat) || a - b)[0]
  const target = agent.id === speaker ? (near ?? -1) : inVillage.indexOf(speaker)
  const speech = agent.id === speaker ? 'speaker' : channel.posted.includes(agent.id) ? 'listener' : undefined

  return { speech, look: seat < 0 ? undefined : lookToward(seat, target, perRow) }
}
