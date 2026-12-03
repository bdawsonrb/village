import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Task, Team, Typed } from '../types'
import {
  LEAD,
  addNeed,
  applyRoster,
  describeCall,
  dropNeeds,
  dropTask,
  emptyTeam,
  finish,
  isDone,
  oneLine,
  ownerOf,
  patchAgent,
  setTask,
} from './model'
import { noteOwners } from './villagers'
import { delivered, hear, heardOpening, noAnswer, postedLately } from './channel'
import { applyPr, applyStrike, applyVerified, createTask, listTask, moveTask, striking } from './leadrules'
import { showsCard } from './harvest'

const model = atom({ plugin: 'village', key: 'model' } as const, emptyTeam())
const typed = atom({ plugin: 'village', key: 'typed' } as const, null as Typed | null)
const STATES = { pending: 'todo', in_progress: 'doing', completed: 'done' } as const

export function getModel($: EngineInterface): Promise<Team> {
  return read($, model)
}

// Skipping writes that change nothing keeps views from redrawing on every tick and tool call.
async function updateIfChanged($: EngineInterface, fn: (team: Team) => Team) {
  const team = await getModel($)
  if (JSON.stringify(fn(team)) !== JSON.stringify(team)) await update($, model, fn)
}

// Sets or clears the quiet time on subagents, skipping any no longer in the model.
export async function markQuiet($: EngineInterface, marks: [string, number | undefined][]) {
  await updateIfChanged($, team => marks.reduce((t, [id, at]) => (t.agents[id] ? patchAgent(t, id, { quiet: at }) : t), team))
}

// Sets what an agent is doing, skipping one no longer in the model.
export async function setActivity($: EngineInterface, id: string, activity: string | undefined) {
  await updateIfChanged($, team => (team.agents[id] ? patchAgent(team, id, { activity }) : team))
}

type TaskRow = { id: string; subject: string; status: keyof typeof STATES; owner?: string }

function applyTaskCall(team: Team, call: Record<string, unknown>, result: unknown, now: number, strikes: boolean): Team {
  const out = result as { task?: TaskRow; tasks?: TaskRow[]; success?: boolean }
  switch (call.tool) {
    case 'TaskCreate':
      if (!out.task) return team
      // A reused id starts a new task, which must not inherit the old one's marker.
      return createTask(team.moved === out.task.id ? { ...team, moved: undefined } : team, out.task.id, out.task.subject, now)
    case 'TaskList':
      return (out.tasks ?? []).reduce(
        (t, row) => {
          const reused = t.moved === row.id && t.tasks[row.id]?.subject !== row.subject

          return setTask(listTask(reused ? { ...t, moved: undefined } : t, row.id, STATES[row.status], row.subject), row.id, { subject: row.subject, owner: row.owner })
        },
        team,
      )
    case 'TaskUpdate': {
      const id = String(call.taskId)
      if (!out.success) return team
      if (call.status === 'deleted') {
        const dropped = team.tasks[id] && !isDone(team, team.tasks[id])
        team = dropTask(team, id)

        return dropped && team.run ? { ...team, run: { ...team.run, dropped: team.run.dropped + 1 } } : team
      }
      const patch: Partial<Task> = {}
      if (typeof call.subject === 'string') patch.subject = call.subject
      if (typeof call.owner === 'string') patch.owner = call.owner
      const was = team.tasks[id]
      if (call.status) team = moveTask(team, id, STATES[call.status as keyof typeof STATES])
      if (team.tasks[id]?.state !== was?.state) team = { ...team, moved: id }
      if (was?.state === 'done' && team.tasks[id]?.state !== 'done') patch.reopened = (was.reopened ?? 0) + 1
      const state = team.tasks[id]?.state
      if (state === 'doing' && was?.state !== 'doing' && was?.startedAt === undefined) patch.startedAt = now
      if (state === 'done' && was?.state !== 'done') patch.doneAt = now

      const marked = applyVerified(applyPr(team, id, call.metadata), id, call.metadata)

      return setTask(strikes ? applyStrike(marked, id, call.metadata) : marked, id, patch)
    }
    default:
      return team
  }
}

// Applies the roster and returns the change it wrote, if any, so a caller in a timer can hand it on.
export async function tickTeam($: EngineInterface): Promise<{ prev: Team; next: Team } | undefined> {
  const roster = await $.agent.list()
  const now = await $.clock.now()
  let prev = await getModel($)
  if (JSON.stringify(applyRoster(prev, roster, now)) === JSON.stringify(prev)) return undefined
  const next = await update($, model, team => applyRoster((prev = team), roster, now))

  return { prev, next }
}

const logged = new Set<string>()

