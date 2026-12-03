import type { EngineInterface } from 'claude-code'

import type { Agent, Task, Team } from '../types'
import { runFacts, runTasks, runTree } from './harvest'
import { clock, oneLine, ownerOf } from './model'

const pad = (n: number) => String(n).padStart(2, '0')

// The local date and time a run ended, for the title and the file name.
function stamp(end: number) {
  const d = new Date(end)

  return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad) }
}

// One line per owner, listing its stamped tasks in the order they started, each with its start and end times.
function timeline(team: Team, tasks: Task[]): string[] {
  const owners = new Map<string, Task[]>()
  for (const t of tasks.filter(t => t.startedAt !== undefined || t.doneAt !== undefined)) {
    const name = ownerOf(team, t.owner)?.name ?? t.owner ?? 'nobody'
    owners.set(name, [...(owners.get(name) ?? []), t])
  }
  const first = (t: Task) => t.startedAt ?? t.doneAt!
  const span = (t: Task) => `${oneLine(t.subject)} ${t.startedAt === undefined ? '?' : clock(t.startedAt)}-${t.doneAt === undefined ? '?' : clock(t.doneAt)}`

  return owners.size ? ['## Timeline', ...[...owners].map(([name, ts]) => `- ${name}: ${ts.sort((a, b) => first(a) - first(b)).map(span).join(', ')}`)] : []
}

const strikes = (n: number) => `${n} ${n === 1 ? 'strike' : 'strikes'}`

// The strike count and the last reason, for a task that has been struck.
function struck(t: Task): string {
  return t.strikes ? `, ${strikes(t.strikes)}${t.struck ? `, last: ${oneLine(t.struck)}` : ''}` : ''
}

// The tasks to read first: those with no evidence of a check, or struck, each with its reasons.
function lookFirst(team: Team, tasks: Task[]): string[] {
  const lines = tasks.flatMap(t => {
    const why = [!t.verified?.evidence && 'no check recorded', t.strikes && strikes(t.strikes)].filter(Boolean)

    return why.length ? [`- ${oneLine(t.subject)} (${ownerOf(team, t.owner)?.name ?? t.owner ?? 'nobody'}): ${why.join(', ')}`] : []
  })

  return lines.length ? ['## Look first', ...lines] : []
}

export function runSummaryPath(root: string, team: Team): string {
  const { day, time } = stamp(team.run!.end!)

  return `${root}/.village/runs/${day}-${time.join('')}.md`
}

// The number the run about to be written takes: the run summaries already there, plus one. A folder not made yet means the first, and one that cannot be listed gives no number.
export async function runNumber($: EngineInterface, root: string): Promise<number | undefined> {
  const runs = `${root}/.village/runs`
  if (!(await $.fs.exists(runs))) return 1
  const entries = await $.fs.list(runs).catch(() => undefined)

  return entries && entries.filter(e => e.kind === 'file' && e.name.endsWith('.md')).length + 1
}

// The villagers are the lead and each task's owner, which stay known after the run ends even if a teammate has left the village.
export function runSummary(team: Team, usd?: number): string {
  const { day, time } = stamp(team.run!.end!)
  const tasks = runTasks(team)
  const asked = team.run!.asked ?? []
  const villagers = new Set<Agent>(Object.values(team.agents).filter(a => a.kind === 'lead'))
  for (const t of tasks) {
    const a = ownerOf(team, t.owner)
    if (a) villagers.add(a)
  }

  return [
    `# Run summary${team.run!.number ? ` no. ${team.run!.number}` : ''}: ${day} ${time[0]}:${time[1]}:${time[2]}`,
    `Duration: ${runFacts(team).time}`,
    ...(usd === undefined ? [] : [`Cost: $${usd.toFixed(2)} (session total)`]),
    ...lookFirst(team, tasks),
    '## Villagers',
    ...[...villagers].map(a => `- ${a.name}${a.purpose ? `: ${a.purpose}` : ''}`),
    '## Tasks',
    ...tasks.map(t => `- ${oneLine(t.subject)} (${ownerOf(team, t.owner)?.name ?? t.owner ?? 'nobody'})${t.verified?.evidence ? `: ${t.verified.evidence}` : ' (no check recorded)'}${t.pr ? `, PR #${t.pr}` : ''}${struck(t)}`),
    ...timeline(team, tasks),
    ...(asked.length ? ['## Asked you', ...asked.map(a => `- ${clock(a.at)} ${a.name}: ${a.text}`)] : []),
    '## Tree',
    '```',
    ...runTree(team),
    '```',
  ]
    .map(line => line.trimEnd())
    .join('\n')
    .concat('\n')
}
