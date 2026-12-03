import { atom, read, update } from 'claude-code'
import type { CommandRunResult, EngineInterface, On, PromptOrigin } from 'claude-code'

import type { VillageConfig, Task, Team } from '../types'
import { WARN_AT, noteOwners } from './villagers'
import { closeAll } from './channel'
import { showsCard, summary } from './harvest'
import { CONFIG_PATH, LOCAL_PATH, getConfig, loadConfig, oneModel } from './config'
import { dropTask, emptyTeam, finish, isDone, setTask } from './model'
import { ensureIgnore, ensureState, statePaths, stateRoot } from './paths'
import { runSummary, runSummaryPath, runNumber } from './summary'
import { holding } from './scene'
import { logUsage } from './usage'

const model = atom({ plugin: 'village', key: 'model' } as const, emptyTeam())
// Set when the lead's context crosses WARN_AT while leadRules, and cleared when the hand-over starts.
const handoverDue = atom({ plugin: 'village', key: 'handoverDue' } as const, false)
// Kept in state, since a hot-reload starts the module over while the lead still holds the rules it was sent.
const rulesSent = atom({ plugin: 'village', key: 'rulesSent' } as const, null)
const REFUSAL = 'only the lead verifies a task'
export const STRIKE_REFUSAL = 'only the lead records a strike'
export const CLEARED = 'Recorded: this task is verified on the Village board. The task list was cleared because every task was completed, so TaskList will not show it.'

// Done cards the engine's list no longer shows, because it clears the list once every task is completed.
// Each card is named once, since the lead reads the reminder in a tool result and a repeat is only noise.
async function unverifiedNote($: EngineInterface, shown: ReadonlySet<string>) {
  const team = await read($, model)
  if (!team.leadRules) return undefined
  const cards = Object.values(team.tasks).filter(t => t.state === 'done' && !t.verified && !t.reminded && !shown.has(t.id))
  if (cards.length === 0) return undefined
  await update($, model, t => cards.reduce((acc, c) => (acc.tasks[c.id] ? setTask(acc, c.id, { reminded: true }) : acc), t))

  return `Unverified on the Village board, hidden from TaskList because the task list was cleared: ${cards.map(c => `#${c.id} "${c.subject}"`).join(', ')}. Each needs TaskUpdate with its id and metadata.verified set to a line of evidence once you have checked it.`
}

const PROJECT =
  "Project instructions come first. Where the project's own instructions say how to run the team, follow them over this section. Anything the person tells you in this session overrides the settings and protocol below for the rest of the session."
const PLAN =
  "Plan in batches. Before spawning, put the batch on the board: one task per piece of work small enough for one agent, each with an owner and the files it owns, so no two agents own the same file. Shut a batch's teammates down once its tasks are verified, unless the next batch needs what they know, because a teammate rereads its whole context every turn, so a long-lived one grows costly."
const MODEL =
  "Pick the model for the task. Follow the models piece and the person's routing file below, where the routing file wins, and the project's own model rules over both. Reuse a live teammate only when its model fits the task. Give the reason in one line in the spawn prompt, and keep the description to the agent's purpose in 1-3 words. When the person describes how models should be picked, write it into .claude/village-routing.md with your Write or Edit tool and show them the change. If their additions come to rewrite most of the preset, suggest switching models to custom."
const NAMES =
  "Name agents from the pool. Give every agent you spawn a name from the name pool in the team protocol below, never one after its task, so it shows in the village. The project's own pool wins where it has one."
const SHUTDOWN =
  'Shut teammates down by message. Shut one down with SendMessage {"type": "shutdown_request"}, never TaskStop, which only stops background tasks and fails on a teammate.'
const ASK = "Teammates ask you first. Answer a teammate's question yourself, and pass it on to the person only when the team can't settle it."
const PURPOSE = "Know what new work is for. Before planning a new piece of work, make sure you know what it is for and how it should look and feel. Ask if you don't."
const CHECK =
  'Check every task before closing it. When a teammate reports a task done, or you finish one yourself, check it: run its tests, read its diff, or have a reviewer read it. Then call TaskUpdate with status "completed" (if it isn\'t already) and metadata.verified set to one line of evidence ("12 of 12 tests pass", "review approved, PR #4"). Never set verified without having checked. Only you can set it. Set verified only when the check passed. If it failed or covered only part of the task, send the task back to in_progress or leave it unverified, and say what is missing.'
