import { atom, read, update } from 'claude-code'
import type { CommandRunInput, EngineInterface, On } from 'claude-code'

import { WARN_AT } from './villagers'
import { restoreRules } from './leadrules'
import { getConfig } from './config'
import { LEAD, emptyTeam, isDone, oneLine, patchAgent } from './model'
import { ensureIgnore, statePaths, stateRoot } from './paths'
import { welcomeLead } from './motion'
import { getModel } from './team'

const model = atom({ plugin: 'village', key: 'model' } as const, emptyTeam())
// Set when the lead's context crosses WARN_AT while leadRules, and cleared when the hand-over starts.
const handoverDue = atom({ plugin: 'village', key: 'handoverDue' } as const, false)
const HANDING_OVER = 'handing over'

const QUESTIONS = `You are handing over to a successor who takes your place once this conversation is compacted. They see only your answer, the repo and what the compaction keeps. Answer from this conversation, plainly, under these headings, and write "none" under a heading with nothing to say.

## Open work
Each piece of work still open, and who holds it.

## Half-made decisions
Decisions under way and not settled, with the options and which way you were leaning.

## Teammates
What each teammate is doing now, with its branch or PR if it has one.

## Instructions given only in chat
Every instruction the person gave in chat rather than in a file, in their words where you can.

## Anything else
Anything else the successor needs that the sections above don't cover.`

const COLUMN = { todo: 'TO DO', doing: 'DOING', done: 'CHECKING' } as const

// The board is read from the model, so the briefing keeps a task the lead forgot to mention.
async function openTasks($: EngineInterface) {
  const team = await getModel($)
  const lines = Object.values(team.tasks)
    .filter(task => !isDone(team, task))
    .map(task => `- #${task.id} ${oneLine(task.subject)} (${task.owner ?? 'no owner'}, ${COLUMN[task.state]})`)

  return lines.length ? `\n## Open tasks on the board\n${lines.join('\n')}\n` : ''
}

async function writeBriefing($: EngineInterface): Promise<{ path: string; briefing: string } | { reason: string }> {
  const root = await stateRoot($)
  const reply = await $.model.fork({
    prompt: QUESTIONS,
  })
  if (!reply.isAnswered) return { reason: reply.reason }
  const stamp = new Date(await $.clock.now()).toISOString().slice(0, 19).replace(/:/g, '-') + 'Z'
  const path = `${root}/.village/handover-${stamp}.md`
  const briefing = `# Handover briefing\n\n${reply.text.trim()}\n${await openTasks($)}`
  // Briefings quote what the person said in chat, so we keep them out of the repo.
  await ensureIgnore($, `${root}/.village`)
  await $.fs.write(path, briefing)

  return { path, briefing }
}

// Resolves true when a running turn refused the compaction, so the caller can try again later.
async function compactWith($: EngineInterface, { path, briefing }: { path: string; briefing: string }) {
  const compacted = await $.session
    .compact({
      instructions: `Keep everything in this handover briefing:\n\n${briefing}`,
    })
    .catch((err: unknown) => ({
      refused: err instanceof Error ? err.message : String(err),
    }))
  const reason = 'refused' in compacted ? compacted.refused : compacted.skip
  if (reason !== undefined) await $.ui.log(`handover did not compact (${reason}), the briefing stays at ${path}`)
  // The successor starts its own turn, since nobody may be there to type, and that turn needs the rules.
  else {
    await restoreRules($)
    const root = await stateRoot($)
    const { plan } = statePaths(root, (await getConfig($)).state)
    // The mod writes the run log under .village whatever the state setting, so the successor reads that one.
    const { runlog } = statePaths(root, 'local')
    await $.prompt
      .submit({
        text: `The hand-over is done. Your briefing is at ${path}. Read it, then ${plan} and the last 50 lines of ${runlog}, and check each open PR's head and the task list before you act, since teammates may have moved while you were compacting. Then carry on from the briefing's Open work.`,
      })
      .catch((err: unknown) => $.ui.log(`handover compacted but could not start the next turn (${err instanceof Error ? err.message : String(err)})`))
    await welcomeLead($)
  }

  return 'refused' in compacted
}

// Asks the lead's own transcript the successor's questions, keeps the answer in a file, then compacts with it.
async function handOver($: EngineInterface, onRefused?: () => unknown): Promise<{ text: string }> {
  // Any hand-over settles the current crossing, so a manual one leaves no automatic one due.
  await update($, handoverDue, () => false)
  const { status, activity } = (await getModel($)).agents[LEAD]!
  // A turn that started meanwhile has already set the lead's status, so we only undo our own.
  const restore = () =>
    update($, model, team => (team.agents[LEAD]?.activity === HANDING_OVER ? patchAgent(team, LEAD, { status, activity }) : team))
  await update($, model, team => patchAgent(team, LEAD, { status: 'running', activity: HANDING_OVER }))
  const written = await writeBriefing($).catch((err: unknown) => ({
    reason: err instanceof Error ? err.message : String(err),
  }))
  if ('reason' in written) {
    await restore()
    await $.ui.log(`handover stopped with no briefing written (${written.reason})`)

    return { text: `Handover stopped: ${written.reason}.` }
  }
  await $.ui.log(`handover briefing written to ${written.path}`)
  // The host refuses a compaction from a command.run hook, since the command holds the turn, so we compact once it returns.
  $.clock.after(0, () => void compactWith($, written).then(refused => refused && onRefused?.()).finally(restore))

  return { text: `Briefing written to ${written.path}. Compacting.` }
}

export function handover($: EngineInterface, e: CommandRunInput) {
  if (e.origin.kind !== 'composer' && e.origin.kind !== 'bridge') return { text: '/village handover runs only when a person types it.' }

  return handOver($)
}

export function registerHandover(on: On) {
  // A matcher is needed because team.ts already hooks turn.complete unmatched. An aborted turn is the person stepping in, so it waits for the next turn end.
  on('turn.complete', { reason: ['answer', 'refusal', 'error'] }, async ($, e, next) => {
    const ran = await next(e)
    const team = await getModel($)
    if (e.agentId !== undefined || !team.leadRules || (team.context ?? 0) < WARN_AT || !(await read($, handoverDue))) return ran
    // A turn that starts before the compaction makes it wait for that turn's end.
    $.clock.after(0, () => void handOver($, () => update($, handoverDue, () => true)))

    return ran
  })
}
