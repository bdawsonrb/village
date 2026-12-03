import type { AgentInfo } from 'claude-code'

import type { Agent, NeedsYou, Task, Team } from '../types'

export const LEAD = 'lead'
// Index 0 of each is the lead's design and orange, so teammates use 1 and up.
export const DESIGNS = 6
export const COLOURS = 6
export const SUBAGENT_LINGER_MS = 10_000

export const ENDED = new Set(['completed', 'failed', 'killed'])

export const emptyTeam = (): Team => ({
  agents: {
    [LEAD]: { id: LEAD, kind: 'lead', name: 'lead', status: 'idle', activity: 'thinking', creature: 0, colour: 0 },
  },
  tasks: {},
  needsYou: [],
  lastMessage: null,
  teammates: 0,
})

// Adds an agent, or promotes a known one to teammate, giving each teammate the next free design and colour.
export function withAgent(team: Team, id: string, kind: Agent['kind'], name: string, parentId?: string): Team {
  const known = team.agents[id]
  if (known && (known.kind === kind || kind !== 'teammate')) return team

  const agent: Agent = known
    ? { ...known, kind, name }
    : { id, kind, name, status: 'pending', activity: 'thinking', ...(parentId && { parentId }) }
  let { teammates } = team
  if (kind === 'teammate') {
    const n = teammates++
    agent.creature = 1 + (n % (DESIGNS - 1))
    agent.colour = 1 + ((n + Math.floor(n / (DESIGNS - 1))) % (COLOURS - 1))
  }

  return { ...team, teammates, agents: { ...team.agents, [id]: agent } }
}

export function patchAgent(team: Team, id: string, patch: Partial<Agent>): Team {
  const known = withAgent(team, id, 'subagent', id, LEAD)

  return { ...known, agents: { ...known.agents, [id]: { ...known.agents[id]!, ...patch } } }
}

// Takes status from the roster, ends subagents it no longer lists, and drops subagents and marks teammates left after the linger.
// A failed teammate stays so the person sees it, and an idle one has not ended.
const leaves = (agent: Agent) => agent.kind === 'teammate' && (agent.status === 'killed' || agent.status === 'completed')

export function applyRoster(team: Team, roster: readonly AgentInfo[], now: number): Team {
  const before = team
  for (const info of roster) {
    // An ended subagent we no longer hold has already had its linger.
    if (!info.teammateId && !team.agents[info.id] && ENDED.has(info.status)) continue
    const kind = info.teammateId ? 'teammate' : 'subagent'
    const name = info.name ?? info.description
    team = withAgent(team, info.id, kind, name)
    // An approved shutdown ends a teammate's loop, but its roster word can stay running until a new turn starts.
    const stopped = team.agents[info.id]?.shutdown && (info.status === 'running' || info.status === 'idle')
    team = patchAgent(team, info.id, { status: stopped ? 'killed' : info.status, name, purpose: info.description && info.description !== name ? info.description : undefined, parentId: info.parentId ?? LEAD })
  }
  const listed = new Set(roster.map(info => info.id))
  const agents: Record<string, Agent> = {}
  for (let agent of Object.values(team.agents)) {
    // A teammate the roster has dropped is over, whatever word the model last held (such as one that shut down before a reload).
    if (agent.kind === 'teammate' && !listed.has(agent.id) && !leaves(agent) && agent.status !== 'failed') agent = { ...agent, status: 'killed' }
    const hasEnded = leaves(agent) || (agent.kind === 'subagent' && (ENDED.has(agent.status) || !listed.has(agent.id)))
    const endedAt = hasEnded ? (agent.endedAt ?? now) : undefined
    const gone = endedAt !== undefined && now - endedAt >= SUBAGENT_LINGER_MS
    if (gone && agent.kind === 'subagent') continue
    // A teammate that has left stays in the model so the board still finds its name and colour.
    const left = gone || undefined
    agents[agent.id] = endedAt === agent.endedAt && left === agent.left ? agent : { ...agent, endedAt, left }
  }
  const needsYou = team.needsYou.filter(item => item.agentId === LEAD || listed.has(item.agentId))
  // A failure counts toward the open run when it happens, since a respawn under the same name may redo the task.
  const failed = Object.values(agents).filter(a => a.kind === 'teammate' && a.status === 'failed' && before.agents[a.id]?.status !== 'failed').length
  const run = failed && team.run && team.run.end === undefined ? { run: { ...team.run, failed: team.run.failed + failed } } : {}

  return { ...team, agents, needsYou, ...run }
}

// A respawned teammate reuses its name, so the newest agent that hasn't left wins over a departed namesake.
export function ownerOf(team: Team, nameOrId: string | undefined): Agent | undefined {
  const named = Object.values(team.agents).filter(a => a.name.toLowerCase() === nameOrId?.toLowerCase() || a.id === nameOrId)

  return named.findLast(a => !a.left) ?? named.at(-1)
}

const pad = (n: number) => String(n).padStart(2, '0')

