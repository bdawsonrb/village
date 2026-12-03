import type { On } from 'claude-code'

import { getConfig } from './config'
import { getModel } from './team'

export const CONTRACT_START = 'Lead: you were started by the team lead.'

// The count is the configured line limit, and a limit of 0 leaves it out.
export function contractFor(reportLines: number) {
  const report = reportLines > 0 ? `report to the lead (SendMessage to team-lead) in at most ${reportLines} lines` : 'report to the lead (SendMessage to team-lead)'

  return `${CONTRACT_START} When you're stuck, ask the lead, not the person. When you finish, ${report}: what you did, where it is (branch, PR, files), how you checked it (if you added a test, whether it fails without your change), and anything left open. Put detail in files or the PR, not the report. If your brief sets its own report length or shape, follow the brief instead. Mark your task completed when it's done, and leave verifying it to the lead.`
}

export const reminderFor = (reads: number) => `Lead: that's ${reads} reads this turn. Have a subagent do the rest and report its conclusion.`

// Shutdown requests and responses, idle notifications and the like arrive as JSON with a type.
function isStructured(text: string) {
  try {
    return typeof JSON.parse(text)?.type === 'string'
  } catch {
    return false
  }
}

export function registerLean(on: On) {
  // The lead's reads so far this turn.
  let reads = 0

  on('agent.spawn', { fork: false }, async ($, e, next) => {
    if (e.parentAgentId !== undefined || e.resume || e.workflow || e.prompt.includes(CONTRACT_START)) return next(e)
    const { contract, lean } = await getConfig($)
    if (!contract || !(await getModel($)).leadRules) return next(e)

    return next({ ...e, prompt: `${contractFor(lean.reportLines)}\n\n${e.prompt}` })
  })

  on('session.receive', { origin: { kind: 'peer' } }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.consumed !== undefined || e.agentId !== undefined || !('teammate' in e.origin) || e.origin.teammate === 'team-lead' || isStructured(e.text)) return ran
    const { lean } = await getConfig($)
    if (lean.reportLines === 0 || !(await getModel($)).leadRules) return ran
    const lines = e.text.split('\n').filter(line => line.trim()).length
    if (lines > lean.reportLines) $.ui.log(`long report from ${e.origin.teammate} (${lines} lines)`)

    return ran
  })

  // The count restarts when the lead's turn ends. Every reason is listed because team.ts already hooks turn.complete unmatched.
  on('turn.complete', { reason: ['answer', 'aborted', 'refusal', 'error'] }, async ($, e, next) => {
    if (e.agentId === undefined) reads = 0

    return next(e)
  })

  on('tool.call', { tool: /^(Read|Grep|Glob)$/ }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined) return ran
    const { lean } = await getConfig($)
    if (lean.reads === 0 || !(await getModel($)).leadRules) return ran
    reads++
    if (reads !== lean.reads) return ran

    return { ...ran, context: [...(ran.context ?? []), reminderFor(reads)] }
  })
}
