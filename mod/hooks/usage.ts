import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionMeasureInput } from 'claude-code'

const LEVELS = [50, 70, 85, 95]

// Held in state, which a reload keeps, so a reload does not log every window again. A window is the same until its reset time changes.
type Seen = Record<string, { resetsAt?: string; level: number }>
const seen = atom({ plugin: 'village', key: 'usageSeen' } as const, {} as Seen)
// Module state, read by the watchdog.
let windows: SessionMeasureInput['rateLimits'] = []

export function usageNote() {
  return windows.length ? `Usage: ${windows.map(w => `${w.kind} ${w.percentUsed}%`).join(', ')}.` : ''
}

// Called from the lead rules' session.measure hook, because plugin validate refuses a second unmatched hook on one event (DECISIONS.md).
export async function logUsage($: EngineInterface, rateLimits: SessionMeasureInput['rateLimits']) {
  windows = rateLimits
  const before = await read($, seen)
  // A window missing from one measure keeps its level, so it does not log again when it returns unchanged.
  const next: Seen = { ...before }
  for (const w of windows) {
    const prior = before[w.kind]
    const kept = prior && prior.resetsAt === w.resetsAt ? prior.level : 0
    const level = Math.max(kept, LEVELS.filter(l => w.percentUsed >= l).pop() ?? 0)
    if (level > kept) $.ui.log(`usage: ${w.kind} at ${w.percentUsed}% (past ${level}%)${w.resetsAt ? `, resets ${w.resetsAt}` : ''}`)
    next[w.kind] = { resetsAt: w.resetsAt, level }
  }
  await update($, seen, () => next)
}