// The local hour and minute of a time, as HH:MM.
export const clock = (at: number) => {
  const d = new Date(at)

  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Free text on one line, so it can't split a list entry or open a heading.
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

// The clock time of a subagent's last move, never an age, so the line holds still between ticks.
export function quietWord(at: number): string {
  return `quiet ${clock(at)}`
}

export function statusWord(agent: Agent): string {
  if (agent.meeting && (agent.status === 'running' || agent.status === 'idle')) return 'meeting'
  switch (agent.status) {
    case 'pending':
      return 'arriving'
    case 'running':
      return agent.activity
    case 'idle':
      return 'resting'
    case 'waiting':
      return 'waiting'
    // Stopped by the person or by Claude, mid-work or not, so it is neither done nor failed.
    case 'killed':
      return 'stopped'
    case 'completed':
      return '✓ done'
    default:
      return `✗ ${agent.status}`
  }
}

export function setTask(team: Team, id: string, patch: Partial<Omit<Task, 'id'>>): Team {
  const task: Task = { id, subject: `#${id}`, state: 'todo', ...team.tasks[id], ...patch }

  return { ...team, tasks: { ...team.tasks, [id]: task } }
}

export function dropTask(team: Team, id: string): Team {
  const { [id]: _, ...tasks } = team.tasks

  return { ...team, tasks }
}

// While lead rules are on, a done task counts as done only once verified.
export const isDone = (team: Team, task: Task) => task.state === 'done' && (!team.leadRules || task.verified !== undefined)

export function progress(team: Team): { done: number; total: number } {
  const tasks = Object.values(team.tasks)

  return { done: tasks.filter(t => isDone(team, t)).length, total: tasks.length }
}

// What one model write added to the village rule's digest. We count per write, because a new run clears the done tasks and their asked list.
export function risen(prev: Team | undefined, next: Team) {
  const tasks = Object.values(next.tasks)
  const was = (t: Task) => prev?.tasks[t.id]
  const asked = next.run?.asked?.length ?? 0

  return {
    done: tasks.filter(t => isDone(next, t) && !(was(t) && isDone(prev!, was(t)!))).length,
    strikes: tasks.reduce((n, t) => n + Math.max(0, (t.strikes ?? 0) - (was(t)?.strikes ?? 0)), 0),
    asked: prev?.run?.start === next.run?.start ? Math.max(0, asked - (prev?.run?.asked?.length ?? 0)) : asked,
  }
}

// Answering drops an item from needsYou, so the run keeps each question or permission item it counts, with its time and name.
export function addNeed(team: Team, item: NeedsYou, now: number): Team {
  if (team.needsYou.some(n => n.id === item.id)) return team
  const needsYou = [...team.needsYou, item]
  if (item.kind === 'idle' || !team.run || team.run.end !== undefined) return { ...team, needsYou }
  const flat = oneLine(item.text)
  const text = flat.length > 80 ? `${flat.slice(0, 79)}…` : flat
  const asked = { at: now, name: team.agents[item.agentId]?.name ?? item.agentId, text }

  return { ...team, needsYou, run: { ...team.run, needs: team.run.needs + 1, asked: [...(team.run.asked ?? []), asked] } }
}

export const isAllDone = (team: Team) => {
  const { done, total } = progress(team)

  return total > 0 && done === total
}

// A write that takes the board to all done finishes a batch. A batch needs tasks before the write, so tasks seeded
// already done at session start finish nothing. Switching lead rules off counts unchecked tasks as done, which finishes nothing.
export const finishesBatch = (before: Team, after: Team) =>
  progress(before).total > 0 && !isAllDone(before) && isAllDone(after) && before.leadRules === after.leadRules

// Stamps the run's end when a write takes the ruled board to all done.
export const finish = (before: Team, after: Team, now: number): Team =>
  after.leadRules && after.run && !isAllDone(before) && isAllDone(after)
    ? { ...after, run: { ...after.run, end: now, open: after.needsYou.filter(n => n.kind !== 'idle').length } }
    : after

export const dropNeeds = (team: Team, keep: (item: NeedsYou) => boolean): Team => ({
  ...team,
  needsYou: team.needsYou.filter(keep),
})

const base = (path: unknown) => String(path ?? '').split('/').pop()

// A few words for an agent's latest tool call, such as "editing spec.md".
export function describeCall(call: { tool: string; [arg: string]: unknown }): string {
  switch (call.tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return `editing ${base(call.file_path ?? call.notebook_path)}`
    case 'Read':
      return `reading ${base(call.file_path)}`
    case 'Bash':
      return String(call.description ?? `running ${String(call.command).split(' ')[0]}`).toLowerCase()
    case 'Grep':
    case 'Glob':
    case 'WebSearch':
      return 'searching'
    case 'WebFetch':
      return 'browsing'
    case 'Agent':
      return 'delegating'
    case 'SendMessage':
      return `messaging ${String(call.to)}`
    default:
      return call.tool.startsWith('Task') || call.tool === 'TodoWrite' ? 'planning' : 'working'
  }
}
