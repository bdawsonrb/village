import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { ownerOf } from './model'
import { ensureIgnore, statePaths, stateRoot } from './paths'
import { getModel } from './team'
import { striking } from './leadrules'

type Counts = { in?: number; out?: number; cr?: number; cw?: number }
const FIELDS = ['in', 'out', 'cr', 'cw'] as const
const ZERO = { in: 0, out: 0, cr: 0, cw: 0 }
// `codex` is the holder's Codex session, which the wrapper's usage line reports whole, so a later line replaces it.
type Attempt = { model: string; effort: string; tokens: Required<Counts>; codex?: Counts; id?: string; rounds?: number; judges?: string[] }

// One entry per spawn under a name, newest last. Kept in state so a reload doesn't lose a teammate's count.
const attempts = atom({ plugin: 'village', key: 'attempts' } as const, {} as Record<string, Attempt[]>)

// The input and output tokens of each attempt the roster can place: by agent id once the attempt has one, and by lowercased name for the newest attempt that has none.
export async function tokensByAgent($: EngineInterface): Promise<Record<string, number>> {
  const sum = (a: Attempt) => known(a.tokens).in + known(a.tokens).out + (a.codex?.in ?? 0) + (a.codex?.out ?? 0)
  const counts: Record<string, number> = {}
  for (const [name, list] of Object.entries(await read($, attempts))) {
    for (const a of list) counts[a.id ?? name] = sum(a)
  }

  return counts
}

// Ids of agents spawned as the plugin's reviewer, whose verdicts are counted.
const reviewers = atom({ plugin: 'village', key: 'reviewers' } as const, [] as string[])
// The free-text class a task was created with, by task id.
const classes = atom({ plugin: 'village', key: 'classes' } as const, {} as Record<string, string>)