// A failing roster read repeats every second, so each distinct message is logged once.
export function logOnce($: EngineInterface, what: string, err: unknown) {
  const text = `${what}: ${err instanceof Error ? err.message : String(err)}`
  if (logged.has(text)) return
  logged.add(text)
  $.ui.log(text)
}

// A good tick ends an outage, so the next failure is logged again.
export const endOutage = () => logged.clear()

export async function startTeam($: EngineInterface) {
  await tickTeam($).catch(err => logOnce($, 'roster failed', err))
  // Seeds the board with tasks made before this session or reload; sessions without agent teams have no TaskList.
  await $.tool.call({ tool: 'TaskList' }).catch(() => undefined)
}

// A permission item shows only if its call is still waiting after this long, since in auto mode the classifier
// settles an ask without a dialog, usually within a few seconds.
export const PERMISSION_GRACE_MS = 3000

// Calls whose permission check came back as an ask and that have not yet run or been denied.
export const waiting = new Set<string>()

// An idle report that follows its teammate's message by less than this repeats it.
// shortcut: judged by time alone, not by comparing texts, so a teammate that messages and then finishes new work inside the window has that report held. Compare the report's result with the message if this bites.
export const REPEAT_WINDOW_MS = 30_000

// The last time each teammate sent the lead something other than an idle report, by name.
const spoke = new Map<string, number>()

// The report's fields when the text is an idle notification, else undefined.
function idleReport(text: string): { idleReason?: string; result?: string; summary?: string } | undefined {
  try {
    const body = JSON.parse(text)

    return body?.type === 'idle_notification' ? body : undefined
  } catch {
    return undefined
  }
}

// Adds the item for a call still waiting, and returns the change it wrote so a timer can hand it on.
export async function raisePermission($: EngineInterface, id: string, agentId: string, text: string) {
  let prev = emptyTeam()
  let raised = false
  const now = await $.clock.now()
  const next = await update($, model, team => {
    prev = team
    raised = waiting.has(id)

    return raised ? addNeed(team, { id, kind: 'permission', agentId, text }, now) : team
  })

  return raised ? { prev, next } : undefined
}