const STRIKES =
  "Replace, don't correct, an agent that has gone wrong. Follow the ladder in the models piece or routing file where there is one. A strike is a wrong approach, a misread spec or the same failure repeating. A lint error or one failing test is fixed in place. On a first strike, replace the agent with a fresh one on the same model, with a brief you write: what was tried, why it failed, what to avoid. On a second strike on the same task, go one model higher. When opus has failed twice, or the ladder has no higher model, stop the task and tell the person. No ladder climbs to fable. Record each strike with TaskUpdate and metadata.strike set to one line."
const MEETINGS =
  "Meet when work collides. When agents' work collides (the same file, decisions that contradict, one waiting on another's interface), call mcp__village__meet with the attendees and the question, then mcp__village__decide once their positions arrive together in one message. Don't meet over what one message settles. If it is a design question nobody on the team owns, take it to a council if the project has one."
const LEAN =
  'Keep your context lean. Have a subagent do reads of more than a few files, searches and reviews, and ask for its conclusion, not the contents. Have a reviewer read diffs. Ask teammates for short reports.'
const WRITE_DOWN =
  'Write down what you decide. Each time you pass work on or settle a clash, say it in one short line: "Passed on to impl-1." "Decided: copy writes it, frontend places it." Put each decision in the project\'s decisions file if it has one.'

export const ROUTING_PATH = '.claude/village-routing.md'
const MISSING_ROUTING =
  'models is custom, but .claude/village-routing.md is missing, so the standard preset above applies. Ask the person how models should be picked and which preset is closest, write the file from that preset with your Write tool, edited as they describe, and show them.'

// Custom has no models piece, since the person's routing file is then the only model rules.
const modelsPiece = (models: string) => (models === 'custom' ? undefined : oneModel(models) ? 'models-one.md' : `models-${models}.md`)

export function protocolPieces(config: VillageConfig) {
  // A council runs on the meeting channel, so its piece is left out while meetings are off.
  return ['team.md', modelsPiece(config.models), 'review.md', config.review.codex && 'codex.md', config.unattended === 'integration-branch' && 'unattended-integration.md', config.council && config.meetings && 'council.md'].filter(
    (name): name is string => !!name,
  )
}

// The row holds each rule whose mechanism is on, numbered in order, so a switched-off rule leaves no gap.
// The line after the rules says where the state files live, and the protocol pieces the config selects follow it.
function stateLine(config: VillageConfig, root: string) {
  const paths = statePaths(root, config.state)
  const bots = config.review.bots.length ? ` Review bots on PRs: ${config.review.bots.join(', ')}. Answer their findings like a reviewer's.` : ''

  return `State files: plan ${paths.plan}, decisions ${paths.decisions}, run log ${paths.runlog}, reviews ${paths.reviews}. Read and change them with the Read, Write and Edit tools, not shell commands.${config.strikes ? '' : ' Strikes are switched off, so skip the strike ladder and the strike rules in the protocol below.'}${bots}`
}

// The settings the lead acts on. Where the dialog refuses a teammate's PR, the briefs' hand-over is said once, in the dialog sentence.
function settingsLine(config: VillageConfig) {
  const dialog = config.approvals === 'dialog'
  const mergeLine = config.merge === 'lead' ? ' Merge a PR yourself once you judge the work done, main included.' : ' Ask the person before every merge, into main or any other branch.'
  const handOver = 'Briefs tell implementers to push, write the PR title and description to a file in their worktree, and report, not to open the PR.'
  let prsLine = ''
  if (config.prs === 'ask') prsLine = ` The pair reviews the pushed branch before any PR opens, and you ask the person before each PR opens.${dialog ? '' : ` ${handOver}`}`
  else if (!dialog) prsLine = ' Briefs tell implementers to open their own PR.'
  const gate = dialog
    ? "The mod raises the person's permission dialog when you open, edit, close or merge a PR, or create, edit, close or comment on an issue, or post a PR comment or review. Where these settings say to ask the person, that dialog is the ask, so run the command and let them answer it rather than asking in chat first. The mod refuses these from teammates, so briefs tell implementers to push, write the PR title and description to a file in their worktree, and report, and you open the PR."
    : ''

  return `Settings: models ${config.models}, merge ${config.merge}, prs ${config.prs}, approvals ${config.approvals}.${mergeLine}${prsLine}${gate ? ` ${gate}` : ''}`
}