const REVIEWER_TYPE = 'village:code-reviewer'
// The verdict is the word at the start of a line, as the reviewer ends with one, so the word inside prose never matches.
const VERDICT = /^[\s*#_`-]*(?:[Vv]erdict[\s:*_`–—-]+)?(APPROVE|CHANGES)\b/gm
const NO_ROUNDS_NOTE = 'Run log: no reviewer verdict was counted for this task and metadata.rounds is not set, so its line logs no rounds. Set metadata.rounds to the number of CHANGES rounds.'

export const verdictOf = (text: string) => [...text.matchAll(VERDICT)].at(-1)?.[1] as 'APPROVE' | 'CHANGES' | undefined

// The exact attempt a reviewer's turns credit, by reviewer id. Null once that attempt closed, so a late turn credits nothing.
const pairs = atom({ plugin: 'village', key: 'reviewerPairs' } as const, {} as Record<string, { key: string; i: number } | null>)
// A reviewer's counts from before it is paired.
const pending = atom({ plugin: 'village', key: 'reviewerPending' } as const, {} as Record<string, Required<Counts>>)

// An attempt kept by an earlier version of the mod holds one total, so we read it as input rather than lose the attempt.
const known = (tokens: Required<Counts> | number) => (typeof tokens === 'number' ? { ...ZERO, in: tokens } : tokens)
const plus = (a: Required<Counts> | number, b: Counts) => ({ in: known(a).in + (b.in ?? 0), out: known(a).out + (b.out ?? 0), cr: known(a).cr + (b.cr ?? 0), cw: known(a).cw + (b.cw ?? 0) })
const tokenField = (a: Attempt) => FIELDS.map(f => known(a.tokens)[f] + (a.codex?.[f] ?? 0)).join('/')
// The one figure for a token field, shared by the stats table and the agent view header so the two agree.
const figureOf = (field: string) => field.split('/').filter(c => c !== '-').reduce((t, c) => t + Number(c), 0)

type Spot = { key: string; list: Attempt[]; i: number }
// An id names its own spawn, and a name alone means the newest.
function spotById(all: Record<string, Attempt[]>, match: (key: string, a: Attempt) => boolean): Spot | undefined {
  for (const [key, list] of Object.entries(all)) {
    const i = list.findIndex(a => match(key, a))
    if (i >= 0) return { key, list, i }
  }
}

// The roster can name a respawn `impl-2`, so a spawn's own id finds its attempt first, and the model's name for the agent is the fallback.
function spotOfAgent(all: Record<string, Attempt[]>, agentId: string, byName: string | undefined): Spot | undefined {
  const key = Object.keys(all).find(k => all[k]!.some(a => a.id === agentId)) ?? byName
  const list = key ? all[key] : undefined
  const last = list?.at(-1)
  if (!key || !list || !last) return undefined
  const at = list.findIndex(a => a.id === agentId)
  // An attempt has the id its spawn returned, else the first agent id that reports, so a late turn of a replaced agent is left out of the replacement's total.
  if (at < 0 && last.id) return undefined

  return { key, list, i: at < 0 ? list.length - 1 : at }
}

// The agent's tokens through its last finished turn, or undefined when it has no attempt.
export async function attemptTokens($: EngineInterface, agentId: string): Promise<number | undefined> {
  const spot = spotOfAgent(await read($, attempts), agentId, ownerOf(await getModel($), agentId)?.name.toLowerCase())

  return spot && figureOf(tokenField(spot.list[spot.i]!))
}

const edit = (all: Record<string, Attempt[]>, { key, list, i }: Spot, change: (a: Attempt) => Attempt) => ({ ...all, [key]: list.map((a, n) => (n === i ? change(a) : a)) })

// Credits the Codex session a holder ran, as its latest whole figure.
export async function creditCodex($: EngineInterface, agentId: string, codex: Counts) {
  const byName = ownerOf(await getModel($), agentId)?.name.toLowerCase()
  await update($, attempts, all => {
    const spot = spotOfAgent(all, agentId, byName)

    return spot ? edit(all, spot, a => ({ ...a, id: agentId, codex })) : all
  })
}

async function creditReviewer($: EngineInterface, id: string, counts: Counts) {
  const bound = (await read($, pairs))[id]
  if (bound === null) return
  if (bound === undefined) {
    await update($, pending, all => ({ ...all, [id]: plus(all[id] ?? ZERO, counts) }))
    // A pairing that landed while we buffered has already drained, so we drain again.
    if ((await read($, pairs))[id]) await drain($, id)

    return
  }
  await update($, attempts, all => {
    const list = all[bound.key]

    return list?.[bound.i] ? edit(all, { key: bound.key, list, i: bound.i }, a => ({ ...a, tokens: plus(a.tokens, counts) })) : all
  })
}

// Pairs a reviewer with the attempt it reviews, and credits what it used before it was paired.
async function pair($: EngineInterface, id: string, key: string, i: number) {
  if ((await read($, pairs))[id] !== undefined) return
  // Paired first, so a turn that lands during the drain credits the attempt directly.
  await update($, pairs, all => ({ ...all, [id]: { key, i } }))
  await drain($, id)
}

async function drain($: EngineInterface, id: string) {
  const held = (await read($, pending))[id]
  await update($, pending, ({ [id]: _, ...rest }) => rest)
  if (held) await creditReviewer($, id, held)
}

const LEAD_NAMES = ['lead', 'team-lead']

// The run log is local in both state modes, since it records this machine's attempts.
export async function appendRunlog($: EngineInterface, root: string, line: string) {
  const path = statePaths(root, 'local').runlog
  await ensureIgnore($, `${root}/.village`)
  // Only a missing file starts a log, so a failed read never turns into an overwrite.
  const old = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  await $.fs.write(path, `${old}${line}\n`)
}

const clean = (text: string) => text.replace(/\s*\|\s*/g, '/').replace(/\s+/g, ' ').trim()

export function runlogLine(f: { date: string; task: string; model: string; effort: string; attempt: number; outcome: 'done' | 'strike'; rounds?: number; tokens?: number | string; reason: string }) {
  return [f.date, clean(f.task), clean(f.model), f.effort, f.attempt, f.outcome, f.rounds ?? '-', f.tokens ?? '-', clean(f.reason)].join(' | ')
}

const num = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined)

