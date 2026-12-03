import type { On } from 'claude-code'

import { IMPLEMENTERS } from './agents'
import { isDone } from './model'
import { getModel } from './team'

export const UNNAMED_NOTE = 'Spawn check: this starts a one-shot subagent that leaves the village. Milestone and multi-fix work goes to a named teammate, so give it a name. One-shot is for a small contained job.'

export const clashNote = (name: string, other: string) =>
  `Spawn check: "${name}" shares its first 4 letters with "${other}", which this session already used. Pick a name that differs in its first 4 letters so the village shows them apart.`

export const ownerNote = (name: string) =>
  `Spawn check: no task is owned by "${name}" yet. If this agent's work is tracked on the board, it has already started, so setting the owner now would send it the task a second time. Set the owner before spawning next time, since a task with no owner is logged as the lead's.`

// A name already used is a respawn, so it gets no clash note. `owned` holds the lower-case owners of the board's tasks.
export function spawnNote(subagentType: string | undefined, name: string | undefined, used: ReadonlySet<string>, owned: ReadonlySet<string>): string[] {
  if (name) {
    const lower = name.toLowerCase()
    const other = used.has(lower) ? undefined : [...used].find(seen => seen.slice(0, 4) === lower.slice(0, 4))
    const notes = other === undefined ? [] : [clashNote(lower, other)]
    if (!owned.has(lower)) notes.push(ownerNote(lower))

    return notes
  }

  return IMPLEMENTERS.includes(subagentType ?? '') ? [UNNAMED_NOTE] : []
}

export function registerSpawnCheck(on: On) {
  const used = new Set<string>()
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    // Read before the spawn runs, so a task the new agent takes for itself does not count as owned.
    const team = await getModel($)
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined || ran.isError) return ran
    const { name, subagent_type: subagentType } = e as { name?: string; subagent_type?: string }
    const owned = new Set(Object.values(team.tasks).flatMap(t => (t.owner && !isDone(team, t) ? [t.owner.toLowerCase()] : [])))
    const notes = spawnNote(subagentType, name, used, owned)
    if (name) used.add(name.toLowerCase())
    if (notes.length === 0 || !team.leadRules) return ran

    return { ...ran, context: [...(ran.context ?? []), ...notes] }
  })
}