export function rulesFor(config: VillageConfig, root: string, protocol: string) {
  const rules = [
    PROJECT,
    PLAN,
    MODEL,
    NAMES,
    SHUTDOWN,
    ASK,
    PURPOSE,
    CHECK,
    config.strikes && STRIKES,
    config.meetings && MEETINGS,
    (config.lean.reads > 0 || config.lean.reportLines > 0) && LEAN,
    WRITE_DOWN,
  ].filter((rule): rule is string => !!rule)

  const seats = config.council ? Object.entries(config.council.seats).map(([seat, argues]) => `- **${seat}**: ${argues}`).join('\n') : ''

  return `# Village rules\n\nYou lead a team of agents. Run it by these rules.\n\n${rules.map((rule, i) => `${i + 1}. ${rule}`).join('\n')}\n\n${stateLine(config, root)}\n\n${settingsLine(config)}\n\n${protocol.replaceAll('<council seats>', seats)}`
}

// The protocol goes in the row itself, because the plugin's folder is outside the project and a read there asks the person first.
// Each piece is labelled with its file name, since the pieces refer to each other by it.
export async function protocolText($: EngineInterface, config: VillageConfig): Promise<string> {
  // A blank file counts as missing, so custom still gets the standard preset and the note.
  const routing = await $.fs.read(ROUTING_PATH).then(text => text.trim() || undefined, () => undefined)
  const names = protocolPieces(config)
  // Custom with no routing file gets the standard preset in the models slot, and MISSING_ROUTING says so.
  if (config.models === 'custom' && routing === undefined) names.splice(1, 0, 'models-standard.md')
  const pieces = await Promise.all(
    names.map(async name => {
      const text = await $.fs.read(`${$.plugin.root}/protocol/${name}`)

      return `From ${name}:\n\n${name === 'models-one.md' ? text.replaceAll('<model>', config.models) : text}`
    }),
  )
  // The routing section goes just before review.md, which follows the models slot, so it reads after the models piece.
  if (routing !== undefined || config.models === 'custom') {
    const line =
      config.models === 'custom'
        ? "The person's own model routing rules, the only ones in force, since models is custom."
        : `The person's own model routing rules. Where they differ from ${modelsPiece(config.models)} above, these win.`
    pieces.splice(names.indexOf('review.md'), 0, `From ${ROUTING_PATH}:\n\n${routing === undefined ? MISSING_ROUTING : `${line}\n\n${routing}`}`)
  }

  return pieces.join('\n\n').replaceAll('<plugin root>', $.plugin.root)
}

async function currentRules($: EngineInterface, config: VillageConfig) {
  // A worktree's own root would split the shared state, so the main checkout's root comes first.
  const root = await stateRoot($)
  // A folder we can't mark ignored must not keep the rules from the lead, and gets no state files that could be committed.
  if (config.state === 'local') {
    await ensureIgnore($, `${root}/.village`)
      .then(() => ensureState($, statePaths(root, 'local')))
      .catch(() => $.ui.log('could not create .village'))
  }

  return rulesFor(config, root, await protocolText($, config))
}

export const OFF = 'Lead rules are off, so the Village rules above no longer apply.'

// Moves a task to a state. A task that leaves done loses its verification, and one done while lead rules are off counts as verified.
export function moveTask(team: Team, id: string, state: Task['state']): Team {
  if (state !== 'done') return setTask(team, id, { state, verified: undefined, reminded: undefined, doneAt: undefined })
  if (team.tasks[id]?.state === 'done') return team

  return setTask(team, id, { state, verified: team.leadRules ? undefined : {} })
}

// A task first seen already done counts as verified, so a new session doesn't send finished work back to CHECKING.
// A row on the id of a done task with another subject is a reused id, so an unchecked old task moves aside first.
// A same-subject row moves the task without counting a reopen, since TaskList can't tell one from a reused id.
export function listTask(team: Team, id: string, state: Task['state'], subject: string): Team {
  const old = team.tasks[id]
  if (old?.state === 'done' && old.subject !== subject) {
    return setTask(dropTask(archive(team, id), id), id, { state, ...(state === 'done' && { verified: {} }) })
  }

  return old ? moveTask(team, id, state) : setTask(team, id, { state, ...(state === 'done' && { verified: {} }) })
}