export function registerRunlog(on: On) {
  // Once per load is enough to say that a reviewer type's verdicts are not counted.
  const failedOpen = new Set<string>()

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    const taskClass = (e.metadata as { class?: unknown } | undefined)?.class
    const id = (ran.result as { task?: { id?: string } } | undefined)?.task?.id
    // The engine reuses an id after it clears its list, so a task without a class drops the old one.
    if (!ran.deny && !ran.isError && id) await update($, classes, ({ [id]: _, ...rest }) => (typeof taskClass === 'string' && taskClass ? { ...rest, [id]: taskClass } : rest))

    return ran
  })

  on('session.send', async ($, e, next) => {
    const sent = await next(e)
    if (e.agentId === undefined || !sent.isDelivered) return sent
    const verdict = verdictOf(e.text)
    const rev = await read($, reviewers)
    // A recipient can be spelled `impl [ref]` or `impl@team`.
    const to = e.to.replace(/\s*\[.*\]$/, '').toLowerCase().split('@')[0]!
    const team = await getModel($)
    if (rev.includes(e.agentId)) {
      // The roster can name a respawn `impl-2`, so its id finds the attempt when the name doesn't.
      const rosterId = ownerOf(team, to)?.id
      const all = await read($, attempts)
      const byId = spotById(all, (_, a) => a.id === e.to) ?? spotById(all, (_, a) => a.id === rosterId && rosterId !== undefined)
      const hit = byId ?? spotById(all, k => k === to)
      if (!hit) return sent
      const i = byId ? hit.i : hit.list.length - 1
      const agentId = e.agentId
      // The list is read again inside the update, so a count credited since is kept. Verdicts from more than one reviewer on an attempt can belong to different tasks, so the logger reads `judges` to tell.
      if (verdict) await update($, attempts, all => (all[hit.key] ? edit(all, { key: hit.key, list: all[hit.key]!, i }, a => ({ ...a, rounds: (a.rounds ?? 0) + (verdict === 'CHANGES' ? 1 : 0), judges: a.judges?.includes(agentId) ? a.judges : [...(a.judges ?? []), agentId] })) : all))
      await pair($, e.agentId, hit.key, i)
    } else {
      // An implementer's first message to its reviewer pairs them too.
      const reviewer = ownerOf(team, to)?.id ?? e.to
      const spot = rev.includes(reviewer) ? spotOfAgent(await read($, attempts), e.agentId, ownerOf(team, e.agentId)?.name.toLowerCase()) : undefined
      if (spot) await pair($, reviewer, spot.key, spot.i)
    }

    return sent
  })

  // The model and effort come from the Agent call, so the call is where an attempt starts.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const ran = await next(e)
    // A teammate's own spawns are not the lead's attempts.
    if (ran.deny || ran.isError) return ran
    const id = (ran.result as { agentId?: string } | undefined)?.agentId
    const type = e.subagent_type
    if (type === REVIEWER_TYPE && id) await update($, reviewers, all => [...all, id])
    if (type && type !== REVIEWER_TYPE && /review/i.test(type) && !failedOpen.has(type)) {
      failedOpen.add(type)
      $.ui.log(`run log: verdicts from the reviewer type ${type} are not counted, rounds come from metadata.rounds`)
    }
    // A teammate's own spawns are not the lead's attempts.
    if (e.agentId !== undefined || !e.name) return ran
    const key = e.name.toLowerCase()
    await update($, attempts, all => ({ ...all, [key]: [...(all[key] ?? []), { model: e.model ?? '-', effort: String(e.effort ?? '-'), tokens: ZERO, ...(id && { id }) }] }))

    return ran
  })

  on('turn.complete', { reason: ['answer', 'aborted', 'refusal', 'error'] }, async ($, e, next) => {
    if (e.agentId && e.usage) {
      const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = e.usage
      const counts = { in: input_tokens, out: output_tokens, cr: cache_read_input_tokens, cw: cache_creation_input_tokens }
      if ((await read($, reviewers)).includes(e.agentId)) await creditReviewer($, e.agentId, counts)
      else {
        const byName = ownerOf(await getModel($), e.agentId)?.name.toLowerCase()
        const agentId = e.agentId
        await update($, attempts, all => {
          const spot = spotOfAgent(all, agentId, byName)

          return spot ? edit(all, spot, a => ({ ...a, id: agentId, tokens: plus(a.tokens, counts) })) : all
        })
      }
    }

    return next(e)
  })

  // Outside the lead rules' hooks, so a verify it answers itself after the engine cleared the list still reads as a success.
  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    // A second verify of a checked task is the same attempt, and a verify the model rejects on an unfinished task is none, so we read the task before the call changes it.
    const before = (await getModel($)).tasks[String(e.taskId)]
    const skipsDone = before?.verified?.evidence !== undefined || (!!before && before.state !== 'done' && e.status !== 'completed')
    const ran = await next(e)
    const metadata = (e as { metadata?: { verified?: unknown; strike?: unknown; rounds?: unknown; model?: unknown } }).metadata
    if (e.agentId !== undefined || ran.deny !== undefined || ran.isError || !(ran.result as { success?: boolean } | undefined)?.success || !metadata) return ran
    const outcome = typeof metadata.verified === 'string' ? 'done' : typeof metadata.strike === 'string' && (await striking($)) ? 'strike' : undefined
    if (!outcome || (outcome === 'done' && skipsDone)) return ran

    // A run log failure never fails the lead's call, so every step after the call is held.
    try {
      if (!(await logAttempt($, e, outcome, metadata))) return { ...ran, context: [...(ran.context ?? []), NO_ROUNDS_NOTE] }
    } catch (err) {
      $.ui.log(`run log not written: ${err instanceof Error ? err.message : String(err)}`)
    }

    return ran
  })
}