export function registerTeam(on: On) {
  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId ?? LEAD
    // Teammates have no AskUserQuestion and message the lead instead, so only the lead's question is tracked.
    const asks = e.tool === 'AskUserQuestion' && agentId === LEAD
    const question = asks ? (e.questions[0]?.question ?? '') : undefined
    const header = asks ? e.questions[0]?.header || question : undefined
    const raisedAt = question === undefined ? 0 : await $.clock.now()
    await updateIfChanged($, team => {
      team = patchAgent(team, agentId, { activity: describeCall(e) })
      // Another agent at work means the next rest is news. Messages are left out so shutdown replies stay quiet.
      if (agentId !== LEAD && e.tool !== 'SendMessage') team = { ...team, rested: undefined }
      if (e.tool === 'SendMessage') {
        const to = String(e.to) === 'main' ? LEAD : String(e.to)
        const body = typeof e.message === 'string' ? e.message : e.message.type
        const text = e.summary ?? oneLine(body)
        team = { ...team, lastMessage: { from: team.agents[agentId]!.name, to, text } }
      }
      if (question === undefined) return team

      return addNeed(patchAgent(team, LEAD, { question: header }), { id: e.tool_use_id, kind: 'question', agentId, text: question }, raisedAt)
    })

    let ran
    try {
      ran = await next(e)
    } finally {
      // A dispatch reads the model as it stood when the call began, so a permission item raised since is invisible
      // to updateIfChanged here. We write whenever this call may have raised an item.
      if (waiting.delete(e.tool_use_id) || question !== undefined) {
        await update($, model, team => {
          team = dropNeeds(team, item => item.id !== e.tool_use_id)

          return question === undefined ? team : patchAgent(team, LEAD, { question: undefined })
        })
      }
    }
    const now = await $.clock.now()
    const strikes = agentId === LEAD && (await striking($))
    await updateIfChanged($, team => {
      if (ran.deny || ran.isError) return team
      if (e.tool === 'SendMessage' && typeof e.message !== 'string' && e.message.type === 'shutdown_response' && e.message.approve) {
        return patchAgent(team, agentId, { status: 'killed', shutdown: true })
      }

      return noteOwners(team, finish(team, applyTaskCall(team, e, ran.result, now, strikes), now))
    })

    return ran
  })

  on('turn.start', async ($, e, next) => {
    const agentId = e.agentId ?? LEAD
    await update($, model, team => dropNeeds(patchAgent(team, agentId, agentId === LEAD || team.agents[agentId]?.shutdown ? { status: 'running', activity: 'thinking', checked: undefined, shutdown: undefined } : { activity: 'thinking', checked: undefined }), item => item.kind !== 'idle'))

    if (e.agentId !== undefined) await hear($, e.agentId, e.text)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) await heardOpening($, e.agentId)
    const answered = e.usage?.model
    const who = e.agentId ?? LEAD
    if (answered) await updateIfChanged($, team => (team.agents[who] ? patchAgent(team, who, { model: answered }) : team))
    if (e.agentId === undefined) {
      // We read the roster here because the tick can be a second stale.
      const roster = await $.agent.list()
      const now = await $.clock.now()
      await update($, model, team => {
        team = patchAgent(team, LEAD, { status: 'idle' })
        // A teammate that approved shutdown can read running until its next turn, so we go by the model's flag.
        const busy = roster.some(info => ['pending', 'running', 'waiting'].includes(info.status) && !team.agents[info.id]?.shutdown)

        if (busy) return { ...team, rested: undefined }
        // An aborted turn is the person stopping the lead, so nothing is waiting on them.
        if (e.reason === 'aborted') return team
        // The turn that brought in the harvest leaves nothing waiting on the person. A later turn, such as an answer to them, still does.
        if (e.reason === 'answer' && showsCard(team) && team.run!.end! >= now - e.durationMs) return team
        const unchecked = team.leadRules ? Object.values(team.tasks).filter(t => t.state === 'done' && !isDone(team, t)).length : 0
        const text = (unchecked ? `${unchecked} unchecked · ` : '') + (e.reason === 'answer' ? 'team is waiting for you' : `lead's turn failed (${e.reason})`)

        // Only a turn that ended with an answer is a rest, so a failed turn rings even right after one.
        return addNeed({ ...team, rested: e.reason === 'answer' || undefined }, { id: 'lead-idle', kind: 'idle', agentId: LEAD, text }, now)
      })
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // Only the person's own prompt stamps the digest, so a loop firing or a teammate's message never resets it.
    if (e.origin.kind === 'composer' || e.origin.kind === 'bridge') {
      await update($, model, team => dropNeeds({ ...team, rested: undefined }, item => item.kind !== 'idle'))
      const at = await $.clock.now()
      await update($, typed, () => ({ at, done: 0, strikes: 0, asked: 0 }))
    }

    return next(e)
  })

  // Holds an idle report that repeats the teammate's own message, or that follows a message to another teammate while leadRules,
  // so the lead wakes only for what is addressed to it. The village's idle state comes from the roster, so holding the report leaves it alone.
  on('session.receive', async ($, e, next) => {
    if (e.agentId !== undefined) await delivered($, e.agentId, e.text)
    if (e.agentId !== undefined || !('teammate' in e.origin) || e.origin.teammate === 'team-lead') return next(e)
    const name = e.origin.teammate
    const now = await $.clock.now()
    const idle = idleReport(e.text)
    if (!idle) {
      spoke.set(name, now)

      return next(e)
    }
    if (idle.idleReason && idle.idleReason !== 'available') return next(e)
    // The summary of a report whose turn ended with a message reads `[to <name>] <what it said>`, and the lead is `lead`.
    const target = /^\[to ([^\]]+)\]/.exec(idle.summary ?? '')?.[1]
    const team = await getModel($)
    const toPeer = !!team.leadRules && Object.values(team.agents).some(agent => agent.kind === 'teammate' && agent.name === target)
    // A member's report right after its decision is the acknowledgement of that decision, which needs no reply.
    const member = ownerOf(team, name)
    // A member of an open meeting ends its turn after each post, which would wake the lead for nothing. Until it posts, its report may be the only thing it sends.
    const meeting = team.leadRules && member ? await postedLately($, team, member.id, now, REPEAT_WINDOW_MS) : undefined
    const decision = team.leadRules && member ? team.decided?.[member.id] : undefined
    const decided = decision && now - decision.at < REPEAT_WINDOW_MS ? decision.topic : undefined
    // A member that heard its meeting and idled without posting has answered with silence, so this report is its answer.
    const silent = team.leadRules && member ? await noAnswer($, team, member.id) : undefined
    const last = spoke.get(name)
    if (!silent && !toPeer && !meeting && !decided && (last === undefined || now - last >= REPEAT_WINDOW_MS)) return next(e)

    const reason = `held idle report from ${name} (${silent ? `no answer in ${silent}` : toPeer ? `messaged ${target}` : meeting ? `in meeting ${meeting}` : decided ? `decided ${decided}` : 'repeats its last message'})`
    // The text is kept in the log line so a final report that repeats nothing is not lost unseen.
    const result = oneLine(toPeer ? idle.summary!.replace(/^\[[^\]]*\] */, '') : (idle.result ?? ''))
    const shown = result ? `: ${result.slice(0, 80)}${result.length > 80 ? '…' : ''}` : ''
    $.ui.log(reason + shown)

    return { consumed: reason }
  })
}