// The engine reuses ids once it clears its list. An old task still unverified moves to a spare key, so unchecked work stays in view.
function archive(team: Team, id: string): Team {
  const old = team.tasks[id]
  if (old?.state !== 'done' || old.verified) return team
  let n = 1
  while (team.tasks[`${id}~${n}`]) n++
  team = { ...team, tasks: { ...team.tasks, [`${id}~${n}`]: { ...old, id: `${id}~${n}` } } }

  return team.run?.tasks.includes(id) ? { ...team, run: { ...team.run, tasks: [...team.run.tasks, `${id}~${n}`] } } : team
}

export function createTask(team: Team, id: string, subject: string, now: number): Team {
  // The first task made while none is open starts a run, and clears the last one's checked tasks off the board.
  if (!Object.values(team.tasks).some(t => !isDone(team, t))) {
    const unchecked = Object.values(team.tasks).filter(t => !t.verified)
    team = { ...team, tasks: Object.fromEntries(unchecked.map(t => [t.id, t])), run: { start: now, needs: 0, dropped: 0, failed: 0, tasks: [] } }
  }
  team = archive(team, id)
  if (team.run && !team.run.tasks.includes(id)) team = { ...team, run: { ...team.run, tasks: [...team.run.tasks, id] } }

  return setTask(dropTask(team, id), id, { subject })
}

// The lead's `metadata.verified`: evidence verifies a done task, and null takes the verification away.
export function applyVerified(team: Team, id: string, metadata: unknown): Team {
  if (!metadata || typeof metadata !== 'object' || !('verified' in metadata) || !team.tasks[id]) return team
  const { verified } = metadata as { verified: unknown }
  if (verified === null) return setTask(team, id, { verified: undefined })

  if (team.tasks[id].state === 'done') return setTask(team, id, { verified: { evidence: String(verified) } })
  // The lead knows an archived task only by its old id, so a late verify on that id reaches the oldest one still unchecked.
  if (typeof verified !== 'string') return team
  const old = lateTarget(team, id)

  return old ? setTask(team, old, { verified: { evidence: verified } }) : team
}

// The oldest archived task of a reused id that is done and still unchecked.
function lateTarget(team: Team, id: string): string | undefined {
  for (let n = 1; team.tasks[`${id}~${n}`]; n++) {
    const old = team.tasks[`${id}~${n}`]!
    if (old.state === 'done' && !old.verified) return old.id
  }
}