async function logAttempt($: EngineInterface, e: { taskId: unknown }, outcome: 'done' | 'strike', metadata: { verified?: unknown; strike?: unknown; rounds?: unknown; model?: unknown }): Promise<boolean> {
  const task = (await getModel($)).tasks[String(e.taskId)]
  const owner = task?.owner?.toLowerCase()
  const isLead = !owner || LEAD_NAMES.includes(owner)
  const list = (await read($, attempts))[owner ?? '']
  const last = list?.at(-1)
  const date = new Date(await $.clock.now()).toISOString().slice(0, 10)
  // The lead passes a model when the task's code came from another runner, such as Codex under a haiku holder.
  // The lead's own figure wins, since the mod sees only the Claude reviewer's verdicts and not a blind Codex round. The count fills in, unless verdicts came from several reviewers and may belong to different tasks.
  const rounds = num(metadata.rounds) ?? (last?.judges && last.judges.length > 1 ? undefined : last?.rounds)
  const taskClass = (await read($, classes))[String(e.taskId)]
  const override = typeof metadata.model === 'string' && metadata.model ? metadata.model : undefined
  const line = runlogLine({
    date,
    task: task?.subject ?? `#${e.taskId}`,
    model: override ?? (isLead ? await $.session.model().catch(() => '-') : (last?.model ?? '-')),
    effort: last?.effort ?? '-',
    // A strike was just recorded on the task, so it counts toward its own attempt.
    attempt: (task?.strikes ?? 0) + (outcome === 'done' ? 1 : 0) || 1,
    outcome,
    rounds,
    tokens: last && tokenField(last),
    reason: `${taskClass ? `class=${taskClass} ` : ''}${String(outcome === 'done' ? metadata.verified : metadata.strike)}`,
  })
  // Closed before the write, so a failed write leaves no reviewer able to credit the next task.
  // The attempt's reviewers are done with it, so their late turns credit nothing.
  if (owner) await update($, pairs, all => Object.fromEntries(Object.entries(all).map(([id, bound]) => [id, bound?.key === owner ? null : bound])))
  await appendRunlog($, await stateRoot($), line)
  // A verified teammate may take another task, so its next count starts again.
  if (outcome === 'done' && last && owner) await update($, attempts, all => ({ ...all, [owner]: [{ ...last, tokens: ZERO, codex: undefined, rounds: undefined, judges: undefined }] }))

  return rounds !== undefined
}

const pad = (v: string | number, n: number) => String(v).padStart(n)
const row = (cells: [string, string, ...(string | number)[]], modelWidth = 7) => {
  const [model, effort, ...rest] = cells

  return `${String(model).padEnd(modelWidth)} ${String(effort).padEnd(7)}${[5, 5, 7, 6, 4, 5, 6, 6, 11].map((w, i) => ` ${pad(rest[i]!, w)}`).join('')}`
}

// A review log has 7-field lines and no run-log lines, so its table is the Codex trial's per-reviewer tally.
function reviewTable(lines: string[][]) {
  const by = new Map<string, { n: number; findings: number; real: number; also: number }>()
  for (const f of lines) {
    const name = f[3]!.replace(/ \(.*\)$/, '')
    const g = by.get(name) ?? { n: 0, findings: 0, real: 0, also: 0 }
    by.set(name, g)
    g.n++
    // Findings can read `5 over 3 rounds`, so only the leading number counts.
    g.findings += parseInt(f[4]!) || 0
    g.real += parseInt(f[5]!) || 0
    g.also += parseInt(f[6]!) || 0
  }
  const width = Math.max(8, ...[...by.keys()].map(n => n.length))
  const out = (name: string, ...c: (string | number)[]) => `${name.padEnd(width)} ${[7, 8, 4, 10, 10].map((w, i) => pad(c[i]!, w)).join(' ')}`
  const rows = [...by.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, g]) => out(name, g.n, g.findings, g.real, g.findings ? `${Math.floor((g.real * 100) / g.findings)}%` : '-', g.also))

  return [out('reviewer', 'reviews', 'findings', 'real', 'real-share', 'also-found'), ...rows].join('\n')
}

// The table `/village stats` prints for the 9-field lines of a run log, or the review table for a file of 7-field review lines. A `since` date drops earlier lines.
export function statsTable(text: string, since = '') {
  const groups = new Map<string, { model: string; effort: string; n: number; tasks: Set<string>; first: number; firstDone: number; strikes: number; failed: number; blocked: number; done: number; rounds: number; roundsN: number; tokens: number; tokensN: number }>()
  const firsts = new Map<string, { group: { first: number; firstDone: number }; attempt: number; outcome: string }>()
  const reviews: string[][] = []
  // A task with an attempt before `since` has lost its first try, so a later attempt must not stand in for it.
  const cut = new Set<string>()
  let skipped = 0
  let runLines = 0
  let reviewLines = 0
  for (const line of text.split('\n')) {
    if (!/^\d{4}-\d{2}-\d{2} \|/.test(line)) continue
    const f = line.split(' | ')
    // The file's type comes from its line shapes before any filtering.
    if (f.length === 9) runLines++
    if (f.length === 7 && /^#\d+$/.test(f[1]!)) reviewLines++
    if (line.slice(0, 10) < since) {
      if (f[5] !== 'blocked') cut.add(f[1]!)
      continue
    }
    // A `-` result is a review that never ran, so it is not a clean one.
    if (f.length === 7 && /^#\d+$/.test(f[1]!) && /^\d/.test(f[4]!) && /^\d/.test(f[5]!)) reviews.push(f)
    if (f.length !== 9 || !/^\d+$/.test(f[4]!) || !/^(done|strike|failed|blocked)$/.test(f[5]!) || !/^(\d+|-)$/.test(f[6]!) || !/^(\d+|-)(\/(\d+|-)){0,3}$/.test(f[7]!) || ![1, 4].includes(f[7]!.split('/').length)) {
      skipped++
      continue
    }
    const key = `${f[2]}\0${f[3]}`
    const g = groups.get(key) ?? { model: f[2]!, effort: f[3]!, n: 0, tasks: new Set(), first: 0, firstDone: 0, strikes: 0, failed: 0, blocked: 0, done: 0, rounds: 0, roundsN: 0, tokens: 0, tokensN: 0 }
    groups.set(key, g)
    g.n++
    // A `-` is a figure the line didn't have, so it counts as an attempt but stays out of the means.
    if (f[6] !== '-') [g.rounds, g.roundsN] = [g.rounds + Number(f[6]), g.roundsN + 1]
    // A plain number is an older line's total, and the four-count field sums the counts it knows.
    if (f[7]!.split('/').some(c => c !== '-')) [g.tokens, g.tokensN] = [g.tokens + figureOf(f[7]!), g.tokensN + 1]
    g.tasks.add(f[1]!)
    // A blocked attempt was stopped from outside, so a task's first try is its earliest attempt that wasn't blocked, in whichever group ran it.
    if (f[5] !== 'blocked') {
      const earlier = firsts.get(f[1]!)
      if (!earlier || Number(f[4]) < earlier.attempt) firsts.set(f[1]!, { group: g, attempt: Number(f[4]), outcome: f[5]! })
    }
    if (f[5] === 'strike') g.strikes++
    if (f[5] === 'failed') g.failed++
    if (f[5] === 'blocked') g.blocked++
    if (f[5] === 'done') g.done++
  }
  if (!runLines && reviewLines) return reviewTable(reviews)
  for (const [task, { group, outcome }] of firsts) {
    if (cut.has(task)) continue
    group.first++
    if (outcome === 'done') group.firstDone++
  }
  const bytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const all = [...groups.values()]
  const width = Math.max(7, ...all.map(g => g.model.length))
  const rows = all
    .sort((a, b) => bytes(a.model, b.model) || bytes(a.effort, b.effort))
    .map(g => row([g.model, g.effort, g.n, g.tasks.size, g.first ? `${Math.floor((g.firstDone * 100) / g.first)}%` : '-', g.strikes, g.failed, g.blocked, g.roundsN ? (g.rounds / g.roundsN).toFixed(1) : '-', g.tokensN ? (g.tokens / g.tokensN).toFixed(0) : '-', g.done && g.tokensN ? (g.tokens / g.done).toFixed(0) : '-'], width))
  const sum = (key: 'n' | 'tokensN' | 'roundsN') => all.reduce((t, g) => t + g[key], 0)

  return [row(['model', 'effort', 'tries', 'tasks', '1st-try', 'strike', 'fail', 'block', 'rounds', 'tokens', 'tokens/done'], width), ...rows, `skipped ${skipped} lines without the 9-field format`, `tokens known for ${sum('tokensN')} of ${sum('n')} attempts`, `rounds known for ${sum('roundsN')} of ${sum('n')} attempts`, ...(all.some(g => g.model.startsWith('codex')) ? ['a codex line counts in as the uncached input and the output together'] : [])].join('\n')
}