// The lead's `metadata.pr`: a pull request number, as a number or a string like "#12", and null clears it. Anything else is ignored.
// It lands on the task a `verified` in the same update reaches, so call it before `applyVerified`.
export function applyPr(team: Team, id: string, metadata: unknown): Team {
  if (!metadata || typeof metadata !== 'object' || !('pr' in metadata) || !team.tasks[id]) return team
  const { pr, verified } = metadata as { pr: unknown; verified?: unknown }
  const target = team.tasks[id].state !== 'done' && typeof verified === 'string' ? (lateTarget(team, id) ?? id) : id
  if (pr === null) return setTask(team, target, { pr: undefined })
  const n = typeof pr === 'string' ? (/^#?\d+$/.test(pr) ? Number(pr.replace('#', '')) : 0) : pr

  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? setTask(team, target, { pr: n }) : team
}

// The lead's `metadata.strike`: a string adds one strike to a task the model holds, with its reason.
export function applyStrike(team: Team, id: string, metadata: unknown): Team {
  const strike = (metadata as { strike?: unknown } | undefined)?.strike
  const task = team.tasks[id]
  if (typeof strike !== 'string' || !task) return team

  return setTask(team, id, { strikes: (task.strikes ?? 0) + 1, struck: strike })
}

// Strikes are recorded while leadRules and with `strikes` on. Otherwise `strike` is an ordinary metadata key.
export async function striking($: EngineInterface) {
  return !!(await read($, model)).leadRules && (await getConfig($)).strikes
}

// The rules go in as a row of the lead's conversation, because a plugin ahead of this one can skip our prompt hooks but not a call.
async function send($: EngineInterface, text: string) {
  const sent = await $.session
    .append({ message: { type: 'user', content: [{ type: 'text', text }] } })
    .catch((err: unknown) => ({ deny: String(err) }))

  return sent.deny
}

// A compaction summarises the rules away, so the lead gets them again once its conversation no longer holds every row that carried them.
async function holds($: EngineInterface, rows: string[]) {
  const texts = (await $.session.messages({ as: 'api' })).flatMap(m =>
    m.role === 'user' ? m.content.flatMap(b => (b.type === 'text' ? [String(b.text)] : [])) : [],
  )

  return rows.every(row => texts.some(text => text.includes(row)))
}

// Splits the rules into sections, each named by its protocol piece and heading path, the numbered rules being the first.
// A `#` line inside a code fence is code, not a heading.
function sections(rules: string) {
  const found: { scope: string[]; body: string }[] = []
  let scope: string[] = []
  let body: string[] = []
  let fenced = false
  // Only blank lines are cut from the ends, so an indented code block keeps its first line's indent.
  const close = () => found.push({ scope, body: body.join('\n').replace(/^\s*\n|\s+$/g, '') })
  for (const line of rules.split('\n')) {
    const level = !fenced && /^(#+) /.exec(line)?.[1]!.length
    if (/^ {0,3}(```|~~~)/.test(line)) fenced = !fenced
    if (!fenced && /^From \S+:$/.test(line)) {
      close()
      ;[scope, body] = [[line], []]
    } else if (scope.length && level) {
      close()
      ;[scope, body] = [[scope[0]!, ...scope.slice(1).filter(h => h.indexOf(' ') < level), line], []]
    } else body.push(line)
  }
  close()

  return found
}

// Each section whose text changed, whole, so the order and placement of its lines carry over.
// Empty when no section changed, such as when only blank lines between sections did.
// Undefined when the sections themselves were added, removed, renamed or moved, or two share a heading path, which no such note can show.
export function rulesNote(before: string, after: string) {
  const [was, now] = [sections(before), sections(after)]
  const paths = now.map(s => s.scope.join('\n'))
  if (was.length !== now.length || paths.some((path, i) => path !== was[i]!.scope.join('\n')) || new Set(paths).size < paths.length) return undefined
  const changed = now.filter((s, i) => s.body !== was[i]!.body)
  if (!changed.length) return ''

  return [
    'The Village rules changed. Each section below replaces only the text directly under its last heading in the rules above. The file and headings before that only say where it sits, and everything else stays in force.',
    ...changed.map(s => [...s.scope, s.body].filter(Boolean).join('\n\n')),
  ].join('\n\n')
}

// A compaction can keep a change note while dropping the row it amended, so a restored row says it replaces them all.
export const SUPERSEDES = 'These Village rules replace any earlier Village rules and change notes above.'

// A reload or a pulled protocol file changes rules the lead already holds, so it gets only the changed sections.
// Resolves the refusal when the rules or the note could not be sent.
export async function restoreRules($: EngineInterface) {
  if (holding() || !(await read($, model)).leadRules) return undefined
  const rules = await currentRules($, await getConfig($))
  const sent = await read($, rulesSent)
  let note: string | undefined
  if (sent && (await holds($, sent.rows))) {
    if (sent.rules === rules) return undefined
    // A change no note can show goes out as the whole row.
    note = rulesNote(sent.rules, rules)
    if (note === '') {
      await update($, rulesSent, () => ({ ...sent, rules }))

      return undefined
    }
  } else if (!sent && (await holds($, [rules]))) {
    await update($, rulesSent, () => ({ rules, rows: [rules] }))

    return undefined
  }
  const row = note ?? `${SUPERSEDES}\n\n${rules}`
  const denied = await send($, row)
  if (denied) return denied
  await update($, rulesSent, () => (note && sent ? { rules, rows: [...sent.rows, row] } : { rules, rows: [row] }))
  $.ui.log(note ? 'lead rules changed: note sent' : 'lead rules restored')

  return undefined
}

export async function toggleLead($: EngineInterface, origin: PromptOrigin): Promise<CommandRunResult> {
  // Only the person's own gesture switches it, so the lead can't switch itself off.
  if (origin.kind !== 'composer' && origin.kind !== 'bridge') return { text: 'Only the person can switch lead rules.' }
  const team = await update($, model, team => ({ ...team, leadRules: team.leadRules ? undefined : (true as const) }))
  const word = team.leadRules ? 'on' : 'off'
  $.ui.log(`lead rules ${word}`)
  if (!team.leadRules) await closeAll($)
  const text = team.leadRules ? await currentRules($, await loadConfig($)) : OFF
  const denied = await send($, text)
  await update($, rulesSent, () => (team.leadRules && !denied ? { rules: text, rows: [text] } : null))
  if (denied) $.ui.log(`lead rules not sent: ${denied}`)

  return { text: `Lead rules ${word}.` }
}

// Reads each config file the way loadConfig does, so a file it would read counts.
async function hasConfig($: EngineInterface) {
  const found = await Promise.all([CONFIG_PATH, LOCAL_PATH].map(path => $.fs.read(path).then(() => true, () => false)))

  return found.some(Boolean)
}

export function registerLeadRules(on: On) {
  // The roster tick clears logOnce's set every second, so this outage flag is kept here.
  let undelivered = false
  // A named spawn without the agent teams flag runs as a one-shot subagent, so we say why once per load.
  let subagentNoted = false
  let offNoted = false
  on('agent.spawn', { fork: false }, async ($, e, next) => {
    // A spawn that names no model gets the one model, so a model the person asked for in the session still wins.
    // A resume keeps its agent's model, since the engine ignores a changed model on one.
    const pin = e.model === undefined && !e.resume ? oneModel((await getConfig($)).models) : undefined
    const ran = await next(pin ? { ...e, model: pin } : e)
    if (ran.deny !== undefined || e.parentAgentId !== undefined || e.resume || e.workflow) return ran
    if (!subagentNoted && e.name !== undefined && !e.isTeammate && (await $.env.get('CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS')) !== '1') {
      subagentNoted = true
      $.ui.log(`${e.name} ran as a subagent, not a teammate: agent teams are off. /village setup turns them on (restart needed).`)
    }
    const leadRules = (await read($, model)).leadRules
    // A team that never set up lead rules has no config file, so it is not reminded each session.
    if (!offNoted && e.isTeammate && !leadRules && (await hasConfig($))) {
      offNoted = true
      $.ui.log('lead rules are off, so finished tasks skip CHECKING. /village lead turns it on.')
    }
    if (!leadRules) return ran
    $.ui.log(`spawned ${e.name ?? e.subagentType} on ${ran.model}: ${e.description}`)

    return ran
  })
  on('session.measure', async ($, e, next) => {
    const ran = await next(e)
    await logUsage($, e.rateLimits)
    const { percent } = e.context
    const before = await read($, model)
    if (before.context !== percent) await update($, model, team => ({ ...team, context: percent }))
    if (before.leadRules && percent !== undefined && percent >= WARN_AT && (before.context ?? 0) < WARN_AT) {
      await update($, handoverDue, () => true)
      $.ui.log(`handover: context ${percent}%, handing over at turn end`)
    }
    const denied = await restoreRules($)
    if (denied && !undelivered) $.ui.log(`lead rules not delivered: ${denied}`)
    undelivered = !!denied

    return ran
  })

  // Only the lead's loop has no agentId. A teammate in its own terminal pane runs no loop here, so this never sees it.
  on('tool.call', { tool: ['TaskUpdate', 'TaskCreate'] }, async ($, e, next) => {
    const metadata = (e as { metadata?: object }).metadata
    if (metadata && 'strike' in metadata && e.agentId !== undefined && (await striking($))) return { deny: STRIKE_REFUSAL }
    if (!metadata || !('verified' in metadata)) return next(e)
    if (e.agentId !== undefined) return { deny: REFUSAL }
    const ran = await next(e)
    if (e.tool !== 'TaskUpdate' || ran.deny || (!ran.isError && (ran.result as { success?: boolean }).success)) return ran
    // The engine clears its task list once every task is completed, so the last verify of a batch finds no task.
    // The model still holds it, so a plain verify is recorded there. Anything else fails as the engine said.
    const id = String(e.taskId)
    const said = ran.text ?? String((ran.result as { error?: unknown } | undefined)?.error ?? '')
    const isPlainVerify = typeof (metadata as { verified: unknown }).verified === 'string' && (!e.status || e.status === 'completed')
    const held = (await read($, model)).tasks[id]
    if (!/not found/i.test(said) || !isPlainVerify || held?.state !== 'done') {
      if (isPlainVerify) $.ui.log(`verify failed: ${held?.subject ?? id}: ${said.length > 80 ? `${said.slice(0, 79)}…` : said}`)

      return ran
    }
    const now = await $.clock.now()
    await update($, model, team => noteOwners(team, finish(team, applyVerified(applyPr(team, id, metadata), id, metadata), now)))

    const note = await unverifiedNote($, new Set())

    return { result: { success: true, taskId: id, updatedFields: ['metadata'] }, context: note ? [CLEARED, note] : [CLEARED] }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: REFUSAL }))

  // The lead's own TaskList is where a cleared list shows nothing, so the cards it hides are named there.
  on('tool.call', { tool: 'TaskList' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined || ran.isError) return ran
    const rows = (ran.result as { tasks?: { id: string }[] } | undefined)?.tasks ?? []
    const note = await unverifiedNote($, new Set(rows.map(r => String(r.id))))

    return note ? { ...ran, context: [...(ran.context ?? []), note] } : ran
  })

  on('state.set', { plugin: 'village', key: 'model' }, async ($, e, next) => {
    const ran = await next(e)
    // A scene's writes are not a run, so they leave no logs and no run summary.
    if (holding()) return ran
    const before = e.previous as Team | undefined
    const began = (e.value as Team).run?.start
    if (began !== undefined && (e.value as Team).run!.costStart === undefined) {
      // A failed read is stored as null, since state drops undefined and the read would run again on every write.
      const usd = await $.session.usage().then(u => u.cost?.usd ?? null, () => null)
      await update($, model, team => (team.run?.start === began && team.run.costStart === undefined ? { ...team, run: { ...team.run, costStart: usd } } : team))
    }
    // No previous value means a first write, so a reload logs nothing.
    if (!before) return ran
    const after = e.value as Team
    for (const task of Object.values(after.tasks)) {
      const evidence = task.verified?.evidence
      if (evidence !== undefined && before.tasks[task.id]?.verified?.evidence !== evidence) $.ui.log(`verified ${task.subject}: ${evidence}`)
      // A task new to the model, such as an archived copy, has no earlier count to compare with.
      const was = before.tasks[task.id]
      if (was && task.strikes !== undefined && task.strikes !== was.strikes) $.ui.log(`strike on ${task.subject}: ${task.struck}`)
    }
    if (showsCard(after) && after.run?.end !== before.run?.end) {
      $.ui.log(summary(after))
      if (before.run?.end === undefined || before.run.start !== after.run!.start) {
        const roster = await $.agent.list().catch(() => [])
        const alive: string[] = []
        const panes: string[] = []
        for (const agent of roster) {
          if (agent.teammateId === undefined || ['completed', 'killed', 'failed'].includes(agent.status)) continue
          const label = `${agent.name ?? agent.type} (${agent.status})`
          if (agent.id === agent.teammateId) panes.push(label)
          else alive.push(label)
        }
        if (alive.length) $.ui.log(`harvest: still alive: ${alive.join(', ')}`)
        if (panes.length) $.ui.log(`harvest: unchecked in panes: ${panes.join(', ')}`)
      }
      // A run reopened after the harvest rewrites its first run summary instead of adding a second file.
      const root = await stateRoot($)
      const path = after.run!.path ?? runSummaryPath(root, after)
      // Run summaries quote the run's tasks, so we keep them out of the repo.
      await (async () => {
        const usd = await $.session.usage().then(u => u.cost?.usd, () => undefined)
        await update($, model, team => (
          team.run?.start === after.run!.start && team.run.end === after.run!.end
            ? { ...team, run: { ...team.run, cost: usd } }
            : team
        ))
        await ensureIgnore($, `${root}/.village`)
        const number = after.run!.number ?? (await runNumber($, root))
        await $.fs.write(path, runSummary(number ? { ...after, run: { ...after.run!, number } } : after, usd))
        await update($, model, team => (team.run ? { ...team, run: { ...team.run, number, path } } : team))
      })().then(
        () => $.ui.log(`run summary written: ${path}`),
        err => $.ui.log(`run summary not written: ${err instanceof Error ? err.message : String(err)}`),
      )
    }

    return ran
  })
}
